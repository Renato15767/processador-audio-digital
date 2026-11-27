from __future__ import annotations

import sqlite3
import uuid
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from app.config import DATABASE_PATH


# [ARQ-05] Persistência: o banco guarda metadados e presets; os áudios ficam em arquivos.
def connect(database_path: Path | None = None) -> sqlite3.Connection:
    connection = sqlite3.connect(database_path or DATABASE_PATH)
    # Permite acessar as colunas por nome e converter os resultados para dicionários.
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    # WAL permite leituras enquanto outra conexão registra alterações.
    connection.execute("PRAGMA journal_mode = WAL")
    return connection


def init_database(database_path: Path | None = None) -> None:
    # CREATE IF NOT EXISTS mantém os registros quando a aplicação é reiniciada.
    # process_jobs/presets atendem os filtros; guitar_jobs/guitar_presets atendem a guitarra.
    # A sessão identifica a biblioteca local; os índices organizam a busca por identificador/data.
    # application_settings mantém o identificador no banco, independente do navegador.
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

            CREATE TABLE IF NOT EXISTS application_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            """
        )


# [ARQ-05-BIBLIOTECA] Recupera uma única vez as sessões antigas e mantém a biblioteca da instalação.
# O backup antecede a migração; a transação confirma todas as mudanças juntas ou desfaz a operação.
def initialize_local_library(database_path: Path | None = None) -> dict[str, Any]:
    database_path = Path(database_path or DATABASE_PATH).resolve()
    recovered = {table: 0 for table in ("process_jobs", "guitar_jobs", "presets", "guitar_presets")}
    backup_path = None
    repaired_paths = 0
    with closing(connect(database_path)) as connection:
        setting = connection.execute(
            "SELECT value FROM application_settings WHERE key = 'library_session_id'"
        ).fetchone()
        if setting is None:
            # Copia também alterações no WAL antes de reunir as sessões antigas.
            backup_dir = database_path.parent / "backups"
            backup_dir.mkdir(exist_ok=True)
            stamp = datetime.now(UTC).strftime("%Y%m%d-%H%M%S-%f")
            backup_path = backup_dir / f"audio_lab-before-library-recovery-{stamp}.sqlite3"
            with closing(sqlite3.connect(backup_path)) as backup:
                connection.backup(backup)

        # Serializa a recuperação quando duas abas abrem o aplicativo ao mesmo tempo.
        with connection:
            connection.execute("BEGIN IMMEDIATE")
            setting = connection.execute(
                "SELECT value FROM application_settings WHERE key = 'library_session_id'"
            ).fetchone()
            if setting is None:
                session_id = f"local-{uuid.uuid4().hex}"
                for table in ("process_jobs", "guitar_jobs"):
                    recovered[table] = connection.execute(
                        f"UPDATE {table} SET session_id = ?", (session_id,)
                    ).rowcount
                for table in ("presets", "guitar_presets"):
                    # Mantém presets de mesmo nome vindos de sessões diferentes, sem sobrescrevê-los.
                    names: set[str] = set()
                    rows = connection.execute(
                        f"SELECT id, name FROM {table} ORDER BY created_at, id"
                    ).fetchall()
                    for row in rows:
                        name = row["name"]
                        suffix_number = 2
                        while name in names:
                            suffix = f" (recuperado {suffix_number})"
                            name = row["name"][:60 - len(suffix)] + suffix
                            suffix_number += 1
                        names.add(name)
                        connection.execute(
                            f"UPDATE {table} SET session_id = ?, name = ? WHERE id = ?",
                            (session_id, name, row["id"]),
                        )
                    recovered[table] = len(rows)
                connection.execute(
                    "INSERT INTO application_settings (key, value) VALUES ('library_session_id', ?)",
                    (session_id,),
                )
            else:
                # Reabrir o app usa o mesmo identificador, sem repetir a reunião dos registros.
                session_id = setting["value"]

            # Uma mudança de pasta não deve impedir a reprodução dos WAVs já salvos.
            for table, columns in (
                ("process_jobs", (("original_path", "original"), ("processed_path", "processed"))),
                ("guitar_jobs", (("processed_path", "guitar"),)),
            ):
                for column, folder in columns:
                    rows = connection.execute(f"SELECT id, {column} FROM {table}").fetchall()
                    for row in rows:
                        old_path = row[column]
                        candidate = database_path.parent / folder / Path(old_path.replace("\\", "/")).name
                        if not Path(old_path).is_file() and candidate.is_file():
                            connection.execute(
                                f"UPDATE {table} SET {column} = ? WHERE id = ?",
                                (str(candidate), row["id"]),
                            )
                            repaired_paths += 1
    return {
        "session_id": session_id,
        "recovered": recovered,
        "repaired_paths": repaired_paths,
        "backup_path": str(backup_path) if backup_path else None,
    }


def row_to_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    return dict(row) if row is not None else None
