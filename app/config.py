from __future__ import annotations

import os
from pathlib import Path


# [ARQ-02] Configuração central: interface, banco SQLite e pastas de áudio.
BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = BASE_DIR / "app" / "static"
# Os testes apontam esta variável para uma pasta temporária, sem usar os dados da apresentação.
DATA_DIR = Path(os.getenv("AUDIO_LAB_DATA_DIR", BASE_DIR / ".data")).resolve()
ORIGINAL_DIR = DATA_DIR / "original"
PROCESSED_DIR = DATA_DIR / "processed"
GUITAR_DIR = DATA_DIR / "guitar"
DATABASE_PATH = DATA_DIR / "audio_lab.sqlite3"

# O limite se refere aos bytes enviados, não à duração da gravação.
MAX_UPLOAD_BYTES = 30 * 1024 * 1024
SESSION_PATTERN = r"^[A-Za-z0-9_-]{8,80}$"


def ensure_data_directories() -> None:
    # Cria somente as pastas ausentes antes de o servidor receber requisições.
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    ORIGINAL_DIR.mkdir(parents=True, exist_ok=True)
    PROCESSED_DIR.mkdir(parents=True, exist_ok=True)
    GUITAR_DIR.mkdir(parents=True, exist_ok=True)
