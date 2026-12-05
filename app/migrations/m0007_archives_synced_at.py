"""Schema v7: track per-UP archive fetch timestamp so zero-upload UPs never starve active ones."""

from __future__ import annotations

import logging

from sqlalchemy import inspect
from sqlalchemy.engine import Engine

from app.models import UpUser

log = logging.getLogger(__name__)


def upgrade(engine: Engine) -> None:
    inspector = inspect(engine)
    if "up_users" not in set(inspector.get_table_names()):
        return

    columns = {col["name"] for col in inspector.get_columns("up_users")}
    if "archives_synced_at" not in columns:
        log.info("adding up_users.archives_synced_at")
        with engine.begin() as connection:
            connection.exec_driver_sql("ALTER TABLE up_users ADD COLUMN archives_synced_at TEXT")

    inspector = inspect(engine)
    existing_idx = {idx["name"] for idx in inspector.get_indexes("up_users")}
    target_idx = {idx.name: idx for idx in UpUser.__table__.indexes}
    if (
        "ix_up_users_archives_synced_at" not in existing_idx
        and "ix_up_users_archives_synced_at" in target_idx
    ):
        target_idx["ix_up_users_archives_synced_at"].create(engine)
