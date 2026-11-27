from __future__ import annotations

from typing import Any

import numpy as np
from scipy import signal

from app.audio_processing import AudioValidationError


EFFECT_TYPES = {"overdrive", "distortion", "delay", "reverb", "chorus", "wah"}


def _channels(data: np.ndarray) -> tuple[np.ndarray, bool]:
    # Padroniza mono/estéreo como matriz de amostras por canal para os efeitos.
    values = np.asarray(data, dtype=np.float64)
    if values.ndim == 1:
        return values[:, None], True
    if values.ndim == 2:
        return values, False
    raise AudioValidationError("O áudio precisa ser mono ou estéreo.")


def _value(effect: dict[str, Any], name: str, default: float, minimum: float, maximum: float) -> float:
    try:
        value = float(effect.get(name, default))
    except (TypeError, ValueError) as exc:
        raise AudioValidationError(f"O parâmetro {name} é inválido.") from exc
    if not minimum <= value <= maximum:
        raise AudioValidationError(f"O parâmetro {name} deve ficar entre {minimum:g} e {maximum:g}.")
    return value


def _mix(dry: np.ndarray, wet: np.ndarray, amount: float) -> np.ndarray:
    # Mix combina o sinal original (dry) com o sinal que recebeu o efeito (wet).
    return dry * (1.0 - amount) + wet * amount


def _feedback_delay(data: np.ndarray, delay_samples: int, feedback: float) -> np.ndarray:
    # A matriz permite calcular as repetições com SciPy, evitando um laço Python por amostra.
    frames, channels = data.shape
    rows = int(np.ceil(frames / delay_samples))
    padded = np.zeros((rows * delay_samples, channels), dtype=np.float64)
    padded[:frames] = data
    matrix = padded.reshape(rows, delay_samples, channels)
    filtered = signal.lfilter([1.0], [1.0, -feedback], matrix, axis=0)
    return filtered.reshape(-1, channels)[:frames]


def _overdrive(data: np.ndarray, sample_rate: int, effect: dict[str, Any]) -> np.ndarray:
    # Saturação com tanh; a distorção acrescenta mais ganho e um recorte mais intenso.
    drive = _value(effect, "drive", 0.55, 0.0, 1.0)
    tone = _value(effect, "tone", 0.6, 0.0, 1.0)
    mix = _value(effect, "mix", 0.8, 0.0, 1.0)
    level = _value(effect, "level", 0.85, 0.0, 1.5)
    if mix == 0:
        return data.copy()
    gain = 1.0 + drive * (18.0 if effect["type"] == "overdrive" else 34.0)
    shaped = np.tanh(data * gain)
    if effect["type"] == "overdrive":
        shaped /= max(np.tanh(gain), 1e-6)
    else:
        shaped = np.clip(shaped * 1.3, -0.92, 0.92)
    cutoff = 700.0 + tone * min(10500.0, sample_rate * 0.45 - 700.0)
    sos = signal.butter(2, cutoff, btype="lowpass", fs=sample_rate, output="sos")
    shaped = signal.sosfilt(sos, shaped, axis=0)
    return _mix(data, shaped * level, mix)


def _delay(data: np.ndarray, sample_rate: int, effect: dict[str, Any]) -> np.ndarray:
    # Converte milissegundos em amostras e mistura as repetições com o áudio original.
    delay_ms = _value(effect, "time_ms", 320.0, 10.0, 1200.0)
    feedback = _value(effect, "feedback", 0.35, 0.0, 0.86)
    mix = _value(effect, "mix", 0.32, 0.0, 1.0)
    if mix == 0:
        return data.copy()
    delay_samples = max(1, int(round(sample_rate * delay_ms / 1000.0)))
    wet = np.zeros_like(data)
    wet[delay_samples:] = _feedback_delay(data[:-delay_samples], delay_samples, feedback)
    return _mix(data, wet, mix)


def _reverb(data: np.ndarray, sample_rate: int, effect: dict[str, Any]) -> np.ndarray:
    # Combina atrasos com realimentação e filtragem para simular reflexões de um ambiente.
    size = _value(effect, "size", 0.55, 0.0, 1.0)
    damping = _value(effect, "damping", 0.35, 0.0, 1.0)
    mix = _value(effect, "mix", 0.28, 0.0, 1.0)
    if mix == 0:
        return data.copy()
    feedback = 0.42 + size * 0.38
    wet = np.zeros_like(data)
    base_delays = (29.7, 37.1, 43.9, 53.3)
    for position, delay_ms in enumerate(base_delays):
        delay_samples = max(1, int(sample_rate * delay_ms / 1000.0 * (0.72 + size * 0.6)))
        comb = _feedback_delay(data, delay_samples, feedback * (0.92 - position * 0.045))
        wet += (comb - data) * (0.22 + position * 0.025)
    cutoff = max(900.0, sample_rate * (0.45 - damping * 0.28))
    sos = signal.butter(1, cutoff, btype="lowpass", fs=sample_rate, output="sos")
    wet = signal.sosfilt(sos, wet, axis=0)
    return _mix(data, wet, mix)


def _chorus(data: np.ndarray, sample_rate: int, effect: dict[str, Any]) -> np.ndarray:
    # Uma senoide modula o atraso de uma cópia do sinal; a interpolação permite atrasos fracionários.
    rate = _value(effect, "rate_hz", 0.8, 0.05, 5.0)
    depth_ms = _value(effect, "depth_ms", 7.0, 0.1, 20.0)
    mix = _value(effect, "mix", 0.35, 0.0, 1.0)
    if mix == 0:
        return data.copy()
    indices = np.arange(data.shape[0], dtype=np.float64)
    base_delay = sample_rate * 0.018
    depth = sample_rate * depth_ms / 1000.0
    delay = base_delay + depth * (0.5 + 0.5 * np.sin(2.0 * np.pi * rate * indices / sample_rate))
    wet = np.empty_like(data)
    for channel in range(data.shape[1]):
        wet[:, channel] = np.interp(indices - delay, indices, data[:, channel], left=0.0, right=0.0)
    return _mix(data, wet, mix)


def _wah(data: np.ndarray, sample_rate: int, effect: dict[str, Any]) -> np.ndarray:
    # Aproxima a varredura do wah usando filtros passa-banda atualizados por blocos.
    position = _value(effect, "position", 0.5, 0.0, 1.0)
    rate = _value(effect, "rate_hz", 0.65, 0.0, 4.0)
    resonance = _value(effect, "resonance", 0.55, 0.1, 1.0)
    mix = _value(effect, "mix", 0.72, 0.0, 1.0)
    if mix == 0:
        return data.copy()
    frames = data.shape[0]
    time_axis = np.arange(frames, dtype=np.float64) / sample_rate
    sweep = 0.5 + 0.5 * np.sin(2.0 * np.pi * rate * time_axis) if rate else np.full(frames, position)
    sweep = position * 0.25 + sweep * 0.75 if rate else sweep
    frequencies = 300.0 + np.clip(sweep, 0.0, 1.0) * 2200.0
    wet = np.zeros_like(data)
    block_size = 4096
    for start in range(0, frames, block_size):
        end = min(frames, start + block_size)
        center = float(np.median(frequencies[start:end]))
        low = max(80.0, center * 0.55)
        high = min(sample_rate * 0.45, center * 1.8)
        if high <= low:
            high = min(sample_rate * 0.45, low + 120.0)
        sos = signal.butter(2, [low, high], btype="bandpass", fs=sample_rate, output="sos")
        wet[start:end] = signal.sosfilt(sos, data[start:end], axis=0)
    return _mix(data, wet, mix)


def validate_guitar_effects(effects: list[dict[str, Any]]) -> None:
    if not isinstance(effects, list) or not effects:
        raise AudioValidationError("Adicione pelo menos um efeito de guitarra.")
    if len(effects) > 8:
        raise AudioValidationError("A cadeia de guitarra pode ter no máximo oito efeitos.")
    for effect in effects:
        if not isinstance(effect, dict) or effect.get("type") not in EFFECT_TYPES:
            raise AudioValidationError("A cadeia contém um efeito de guitarra inválido.")
        if "enabled" in effect and not isinstance(effect["enabled"], bool):
            raise AudioValidationError("O estado do efeito de guitarra é inválido.")


# [ARQ-07] Executa a cadeia na ordem recebida; o resultado de um efeito entra no próximo.
def apply_guitar_effects(data: np.ndarray, sample_rate: int, effects: list[dict[str, Any]]) -> np.ndarray:
    validate_guitar_effects(effects)
    values, was_mono = _channels(data)
    result = values.copy()
    for effect in effects:
        # Bypass pula o cálculo deste efeito sem removê-lo da configuração salva.
        if not effect.get("enabled", True):
            continue
        effect_type = effect["type"]
        if effect_type in {"overdrive", "distortion"}:
            result = _overdrive(result, sample_rate, effect)
        elif effect_type == "delay":
            result = _delay(result, sample_rate, effect)
        elif effect_type == "reverb":
            result = _reverb(result, sample_rate, effect)
        elif effect_type == "chorus":
            result = _chorus(result, sample_rate, effect)
        elif effect_type == "wah":
            result = _wah(result, sample_rate, effect)
    if not np.all(np.isfinite(result)):
        raise AudioValidationError("Os efeitos geraram valores numéricos inválidos.")
    # Reduz picos altos antes da exportação e devolve o mesmo formato mono/estéreo da entrada.
    peak = float(np.max(np.abs(result))) if result.size else 0.0
    if peak > 0.98:
        result *= 0.98 / peak
    clipped = np.clip(result, -1.0, 1.0)
    return clipped[:, 0] if was_mono else clipped
