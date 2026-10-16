from __future__ import annotations

import re
import time
import uuid
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated

from fastapi import FastAPI, File, Form, Header, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from app.audio_processing import (
    AudioValidationError,
    FilterConfig,
    apply_filter,
    read_audio,
    spectrum_comparison,
    write_wav,
)
from app.config import (
    MAX_UPLOAD_BYTES,
    ORIGINAL_DIR,
    PROCESSED_DIR,
    SESSION_PATTERN,
    STATIC_DIR,
    ensure_data_directories,
)
from app.database import connect, init_database, row_to_dict


@asynccontextmanager
async def lifespan(_: FastAPI):
    ensure_data_directories()
    init_database()
    yield


app = FastAPI(
    title="Processador Web de Áudio Digital",
    description="Filtros FIR/IIR e análise espectral via FFT.",
    version="1.0.0",
    lifespan=lifespan,
)
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


class PresetPayload(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    filter_type: str
    implementation: str
    cutoff_low: float
    cutoff_high: float | None = None
    order: int


def now_iso() -> str:
    return datetime.now(UTC).isoformat()


def require_session(value: str) -> str:
    if not re.fullmatch(SESSION_PATTERN, value):
        raise HTTPException(status_code=400, detail="Identificador de sessão inválido.")
    return value


def session_from_header(x_session_id: Annotated[str | None, Header()] = None) -> str:
    if not x_session_id:
        raise HTTPException(status_code=400, detail="Cabeçalho X-Session-ID ausente.")
    return require_session(x_session_id)


def serialize_job(row: dict) -> dict:
    job = dict(row)
    job.pop("original_path", None)
    job.pop("processed_path", None)
    job["original_url"] = f"/api/history/{job['id']}/audio/original"
    job["processed_url"] = f"/api/history/{job['id']}/audio/processed"
    return job


@app.get("/")
def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok", "service": "audio-lab"}


@app.post("/api/process")
async def process_audio(
    file: Annotated[UploadFile, File()],
    filter_type: Annotated[str, Form()],
    implementation: Annotated[str, Form()],
    cutoff_low: Annotated[float, Form()],
    order: Annotated[int, Form()],
    session_id: Annotated[str, Header(alias="X-Session-ID")],
    cutoff_high: Annotated[float | None, Form()] = None,
) -> dict:
    session_id = require_session(session_id)
    original_name = Path(file.filename or "audio.wav").name
    original_suffix = Path(original_name).suffix.lower()
    if original_suffix not in {".wav", ".mp3"}:
        raise HTTPException(
            status_code=415,
            detail="Formato não suportado. Use um arquivo WAV PCM ou MP3.",
        )

    job_id = uuid.uuid4().hex
    original_path = ORIGINAL_DIR / f"{job_id}{original_suffix}"
    processed_path = PROCESSED_DIR / f"{job_id}.wav"
    size = 0
    try:
        with original_path.open("wb") as output:
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_UPLOAD_BYTES:
                    raise HTTPException(
                        status_code=413,
                        detail="O arquivo excede o limite de 30 MB.",
                    )
                output.write(chunk)

        sample_rate, original, metadata = read_audio(original_path)
        config = FilterConfig(
            filter_type=filter_type,
            implementation=implementation.upper(),
            cutoff_low=cutoff_low,
            cutoff_high=cutoff_high,
            order=order,
        )
        started = time.perf_counter()
        processed = apply_filter(original, sample_rate, config)
        processing_ms = (time.perf_counter() - started) * 1000.0
        write_wav(processed_path, sample_rate, processed)
        spectrum = spectrum_comparison(original, processed, sample_rate)

        record = {
            "id": job_id,
            "session_id": session_id,
            "original_name": original_name,
            "original_path": str(original_path),
            "processed_path": str(processed_path),
            "filter_type": config.filter_type,
            "implementation": config.implementation,
            "cutoff_low": config.cutoff_low,
            "cutoff_high": config.cutoff_high,
            "filter_order": config.order,
            "sample_rate": metadata.sample_rate,
            "channels": metadata.channels,
            "duration_seconds": round(metadata.duration_seconds, 3),
            "processing_ms": round(processing_ms, 2),
            "created_at": now_iso(),
        }
        with connect() as connection:
            connection.execute(
                """
                INSERT INTO process_jobs (
                    id, session_id, original_name, original_path, processed_path,
                    filter_type, implementation, cutoff_low, cutoff_high, filter_order,
                    sample_rate, channels, duration_seconds, processing_ms, created_at
                ) VALUES (
                    :id, :session_id, :original_name, :original_path, :processed_path,
                    :filter_type, :implementation, :cutoff_low, :cutoff_high, :filter_order,
                    :sample_rate, :channels, :duration_seconds, :processing_ms, :created_at
                )
                """,
                record,
            )
        return {"job": serialize_job(record), "spectrum": spectrum}
    except HTTPException:
        original_path.unlink(missing_ok=True)
        processed_path.unlink(missing_ok=True)
        raise
    except AudioValidationError as exc:
        original_path.unlink(missing_ok=True)
        processed_path.unlink(missing_ok=True)
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        original_path.unlink(missing_ok=True)
        processed_path.unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail="Falha inesperada ao processar o áudio.") from exc
    finally:
        await file.close()


@app.get("/api/history")
def list_history(session_id: str = Header(alias="X-Session-ID")) -> list[dict]:
    session_id = require_session(session_id)
    with connect() as connection:
        rows = connection.execute(
            "SELECT * FROM process_jobs WHERE session_id = ? ORDER BY created_at DESC LIMIT 50",
            (session_id,),
        ).fetchall()
    return [serialize_job(dict(row)) for row in rows]


@app.get("/api/history/{job_id}/audio/{kind}")
def get_audio(
    job_id: str,
    kind: str,
    session_id: Annotated[str, Query()],
    download: bool = False,
) -> FileResponse:
    session_id = require_session(session_id)
    if kind not in {"original", "processed"}:
        raise HTTPException(status_code=404, detail="Versão de áudio inexistente.")
    with connect() as connection:
        row = row_to_dict(
            connection.execute(
                "SELECT * FROM process_jobs WHERE id = ? AND session_id = ?",
                (job_id, session_id),
            ).fetchone()
        )
    if not row:
        raise HTTPException(status_code=404, detail="Processamento não encontrado.")
    path = Path(row[f"{kind}_path"])
    if not path.exists():
        raise HTTPException(status_code=410, detail="O arquivo de áudio não está mais disponível.")
    filename = row["original_name"] if kind == "original" else f"filtrado-{row['original_name']}"
    disposition = "attachment" if download else "inline"
    media_type = "audio/mpeg" if path.suffix.lower() == ".mp3" else "audio/wav"
    return FileResponse(path, media_type=media_type, filename=filename, content_disposition_type=disposition)


@app.delete("/api/history/{job_id}")
def delete_history(job_id: str, session_id: str = Header(alias="X-Session-ID")) -> dict[str, bool]:
    session_id = require_session(session_id)
    with connect() as connection:
        row = row_to_dict(
            connection.execute(
                "SELECT * FROM process_jobs WHERE id = ? AND session_id = ?",
                (job_id, session_id),
            ).fetchone()
        )
        if not row:
            raise HTTPException(status_code=404, detail="Processamento não encontrado.")
        connection.execute("DELETE FROM process_jobs WHERE id = ?", (job_id,))
    Path(row["original_path"]).unlink(missing_ok=True)
    Path(row["processed_path"]).unlink(missing_ok=True)
    return {"deleted": True}


@app.get("/api/presets")
def list_presets(session_id: str = Header(alias="X-Session-ID")) -> list[dict]:
    session_id = require_session(session_id)
    with connect() as connection:
        rows = connection.execute(
            "SELECT * FROM presets WHERE session_id = ? ORDER BY created_at DESC",
            (session_id,),
        ).fetchall()
    return [dict(row) for row in rows]


@app.post("/api/presets")
def save_preset(
    payload: PresetPayload,
    session_id: str = Header(alias="X-Session-ID"),
) -> dict:
    session_id = require_session(session_id)
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="Informe um nome para o preset.")
    config = FilterConfig(
        payload.filter_type,
        payload.implementation.upper(),
        payload.cutoff_low,
        payload.cutoff_high,
        payload.order,
    )
    if config.filter_type not in {"lowpass", "highpass", "bandpass"}:
        raise HTTPException(status_code=422, detail="Tipo de filtro inválido.")
    if config.implementation not in {"FIR", "IIR"}:
        raise HTTPException(status_code=422, detail="Implementação inválida.")

    preset_id = uuid.uuid4().hex
    record = {
        "id": preset_id,
        "session_id": session_id,
        "name": name,
        "filter_type": config.filter_type,
        "implementation": config.implementation,
        "cutoff_low": config.cutoff_low,
        "cutoff_high": config.cutoff_high,
        "filter_order": config.order,
        "created_at": now_iso(),
    }
    with connect() as connection:
        existing = connection.execute(
            "SELECT id FROM presets WHERE session_id = ? AND name = ?",
            (session_id, name),
        ).fetchone()
        if existing:
            record["id"] = existing["id"]
            connection.execute(
                """
                UPDATE presets SET filter_type = :filter_type, implementation = :implementation,
                    cutoff_low = :cutoff_low, cutoff_high = :cutoff_high,
                    filter_order = :filter_order, created_at = :created_at
                WHERE id = :id AND session_id = :session_id
                """,
                record,
            )
        else:
            connection.execute(
                """
                INSERT INTO presets (
                    id, session_id, name, filter_type, implementation,
                    cutoff_low, cutoff_high, filter_order, created_at
                ) VALUES (
                    :id, :session_id, :name, :filter_type, :implementation,
                    :cutoff_low, :cutoff_high, :filter_order, :created_at
                )
                """,
                record,
            )
    return record


@app.delete("/api/presets/{preset_id}")
def delete_preset(preset_id: str, session_id: str = Header(alias="X-Session-ID")) -> dict[str, bool]:
    session_id = require_session(session_id)
    with connect() as connection:
        cursor = connection.execute(
            "DELETE FROM presets WHERE id = ? AND session_id = ?",
            (preset_id, session_id),
        )
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="Preset não encontrado.")
    return {"deleted": True}
