from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Any

from app.config import DATABASE_PATH


def connect(database_path: Path | None = None) -> sqlite3.Connection:
    connection = sqlite3.connect(database_path or DATABASE_PATH)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    connection.execute("PRAGMA journal_mode = WAL")
    return connection


def init_database(database_path: Path | None = None) -> None:
    with connect(database_path) as connection:
        connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS process_jobs (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                original_name TEXT NOT NULL,
                original_path TEXT NOT NULL,
                processed_path TEXT NOT NULL,
                filter_type TEXT NOT NULL,
                implementation TEXT NOT NULL,
                cutoff_low REAL NOT NULL,
                cutoff_high REAL,
                filter_order INTEGER NOT NULL,
                sample_rate INTEGER NOT NULL,
                channels INTEGER NOT NULL,
                duration_seconds REAL NOT NULL,
                processing_ms REAL NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_process_jobs_session_created
                ON process_jobs (session_id, created_at DESC);

            CREATE TABLE IF NOT EXISTS presets (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                name TEXT NOT NULL,
                filter_type TEXT NOT NULL,
                implementation TEXT NOT NULL,
                cutoff_low REAL NOT NULL,
                cutoff_high REAL,
                filter_order INTEGER NOT NULL,
                created_at TEXT NOT NULL,
                UNIQUE(session_id, name)
            );

            CREATE INDEX IF NOT EXISTS idx_presets_session_created
                ON presets (session_id, created_at DESC);

            CREATE TABLE IF NOT EXISTS guitar_jobs (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                original_name TEXT NOT NULL,
                processed_path TEXT NOT NULL,
                effects_json TEXT NOT NULL,
                sample_rate INTEGER NOT NULL,
                channels INTEGER NOT NULL,
                duration_seconds REAL NOT NULL,
                processing_ms REAL NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_guitar_jobs_session_created
                ON guitar_jobs (session_id, created_at DESC);

            CREATE TABLE IF NOT EXISTS guitar_presets (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                name TEXT NOT NULL,
                effects_json TEXT NOT NULL,
                created_at TEXT NOT NULL,
                UNIQUE(session_id, name)
            );

            CREATE INDEX IF NOT EXISTS idx_guitar_presets_session_created
                ON guitar_presets (session_id, created_at DESC);
            """
        )


def row_to_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    return dict(row) if row is not None else None
