from __future__ import annotations

import os
import tempfile
from pathlib import Path


# Os testes utilizam outro banco e outras pastas, preservando os dados reais da apresentação.
TEST_DATA_DIR = Path(tempfile.mkdtemp(prefix="signal-forge-tests-"))
os.environ["AUDIO_LAB_DATA_DIR"] = str(TEST_DATA_DIR)

