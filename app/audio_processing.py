from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy import signal
from scipy.io import wavfile



class AudioValidationError(ValueError):
    """Raised when an audio file or filter configuration is invalid."""


# A configuração reúne os parâmetros do filtro; frozen impede alterações após sua criação.
@dataclass(frozen=True)
class FilterConfig:
    filter_type: str
    implementation: str
    cutoff_low: float
    cutoff_high: float | None
    order: int


@dataclass(frozen=True)
class AudioMetadata:
    sample_rate: int
    channels: int
    duration_seconds: float


def _pcm_to_float(data: np.ndarray) -> np.ndarray:
    # Converte os formatos PCM para uma escala de amostras entre -1 e 1.
    if np.issubdtype(data.dtype, np.floating):
        return np.clip(data.astype(np.float64), -1.0, 1.0)
    if data.dtype == np.uint8:
        return (data.astype(np.float64) - 128.0) / 128.0
    if np.issubdtype(data.dtype, np.signedinteger):
        scale = float(max(abs(np.iinfo(data.dtype).min), np.iinfo(data.dtype).max))
        return data.astype(np.float64) / scale
    raise AudioValidationError(f"Profundidade PCM não suportada: {data.dtype}.")


def _float_to_pcm16(data: np.ndarray) -> np.ndarray:
    clipped = np.clip(data, -1.0, 1.0)
    return np.round(clipped * 32767.0).astype(np.int16)


def read_wav(path: Path) -> tuple[int, np.ndarray, AudioMetadata]:
    try:
        sample_rate, raw = wavfile.read(path)
    except Exception as exc:
        raise AudioValidationError("O arquivo não é um WAV PCM válido ou está corrompido.") from exc

    if sample_rate <= 0 or raw.size == 0:
        raise AudioValidationError("O arquivo de áudio está vazio.")
    if raw.ndim not in (1, 2):
        raise AudioValidationError("Somente áudio mono ou multicanal PCM é aceito.")

    channels = 1 if raw.ndim == 1 else int(raw.shape[1])
    if channels > 2:
        raise AudioValidationError("A versão atual aceita somente áudio mono ou estéreo.")

    samples = int(raw.shape[0])
    duration = samples / float(sample_rate)
    data = _pcm_to_float(raw)
    return sample_rate, data, AudioMetadata(sample_rate, channels, duration)


def read_audio(path: Path) -> tuple[int, np.ndarray, AudioMetadata]:
    """Decode WAV PCM or MP3 into normalized floating-point samples."""
    # O backend recebe WAV/MP3. M4A/MP4 passam pela conversão para WAV no navegador.
    if path.suffix.lower() == ".wav":
        return read_wav(path)
    if path.suffix.lower() != ".mp3":
        raise AudioValidationError("Formato não suportado. Use WAV PCM ou MP3.")

    try:
        data, sample_rate = sf.read(path, dtype="float64", always_2d=False)
    except Exception as exc:
        raise AudioValidationError("O arquivo não é um MP3 válido ou está corrompido.") from exc

    if sample_rate <= 0 or data.size == 0:
        raise AudioValidationError("O arquivo de áudio está vazio.")
    if data.ndim not in (1, 2):
        raise AudioValidationError("Somente áudio mono ou estéreo é aceito.")
    channels = 1 if data.ndim == 1 else int(data.shape[1])
    if channels > 2:
        raise AudioValidationError("A versão atual aceita somente áudio mono ou estéreo.")
    duration = int(data.shape[0]) / float(sample_rate)
    return int(sample_rate), np.clip(data, -1.0, 1.0), AudioMetadata(int(sample_rate), channels, duration)


# [ARQ-06-VALIDACAO] Verifica o tipo, a ordem e os cortes antes do cálculo numérico.
def validate_filter(config: FilterConfig, sample_rate: int) -> None:
    if config.filter_type not in {"lowpass", "highpass", "bandpass"}:
        raise AudioValidationError("Tipo de filtro inválido.")
    if config.implementation not in {"FIR", "IIR"}:
        raise AudioValidationError("A implementação deve ser FIR ou IIR.")

    max_order = 512 if config.implementation == "FIR" else 12
    min_order = 2 if config.implementation == "FIR" else 1
    if not min_order <= config.order <= max_order:
        raise AudioValidationError(
            f"A ordem do filtro {config.implementation} deve ficar entre {min_order} e {max_order}."
        )

    # Os cortes precisam ficar abaixo da frequência de Nyquist, metade da taxa de amostragem.
    nyquist = sample_rate / 2.0
    if not 0 < config.cutoff_low < nyquist:
        raise AudioValidationError(
            f"A frequência de corte deve ficar entre 0 e {nyquist:.0f} Hz."
        )
    if config.filter_type == "bandpass":
        if config.cutoff_high is None:
            raise AudioValidationError("O filtro passa-banda exige duas frequências de corte.")
        if not config.cutoff_low < config.cutoff_high < nyquist:
            raise AudioValidationError(
                f"A segunda frequência deve ser maior que {config.cutoff_low:g} e menor que {nyquist:.0f} Hz."
            )


# [ARQ-06] NumPy representa as amostras; SciPy projeta e aplica os filtros em cada canal.
def apply_filter(data: np.ndarray, sample_rate: int, config: FilterConfig) -> np.ndarray:
    validate_filter(config, sample_rate)
    cutoff: float | list[float]
    if config.filter_type == "bandpass":
        cutoff = [config.cutoff_low, float(config.cutoff_high)]
    else:
        cutoff = config.cutoff_low

    if config.implementation == "FIR":
        # Ajusta o número de coeficientes para ímpar, compatível com os tipos FIR oferecidos.
        taps = config.order + 1
        if taps % 2 == 0:
            taps += 1
        # firwin calcula os coeficientes; lfilter aplica o filtro causal no eixo das amostras.
        coefficients = signal.firwin(
            taps,
            cutoff,
            pass_zero=config.filter_type == "lowpass",
            fs=sample_rate,
        )
        filtered = signal.lfilter(coefficients, [1.0], data, axis=0)
    else:
        try:
            # Butterworth em seções de segunda ordem favorece a estabilidade numérica do IIR.
            sections = signal.butter(
                config.order,
                cutoff,
                btype=config.filter_type,
                fs=sample_rate,
                output="sos",
            )
            filtered = signal.sosfilt(sections, data, axis=0)
        except ValueError as exc:
            raise AudioValidationError(
                "Não foi possível projetar um filtro IIR estável com esses parâmetros."
            ) from exc

    if not np.all(np.isfinite(filtered)):
        raise AudioValidationError(
            "O filtro gerou valores numéricos inválidos. Reduza a ordem ou ajuste o corte."
        )
    return np.clip(filtered, -1.0, 1.0)


# Exporta o resultado como WAV PCM de 16 bits, limitando as amostras ao intervalo permitido.
def write_wav(path: Path, sample_rate: int, data: np.ndarray) -> None:
    wavfile.write(path, sample_rate, _float_to_pcm16(data))


# [ARQ-06-FFT] A API retorna a FFT integral com referência compartilhada e até 900 pontos.
# A interface usa uma estimativa local por janelas para manter o mesmo cálculo após cada edição.
def spectrum_comparison(
    original: np.ndarray,
    processed: np.ndarray,
    sample_rate: int,
    max_points: int = 900,
) -> dict[str, list[float]]:
    original_mono = original if original.ndim == 1 else original.mean(axis=1)
    processed_mono = processed if processed.ndim == 1 else processed.mean(axis=1)
    sample_count = min(original_mono.size, processed_mono.size)
    if sample_count < 2:
        return {"frequencies": [], "original_db": [], "processed_db": []}

    # A janela Hann reduz vazamento espectral. rfft aproveita o fato de o sinal ser real.
    window = signal.windows.hann(sample_count, sym=False)
    original_fft = np.abs(np.fft.rfft(original_mono[:sample_count] * window))
    processed_fft = np.abs(np.fft.rfft(processed_mono[:sample_count] * window))
    frequencies = np.fft.rfftfreq(sample_count, 1.0 / sample_rate)

    # As duas curvas usam a mesma referência. Os dB são relativos, não uma medição de pressão sonora.
    reference = max(float(original_fft.max()), float(processed_fft.max()), 1e-12)
    original_db = np.maximum(20.0 * np.log10(np.maximum(original_fft / reference, 1e-6)), -120.0)
    processed_db = np.maximum(20.0 * np.log10(np.maximum(processed_fft / reference, 1e-6)), -120.0)

    # Reduz os pontos enviados no JSON, sem alterar o arquivo de áudio salvo.
    if frequencies.size > max_points:
        indices = np.unique(np.linspace(0, frequencies.size - 1, max_points).astype(int))
        frequencies = frequencies[indices]
        original_db = original_db[indices]
        processed_db = processed_db[indices]

    return {
        "frequencies": np.round(frequencies, 2).tolist(),
        "original_db": np.round(original_db, 2).tolist(),
        "processed_db": np.round(processed_db, 2).tolist(),
    }
