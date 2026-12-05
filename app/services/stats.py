"""Shared watch-statistics service — the single source of statistical truth.

Every surface (history page, weekly page, archive snapshots, exports, AI
digests) renders from ``range_stats``; nothing re-implements date handling or
group attribution.

Metric definitions (metrics_version is embedded in every payload and frozen
into weekly report archives):

- 观看记录数 (views): saved, deduplicated watch records in range — NOT exact
  play counts (rewatches in one record, seeks and speeds are unknowable).
- 去重视频数 / 去重 UP 数: distinct bvid / distinct up_mid in range.
- 观看时长 (watch_seconds_est): estimated from the record's progress, never
  the full video length. Categories:
    * point sample  — progress >= 0 and duration > 0: min(progress, duration)
    * finished      — progress == -1 and duration > 0: duration
    * bound sample  — progress > 0 and no usable duration: progress (lower
      bound; counted in the estimate, excluded from averages)
    * unknown       — everything else (incl. duration-only rows): contributes
      nothing and is reported separately. Never faked as 0 / finished / mean.
- Averages divide by valid samples only.
- "该范围内未发现观看记录" is scoped to synced coverage; it is never a claim
  about the user's lifetime watching.
- Day/hour/weekday buckets use the Asia/Shanghai wall clock via SQL
  datetime(view_at, '+8 hours'); ranges are half-open [start 00:00, end 00:00)
  in Shanghai, converted to naive-UTC bounds for querying.
"""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta

from sqlalchemy import and_, case, func, not_, or_
from sqlalchemy.orm import Session

from app.models import GroupLocal, GroupMember, Tag, UpTag, UpUser, Video, WatchHistory
from app.services.up_profiles import resolve_names
from app.timeutil import (
    METRICS_VERSION,
    TZ_NAME,
    date_range_utc,
    format_date,
    parse_utc,
    shanghai_date,
    utcnow_naive,
)
from app.timeutil import (
    SHANGHAI as _SHANGHAI_TZ,
)

# --- estimation SQL ---------------------------------------------------------

_DURATION_OK = WatchHistory.duration_seconds > 0
# NULL-safe "no usable duration": SQL `NOT (NULL > 0)` is NULL (three-valued
# logic), so the negation must test the column directly instead.
_NO_DURATION = or_(WatchHistory.duration_seconds.is_(None), not_(_DURATION_OK))
_PROGRESS = WatchHistory.progress

# min(progress, duration) as a SQL scalar expression (SQLite scalar min with
# two args); NULL-safe because the branch conditions already guarantee values.
_WATCH_SECONDS = case(
    (and_(_PROGRESS == -1, _DURATION_OK), WatchHistory.duration_seconds),
    (and_(_PROGRESS >= 0, _DURATION_OK), func.min(_PROGRESS, WatchHistory.duration_seconds)),
    (and_(_PROGRESS > 0, _NO_DURATION), _PROGRESS),
    else_=None,
)

# completion ratio: 0..1 bounded; NULL when unknowable
_CLIPPED_PROGRESS = func.min(_PROGRESS, WatchHistory.duration_seconds)
_COMPLETION_RATIO = case(
    (and_(_PROGRESS == -1, _DURATION_OK), 1.0),
    (
        and_(_PROGRESS >= 0, _DURATION_OK),
        _CLIPPED_PROGRESS * 1.0 / WatchHistory.duration_seconds,
    ),
    else_=None,
)

_DURATION_BUCKET = case(
    (WatchHistory.duration_seconds <= 300, "≤5分钟"),
    (WatchHistory.duration_seconds <= 900, "5-15分钟"),
    (WatchHistory.duration_seconds <= 1800, "15-30分钟"),
    (WatchHistory.duration_seconds <= 3600, "30-60分钟"),
    else_="60分钟以上",
)

_COMPLETION_BUCKET = case(
    (_COMPLETION_RATIO < 0.25, "0-25%"),
    (_COMPLETION_RATIO < 0.5, "25-50%"),
    (_COMPLETION_RATIO < 0.75, "50-75%"),
    (_COMPLETION_RATIO < 1.0, "75-99%"),
    else_="看完",
)

# Shanghai wall-clock buckets inside SQL (view_at is naive UTC)
_SH_DT = func.datetime(WatchHistory.view_at, "+8 hours")
_SH_DAY = func.substr(_SH_DT, 1, 10)
_SH_HOUR = func.substr(_SH_DT, 12, 2)
_SH_WEEKDAY = func.strftime("%w", _SH_DT)  # 0=Sunday..6=Saturday

_WEEKDAY_LABELS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]
_WEEKDAY_SQL_ORDER = ["1", "2", "3", "4", "5", "6", "0"]  # Monday..Sunday

_DAYPART_SPECS: list[tuple[str, str, tuple[int, ...]]] = [
    ("dawn", "清晨 06-09", (6, 7, 8)),
    ("morning", "上午 09-12", (9, 10, 11)),
    ("noon", "午间 12-14", (12, 13)),
    ("afternoon", "下午 14-18", (14, 15, 16, 17)),
    ("evening", "晚间 18-23", (18, 19, 20, 21, 22)),
    ("latenight", "深夜 23-06", (23, 0, 1, 2, 3, 4, 5)),
]


def _scope_filter(
    query,  # noqa: ANN001
    start_utc: str,
    end_utc: str,
    group_id: int | None = None,
    up_mid: int | None = None,
):
    query = query.filter(WatchHistory.view_at >= start_utc, WatchHistory.view_at < end_utc)
    if up_mid is not None:
        query = query.filter(WatchHistory.up_mid == up_mid)
    if group_id is not None:
        query = query.join(
            GroupMember,
            and_(GroupMember.up_mid == WatchHistory.up_mid, GroupMember.group_id == group_id),
        )
    return query


def range_stats(
    db: Session,
    start: date,
    end: date,
    *,
    include_prev: bool = False,
    extras: bool = True,
    top_ups_limit: int = 12,
    group_id: int | None = None,
    up_mid: int | None = None,
    now: datetime | None = None,
) -> dict:
    """Aggregate all watch statistics for the Shanghai half-open range
    [start 00:00, end 00:00). ``extras=False`` keeps only the core numbers
    for light surfaces. ``include_prev`` adds the previous equal-length period
    for comparison charts (C2/C4). Optional ``group_id`` / ``up_mid`` scope all
    series consistently."""
    now = now or datetime.now(UTC)
    start_utc, end_utc = date_range_utc(start, end)
    scoped = _scope_filter(db.query(WatchHistory), start_utc, end_utc, group_id, up_mid)

    views = scoped.count()
    watch_seconds_est = int(scoped.with_entities(func.coalesce(func.sum(_WATCH_SECONDS), 0)).scalar() or 0)
    distinct_videos = scoped.with_entities(func.count(func.distinct(WatchHistory.bvid))).scalar() or 0
    distinct_ups = scoped.with_entities(func.count(func.distinct(WatchHistory.up_mid))).scalar() or 0

    valid_filter = or_(and_(_PROGRESS >= 0, _DURATION_OK), and_(_PROGRESS == -1, _DURATION_OK))
    valid_samples = scoped.filter(valid_filter).count()
    bound_samples = scoped.filter(and_(_PROGRESS > 0, _NO_DURATION)).count()
    unknown_samples = max(views - valid_samples - bound_samples, 0)

    avg_comp_raw = scoped.filter(valid_filter).with_entities(func.avg(_COMPLETION_RATIO)).scalar()
    avg_completion_pct = round(float(avg_comp_raw) * 100.0, 1) if avg_comp_raw is not None else None
    finished_count = scoped.filter(
        or_(
            and_(_PROGRESS == -1, _DURATION_OK), and_(_PROGRESS >= 0, _DURATION_OK, _COMPLETION_RATIO >= 0.95)
        )
    ).count()

    daily = _daily_series(db, start, end, now, start_utc, end_utc, group_id, up_mid)
    hourly, hourly_seconds = _hourly_with_seconds(db, start_utc, end_utc, group_id, up_mid)
    weekday = _weekday(db, start_utc, end_utc, group_id, up_mid)
    dayparts = _dayparts(hourly, hourly_seconds)

    payload: dict = {
        "metrics_version": METRICS_VERSION,
        "timezone": TZ_NAME,
        "period": {
            "start": format_date(start),
            "end_exclusive": format_date(end),
            "is_complete": end <= now.astimezone(_SHANGHAI_TZ).date(),
            "generated_at": utcnow_naive(),
        },
        "views": views,
        "watch_seconds_est": watch_seconds_est,
        "avg_watch_seconds": int(watch_seconds_est / valid_samples) if valid_samples else None,
        "avg_completion_pct": avg_completion_pct,
        "finished_count": finished_count,
        "samples": {
            "valid": valid_samples,
            "bound": bound_samples,
            "unknown": unknown_samples,
        },
        "distinct_videos": distinct_videos,
        "distinct_ups": distinct_ups,
        "daily": daily,
        "hourly": hourly,
        "hourly_seconds": hourly_seconds,
        "weekday": weekday,
        "dayparts": dayparts,
    }

    if extras:
        payload["duration_buckets"] = _duration_buckets(db, start_utc, end_utc, group_id, up_mid)
        payload["completion_buckets"] = _completion_buckets(db, start_utc, end_utc, group_id, up_mid)
        payload["duration_completion"] = _duration_completion(db, start_utc, end_utc, group_id, up_mid)
        payload["video_age_buckets"] = _video_age_buckets(db, start_utc, end_utc, group_id, up_mid)
        payload["tname_top"], payload["tname_coverage"] = _tname_top(
            db, start_utc, end_utc, group_id=group_id, up_mid=up_mid
        )
        payload["by_group"], payload["by_group_primary"] = _by_group(
            db, start_utc, end_utc, group_id=group_id, up_mid=up_mid
        )
        top_ups, top5_share = _top_ups(db, start_utc, end_utc, top_ups_limit, group_id, up_mid)
        payload["top_ups"] = top_ups
        payload["top5_share"] = top5_share
        payload["new_videos"] = (
            db.query(Video)
            .filter(Video.pubdate.isnot(None), Video.pubdate >= start_utc, Video.pubdate < end_utc)
            .count()
        )
        payload["heatmap"] = _heatmap(db, start, end, start_utc, end_utc, now, group_id, up_mid)
        payload["group_coverage"] = _group_coverage(db, start_utc, end_utc)
        payload["video_coverage"] = _video_coverage(db, start_utc, end_utc)
        payload["explore_return"] = _explore_return(db, start, end, start_utc, end_utc, now, group_id, up_mid)
        followed_split, unfollowed_top = _followed_analysis(
            db, start, end, start_utc, end_utc, now, group_id, up_mid
        )
        payload["followed_split"] = followed_split
        payload["unfollowed_top_ups"] = unfollowed_top
        payload["top_tags"] = _top_tags(db, start_utc, end_utc, group_id, up_mid)
        payload["up_scatter"] = _up_scatter(db, start_utc, end_utc, group_id, up_mid)
        payload["rewatched_videos"] = _rewatched_videos(db, start_utc, end_utc, group_id, up_mid)
        payload["insights"] = _build_insights(
            db, daily, hourly, weekday, followed_split, start_utc, end_utc, group_id, up_mid
        )

    if include_prev:
        span = end - start
        prev_start, prev_end = start - span, start
        prev_utc_start, prev_utc_end = date_range_utc(prev_start, prev_end)
        prev_scoped = _scope_filter(db.query(WatchHistory), prev_utc_start, prev_utc_end, group_id, up_mid)
        prev_comp_raw = prev_scoped.filter(valid_filter).with_entities(func.avg(_COMPLETION_RATIO)).scalar()
        prev_hourly, prev_hourly_sec = _hourly_with_seconds(
            db, prev_utc_start, prev_utc_end, group_id, up_mid
        )
        prev = {
            "period": {
                "start": format_date(prev_start),
                "end_exclusive": format_date(prev_end),
            },
            "views": prev_scoped.count(),
            "watch_seconds_est": int(
                prev_scoped.with_entities(func.coalesce(func.sum(_WATCH_SECONDS), 0)).scalar() or 0
            ),
            "avg_completion_pct": round(float(prev_comp_raw) * 100.0, 1)
            if prev_comp_raw is not None
            else None,
            "distinct_videos": prev_scoped.with_entities(
                func.count(func.distinct(WatchHistory.bvid))
            ).scalar()
            or 0,
            "distinct_ups": prev_scoped.with_entities(func.count(func.distinct(WatchHistory.up_mid))).scalar()
            or 0,
            "daily": _daily_series(
                db, prev_start, prev_end, now, prev_utc_start, prev_utc_end, group_id, up_mid
            ),
            "dayparts": _dayparts(prev_hourly, prev_hourly_sec),
        }
        payload["previous"] = prev
        if extras:
            payload["up_delta"] = _up_delta(
                db, start_utc, end_utc, prev_utc_start, prev_utc_end, group_id=group_id, up_mid=up_mid
            )

    payload["coverage"] = _coverage(db, now)
    return payload


def _sh_tz_now(now: datetime) -> date:
    return now.astimezone(_SHANGHAI_TZ).date()


def _daily_series(
    db: Session,
    start: date,
    end: date,
    now: datetime,
    start_utc: str,
    end_utc: str,
    group_id: int | None = None,
    up_mid: int | None = None,
) -> list[dict]:
    """One entry per Shanghai calendar day in [start, end), Monday-first for
    weeks. Days that have fully passed are zero-filled (confirmed no records
    within synced coverage); days not yet over (or beyond the observation
    cutoff) report ``views: None`` — never a fake zero."""
    q = _scope_filter(db.query(WatchHistory), start_utc, end_utc, group_id, up_mid)
    rows = (
        q.with_entities(
            _SH_DAY.label("day"),
            func.count().label("views"),
            func.coalesce(func.sum(_WATCH_SECONDS), 0).label("seconds"),
        )
        .group_by("day")
        .all()
    )
    by_day = {str(day): (int(views), int(seconds)) for day, views, seconds in rows}
    today = _sh_tz_now(now)
    series = []
    day = start
    while day < end:
        day_str = format_date(day)
        if day <= today:
            views, seconds = by_day.get(day_str, (0, 0))
            series.append({"date": day_str, "views": views, "seconds": seconds, "covered": True})
        else:
            series.append({"date": day_str, "views": None, "seconds": None, "covered": False})
        day += timedelta(days=1)
    return series


def _hourly_with_seconds(
    db: Session,
    start_utc: str,
    end_utc: str,
    group_id: int | None = None,
    up_mid: int | None = None,
) -> tuple[list[int], list[int]]:
    hourly = [0] * 24
    hourly_sec = [0] * 24
    q = _scope_filter(db.query(WatchHistory), start_utc, end_utc, group_id, up_mid)
    for hour, count, sec in (
        q.with_entities(_SH_HOUR, func.count(), func.coalesce(func.sum(_WATCH_SECONDS), 0))
        .group_by(_SH_HOUR)
        .all()
    ):
        if hour is not None and str(hour).isdigit():
            idx = int(hour)
            hourly[idx] = int(count)
            hourly_sec[idx] = int(sec)
    return hourly, hourly_sec


def _dayparts(hourly: list[int], hourly_sec: list[int]) -> list[dict]:
    total = sum(hourly)
    out = []
    for key, label, hours in _DAYPART_SPECS:
        v = sum(hourly[h] for h in hours)
        s = sum(hourly_sec[h] for h in hours)
        out.append(
            {
                "key": key,
                "label": label,
                "views": v,
                "seconds": s,
                "share": round(v / total, 4) if total else 0.0,
            }
        )
    return out


def _weekday(
    db: Session,
    start_utc: str,
    end_utc: str,
    group_id: int | None = None,
    up_mid: int | None = None,
) -> list[dict]:
    q = _scope_filter(db.query(WatchHistory), start_utc, end_utc, group_id, up_mid)
    rows = dict(q.with_entities(_SH_WEEKDAY, func.count()).group_by(_SH_WEEKDAY).all())
    return [
        {"label": _WEEKDAY_LABELS[i], "value": int(rows.get(sql_idx, 0))}
        for i, sql_idx in enumerate(_WEEKDAY_SQL_ORDER)
    ]


def _heatmap(
    db: Session,
    start: date,
    end: date,
    start_utc: str,
    end_utc: str,
    now: datetime,
    group_id: int | None = None,
    up_mid: int | None = None,
) -> dict:
    """C1: per-date (with weekday) x hour (00..23 cols) grid, Shanghai wall
    clock, record counts + estimated seconds per cell."""
    q = _scope_filter(db.query(WatchHistory), start_utc, end_utc, group_id, up_mid)
    rows = (
        q.with_entities(
            _SH_DAY.label("day"),
            _SH_HOUR.label("hour"),
            func.count().label("views"),
            func.coalesce(func.sum(_WATCH_SECONDS), 0).label("seconds"),
        )
        .group_by("day", "hour")
        .all()
    )
    counts = {
        (str(d), int(hour)): (int(v), int(s))
        for d, hour, v, s in rows
        if d is not None and str(hour).isdigit()
    }
    today = _sh_tz_now(now)
    days = []
    day = start
    while day < end:
        day_str = format_date(day)
        past = day <= today
        hours = []
        for hour in range(24):
            views, seconds = counts.get((day_str, hour), (0, 0))
            hours.append({"views": views if past else None, "seconds": seconds if past else None})
        days.append(
            {
                "date": day_str,
                "weekday": day.weekday(),
                "hours": hours,
            }
        )
        day += timedelta(days=1)
    return {"hours": 24, "days": days}


def _duration_buckets(
    db: Session,
    start_utc: str,
    end_utc: str,
    group_id: int | None = None,
    up_mid: int | None = None,
) -> dict:
    labels = ["≤5分钟", "5-15分钟", "15-30分钟", "30-60分钟", "60分钟以上"]
    q = _scope_filter(db.query(WatchHistory), start_utc, end_utc, group_id, up_mid)
    rows = dict(
        q.filter(WatchHistory.duration_seconds > 0)
        .with_entities(_DURATION_BUCKET, func.count())
        .group_by(_DURATION_BUCKET)
        .all()
    )
    matched = sum(int(rows.get(label, 0)) for label in labels)
    total = q.with_entities(func.count()).scalar() or 0
    return {
        "buckets": [{"label": label, "value": int(rows.get(label, 0))} for label in labels],
        "unknown": max(int(total) - matched, 0),
    }


def _completion_buckets(
    db: Session,
    start_utc: str,
    end_utc: str,
    group_id: int | None = None,
    up_mid: int | None = None,
) -> dict:
    labels = ["0-25%", "25-50%", "50-75%", "75-99%", "看完"]
    q = _scope_filter(db.query(WatchHistory), start_utc, end_utc, group_id, up_mid)
    rows = dict(
        q.filter(or_(and_(_PROGRESS == -1, _DURATION_OK), and_(_PROGRESS >= 0, _DURATION_OK)))
        .with_entities(_COMPLETION_BUCKET, func.count())
        .group_by(_COMPLETION_BUCKET)
        .all()
    )
    matched = sum(int(rows.get(label, 0)) for label in labels)
    total = q.with_entities(func.count()).scalar() or 0
    return {
        "buckets": [{"label": label, "value": int(rows.get(label, 0))} for label in labels],
        "unknown": max(int(total) - matched, 0),
    }


def _duration_completion(
    db: Session,
    start_utc: str,
    end_utc: str,
    group_id: int | None = None,
    up_mid: int | None = None,
) -> list[dict]:
    """Per duration bucket: record count, watch seconds, and mean completion %."""
    labels = ["≤5分钟", "5-15分钟", "15-30分钟", "30-60分钟", "60分钟以上"]
    q = _scope_filter(db.query(WatchHistory), start_utc, end_utc, group_id, up_mid)
    rows = (
        q.filter(WatchHistory.duration_seconds > 0)
        .with_entities(
            _DURATION_BUCKET.label("bucket"),
            func.count().label("views"),
            func.coalesce(func.sum(_WATCH_SECONDS), 0).label("seconds"),
            func.avg(_COMPLETION_RATIO).label("avg_comp"),
        )
        .group_by("bucket")
        .all()
    )
    by_b = {
        str(b): (
            int(v),
            int(s),
            round(float(c) * 100.0, 1) if c is not None else None,
        )
        for b, v, s, c in rows
    }
    return [
        {
            "label": label,
            "views": by_b.get(label, (0, 0, None))[0],
            "seconds": by_b.get(label, (0, 0, None))[1],
            "avg_completion_pct": by_b.get(label, (0, 0, None))[2],
        }
        for label in labels
    ]


def _video_age_buckets(
    db: Session,
    start_utc: str,
    end_utc: str,
    group_id: int | None = None,
    up_mid: int | None = None,
) -> dict:
    """追新 vs 考古: age between video publish time and user watch time."""
    labels = [
        "24小时内（追首更）",
        "1-3天（当周新片）",
        "4-7天（近期热片）",
        "7-30天（月内补番）",
        "1个月-1年（往期精选）",
        "1年以上（深度考古）",
    ]
    base_q = _scope_filter(db.query(WatchHistory), start_utc, end_utc, group_id, up_mid)
    total = int(base_q.with_entities(func.count()).scalar() or 0)
    age_days = func.julianday(WatchHistory.view_at) - func.julianday(Video.pubdate)
    age_case = case(
        (age_days <= 1.0, labels[0]),
        (age_days <= 3.0, labels[1]),
        (age_days <= 7.0, labels[2]),
        (age_days <= 30.0, labels[3]),
        (age_days <= 365.0, labels[4]),
        else_=labels[5],
    )
    rows = dict(
        base_q.join(Video, Video.bvid == WatchHistory.bvid)
        .filter(Video.pubdate.isnot(None), Video.pubdate != "")
        .with_entities(age_case, func.count())
        .group_by(age_case)
        .all()
    )
    matched = sum(int(rows.get(lbl, 0)) for lbl in labels)
    fresh_7d = sum(int(rows.get(lbl, 0)) for lbl in labels[:3])
    return {
        "buckets": [{"label": lbl, "value": int(rows.get(lbl, 0))} for lbl in labels],
        "matched": matched,
        "total": total,
        "fresh_7d_ratio": round(fresh_7d / matched, 3) if matched else None,
    }


def _tname_top(
    db: Session,
    start_utc: str,
    end_utc: str,
    limit: int = 8,
    group_id: int | None = None,
    up_mid: int | None = None,
) -> tuple[list[dict], dict]:
    """内容分区 TOP with an explicit coverage note: rows whose video metadata
    is missing cannot be attributed and are reported as unmatched views."""
    base_q = _scope_filter(db.query(WatchHistory), start_utc, end_utc, group_id, up_mid)
    total = int(base_q.with_entities(func.count()).scalar() or 0)
    rows = (
        base_q.join(Video, Video.bvid == WatchHistory.bvid)
        .filter(Video.tname.isnot(None), Video.tname != "", Video.tname != "失效稿件")
        .with_entities(Video.tname.label("name"), func.count().label("views"))
        .group_by("name")
        .order_by(func.count().desc())
        .limit(limit)
        .all()
    )
    matched = sum(int(views) for _, views in rows)
    return (
        [{"name": str(name), "views": int(views)} for name, views in rows],
        {"matched": matched, "total": total},
    )


def _by_group(
    db: Session,
    start_utc: str,
    end_utc: str,
    limit: int = 12,
    group_id: int | None = None,
    up_mid: int | None = None,
) -> tuple[list[dict], list[dict]]:
    """分组偏好, two calibers (multi-group membership is non-exclusive):

    - ``by_group``: every group the UP belongs to counts the record (non-
      exclusive; group sums exceed the total). Rendered with an overlap note.
    - ``by_group_primary``: attributed to the UP's primary group only
      (up_users.group_id; sums equal the total). Used for share charts.
    """
    non_ex_q = (
        db.query(WatchHistory)
        .join(GroupMember, GroupMember.up_mid == WatchHistory.up_mid, isouter=True)
        .join(GroupLocal, GroupLocal.id == GroupMember.group_id, isouter=True)
        .filter(WatchHistory.view_at >= start_utc, WatchHistory.view_at < end_utc)
    )
    if up_mid is not None:
        non_ex_q = non_ex_q.filter(WatchHistory.up_mid == up_mid)
    if group_id is not None:
        non_ex_q = non_ex_q.filter(GroupMember.group_id == group_id)

    nonex_bucket = func.coalesce(GroupLocal.name, "未关注/其他")
    non_exclusive = (
        non_ex_q.with_entities(
            nonex_bucket.label("g_bucket"),
            func.count().label("views"),
            func.coalesce(func.sum(_WATCH_SECONDS), 0).label("seconds"),
            func.count(func.distinct(WatchHistory.up_mid)).label("ups"),
        )
        .group_by(nonex_bucket)
        .order_by(func.count().desc())
        .limit(limit)
        .all()
    )

    prim_q = _scope_filter(db.query(WatchHistory), start_utc, end_utc, group_id, up_mid)
    prim_bucket = case(
        (UpUser.mid.is_(None), "未关注 UP"),
        (UpUser.missing.is_(True), "未关注 UP"),
        else_=func.coalesce(GroupLocal.name, "未分组"),
    )
    primary = (
        prim_q.join(UpUser, UpUser.mid == WatchHistory.up_mid, isouter=True)
        .join(GroupLocal, GroupLocal.id == UpUser.group_id, isouter=True)
        .with_entities(
            prim_bucket.label("p_bucket"),
            func.count().label("views"),
            func.coalesce(func.sum(_WATCH_SECONDS), 0).label("seconds"),
        )
        .group_by(prim_bucket)
        .order_by(func.count().desc())
        .limit(limit)
        .all()
    )
    return (
        [{"name": str(n), "views": int(v), "seconds": int(s), "ups": int(u)} for n, v, s, u in non_exclusive],
        [{"name": str(n), "views": int(v), "seconds": int(s)} for n, v, s in primary],
    )


def _top_ups(
    db: Session,
    start_utc: str,
    end_utc: str,
    limit: int,
    group_id: int | None = None,
    up_mid: int | None = None,
) -> tuple[list[dict], float]:
    base_q = _scope_filter(
        db.query(WatchHistory).filter(WatchHistory.up_mid.isnot(None)),
        start_utc,
        end_utc,
        group_id,
        up_mid,
    )
    rows = (
        base_q.with_entities(
            WatchHistory.up_mid.label("mid"),
            func.count().label("views"),
            func.coalesce(func.sum(_WATCH_SECONDS), 0).label("seconds"),
        )
        .group_by("mid")
        .order_by(func.count().desc(), func.coalesce(func.sum(_WATCH_SECONDS), 0).desc())
        .limit(limit)
        .all()
    )
    total = int(base_q.with_entities(func.count()).scalar() or 0)
    mids = [int(r.mid) for r in rows]
    names = resolve_names(db, mids) if mids else {}
    top_ups = [
        {
            "mid": int(r.mid),
            "uname": names.get(int(r.mid)).name if names.get(int(r.mid)) else None,
            "name_source": names.get(int(r.mid)).source if names.get(int(r.mid)) else None,
            "views": int(r.views),
            "seconds": int(r.seconds),
        }
        for r in rows
    ]
    top5 = sum(u["views"] for u in top_ups[:5])
    return top_ups, round(top5 / total, 3) if total else 0.0


def _followed_analysis(
    db: Session,
    start: date,
    end: date,
    start_utc: str,
    end_utc: str,
    now: datetime,
    group_id: int | None = None,
    up_mid: int | None = None,
) -> tuple[dict, list[dict]]:
    """Compare watching of active followed UPs vs unfollowed recommendation UPs."""
    followed_mids = {int(m) for (m,) in db.query(UpUser.mid).filter(UpUser.missing.is_(False)).all()}
    base_q = _scope_filter(db.query(WatchHistory), start_utc, end_utc, group_id, up_mid)
    per_up = (
        base_q.filter(WatchHistory.up_mid.isnot(None))
        .with_entities(
            WatchHistory.up_mid.label("mid"),
            func.count().label("views"),
            func.coalesce(func.sum(_WATCH_SECONDS), 0).label("seconds"),
        )
        .group_by("mid")
        .all()
    )
    f_views = f_sec = f_ups = 0
    u_views = u_sec = u_ups = 0
    unfollowed_candidates: list[tuple[int, int, int]] = []
    for mid, v, s in per_up:
        imid, iv, isec = int(mid), int(v), int(s)
        if imid in followed_mids:
            f_views += iv
            f_sec += isec
            f_ups += 1
        else:
            u_views += iv
            u_sec += isec
            u_ups += 1
            unfollowed_candidates.append((imid, iv, isec))

    unfollowed_candidates.sort(key=lambda x: (-x[1], -x[2]))
    top_unf = unfollowed_candidates[:10]
    names = resolve_names(db, [m for m, _, _ in top_unf]) if top_unf else {}
    unfollowed_top = [
        {
            "mid": mid,
            "uname": names.get(mid).name if names.get(mid) else None,
            "views": v,
            "seconds": s,
        }
        for mid, v, s in top_unf
    ]

    day_rows = (
        base_q.with_entities(
            _SH_DAY.label("day"),
            WatchHistory.up_mid.label("mid"),
            func.count().label("views"),
        )
        .group_by("day", "mid")
        .all()
    )
    by_day_f: dict[str, int] = {}
    by_day_u: dict[str, int] = {}
    for d, mid, v in day_rows:
        d_str = str(d)
        iv = int(v)
        if mid is not None and int(mid) in followed_mids:
            by_day_f[d_str] = by_day_f.get(d_str, 0) + iv
        else:
            by_day_u[d_str] = by_day_u.get(d_str, 0) + iv

    today = _sh_tz_now(now)
    daily_split = []
    cur_d = start
    while cur_d < end:
        ds = format_date(cur_d)
        if cur_d <= today:
            daily_split.append(
                {
                    "date": ds,
                    "followed_views": by_day_f.get(ds, 0),
                    "unfollowed_views": by_day_u.get(ds, 0),
                    "covered": True,
                }
            )
        else:
            daily_split.append(
                {"date": ds, "followed_views": None, "unfollowed_views": None, "covered": False}
            )
        cur_d += timedelta(days=1)

    total_v = f_views + u_views
    return (
        {
            "followed_views": f_views,
            "followed_seconds": f_sec,
            "followed_ups": f_ups,
            "unfollowed_views": u_views,
            "unfollowed_seconds": u_sec,
            "unfollowed_ups": u_ups,
            "followed_share": round(f_views / total_v, 3) if total_v else 0.0,
            "daily": daily_split,
        },
        unfollowed_top,
    )


def _top_tags(
    db: Session,
    start_utc: str,
    end_utc: str,
    group_id: int | None = None,
    up_mid: int | None = None,
    limit: int = 15,
) -> list[dict]:
    """Top content tags weighted by watched records & estimated watch seconds."""
    base_q = _scope_filter(db.query(WatchHistory), start_utc, end_utc, group_id, up_mid)
    rows = (
        base_q.join(UpTag, UpTag.up_mid == WatchHistory.up_mid)
        .join(Tag, Tag.id == UpTag.tag_id)
        .with_entities(
            Tag.name.label("name"),
            Tag.color.label("color"),
            func.count().label("views"),
            func.coalesce(func.sum(_WATCH_SECONDS), 0).label("seconds"),
            func.count(func.distinct(WatchHistory.up_mid)).label("ups"),
        )
        .group_by(Tag.id, Tag.name, Tag.color)
        .order_by(func.count().desc(), func.coalesce(func.sum(_WATCH_SECONDS), 0).desc())
        .limit(limit)
        .all()
    )
    return [
        {"name": str(n), "color": str(c or "#6366f1"), "views": int(v), "seconds": int(s), "ups": int(u)}
        for n, c, v, s, u in rows
    ]


def _up_scatter(
    db: Session,
    start_utc: str,
    end_utc: str,
    group_id: int | None = None,
    up_mid: int | None = None,
    limit: int = 30,
) -> list[dict]:
    """Top active UPs positioned by (views, watch_minutes, avg_completion_pct)."""
    base_q = _scope_filter(
        db.query(WatchHistory).filter(WatchHistory.up_mid.isnot(None)),
        start_utc,
        end_utc,
        group_id,
        up_mid,
    )
    rows = (
        base_q.with_entities(
            WatchHistory.up_mid.label("mid"),
            func.count().label("views"),
            func.coalesce(func.sum(_WATCH_SECONDS), 0).label("seconds"),
            func.avg(_COMPLETION_RATIO).label("avg_comp"),
        )
        .group_by("mid")
        .order_by(func.coalesce(func.sum(_WATCH_SECONDS), 0).desc(), func.count().desc())
        .limit(limit)
        .all()
    )
    if not rows:
        return []
    mids = [int(r.mid) for r in rows]
    names = resolve_names(db, mids)
    ups_map = {
        int(u.mid): (u, g_name)
        for u, g_name in (
            db.query(UpUser, GroupLocal.name)
            .join(GroupLocal, GroupLocal.id == UpUser.group_id, isouter=True)
            .filter(UpUser.mid.in_(mids))
            .all()
        )
    }
    out = []
    for r in rows:
        mid = int(r.mid)
        up_entry = ups_map.get(mid)
        followed = bool(up_entry and not up_entry[0].missing)
        g_name = up_entry[1] if (up_entry and up_entry[1]) else ("未关注 UP" if not followed else "未分组")
        sec = int(r.seconds)
        out.append(
            {
                "mid": mid,
                "uname": names.get(mid).name if names.get(mid) else f"UID {mid}",
                "group_name": g_name,
                "followed": followed,
                "views": int(r.views),
                "seconds": sec,
                "minutes": round(sec / 60.0, 1),
                "avg_completion_pct": round(float(r.avg_comp) * 100.0, 1) if r.avg_comp is not None else None,
            }
        )
    return out


def _rewatched_videos(
    db: Session,
    start_utc: str,
    end_utc: str,
    group_id: int | None = None,
    up_mid: int | None = None,
    limit: int = 8,
) -> list[dict]:
    """Videos watched multiple times (or longest-watched videos when no rewatches)."""
    base_q = _scope_filter(db.query(WatchHistory), start_utc, end_utc, group_id, up_mid)
    rows = (
        base_q.with_entities(
            WatchHistory.bvid.label("bvid"),
            func.max(WatchHistory.title).label("title"),
            func.max(WatchHistory.up_mid).label("up_mid"),
            func.count().label("views"),
            func.coalesce(func.sum(_WATCH_SECONDS), 0).label("seconds"),
        )
        .group_by(WatchHistory.bvid)
        .order_by(func.count().desc(), func.coalesce(func.sum(_WATCH_SECONDS), 0).desc())
        .limit(limit)
        .all()
    )
    mids = [int(r.up_mid) for r in rows if r.up_mid is not None]
    names = resolve_names(db, mids) if mids else {}
    return [
        {
            "bvid": str(r.bvid),
            "title": str(r.title or r.bvid),
            "up_mid": int(r.up_mid) if r.up_mid is not None else None,
            "up_uname": names.get(int(r.up_mid)).name if (r.up_mid and names.get(int(r.up_mid))) else None,
            "views": int(r.views),
            "seconds": int(r.seconds),
        }
        for r in rows
    ]


def _build_insights(
    db: Session,
    daily: list[dict],
    hourly: list[int],
    weekday: list[dict],
    followed_split: dict,
    start_utc: str,
    end_utc: str,
    group_id: int | None = None,
    up_mid: int | None = None,
) -> dict:
    """Compute crisp behavioral takeaways (streaks, peak hour/day, binge sessions)."""
    covered_days = [d for d in daily if d.get("covered")]
    active_days = sum(1 for d in covered_days if (d.get("views") or 0) > 0)
    longest_streak = cur_streak = 0
    peak_day: dict | None = None
    wkday_views = wkday_cnt = wkend_views = wkend_cnt = 0

    for d in covered_days:
        v = int(d.get("views") or 0)
        s = int(d.get("seconds") or 0)
        if v > 0:
            cur_streak += 1
            longest_streak = max(longest_streak, cur_streak)
        else:
            cur_streak = 0
        if peak_day is None or v > peak_day["views"]:
            peak_day = {"date": d["date"], "views": v, "seconds": s}
        dt_day = date.fromisoformat(d["date"])
        if dt_day.weekday() >= 5:
            wkend_views += v
            wkend_cnt += 1
        else:
            wkday_views += v
            wkday_cnt += 1

    total_views = sum(hourly)
    peak_h = max(range(24), key=lambda h: hourly[h]) if total_views > 0 else None
    late_views = sum(hourly[h] for h in (23, 0, 1, 2, 3, 4, 5))

    # Binge session analysis: gap <= 45 min between consecutive watches = same session
    stamps = [
        r[0]
        for r in _scope_filter(db.query(WatchHistory.view_at), start_utc, end_utc, group_id, up_mid)
        .order_by(WatchHistory.view_at.asc())
        .all()
        if r[0]
    ]
    binge_sessions = 0
    max_session_videos = 0
    if stamps:
        cur_len = 1
        prev_dt = parse_utc(stamps[0])
        for raw_ts in stamps[1:]:
            cur_dt = parse_utc(raw_ts)
            if (cur_dt - prev_dt).total_seconds() <= 2700:
                cur_len += 1
            else:
                if cur_len >= 3:
                    binge_sessions += 1
                max_session_videos = max(max_session_videos, cur_len)
                cur_len = 1
            prev_dt = cur_dt
        if cur_len >= 3:
            binge_sessions += 1
        max_session_videos = max(max_session_videos, cur_len)

    return {
        "active_days": active_days,
        "covered_days": len(covered_days),
        "longest_streak": longest_streak,
        "peak_day": peak_day if (peak_day and peak_day["views"] > 0) else None,
        "peak_hour": {
            "hour": peak_h,
            "label": f"{peak_h:02d}:00-{peak_h:02d}:59",
            "views": hourly[peak_h],
        }
        if peak_h is not None
        else None,
        "late_night_ratio": round(late_views / total_views, 3) if total_views > 0 else 0.0,
        "weekday_daily_avg": round(wkday_views / wkday_cnt, 1) if wkday_cnt > 0 else 0.0,
        "weekend_daily_avg": round(wkend_views / wkend_cnt, 1) if wkend_cnt > 0 else 0.0,
        "followed_share": followed_split.get("followed_share", 0.0),
        "binge_sessions": binge_sessions,
        "max_session_videos": max_session_videos,
    }


def _group_member_sets(db: Session) -> tuple[dict[int, set[int]], dict[int, int], set[int]]:
    """(group_id -> member mids, group_id -> name, mids in NO group)."""
    membership: dict[int, set[int]] = {}
    for group_id, mid in db.query(GroupMember.group_id, GroupMember.up_mid).all():
        membership.setdefault(int(group_id), set()).add(int(mid))
    names = {int(g.id): g.name for g in db.query(GroupLocal).all()}
    all_ups = {int(mid) for (mid,) in db.query(UpUser.mid).filter(UpUser.missing.is_(False)).all()}
    ungrouped = all_ups - {mid for mids in membership.values() for mid in mids}
    return membership, names, ungrouped


def _group_coverage(db: Session, start_utc: str, end_utc: str) -> list[dict]:
    """C3: per group, UPs with watch records in range / UPs in the group.
    Groups are independent (one UP can appear in several groups; ratios must
    never be summed). Uses the CURRENT member set — archived reports freeze
    the set used at generation time inside their own snapshot."""
    watched_mids = {
        int(mid)
        for (mid,) in db.query(func.distinct(WatchHistory.up_mid))
        .filter(
            WatchHistory.view_at >= start_utc,
            WatchHistory.view_at < end_utc,
            WatchHistory.up_mid.isnot(None),
        )
        .all()
    }
    membership, names, ungrouped = _group_member_sets(db)
    result = []
    groups = sorted(membership.keys(), key=lambda gid: names.get(gid, ""))
    for group_id in groups:
        members = membership[group_id]
        covered = members & watched_mids
        result.append(
            {
                "group_id": group_id,
                "name": names.get(group_id, f"组 {group_id}"),
                "total": len(members),
                "covered": len(covered),
                "ratio": round(len(covered) / len(members), 3) if members else 0.0,
                "uncovered_sample": sorted(members - covered)[:50],
            }
        )
    if ungrouped:
        covered = ungrouped & watched_mids
        result.append(
            {
                "group_id": None,
                "name": "未分组",
                "total": len(ungrouped),
                "covered": len(covered),
                "ratio": round(len(covered) / len(ungrouped), 3) if ungrouped else 0.0,
                "uncovered_sample": sorted(ungrouped - covered)[:50],
            }
        )
    return result


def _video_coverage(db: Session, start_utc: str, end_utc: str, limit_groups: int = 12) -> list[dict]:
    """C5: 已同步投稿观看覆盖 — per group, distinct synced videos (videos
    table) of the group's UPs split into "watch records found in range" vs
    "no watch record found in range". Scoped to synced uploads only; missing
    video metadata means the upload was never fetched and is reported as
    coverage limitation, never as zero uploads."""
    watched_bvids = {
        str(bvid)
        for (bvid,) in db.query(func.distinct(WatchHistory.bvid))
        .filter(WatchHistory.view_at >= start_utc, WatchHistory.view_at < end_utc)
        .all()
    }
    membership, names, ungrouped = _group_member_sets(db)
    video_rows = db.query(Video.up_mid, Video.bvid).filter(Video.up_mid.isnot(None)).all()
    videos_by_group: dict[int | None, set[str]] = {}
    for up_mid, bvid in video_rows:
        key_groups = [gid for gid, mids in membership.items() if up_mid in mids]
        for gid in key_groups or [None]:
            is_member = (gid is not None and up_mid in membership.get(gid, set())) or (
                gid is None and up_mid in ungrouped
            )
            if is_member:
                videos_by_group.setdefault(gid, set()).add(str(bvid))
    result = []
    grouped_ids = sorted((g for g in videos_by_group if g is not None), key=lambda g: names.get(g, ""))
    ordered = list(grouped_ids)
    if None in videos_by_group:
        ordered.append(None)
    for gid in ordered[:limit_groups]:
        bvids = videos_by_group[gid]
        watched = bvids & watched_bvids
        result.append(
            {
                "group_id": gid,
                "name": names.get(gid, "未分组") if gid is not None else "未分组",
                "synced_videos": len(bvids),
                "watched_videos": len(watched),
                "unwatched_videos": len(bvids) - len(watched),
                "ratio": round(len(watched) / len(bvids), 3) if bvids else 0.0,
                "unwatched_sample": sorted(bvids - watched)[:50],
            }
        )
    return result


def _up_delta(
    db: Session,
    cur_start: str,
    cur_end: str,
    prev_start: str,
    prev_end: str,
    limit: int = 10,
    group_id: int | None = None,
    up_mid: int | None = None,
) -> dict:
    """C4: per-UP record counts for this vs the previous comparable period,
    aggregated by mid (names resolved afterwards). Includes UPs with history
    who are not followed. Incomplete current period is flagged by the caller
    via period.is_complete."""

    def _counts(start: str, end: str) -> dict[int, int]:
        q = _scope_filter(
            db.query(WatchHistory).filter(WatchHistory.up_mid.isnot(None)),
            start,
            end,
            group_id,
            up_mid,
        )
        rows = q.with_entities(WatchHistory.up_mid, func.count()).group_by(WatchHistory.up_mid).all()
        return {int(mid): int(count) for mid, count in rows}

    cur, prev = _counts(cur_start, cur_end), _counts(prev_start, prev_end)
    all_mids = set(cur) | set(prev)
    names = resolve_names(db, sorted(all_mids)) if all_mids else {}
    items = []
    for mid in all_mids:
        c, p = cur.get(mid, 0), prev.get(mid, 0)
        if c == 0 and p == 0:
            continue
        change = "new" if p == 0 and c > 0 else ("up" if c > p else ("down" if c < p else "flat"))
        resolved = names.get(mid)
        items.append(
            {
                "mid": mid,
                "uname": resolved.name if resolved else None,
                "name_source": resolved.source if resolved else None,
                "current": c,
                "previous": p,
                "delta": c - p,
                "change": change,
            }
        )
    items.sort(key=lambda i: (-abs(i["delta"]), -i["current"]))
    risers = [i for i in items if i["delta"] > 0][:limit]
    fallers = sorted([i for i in items if i["delta"] < 0], key=lambda i: i["delta"])[:limit]
    return {"risers": risers, "fallers": fallers}


def _explore_return(
    db: Session,
    start: date,
    end: date,
    start_utc: str,
    end_utc: str,
    now: datetime,
    group_id: int | None = None,
    up_mid: int | None = None,
) -> list[dict]:
    """C6: per day, UPs first appearing in the LOCAL SAVED history on that
    day vs UPs already present in saved history before that day appearing
    again. Baseline is every record saved before the day — never a lifetime
    "first watch" claim."""
    first_seen: dict[int, str] = {}
    for mid, min_view in (
        db.query(WatchHistory.up_mid, func.min(WatchHistory.view_at))
        .filter(WatchHistory.up_mid.isnot(None))
        .group_by(WatchHistory.up_mid)
        .all()
    ):
        first_seen[int(mid)] = str(min_view)
    first_seen_day = {mid: shanghai_date(stamp) for mid, stamp in first_seen.items()}

    base_q = _scope_filter(
        db.query(WatchHistory).filter(WatchHistory.up_mid.isnot(None)),
        start_utc,
        end_utc,
        group_id,
        up_mid,
    )
    rows = (
        base_q.with_entities(_SH_DAY.label("day"), WatchHistory.up_mid)
        .group_by("day", WatchHistory.up_mid)
        .all()
    )
    active_by_day: dict[str, set[int]] = {}
    for day, mid in rows:
        active_by_day.setdefault(str(day), set()).add(int(mid))

    today = _sh_tz_now(now)
    series = []
    day = start
    while day < end:
        day_str = format_date(day)
        if day > today:
            series.append({"date": day_str, "new_ups": None, "returning_ups": None, "covered": False})
        else:
            actives = active_by_day.get(day_str, set())
            new_ups = {mid for mid in actives if first_seen_day.get(mid) == day}
            series.append(
                {
                    "date": day_str,
                    "new_ups": len(new_ups),
                    "returning_ups": len(actives) - len(new_ups),
                    "covered": True,
                }
            )
        day += timedelta(days=1)
    return series


def multi_week_trends(
    db: Session,
    anchor_week_start: date | None = None,
    weeks: int = 8,
    now: datetime | None = None,
) -> dict:
    """Longitudinal multi-week views, hours, completion rate, and primary-group
    share evolution across ``weeks`` natural Shanghai weeks ending at
    ``anchor_week_start`` (defaults to the week containing today)."""
    from app.timeutil import week_start as monday_of

    now = now or datetime.now(UTC)
    today = _sh_tz_now(now)
    end_monday = monday_of(anchor_week_start or today)
    span_weeks = max(2, min(16, int(weeks)))
    first_monday = end_monday - timedelta(days=7 * (span_weeks - 1))
    range_end = end_monday + timedelta(days=7)
    start_utc, end_utc = date_range_utc(first_monday, range_end)

    week_buckets = [first_monday + timedelta(days=7 * i) for i in range(span_weeks)]

    def _week_key(day_str: str) -> str:
        d = date.fromisoformat(day_str)
        return format_date(monday_of(d))

    day_rows = (
        db.query(
            _SH_DAY.label("day"),
            func.count().label("views"),
            func.coalesce(func.sum(_WATCH_SECONDS), 0).label("seconds"),
            func.avg(_COMPLETION_RATIO).label("avg_comp"),
        )
        .filter(WatchHistory.view_at >= start_utc, WatchHistory.view_at < end_utc)
        .group_by("day")
        .all()
    )
    by_week_views: dict[str, int] = {}
    by_week_sec: dict[str, int] = {}
    by_week_comp_num: dict[str, float] = {}
    by_week_comp_den: dict[str, int] = {}
    for d, v, s, comp in day_rows:
        if not d:
            continue
        wk = _week_key(str(d))
        iv = int(v)
        by_week_views[wk] = by_week_views.get(wk, 0) + iv
        by_week_sec[wk] = by_week_sec.get(wk, 0) + int(s)
        if comp is not None:
            by_week_comp_num[wk] = by_week_comp_num.get(wk, 0.0) + float(comp) * iv
            by_week_comp_den[wk] = by_week_comp_den.get(wk, 0) + iv

    # Distinct UPs and distinct videos per week
    up_day_rows = (
        db.query(_SH_DAY.label("day"), WatchHistory.up_mid, WatchHistory.bvid)
        .filter(WatchHistory.view_at >= start_utc, WatchHistory.view_at < end_utc)
        .all()
    )
    wk_ups: dict[str, set[int]] = {}
    wk_vids: dict[str, set[str]] = {}
    for d, mid, bvid in up_day_rows:
        if not d:
            continue
        wk = _week_key(str(d))
        if mid is not None:
            wk_ups.setdefault(wk, set()).add(int(mid))
        if bvid:
            wk_vids.setdefault(wk, set()).add(str(bvid))

    # Primary group breakdown per week
    grp_rows = (
        db.query(
            _SH_DAY.label("day"),
            case(
                (UpUser.mid.is_(None), "未关注 UP"),
                (UpUser.missing.is_(True), "未关注 UP"),
                else_=func.coalesce(GroupLocal.name, "未分组"),
            ).label("gname"),
            func.count().label("views"),
        )
        .select_from(WatchHistory)
        .join(UpUser, UpUser.mid == WatchHistory.up_mid, isouter=True)
        .join(GroupLocal, GroupLocal.id == UpUser.group_id, isouter=True)
        .filter(WatchHistory.view_at >= start_utc, WatchHistory.view_at < end_utc)
        .group_by("day", "gname")
        .all()
    )
    grp_totals: dict[str, int] = {}
    wk_grp: dict[tuple[str, str], int] = {}
    for d, gname, v in grp_rows:
        if not d:
            continue
        wk = _week_key(str(d))
        gn = str(gname)
        iv = int(v)
        grp_totals[gn] = grp_totals.get(gn, 0) + iv
        wk_grp[(wk, gn)] = wk_grp.get((wk, gn), 0) + iv

    top_group_names = [gn for gn, _ in sorted(grp_totals.items(), key=lambda kv: -kv[1])[:6]]
    has_other = len(grp_totals) > len(top_group_names)
    series_names = list(top_group_names) + (["其他"] if has_other else [])
    by_group_series: dict[str, list[int]] = {gn: [] for gn in series_names}

    week_items = []
    for wk_monday in week_buckets:
        wk_str = format_date(wk_monday)
        wk_end = wk_monday + timedelta(days=7)
        sec = by_week_sec.get(wk_str, 0)
        comp_den = by_week_comp_den.get(wk_str, 0)
        comp_pct = round((by_week_comp_num[wk_str] / comp_den) * 100.0, 1) if comp_den else None
        week_items.append(
            {
                "week_start": wk_str,
                "week_end_exclusive": format_date(wk_end),
                "label": wk_str[5:],
                "is_complete": wk_end <= today,
                "views": by_week_views.get(wk_str, 0),
                "seconds": sec,
                "hours": round(sec / 3600.0, 1),
                "distinct_ups": len(wk_ups.get(wk_str, set())),
                "distinct_videos": len(wk_vids.get(wk_str, set())),
                "avg_completion_pct": comp_pct,
            }
        )
        top_sum = 0
        for gn in top_group_names:
            val = wk_grp.get((wk_str, gn), 0)
            by_group_series[gn].append(val)
            top_sum += val
        if has_other:
            total_wk = sum(v for (w, _), v in wk_grp.items() if w == wk_str)
            by_group_series["其他"].append(max(total_wk - top_sum, 0))

    return {
        "weeks": week_items,
        "group_series": {
            "groups": series_names,
            "by_group": by_group_series,
        },
    }


def _coverage(db: Session, now: datetime) -> dict:
    """Data coverage status: which settings bounded the last history sync and
    when it ran. Distinguishes 'confirmed no records in synced coverage' from
    'not synced / truncated / sync failed'."""
    from app.models import SyncRun
    from app.services.settings_store import get_section_raw

    last_sync = (
        db.query(SyncRun)
        .filter(SyncRun.kind.in_(["watch_history", "full"]), SyncRun.status == "success")
        .order_by(SyncRun.id.desc())
        .first()
    )
    truncated = False
    if last_sync and last_sync.stats_json:
        try:
            stats = __import__("json").loads(last_sync.stats_json)
            truncated = bool(stats.get("history_truncated"))
        except (TypeError, ValueError):
            truncated = False
    sync_cfg = get_section_raw(db, "sync")
    return {
        "timezone": TZ_NAME,
        "last_history_sync_at": last_sync.started_at if last_sync else None,
        "last_history_sync_status": last_sync.status if last_sync else None,
        "history_max_pages": sync_cfg.get("history_max_pages"),
        "history_window_days": sync_cfg.get("history_window_days"),
        "history_truncated": truncated,
        "observation_cutoff": utcnow_naive(),
        "observation_cutoff_iso": parse_utc(utcnow_naive()).astimezone(_SHANGHAI_TZ).isoformat(),
        "note": (
            "统计仅覆盖已同步的观看历史；未同步、分页截断或接口失败期间的数据不计入"
            if truncated or last_sync is None
            else "统计仅覆盖已同步的观看历史范围"
        ),
    }
