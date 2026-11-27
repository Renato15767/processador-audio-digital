from __future__ import annotations

import json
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
from app.guitar_effects import apply_guitar_effects, validate_guitar_effects
from app.config import (
    GUITAR_DIR,
    MAX_UPLOAD_BYTES,
    ORIGINAL_DIR,
    PROCESSED_DIR,
    SESSION_PATTERN,
    STATIC_DIR,
    ensure_data_directories,
)
from app.database import connect, init_database, initialize_local_library, row_to_dict


# [ARQ-04] FastAPI coordena a interface, o processamento e a persistência.
@asynccontextmanager
async def lifespan(_: FastAPI):
    # Inicializa pastas e tabelas uma vez no ciclo de abertura da aplicação.
    ensure_data_directories()
    init_database()
    yield


app = FastAPI(
    title="Processador Web de Áudio Digital",
    description="Filtros FIR/IIR e análise espectral via FFT.",
    version="1.0.0",
    lifespan=lifespan,
)
# O mesmo servidor entrega HTML/CSS/JavaScript e os endpoints /api, na porta definida no run.ps1.
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


# Pydantic define os campos recebidos em JSON para salvar configurações.
class PresetPayload(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    filter_type: str
    implementation: str
    cutoff_low: float
    cutoff_high: float | None = None
    order: int


class GuitarPresetPayload(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    effects: list[dict]


def now_iso() -> str:
    return datetime.now(UTC).isoformat()


def require_session(value: str) -> str:
    # Valida o identificador local. Isto não implementa login, senha ou autenticação de usuário.
    if not re.fullmatch(SESSION_PATTERN, value):
        raise HTTPException(status_code=400, detail="Identificador de sessão inválido.")
    return value


def session_from_header(x_session_id: Annotated[str | None, Header()] = None) -> str:
    if not x_session_id:
        raise HTTPException(status_code=400, detail="Cabeçalho X-Session-ID ausente.")
    return require_session(x_session_id)


def serialize_job(row: dict) -> dict:
    # Retorna URLs da API em vez de expor os caminhos internos dos arquivos no computador.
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


# [ARQ-05-INICIALIZACAO] A interface obtém a biblioteca persistente antes de consultar o histórico.
@app.post("/api/library/session")
def library_session() -> dict[str, str]:
    # Este aplicativo local usa uma biblioteca persistente, sem contas de usuário.
    result = initialize_local_library()
    return {"session_id": result["session_id"]}


# [ARQ-04-FILTROS] Fluxo: upload, validação, filtro, WAV/FFT, registro e resposta JSON.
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
    # A extensão é uma validação inicial; read_audio também verifica o conteúdo do arquivo.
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
        # Recebe em blocos de 1 MB e interrompe o upload se ultrapassar os 30 MB permitidos.
        with original_path.open("wb") as output:
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_UPLOAD_BYTES:
                    raise HTTPException(
                        status_code=413,
                        detail="O arquivo excede o limite de 30 MB.",
                    )
                output.write(chunk)

        # Decodifica para um array NumPy e reúne os parâmetros em uma configuração imutável.
        sample_rate, original, metadata = read_audio(original_path) # lê e decodifica o arquivo.
        config = FilterConfig(
            filter_type=filter_type,
            implementation=implementation.upper(),
            cutoff_low=cutoff_low,
            cutoff_high=cutoff_high,
            order=order,
        ) # reúne as escolhas do usuário.
        # Mede apenas a aplicação do filtro, não o upload nem a requisição completa.
        started = time.perf_counter()
        processed = apply_filter(original, sample_rate, config) # recebe as amostras e aplica o filtro.
        processing_ms = (time.perf_counter() - started) * 1000.0 #
        # Salva o áudio no disco e calcula os dados que o navegador desenhará na FFT.
        write_wav(processed_path, sample_rate, processed) #
        spectrum = spectrum_comparison(original, processed, sample_rate)

        # duration_seconds é o tempo da música; processing_ms é o tempo de cálculo do filtro.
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
        } # o dicionário record, com os dados do experimento.
        # A consulta parametrizada mantém os valores separados do comando SQL.
        with connect() as connection: # a conexão e o INSERT INTO process_jobs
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
        # O cliente recebe metadados, URLs para reprodução/download e as duas curvas da FFT.
        return {"job": serialize_job(record), "spectrum": spectrum} #
    except HTTPException: #
        original_path.unlink(missing_ok=True)
        processed_path.unlink(missing_ok=True)
        raise
    # Converte erros do processamento para HTTP e remove arquivos incompletos.
    except AudioValidationError as exc:
        original_path.unlink(missing_ok=True)
        processed_path.unlink(missing_ok=True)
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        original_path.unlink(missing_ok=True)
        processed_path.unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail="Falha inesperada ao processar o áudio.") from exc
    finally:
        await file.close() # fecha arquivo


# [ARQ-07-API] Reutiliza o fluxo de upload, mas aplica uma lista ordenada de efeitos.
@app.post("/api/guitar/process")
async def process_guitar_audio(
    file: Annotated[UploadFile, File()],
    effects: Annotated[str, Form()],
    session_id: Annotated[str, Header(alias="X-Session-ID")],
) -> dict:
    session_id = require_session(session_id)
    original_name = Path(file.filename or "guitarra.wav").name
    original_suffix = Path(original_name).suffix.lower()
    if original_suffix not in {".wav", ".mp3"}:
        raise HTTPException(status_code=415, detail="Para a aba Guitarra use WAV ou MP3.")
    try:
        effects_config = json.loads(effects) #
        validate_guitar_effects(effects_config)
    except (json.JSONDecodeError, TypeError) as exc:
        raise HTTPException(status_code=422, detail="A configuração dos efeitos é inválida.") from exc
    except AudioValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    job_id = uuid.uuid4().hex
    input_path = ORIGINAL_DIR / f"{job_id}.guitar{original_suffix}"
    processed_path = GUITAR_DIR / f"{job_id}.wav"
    size = 0
    try:
        with input_path.open("wb") as output:
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_UPLOAD_BYTES:
                    raise HTTPException(status_code=413, detail="O arquivo excede o limite de 30 MB.")
                output.write(chunk)
        sample_rate, original, metadata = read_audio(input_path)
        started = time.perf_counter()
        # O processamento acontece no servidor depois do envio; não é um pedal em tempo real.
        processed = apply_guitar_effects(original, sample_rate, effects_config)
        processing_ms = (time.perf_counter() - started) * 1000.0
        write_wav(processed_path, sample_rate, processed)
        created_at = now_iso()
        with connect() as connection:
            connection.execute(
                """
                INSERT INTO guitar_jobs (
                    id, session_id, original_name, processed_path, effects_json,
                    sample_rate, channels, duration_seconds, processing_ms, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    job_id,
                    session_id,
                    original_name,
                    str(processed_path),
                    json.dumps(effects_config, separators=(",", ":")),
                    metadata.sample_rate,
                    metadata.channels,
                    round(metadata.duration_seconds, 3),
                    round(processing_ms, 2),
                    created_at,
                ),
            )
        return {
            "job": {
                "id": job_id,
                "original_name": original_name,
                "sample_rate": metadata.sample_rate,
                "channels": metadata.channels,
                "duration_seconds": round(metadata.duration_seconds, 3),
                "processing_ms": round(processing_ms, 2),
                "created_at": created_at,
                "audio_url": f"/api/guitar/{job_id}/audio",
            },
            "spectrum": spectrum_comparison(original, processed, sample_rate),
        }
    except HTTPException:
        input_path.unlink(missing_ok=True)
        processed_path.unlink(missing_ok=True)
        raise
    except AudioValidationError as exc:
        input_path.unlink(missing_ok=True)
        processed_path.unlink(missing_ok=True)
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        input_path.unlink(missing_ok=True)
        processed_path.unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail="Falha inesperada ao aplicar os efeitos de guitarra.") from exc
    finally:
        # Na guitarra, a entrada é temporária; o histórico conserva o resultado processado.
        input_path.unlink(missing_ok=True)
        await file.close()


@app.get("/api/guitar/{job_id}/audio")
def get_guitar_audio(job_id: str, session_id: Annotated[str, Query()]) -> FileResponse:
    session_id = require_session(session_id)
    with connect() as connection:
        row = connection.execute(
            "SELECT original_name, processed_path FROM guitar_jobs WHERE id = ? AND session_id = ?",
            (job_id, session_id),
        ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Processamento de guitarra não encontrado.")
    path = Path(row["processed_path"])
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Arquivo de guitarra não encontrado.")
    stem = Path(row["original_name"]).stem
    return FileResponse(path, media_type="audio/wav", filename=f"{stem}-guitarra.wav")


# O histórico de guitarra também filtra por session_id e limita a lista aos 50 registros recentes.
@app.get("/api/guitar/history")
def list_guitar_history(session_id: str = Header(alias="X-Session-ID")) -> list[dict]:
    session_id = require_session(session_id)
    with connect() as connection:
        rows = connection.execute(
            "SELECT id, original_name, effects_json, sample_rate, channels, duration_seconds, processing_ms, created_at FROM guitar_jobs WHERE session_id = ? ORDER BY created_at DESC LIMIT 50",
            (session_id,),
        ).fetchall()
    records = []
    for row in rows:
        record = dict(row)
        record["effects"] = json.loads(record.pop("effects_json"))
        record["audio_url"] = f"/api/guitar/{record['id']}/audio"
        records.append(record)
    return records


@app.delete("/api/guitar/history/{job_id}")
def delete_guitar_history(job_id: str, session_id: str = Header(alias="X-Session-ID")) -> dict[str, bool]:
    session_id = require_session(session_id)
    with connect() as connection:
        row = row_to_dict(
            connection.execute(
                "SELECT processed_path FROM guitar_jobs WHERE id = ? AND session_id = ?",
                (job_id, session_id),
            ).fetchone()
        )
        if not row:
            raise HTTPException(status_code=404, detail="Processamento de guitarra não encontrado.")
        connection.execute("DELETE FROM guitar_jobs WHERE id = ? AND session_id = ?", (job_id, session_id))
    Path(row["processed_path"]).unlink(missing_ok=True)
    return {"deleted": True}


@app.get("/api/guitar/presets")
def list_guitar_presets(session_id: str = Header(alias="X-Session-ID")) -> list[dict]:
    session_id = require_session(session_id)
    with connect() as connection:
        rows = connection.execute(
            "SELECT id, name, effects_json, created_at FROM guitar_presets WHERE session_id = ? ORDER BY created_at DESC",
            (session_id,),
        ).fetchall()
    records = []
    for row in rows:
        record = dict(row)
        record["effects"] = json.loads(record.pop("effects_json"))
        records.append(record)
    return records


@app.post("/api/guitar/presets")
def save_guitar_preset(payload: GuitarPresetPayload, session_id: str = Header(alias="X-Session-ID")) -> dict:
    session_id = require_session(session_id)
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="Informe um nome para o preset de guitarra.")
    try:
        validate_guitar_effects(payload.effects)
    except AudioValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    record = {
        "id": uuid.uuid4().hex,
        "session_id": session_id,
        "name": name,
        "effects_json": json.dumps(payload.effects, separators=(",", ":")),
        "created_at": now_iso(),
    }
    with connect() as connection:
        existing = connection.execute(
            "SELECT id FROM guitar_presets WHERE session_id = ? AND name = ?",
            (session_id, name),
        ).fetchone()
        if existing:
            record["id"] = existing["id"]
            connection.execute(
                "UPDATE guitar_presets SET effects_json = :effects_json, created_at = :created_at WHERE id = :id AND session_id = :session_id",
                record,
            )
        else:
            connection.execute(
                "INSERT INTO guitar_presets (id, session_id, name, effects_json, created_at) VALUES (:id, :session_id, :name, :effects_json, :created_at)",
                record,
            )
    record["effects"] = payload.effects
    record.pop("effects_json")
    record.pop("session_id")
    return record


@app.delete("/api/guitar/presets/{preset_id}")
def delete_guitar_preset(preset_id: str, session_id: str = Header(alias="X-Session-ID")) -> dict[str, bool]:
    session_id = require_session(session_id)
    with connect() as connection:
        cursor = connection.execute(
            "DELETE FROM guitar_presets WHERE id = ? AND session_id = ?",
            (preset_id, session_id),
        )
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="Preset de guitarra não encontrado.")
    return {"deleted": True}


# [ARQ-05-API] O identificador seleciona a biblioteca local compartilhada entre os navegadores.
@app.get("/api/history")
def list_history(session_id: str = Header(alias="X-Session-ID")) -> list[dict]:
    session_id = require_session(session_id)
    with connect() as connection:
        rows = connection.execute(
            "SELECT * FROM process_jobs WHERE session_id = ? ORDER BY created_at DESC LIMIT 50",
            (session_id,),
        ).fetchall()
    return [serialize_job(dict(row)) for row in rows]


# A reprodução/download busca o arquivo associado ao registro e à sessão informados.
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


# Um preset guarda parâmetros, não uma cópia do áudio. O mesmo nome na sessão atualiza a configuração.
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
