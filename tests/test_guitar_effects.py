from __future__ import annotations

import numpy as np
import pytest

from app.audio_processing import AudioValidationError
from app.guitar_effects import apply_guitar_effects


SAMPLE_RATE = 16_000


# [ARQ-09-GUITARRA] Verifica formato, valores finitos e amplitude da cadeia processada.
def test_guitar_chain_returns_finite_audio_with_same_shape() -> None:
    time = np.arange(SAMPLE_RATE, dtype=np.float64) / SAMPLE_RATE
    source = 0.2 * np.sin(2 * np.pi * 440 * time)
    effects = [
        {"type": "overdrive", "enabled": True, "drive": 0.4, "mix": 0.7},
        {"type": "delay", "enabled": True, "time_ms": 80, "feedback": 0.2, "mix": 0.2},
        {"type": "reverb", "enabled": True, "size": 0.4, "mix": 0.2},
        {"type": "chorus", "enabled": True, "rate_hz": 0.8, "depth_ms": 4, "mix": 0.2},
        {"type": "wah", "enabled": True, "position": 0.5, "rate_hz": 0.3, "mix": 0.4},
    ]
    result = apply_guitar_effects(source, SAMPLE_RATE, effects)
    assert result.shape == source.shape
    assert np.all(np.isfinite(result))
    assert np.max(np.abs(result)) <= 1.0


def test_disabled_guitar_effect_does_not_change_audio() -> None:
    source = np.linspace(-0.5, 0.5, SAMPLE_RATE)
    result = apply_guitar_effects(source, SAMPLE_RATE, [{"type": "delay", "enabled": False}])
    np.testing.assert_allclose(result, source)


def test_distortion_is_available_as_drive_variant() -> None:
    source = 0.2 * np.sin(2 * np.pi * 220 * np.arange(SAMPLE_RATE) / SAMPLE_RATE)
    result = apply_guitar_effects(
        source,
        SAMPLE_RATE,
        [{"type": "distortion", "enabled": True, "drive": 0.8, "mix": 0.9}],
    )
    assert result.shape == source.shape
    assert np.all(np.isfinite(result))


def test_invalid_guitar_effect_is_rejected() -> None:
    with pytest.raises(AudioValidationError, match="efeito de guitarra inválido"):
        apply_guitar_effects(np.zeros(SAMPLE_RATE), SAMPLE_RATE, [{"type": "flanger"}])
