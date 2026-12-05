"""Watch-history API: filters, name resolution and coverage metadata.

All timestamps leaving this router are ISO 8601 with an explicit +08:00
offset (Asia/Shanghai wall clock) — the client never guesses an offset.
Leaderboard names resolve through the shared profile pipeline
(up_profiles cache -> up_users -> history author snapshot); unresolvable UPs
render as "昵称暂不可用" with their UID kept in secondary info.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Query
from sqlalchemy import and_, func, or_

from app.api.deps import CurrentAdmin, DbSession
from app.errors import bad_request
from app.models import GroupLocal, GroupMember, UpUser, Video, WatchHistory
from app.services.settings_store import get_section_raw
from app.services.up_profiles import resolve_names
from app.timeutil import SHANGHAI, shanghai_iso, utcnow_naive

router = APIRouter(prefix="/history", tags=["history"])


@router.get("/summary")
def history_summary(
    admin: CurrentAdmin,
    db: DbSession,
    start: str | None = Query(default=None),
    end: str | None = Query(default=None),
    days: int | None = Query(default=None, ge=1, le=3650),
    group_id: int | None = Query(default=None),
    up_mid: int | None = Query(default=None),
    limit: int = Query(default=20, le=50),
) -> dict:
    """Totals + rich behavioral analytics for a Shanghai range (default: last
    30 days including today). Counts are saved-record counts within synced
    coverage; optional ``group_id`` / ``up_mid`` filter every chart & metric."""
    from app.services.stats import range_stats
    from app.timeutil import parse_date

    today = datetime.now(UTC).astimezone(SHANGHAI).date()
    if start and end:
        start_day, end_day = parse_date(start), parse_date(end)
        if start_day is None or end_day is None or end_day <= start_day:
            raise bad_request("invalid range")
    elif start:
        start_day = parse_date(start)
        end_day = today + timedelta(days=1)
        if start_day is None or end_day <= start_day:
            raise bad_request("invalid range")
    else:
        span = days or 30
        end_day = today + timedelta(days=1)
        start_day = end_day - timedelta(days=span)

    stats = range_stats(
        db,
        start_day,
        end_day,
        include_prev=True,
        extras=True,
        top_ups_limit=limit,
        group_id=group_id,
        up_mid=up_mid,
    )

    backlog = db.query(UpUser).filter(UpUser.watched_count == 0, UpUser.missing.is_(False)).count()
    sync_cfg = get_section_raw(db, "sync")
    return {
        "total_entries": db.query(func.count()).select_from(WatchHistory).scalar() or 0,
        "entries_30d": stats["views"],
        "distinct_ups_watched": stats["distinct_ups"],
        "distinct_videos": stats["distinct_videos"],
        "watch_seconds_est": stats["watch_seconds_est"],
        "avg_watch_seconds": stats["avg_watch_seconds"],
        "avg_completion_pct": stats["avg_completion_pct"],
        "finished_count": stats["finished_count"],
        "samples": stats["samples"],
        "top_watched": stats.get("top_ups", []),
        "top5_share": stats.get("top5_share", 0.0),
        "daily_counts": [
            {
                "day": d["date"],
                "views": d["views"],
                "seconds": d["seconds"],
                "covered": d["covered"],
            }
            for d in stats["daily"]
        ],
        "hourly": stats["hourly"],
        "hourly_seconds": stats["hourly_seconds"],
        "weekday": stats["weekday"],
        "dayparts": stats["dayparts"],
        "heatmap": stats.get("heatmap"),
        "by_group": stats.get("by_group", []),
        "by_group_primary": stats.get("by_group_primary", []),
        "duration_buckets": stats.get("duration_buckets"),
        "completion_buckets": stats.get("completion_buckets"),
        "duration_completion": stats.get("duration_completion", []),
        "video_age_buckets": stats.get("video_age_buckets"),
        "tname_top": stats.get("tname_top", []),
        "tname_coverage": stats.get("tname_coverage"),
        "followed_split": stats.get("followed_split"),
        "unfollowed_top_ups": stats.get("unfollowed_top_ups", []),
        "top_tags": stats.get("top_tags", []),
        "up_scatter": stats.get("up_scatter", []),
        "rewatched_videos": stats.get("rewatched_videos", []),
        "insights": stats.get("insights"),
        "previous": stats.get("previous"),
        "never_watched_count": backlog,
        "coverage": stats["coverage"],
        "history_max_pages": sync_cfg.get("history_max_pages"),
        "period": stats["period"],
    }


@router.get("")
def list_history(
    admin: CurrentAdmin,
    db: DbSession,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, le=200),
    q: str | None = Query(default=None),
    up_mid: int | None = Query(default=None),
    group_id: int | None = Query(default=None),
    start: str | None = Query(default=None),
    end: str | None = Query(default=None),
    hour: int | None = Query(default=None, ge=0, le=23),
    completion: str | None = Query(default=None),
    followed: str | None = Query(default=None),
) -> dict:
    """Filtered history list (server-side pagination). All filters are real
    SQL predicates — the frontend buttons map to actual query conditions."""
    from app.timeutil import date_range_utc, parse_date

    query = db.query(WatchHistory)
    today = datetime.now(UTC).astimezone(SHANGHAI).date()

    if start or end:
        start_day = parse_date(start) or (today - timedelta(days=30))
        end_day = parse_date(end) or (today + timedelta(days=1))
        if end_day <= start_day:
            raise bad_request("end must be after start")
        start_utc, end_utc = date_range_utc(start_day, end_day)
        query = query.filter(WatchHistory.view_at >= start_utc, WatchHistory.view_at < end_utc)
    if hour is not None:
        # Shanghai wall-clock hour bucket (same bucketing as stats charts)
        sh_hour = func.substr(func.datetime(WatchHistory.view_at, "+8 hours"), 12, 2)
        query = query.filter(sh_hour == f"{hour:02d}")
    if up_mid is not None:
        query = query.filter(WatchHistory.up_mid == up_mid)
    if group_id is not None:
        query = query.join(GroupMember, GroupMember.up_mid == WatchHistory.up_mid).filter(
            GroupMember.group_id == group_id
        )
    if completion == "finished":
        query = query.filter(
            or_(
                WatchHistory.progress == -1,
                and_(
                    WatchHistory.duration_seconds > 0,
                    WatchHistory.progress >= WatchHistory.duration_seconds * 0.95,
                ),
            )
        )
    elif completion == "partial":
        query = query.filter(
            WatchHistory.progress >= 0,
            or_(
                WatchHistory.duration_seconds.is_(None),
                WatchHistory.duration_seconds <= 0,
                WatchHistory.progress < WatchHistory.duration_seconds * 0.95,
            ),
        )
    if followed in ("yes", "no"):
        active_sub = db.query(UpUser.mid).filter(UpUser.missing.is_(False))
        if followed == "yes":
            query = query.filter(WatchHistory.up_mid.in_(active_sub))
        else:
            query = query.filter(or_(WatchHistory.up_mid.is_(None), ~WatchHistory.up_mid.in_(active_sub)))
    if q:
        like = f"%{q.strip()}%"
        name_match = or_(UpUser.uname.like(like), UpUser.sign.like(like))
        mids = [int(mid) for (mid,) in db.query(UpUser.mid).filter(name_match).all()]
        conditions = [WatchHistory.title.like(like), WatchHistory.bvid.like(like)]
        if mids:
            conditions.append(WatchHistory.up_mid.in_(mids))

        query = query.filter(or_(*conditions))

    total = query.count()
    rows = query.order_by(WatchHistory.view_at.desc()).offset((page - 1) * page_size).limit(page_size).all()

    mids_set = {int(r.up_mid) for r in rows if r.up_mid is not None}
    bvids_set = {str(r.bvid) for r in rows if r.bvid}
    names = resolve_names(db, list(mids_set)) if mids_set else {}
    up_meta: dict[int, tuple[bool, str | None, str | None]] = {}
    if mids_set:
        for u, g_name, g_color in (
            db.query(UpUser, GroupLocal.name, GroupLocal.color)
            .join(GroupLocal, GroupLocal.id == UpUser.group_id, isouter=True)
            .filter(UpUser.mid.in_(mids_set))
            .all()
        ):
            up_meta[int(u.mid)] = (not u.missing, g_name, g_color)
    tname_map: dict[str, str] = {}
    if bvids_set:
        for bvid, tname in db.query(Video.bvid, Video.tname).filter(Video.bvid.in_(bvids_set)).all():
            if tname and tname != "失效稿件":
                tname_map[str(bvid)] = str(tname)

    return {
        "items": [
            {
                "bvid": r.bvid,
                "up_mid": r.up_mid,
                "up_uname": names.get(r.up_mid).name if (r.up_mid and names.get(r.up_mid)) else None,
                "is_followed": up_meta.get(int(r.up_mid), (False, None, None))[0] if r.up_mid else False,
                "group_name": up_meta.get(int(r.up_mid), (False, None, None))[1] if r.up_mid else None,
                "group_color": up_meta.get(int(r.up_mid), (False, None, None))[2] if r.up_mid else None,
                "tname": tname_map.get(str(r.bvid)),
                "title": r.title,
                "view_at": r.view_at,
                "view_at_shanghai": shanghai_iso(r.view_at),
                "progress": r.progress,
                "duration_seconds": r.duration_seconds,
            }
            for r in rows
        ],
        "total": total,
        "page": page,
        "page_size": page_size,
        "now": utcnow_naive(),
    }
