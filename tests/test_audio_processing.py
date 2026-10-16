from __future__ import annotations

import numpy as np
import pytest

from app.audio_processing import AudioValidationError, FilterConfig, apply_filter, spectrum_comparison


SAMPLE_RATE = 44_100


def tone(frequency: float, duration: float = 1.0) -> np.ndarray:
    time = np.arange(int(SAMPLE_RATE * duration)) / SAMPLE_RATE
    return 0.7 * np.sin(2 * np.pi * frequency * time)


def test_lowpass_fir_reduces_high_frequency_tone() -> None:
    source = tone(6_000)
    config = FilterConfig("lowpass", "FIR", 1_000, None, 64)
    processed = apply_filter(source, SAMPLE_RATE, config)
    assert np.sqrt(np.mean(processed**2)) < np.sqrt(np.mean(source**2)) * 0.15


def test_highpass_iir_reduces_low_frequency_tone() -> None:
    source = tone(120)
    config = FilterConfig("highpass", "IIR", 1_000, None, 4)
    processed = apply_filter(source, SAMPLE_RATE, config)
    assert np.sqrt(np.mean(processed**2)) < np.sqrt(np.mean(source**2)) * 0.15


def test_bandpass_requires_ordered_cutoffs() -> None:
    source = tone(1_000)
    with pytest.raises(AudioValidationError, match="segunda frequência"):
        apply_filter(source, SAMPLE_RATE, FilterConfig("bandpass", "FIR", 4_000, 1_000, 32))


def test_spectrum_is_bounded_and_downsampled() -> None:
    source = tone(1_000, duration=2.0)
    result = spectrum_comparison(source, source, SAMPLE_RATE, max_points=300)
    assert 1 < len(result["frequencies"]) <= 300
    assert len(result["frequencies"]) == len(result["original_db"])
    assert max(result["original_db"]) <= 0
    assert min(result["original_db"]) >= -120

