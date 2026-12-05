from __future__ import annotations

import json
import threading
from datetime import UTC, datetime

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models import BilibiliAccount, SyncRun, UpUser, WatchHistory
from app.services.bilibili.errors import AuthExpiredError, RiskControlError
from app.util import utcnow

_TS_FORMAT = "%Y-%m-%d %H:%M:%S"
_DEFAULT_HISTORY_PAGES = 5
_DEFAULT_HISTORY_WINDOW = 14  # days; window-based fetch makes day stats complete
_SYNC_LOCK = threading.Lock()


def try_acquire_sync_lock() -> bool:
    return _SYNC_LOCK.acquire(blocking=False)


def release_sync_lock() -> None:
    if _SYNC_LOCK.locked():
        try:
            _SYNC_LOCK.release()
        except RuntimeError:
            pass


def recover_interrupted_sync_runs() -> int:
    """Mark stale 'running' SyncRun rows from a previous process crash/restart as failed."""
    from app.db import get_session_factory

    with get_session_factory()() as db:
        rows = db.query(SyncRun).filter(SyncRun.status == "running").all()
        if not rows:
            return 0
        now = utcnow()
        for row in rows:
            row.status = "failed"
            row.error = row.error or "服务重启导致同步中断"
            row.finished_at = now
        db.commit()
        return len(rows)


def run_sync_kind(db: Session, kind: str, **kwargs) -> dict:
    """Entry point used by routes and the scheduler.

    kind: followings | watch_history | full | native_groups | native_overwrite |
    native_incremental. Returns a stats dict; raises on unrecoverable errors
    (the caller records the failure on the SyncRun row). Maps bilibili
    AuthExpiredError -> login_status='expired' + login_expired reminder,
    RiskControlError -> risk_flag + risk_control reminder.

    "full" (the manual「立即同步」button) pulls followings + watch history only;
    native-group pushes are decoupled and never run automatically. Scheduled
    native maintenance uses "native_incremental" and is gated by the
    sync.native_push_enabled setting (off by default).
    """
    if kind == "followings":
        stats = run_followings_sync(db)
        stats["archives_refreshed"] = refresh_archives(db)
        return stats
    if kind == "watch_history":
        return run_watch_history_sync(db)
    if kind == "full":
        stats = run_followings_sync(db)
        stats["archives_refreshed"] = refresh_archives(db)
        # history keys are prefixed: both sub-stats used to collide on "new"
        history = run_watch_history_sync(db)
        stats["history_fetched"] = history.get("fetched", 0)
        stats["history_new"] = history.get("new", 0)
        stats["ups_touched"] = history.get("ups_touched", 0)
        return stats
    if kind == "native_overwrite":
        from app.services import native_sync

        return native_sync.push_overwrite(db, run=kwargs.get("run"))
    if kind == "native_incremental":
        from app.services import native_sync
        from app.services.settings_store import get_section_raw

        if not bool(get_section_raw(db, "sync").get("native_push_enabled")):
            return {"skipped": "native_push_disabled"}
        return native_sync.push_incremental(db, run=kwargs.get("run"))
    if kind == "native_push":
        from app.services import native_sync
        from app.services.settings_store import get_section_raw

        if not bool(get_section_raw(db, "sync").get("native_push_enabled")):
            return {"skipped": "native_push_disabled"}
        return native_sync.push(db, mode=str(kwargs.get("mode") or "append"), run=kwargs.get("run"))
    if kind == "native_groups":
        return run_native_groups_sync(db)
    raise ValueError(f"unknown sync kind: {kind}")


def refresh_archives(db: Session) -> int:
    """Refresh recent uploads (title + 分区) for the UPs with the oldest data.

    Bounded per run (default 40 UPs, one request each, shared throttled client)
    so a full refresh converges over a few syncs without hammering upstream.
    """
    from datetime import UTC, datetime, timedelta

    from app.services.bilibili.cookies import load_cookies
    from app.services.bilibili.followings import fetch_recent_archives

    if not load_cookies(db):
        return 0
    cutoff = (datetime.now(UTC) - timedelta(days=3)).strftime("%Y-%m-%d %H:%M:%S")
    stale = (
        db.query(UpUser)
        .filter(
            UpUser.missing.is_(False),
            (UpUser.archives_synced_at.is_(None)) | (UpUser.archives_synced_at < cutoff),
        )
        .order_by(
            UpUser.archives_synced_at.asc().nulls_first(),
            UpUser.last_video_at.desc().nulls_last(),
            UpUser.mid.asc(),
        )
        .limit(40)
        .all()
    )
    if not stale:
        return 0
    return fetch_recent_archives(db, [up.mid for up in stale], max_ups=40)


def run_followings_sync(db: Session) -> dict:
    """Frozen contract (implemented by the sync agent):

    - build client from stored cookies (skip cleanly with {"skipped": "not_logged_in"}
      when no cookies)
    - fetch all followings; upsert up_users (new rows: followed_at=now, ai_status='none');
      update uname/sign/face/special; set last_seen_at=now, missing=0 for present,
      missing=1 for previously-seen-but-absent users
    - for new users, optionally fetch latest archive (bounded by rate limits)
    - return {"total": int, "new": int, "updated": int, "missing": int}
    """
    # Imported inside the function so tests can monkeypatch the fetchers.
    from app.services.bilibili.cookies import load_cookies
    from app.services.bilibili.followings import fetch_followings

    if not load_cookies(db):
        return {"skipped": "not_logged_in"}

    rows = _fetch_guarded(db, fetch_followings, db)
    now = utcnow()

    ups_by_mid: dict[int, UpUser] = {up.mid: up for up in db.query(UpUser).all()}
    seen_mids: set[int] = set()
    new = updated = 0
    for row in rows:
        mid = _int_or(row.get("mid"), None)
        if mid is None or mid in seen_mids:
            continue
        seen_mids.add(mid)
        up = ups_by_mid.get(mid)
        remote_followed_at = str(row.get("followed_at") or "").strip() or None
        if up is None:
            db.add(
                UpUser(
                    mid=mid,
                    uname=str(row.get("uname") or f"UP {mid}"),
                    sign=str(row.get("sign") or ""),
                    face=str(row.get("face") or ""),
                    official_type=_int_or(row.get("official_type"), -1),
                    special=bool(row.get("special") or False),
                    followed_at=remote_followed_at or now,
                    ai_status="none",
                    last_seen_at=now,
                    missing=False,
                )
            )
            new += 1
        else:
            if row.get("uname"):
                up.uname = str(row["uname"])
            if row.get("sign") is not None:
                up.sign = str(row["sign"])
            if row.get("face"):
                up.face = str(row["face"])
            official_type = row.get("official_type")
            if official_type is not None:
                up.official_type = _int_or(official_type, up.official_type)
            if remote_followed_at and (
                not up.followed_at or up.followed_at == up.created_at or remote_followed_at < up.followed_at
            ):
                up.followed_at = remote_followed_at
            up.special = bool(row.get("special", up.special))
            up.last_seen_at = now
            up.missing = False
            updated += 1

    missing = 0
    for mid, up in ups_by_mid.items():
        if mid not in seen_mids:
            up.missing = True
            missing += 1

    db.commit()
    return {"total": len(rows), "new": new, "updated": updated, "missing": missing}


def run_watch_history_sync(db: Session) -> dict:
    """Frozen contract (implemented by the sync agent):

    - fetch recent history covering the configured window (default 14 days,
      capped by max pages from sync settings)
    - upsert watch_history rows (unique bvid+view_at), storing video duration
      AND the author name/face snapshot + profile cache entry
    - per up: last_watched_at = latest view_at, watched_count = distinct bvid count
      for followed mids only
    - bounded nickname backfill for top watched UPs still missing names
    - return {"fetched": int, "new": int, "ups_touched": int,
      "history_truncated": bool} — truncated=True means the page cap stopped
      the fetch with more upstream data; stats surfaces it as partial coverage
    """
    from app.services.bilibili.cookies import load_cookies
    from app.services.bilibili.followings import fetch_history
    from app.services.settings_store import get_section_raw
    from app.services.up_profiles import backfill_missing_profiles, snapshot_authors

    if not load_cookies(db):
        return {"skipped": "not_logged_in"}

    sync_cfg = get_section_raw(db, "sync")
    if sync_cfg.get("history_enabled", True) is False:
        return {"skipped": "history_disabled", "fetched": 0, "new": 0, "ups_touched": 0}
    max_pages = _int_or(sync_cfg.get("history_max_pages"), _DEFAULT_HISTORY_PAGES) or _DEFAULT_HISTORY_PAGES
    window_days = (
        _int_or(sync_cfg.get("history_window_days"), _DEFAULT_HISTORY_WINDOW) or _DEFAULT_HISTORY_WINDOW
    )

    fetch = _fetch_guarded(db, fetch_history, db, max_pages=max_pages, window_days=window_days)
    entries = fetch["entries"]
    truncated = bool(fetch.get("truncated"))

    ups_by_mid: dict[int, UpUser] = {up.mid: up for up in db.query(UpUser).all()}

    pairs: list[tuple[str, str, dict]] = []
    seen: set[tuple[str, str]] = set()
    for entry in entries:
        bvid = str(entry.get("bvid") or "").strip()
        view_at = _norm_timestamp(entry.get("view_at"))
        if not bvid or not view_at:
            continue
        key = (bvid, view_at)
        if key in seen:
            continue
        seen.add(key)
        pairs.append((bvid, view_at, entry))

    existing: dict[tuple[str, str], WatchHistory] = {}
    if pairs:
        bvid_list = list(dict.fromkeys(p[0] for p in pairs))
        for start in range(0, len(bvid_list), 500):
            chunk = bvid_list[start : start + 500]
            rows = db.query(WatchHistory).filter(WatchHistory.bvid.in_(chunk)).all()
            for row in rows:
                existing.setdefault((row.bvid, row.view_at), row)

    new = 0
    touched: set[int] = set()
    for bvid, view_at, entry in pairs:
        up_mid = _int_or(entry.get("author_mid"), None)
        row = existing.get((bvid, view_at))
        if row is None:
            row = WatchHistory(
                bvid=bvid,
                up_mid=up_mid,
                title=str(entry.get("title") or ""),
                view_at=view_at,
                progress=_int_or(entry.get("progress"), 0),
                duration_seconds=_int_or(entry.get("duration"), None),
            )
            db.add(row)
            db.flush()  # row.id is needed for the author snapshot
            new += 1
        else:
            if entry.get("title"):
                row.title = str(entry["title"])
            progress = _int_or(entry.get("progress"), None)
            if progress is not None:
                row.progress = progress
            duration = _int_or(entry.get("duration"), None)
            if duration:
                row.duration_seconds = duration
        snapshot_authors(
            db,
            row.id,
            up_mid,
            entry.get("author_name"),
            entry.get("author_face"),
        )
        if up_mid is not None and up_mid in ups_by_mid:
            touched.add(up_mid)

    db.flush()
    if touched:
        touched_list = sorted(touched)
        for start in range(0, len(touched_list), 500):
            chunk = touched_list[start : start + 500]
            agg_rows = (
                db.query(
                    WatchHistory.up_mid,
                    func.max(WatchHistory.view_at),
                    func.count(func.distinct(WatchHistory.bvid)),
                )
                .filter(WatchHistory.up_mid.in_(chunk))
                .group_by(WatchHistory.up_mid)
                .all()
            )
            for mid, max_view_at, distinct_bvids in agg_rows:
                if mid in ups_by_mid:
                    ups_by_mid[mid].last_watched_at = max_view_at
                    ups_by_mid[mid].watched_count = int(distinct_bvids or 0)

    db.commit()

    backfill = _backfill_guarded(db, backfill_missing_profiles)

    # watched-video metadata backfill: the 内容分区 chart and AI classifier read
    # videos.tname, but the archive scan alone misses most watched videos
    from app.services.bilibili.followings import backfill_watched_video_details

    video_backfill = _backfill_guarded(db, backfill_watched_video_details, window_days=window_days)

    return {
        "fetched": len(entries),
        "new": new,
        "ups_touched": len(touched),
        "history_truncated": truncated,
        "profiles_backfilled": backfill.get("looked_up", 0) if isinstance(backfill, dict) else 0,
        "videos_backfilled": video_backfill.get("filled", 0) if isinstance(video_backfill, dict) else 0,
    }


def _backfill_guarded(db: Session, backfill, **kwargs) -> dict:  # noqa: ANN001
    """Bounded nickname/video backfill; auth/risk errors flag the account like
    any other upstream call but never fail the history sync itself. Disabled
    in the test environment so the suite never touches the network."""
    from app.config import get_settings
    from app.services.bilibili.errors import AuthExpiredError, RiskControlError

    if get_settings().app_env == "test":
        return {"skipped": "test_env"}
    try:
        result = backfill(db, **kwargs)
        db.commit()
        return result if isinstance(result, dict) else {}
    except (AuthExpiredError, RiskControlError):
        db.rollback()
        return {"backfill_error": "upstream_unavailable"}
    except Exception as exc:  # noqa: BLE001 — backfill is best-effort
        db.rollback()
        return {"backfill_error": str(exc)[:200]}


def run_native_groups_sync(db: Session) -> dict:
    """Refresh the native tag list via bilibili.native_groups.list_tags.

    Returns {"tags": int}. Updates native_group_map.synced_at."""
    from app.services.bilibili.native_groups import list_tags

    tags = list_tags(db)
    return {"tags": len(tags)}


def latest_run(db: Session, kind: str | None = None) -> SyncRun | None:
    query = db.query(SyncRun)
    if kind:
        query = query.filter(SyncRun.kind == kind)
    return query.order_by(SyncRun.id.desc()).first()


def record_run(db: Session, kind: str, fn) -> SyncRun:  # noqa: ANN001
    """Run fn(db) inside a tracked SyncRun row; skips cleanly if another sync holds the lock."""
    if not try_acquire_sync_lock():
        run = SyncRun(
            kind=kind,
            status="success",
            stats_json=json.dumps({"skipped": "already_running"}, ensure_ascii=False),
            finished_at=utcnow(),
        )
        db.add(run)
        db.commit()
        return run
    run = SyncRun(kind=kind, status="running")
    db.add(run)
    db.commit()
    try:
        stats = fn(db)
        run.status = "success"
        run.stats_json = json.dumps(stats, ensure_ascii=False)
    except Exception as exc:
        db.rollback()
        run.status = "failed"
        run.error = str(exc)[:2000]
        raise
    finally:
        run.finished_at = utcnow()
        db.commit()
        release_sync_lock()
    return run


def _fetch_guarded(db: Session, fetch, /, *args, **kwargs):
    """Invoke a bilibili fetcher, persisting account flags on auth/risk errors.

    The flag change is committed before re-raising: the route/scheduler callers
    roll the session back when they record the failed SyncRun, which would
    otherwise discard the flag.
    """
    try:
        return fetch(*args, **kwargs)
    except AuthExpiredError:
        _flag_account(db, login_status="expired")
        raise
    except RiskControlError:
        _flag_account(db, risk_flag=True)
        raise


def _flag_account(db: Session, **fields) -> None:
    account = db.get(BilibiliAccount, 1)
    if account is None:
        return
    for name, value in fields.items():
        setattr(account, name, value)
    db.commit()


def _int_or(value, default: int | None) -> int | None:
    """Coerce to int; None/garbage falls back to default."""
    if value is None:
        return default
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _norm_timestamp(value) -> str | None:
    """Normalize an upstream view_at (epoch seconds or ISO 8601) to the canonical
    UTC 'YYYY-MM-DD HH:MM:SS' string used across the app, so lexicographic MAX()
    over view_at stays correct. Unparseable values are passed through unchanged
    (still deterministic, so upsert idempotency holds)."""
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return _epoch_to_ts(value)
    text = str(value).strip()
    if not text:
        return None
    if text.isdigit():
        return _epoch_to_ts(int(text))
    candidate = text.replace("T", " ")
    for suffix in ("Z", "+00:00"):
        if candidate.endswith(suffix):
            candidate = candidate[: -len(suffix)]
    try:
        return datetime.strptime(candidate[:19], _TS_FORMAT).strftime(_TS_FORMAT)
    except ValueError:
        return text


def _epoch_to_ts(epoch: float) -> str | None:
    try:
        return datetime.fromtimestamp(epoch, tz=UTC).strftime(_TS_FORMAT)
    except (OverflowError, OSError, ValueError):
        return None
