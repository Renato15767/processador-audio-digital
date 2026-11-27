from __future__ import annotations

import io

import numpy as np
from fastapi.testclient import TestClient
from scipy.io import wavfile

from app.main import app


SESSION = "test-session-001"
HEADERS = {"X-Session-ID": SESSION}


def wav_bytes() -> bytes:
    sample_rate = 16_000
    time = np.arange(sample_rate, dtype=np.float64) / sample_rate
    audio = (0.5 * np.sin(2 * np.pi * 440 * time) * 32767).astype(np.int16)
    output = io.BytesIO()
    wavfile.write(output, sample_rate, audio)
    return output.getvalue()


# [ARQ-09-API] TestClient verifica upload, resposta, download, histórico e presets sem abrir o navegador.
def test_full_processing_history_and_preset_flow() -> None:
    with TestClient(app) as client:
        response = client.post(
            "/api/process",
            headers=HEADERS,
            files={"file": ("tone.wav", wav_bytes(), "audio/wav")},
            data={
                "filter_type": "lowpass",
                "implementation": "FIR",
                "cutoff_low": "1000",
                "order": "32",
            },
        )
        assert response.status_code == 200, response.text
        result = response.json()
        job = result["job"]
        assert job["sample_rate"] == 16_000
        assert job["channels"] == 1
        assert len(result["spectrum"]["frequencies"]) > 10

        history = client.get("/api/history", headers=HEADERS)
        assert history.status_code == 200
        assert any(item["id"] == job["id"] for item in history.json())

        audio = client.get(f"{job['processed_url']}?session_id={SESSION}")
        assert audio.status_code == 200
        assert audio.headers["content-type"].startswith("audio/wav")

        preset = client.post(
            "/api/presets",
            headers=HEADERS,
            json={
                "name": "Voz limpa",
                "filter_type": "highpass",
                "implementation": "IIR",
                "cutoff_low": 100,
                "cutoff_high": None,
                "order": 4,
            },
        )
        assert preset.status_code == 200
        preset_id = preset.json()["id"]
        assert client.get("/api/presets", headers=HEADERS).json()[0]["name"] == "Voz limpa"

        assert client.delete(f"/api/presets/{preset_id}", headers=HEADERS).status_code == 200
        assert client.delete(f"/api/history/{job['id']}", headers=HEADERS).status_code == 200


def test_rejects_corrupt_mp3_file() -> None:
    with TestClient(app) as client:
        response = client.post(
            "/api/process",
            headers=HEADERS,
            files={"file": ("tone.mp3", b"not-an-mp3", "audio/mpeg")},
            data={
                "filter_type": "lowpass",
                "implementation": "FIR",
                "cutoff_low": "1000",
                "order": "32",
            },
        )
        assert response.status_code == 422


def test_rejects_unsupported_audio_extension() -> None:
    with TestClient(app) as client:
        response = client.post(
            "/api/process",
            headers=HEADERS,
            files={"file": ("tone.flac", b"not-a-flac", "audio/flac")},
            data={
                "filter_type": "lowpass",
                "implementation": "FIR",
                "cutoff_low": "1000",
                "order": "32",
            },
        )
        assert response.status_code == 415


def test_guitar_processing_returns_downloadable_audio() -> None:
    with TestClient(app) as client:
        response = client.post(
            "/api/guitar/process",
            headers=HEADERS,
            files={"file": ("guitarra.wav", wav_bytes(), "audio/wav")},
            data={
                "effects": '[{"type":"overdrive","enabled":true,"drive":0.35,"mix":0.6},{"type":"delay","enabled":true,"time_ms":80,"feedback":0.2,"mix":0.15}]',
            },
        )
        assert response.status_code == 200, response.text
        job = response.json()["job"]
        audio = client.get(f"{job['audio_url']}?session_id={SESSION}")
        assert audio.status_code == 200
        assert audio.headers["content-type"].startswith("audio/wav")

        history = client.get("/api/guitar/history", headers=HEADERS)
        assert history.status_code == 200
        assert any(item["id"] == job["id"] for item in history.json())

        preset = client.post(
            "/api/guitar/presets",
            headers=HEADERS,
            json={"name": "Rock de teste", "effects": [{"type": "distortion", "enabled": True, "drive": 0.7}]},
        )
        assert preset.status_code == 200
        preset_id = preset.json()["id"]
        presets = client.get("/api/guitar/presets", headers=HEADERS)
        assert presets.status_code == 200
        assert presets.json()[0]["name"] == "Rock de teste"
        assert client.delete(f"/api/guitar/presets/{preset_id}", headers=HEADERS).status_code == 200
        assert client.delete(f"/api/guitar/history/{job['id']}", headers=HEADERS).status_code == 200
