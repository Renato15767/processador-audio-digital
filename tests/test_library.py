from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
import sqlite3

import pytest
from fastapi.testclient import TestClient

from app import database
from app.database import connect, init_database, initialize_local_library
from app.main import app


@pytest.fixture
def legacy_library(tmp_path):
    path = tmp_path / "audio_lab.sqlite3"
    init_database(path)
    for folder in ("original", "processed", "guitar"):
        (tmp_path / folder).mkdir()
        (tmp_path / folder / "saved.wav").write_bytes(b"RIFF-test-audio")
    with closing(connect(path)) as connection, connection:
        for index, session in enumerate(("old-session-a", "old-session-b")):
            connection.execute(
                "INSERT INTO process_jobs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (f"filter-{index}", session, "saved.wav", r"C:\old\original\saved.wav",
                 r"C:\old\processed\saved.wav", "lowpass", "FIR", 1000, None, 32,
                 16000, 1, 10, 3, "2026-11-22"),
            )
            connection.execute(
                "INSERT INTO guitar_jobs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (f"guitar-{index}", session, "saved.wav", r"C:\old\guitar\saved.wav",
                 "[]", 16000, 1, 10, 3, "2026-11-22"),
            )
            connection.execute(
                "INSERT INTO presets VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (f"preset-{index}", session, "Meu preset", "lowpass", "FIR", 1000, None, 32, "2026-11-22"),
            )
            connection.execute(
                "INSERT INTO guitar_presets VALUES (?, ?, ?, ?, ?)",
                (f"guitar-preset-{index}", session, "Meu preset", "[]", "2026-11-22"),
            )
    return path


# [ARQ-09-BIBLIOTECA] Verifica recuperação, nomes repetidos, backup e caminhos dos arquivos.
def test_recovers_every_session_without_losing_records_or_duplicate_presets(legacy_library):
    result = initialize_local_library(legacy_library)
    assert result["recovered"] == dict.fromkeys(
        ("process_jobs", "guitar_jobs", "presets", "guitar_presets"), 2
    )
    assert result["repaired_paths"] == 6
    with closing(connect(legacy_library)) as connection:
        for table in result["recovered"]:
            rows = connection.execute(f"SELECT * FROM {table}").fetchall()
            assert len(rows) == 2
            assert {row["session_id"] for row in rows} == {result["session_id"]}
            for row in rows:
                for column in ("original_path", "processed_path"):
                    if column in row.keys():
                        assert Path(row[column]).is_file()
        for table in ("presets", "guitar_presets"):
            names = {row[0] for row in connection.execute(f"SELECT name FROM {table}")}
            assert names == {"Meu preset", "Meu preset (recuperado 2)"}
    with closing(sqlite3.connect(result["backup_path"])) as backup:
        assert backup.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        assert backup.execute("SELECT COUNT(DISTINCT session_id) FROM process_jobs").fetchone()[0] == 2
        assert backup.execute("SELECT original_path FROM process_jobs LIMIT 1").fetchone()[0].startswith("C:\\old")


def test_reopening_reuses_library_and_repairs_paths_after_moving_project(legacy_library):
    first = initialize_local_library(legacy_library)
    destination = legacy_library.parent / "moved"
    destination.mkdir()
    moved_database = destination / legacy_library.name
    with closing(connect(legacy_library)) as source, closing(sqlite3.connect(moved_database)) as target:
        source.backup(target)
    for folder in ("original", "processed", "guitar"):
        (legacy_library.parent / folder).rename(destination / folder)
    second = initialize_local_library(moved_database)
    third = initialize_local_library(moved_database)
    assert first["session_id"] == second["session_id"] == third["session_id"]
    assert second["repaired_paths"] == 6
    assert third["repaired_paths"] == 0
    assert sum(second["recovered"].values()) == 0
    assert second["backup_path"] is None


def test_concurrent_browser_tabs_recover_only_once(legacy_library):
    with ThreadPoolExecutor(max_workers=2) as executor:
        results = list(executor.map(initialize_local_library, (legacy_library, legacy_library)))
    assert results[0]["session_id"] == results[1]["session_id"]
    assert sum(sum(result["recovered"].values()) for result in results) == 8


def test_failed_recovery_rolls_back_and_keeps_backup(legacy_library):
    with closing(connect(legacy_library)) as connection, connection:
        connection.execute("""
            CREATE TRIGGER fail_recovery BEFORE UPDATE ON guitar_presets
            BEGIN SELECT RAISE(ABORT, 'simulated recovery failure'); END
        """)
    with pytest.raises(sqlite3.IntegrityError, match="simulated recovery failure"):
        initialize_local_library(legacy_library)
    with closing(connect(legacy_library)) as connection:
        for table in ("process_jobs", "guitar_jobs", "presets", "guitar_presets"):
            assert connection.execute(f"SELECT COUNT(DISTINCT session_id) FROM {table}").fetchone()[0] == 2
        assert connection.execute("SELECT COUNT(*) FROM application_settings").fetchone()[0] == 0
    assert list((legacy_library.parent / "backups").glob("*.sqlite3"))


def test_api_bootstrap_lists_recovered_library_and_serves_old_audio(legacy_library, monkeypatch):
    monkeypatch.setattr(database, "DATABASE_PATH", legacy_library)
    with TestClient(app) as client:
        response = client.post("/api/library/session")
        assert response.status_code == 200
        session = response.json()["session_id"]
        headers = {"X-Session-ID": session}
        for route in ("/api/history", "/api/presets", "/api/guitar/history", "/api/guitar/presets"):
            records = client.get(route, headers=headers)
            assert records.status_code == 200
            assert len(records.json()) == 2
        for route in ("/api/history/filter-0/audio/original", "/api/history/filter-0/audio/processed", "/api/guitar/guitar-0/audio"):
            audio = client.get(route, params={"session_id": session})
            assert audio.status_code == 200
            assert audio.content == b"RIFF-test-audio"
        assert client.post("/api/library/session").json()["session_id"] == session
