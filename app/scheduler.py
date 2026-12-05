from __future__ import annotations

import logging

from apscheduler.schedulers.background import BackgroundScheduler

from app.config import get_settings

log = logging.getLogger(__name__)

_scheduler: BackgroundScheduler | None = None

# Operator wall-clock timezone (Bilibili is a Chinese service; self-hosted host may be UTC).
_SCHEDULER_TZ = "Asia/Shanghai"


def _job(name: str, fn):  # noqa: ANN001, ANN202
    def _wrapped() -> None:
        from app.db import get_session_factory

        session = get_session_factory()()
        try:
            fn(session)
        except Exception:  # noqa: BLE001 — scheduled jobs must never crash the process
            log.exception("scheduled job %s failed", name)
        finally:
            session.close()

    return _wrapped


def _read_intervals() -> tuple[float, float, bool]:
    from app.db import get_session_factory
    from app.services.settings_store import get_section_raw

    with get_session_factory()() as session:
        sync_raw = get_section_raw(session, "sync")
        rem_raw = get_section_raw(session, "reminders")
    try:
        sync_hours = max(1.0, float(sync_raw.get("interval_hours") or 6))
    except (TypeError, ValueError):
        sync_hours = 6.0
    try:
        reminder_hours = max(1.0, float(rem_raw.get("frequency_hours") or 24))
    except (TypeError, ValueError):
        reminder_hours = 24.0
    history_enabled = sync_raw.get("history_enabled", True) is not False
    return sync_hours, reminder_hours, history_enabled


def _configure_jobs(sched: BackgroundScheduler) -> None:
    from app.services import sync as sync_service
    from app.services import weekly_report
    from app.services.lumirss import push_pending
    from app.services.reminders import run_scan

    sync_hours, reminder_hours, history_enabled = _read_intervals()

    def _weekly(db):  # noqa: ANN001
        report = weekly_report.generate_last_complete_week(db)
        if isinstance(report, dict):
            log.warning("scheduled weekly report skipped: %s", report.get("message"))
            return
        weekly_report.send_report(db, report)

    sched.add_job(
        _job(
            "followings_sync",
            lambda db: sync_service.record_run(
                db, "followings", lambda s: sync_service.run_sync_kind(s, "followings")
            ),
        ),
        "interval",
        hours=sync_hours,
        id="followings_sync",
        replace_existing=True,
        max_instances=1,
        coalesce=True,
    )
    if history_enabled:
        sched.add_job(
            _job(
                "watch_history_sync",
                lambda db: sync_service.record_run(
                    db, "watch_history", lambda s: sync_service.run_sync_kind(s, "watch_history")
                ),
            ),
            "interval",
            hours=min(2.0, sync_hours),
            id="watch_history_sync",
            replace_existing=True,
            max_instances=1,
            coalesce=True,
        )
    elif sched.get_job("watch_history_sync") is not None:
        sched.remove_job("watch_history_sync")

    sched.add_job(
        _job(
            "native_groups_sync",
            lambda db: sync_service.record_run(
                db, "native_incremental", lambda s: sync_service.run_sync_kind(s, "native_incremental")
            ),
        ),
        "interval",
        hours=max(6.0, sync_hours),
        id="native_groups_sync",
        replace_existing=True,
        max_instances=1,
        coalesce=True,
    )
    sched.add_job(
        _job("reminder_scan", run_scan),
        "interval",
        hours=reminder_hours,
        id="reminder_scan",
        replace_existing=True,
        max_instances=1,
        coalesce=True,
    )
    sched.add_job(
        _job("lumirss_push", push_pending),
        "interval",
        minutes=5,
        id="lumirss_push",
        replace_existing=True,
        max_instances=1,
        coalesce=True,
    )
    sched.add_job(
        _job("weekly_report", _weekly),
        "cron",
        day_of_week="mon",
        hour=8,
        minute=0,
        timezone=_SCHEDULER_TZ,
        id="weekly_report",
        replace_existing=True,
        max_instances=1,
        coalesce=True,
    )
    sched.add_job(
        _job("scheduled_backup", lambda db: _backup(db)),
        "cron",
        hour=3,
        minute=0,
        timezone="UTC",
        id="scheduled_backup",
        replace_existing=True,
        max_instances=1,
        coalesce=True,
    )


def start_scheduler() -> BackgroundScheduler | None:
    global _scheduler
    settings = get_settings()
    if not settings.enable_scheduler or settings.app_env == "test":
        return None
    if _scheduler is not None:
        return _scheduler

    _scheduler = BackgroundScheduler(timezone=_SCHEDULER_TZ)
    _configure_jobs(_scheduler)
    _scheduler.start()
    log.info("scheduler started with %d jobs", len(_scheduler.get_jobs()))
    return _scheduler


def reload_scheduler() -> None:
    """Re-apply dynamic intervals from app_settings without restarting the server."""
    if _scheduler is None or not _scheduler.running:
        return
    try:
        _configure_jobs(_scheduler)
        log.info("scheduler reloaded with %d jobs", len(_scheduler.get_jobs()))
    except Exception:  # noqa: BLE001
        log.exception("failed to reload scheduler")


def _backup(db) -> None:  # noqa: ANN001
    from app.api.system_routes import create_backup_file

    create_backup_file(db, note="scheduled daily backup", kind="scheduled")


def stop_scheduler() -> None:
    global _scheduler
    if _scheduler is not None:
        _scheduler.shutdown(wait=False)
        _scheduler = None
