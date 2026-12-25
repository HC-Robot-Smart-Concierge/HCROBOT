"""Local VieNeu-TTS v3 Turbo provider for fixed Vietnamese female voice (Truc Ly)."""

import asyncio
import base64
import logging
import pathlib
import re
import shutil
import subprocess
import threading
from typing import Any, Optional, Tuple

import numpy as np

from .tts_providers import clean_text_for_tts

logger = logging.getLogger(__name__)

VIENEU_DEFAULT_VOICE = "Trúc Ly"
VIENEU_BACKBONE_REPO = "pnnbao-ump/VieNeu-TTS-v3-Turbo"
VIENEU_PRECISION = "int8"
VIENEU_TARGET_MP3_SAMPLE_RATE = 24000
VIENEU_TARGET_MP3_BITRATE = 48

_engine_lock = threading.Lock()
_infer_lock = threading.Lock()
_vieneu_engine: Optional[Any] = None


def _ensure_flat_onnx_int8_dir() -> Optional[str]:
    """Materialize HuggingFace onnx_int8 files into a flat directory to avoid Windows symlink validation errors."""
    try:
        from huggingface_hub import snapshot_download
    except ImportError:
        return None

    try:
        try:
            snap_path = snapshot_download(VIENEU_BACKBONE_REPO, local_files_only=True)
        except Exception:
            snap_path = snapshot_download(
                VIENEU_BACKBONE_REPO,
                allow_patterns=["onnx_int8/*"],
            )
        src_dir = pathlib.Path(snap_path) / "onnx_int8"
        if not src_dir.is_dir():
            return None

        dst_dir = pathlib.Path.home() / ".cache" / "vieneu" / "onnx_int8_flat"
        dst_dir.mkdir(parents=True, exist_ok=True)
        copied_any = False
        for src_file in src_dir.iterdir():
            if not src_file.is_file():
                continue
            target = dst_dir / src_file.name
            resolved = src_file.resolve()
            if not target.exists() or target.stat().st_size != resolved.stat().st_size:
                shutil.copy2(resolved, target)
                copied_any = True
        if copied_any:
            logger.info("[VieNeuTTS] Materialized flat ONNX int8 directory at %s", dst_dir)
        return str(dst_dir)
    except Exception as exc:
        logger.warning("[VieNeuTTS] Could not prepare flat onnx_int8 directory: %s", exc)
        return None


def _can_use_cuda_gpu() -> bool:
    """Return True only when CUDA PyTorch and transformers runtime are both ready."""
    try:
        import torch
        import transformers  # noqa: F401

        return bool(torch.cuda.is_available())
    except Exception:
        return False


def _get_vieneu_engine() -> Any:
    """Load and cache the VieNeu-TTS v3 Turbo engine (preferring CUDA GPU if ready, else ONNX int8 CPU)."""
    global _vieneu_engine
    if _vieneu_engine is not None:
        return _vieneu_engine

    with _engine_lock:
        if _vieneu_engine is not None:
            return _vieneu_engine
        from vieneu import Vieneu

        if _can_use_cuda_gpu():
            try:
                logger.info("[VieNeuTTS] Loading VieNeu-TTS v3 Turbo (PyTorch CUDA GPU)...")
                _vieneu_engine = Vieneu(mode="v3turbo", device="cuda")
                return _vieneu_engine
            except Exception as exc:
                logger.warning("[VieNeuTTS] CUDA GPU load failed, falling back to ONNX CPU: %s", exc)

        flat_int8_dir = _ensure_flat_onnx_int8_dir()
        if flat_int8_dir:
            try:
                logger.info("[VieNeuTTS] Loading VieNeu-TTS v3 Turbo (ONNX int8)...")
                _vieneu_engine = Vieneu(
                    mode="v3turbo",
                    device="cpu",
                    backend="onnx",
                    precision=VIENEU_PRECISION,
                    onnx_dir=flat_int8_dir,
                )
                return _vieneu_engine
            except Exception as exc:
                logger.warning("[VieNeuTTS] ONNX int8 load failed, falling back to default v3turbo: %s", exc)

        logger.info("[VieNeuTTS] Loading VieNeu-TTS v3 Turbo (default CPU ONNX backend)...")
        _vieneu_engine = Vieneu(mode="v3turbo", device="cpu", backend="onnx")
        return _vieneu_engine


def _parse_rate_multiplier(rate: Optional[str]) -> float:
    """Convert percentage rate string like '+15%' or '-10%' into float multiplier clamped to [0.5, 2.0]."""
    if not rate:
        return 1.0
    match = re.fullmatch(r"([+-]\d+)%", str(rate).strip())
    if not match:
        return 1.0
    return max(0.5, min(2.0, 1.0 + int(match.group(1)) / 100.0))


def _downsample_to_24k(wav: np.ndarray, sample_rate: int) -> Tuple[np.ndarray, int]:
    """Downsample 48 kHz waveform to 24 kHz mono with anti-aliasing filter for compact MP3 delivery."""
    if wav.ndim > 1:
        wav = wav.mean(axis=1)
    wav = np.asarray(wav, dtype=np.float32)
    if sample_rate == 48000:
        try:
            from scipy.signal import resample_poly

            wav = resample_poly(wav, 1, 2).astype(np.float32, copy=False)
            return wav, VIENEU_TARGET_MP3_SAMPLE_RATE
        except Exception:
            return wav[::2], VIENEU_TARGET_MP3_SAMPLE_RATE
    return wav, int(sample_rate or VIENEU_TARGET_MP3_SAMPLE_RATE)


def _apply_tempo_ffmpeg(pcm16: bytes, sample_rate: int, multiplier: float) -> Optional[bytes]:
    """Time-stretch PCM16 audio via ffmpeg atempo filter and encode to MP3 without temp files."""
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        return None
    cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "s16le",
        "-ar",
        str(sample_rate),
        "-ac",
        "1",
        "-i",
        "pipe:0",
        "-filter:a",
        f"atempo={multiplier:.3f}",
        "-codec:a",
        "libmp3lame",
        "-b:a",
        f"{VIENEU_TARGET_MP3_BITRATE}k",
        "-f",
        "mp3",
        "pipe:1",
    ]
    try:
        proc = subprocess.run(cmd, input=pcm16, capture_output=True, timeout=10, check=False)
        if proc.returncode == 0 and len(proc.stdout) > 100:
            return proc.stdout
    except Exception as exc:
        logger.warning("[VieNeuTTS] ffmpeg atempo failed, using normal speed: %s", exc)
    return None


def encode_waveform_to_mp3(audio: Any, sample_rate: int = 48000, rate: Optional[str] = None) -> bytes:
    """Encode float waveform array to compact 48 kbps mono MP3 bytes."""
    wav, out_sr = _downsample_to_24k(np.asarray(audio, dtype=np.float32), sample_rate)
    if wav.size == 0:
        return b""
    pcm16 = (np.clip(wav, -1.0, 1.0) * 32767.0).astype(np.int16).tobytes()

    multiplier = _parse_rate_multiplier(rate)
    if abs(multiplier - 1.0) >= 0.02:
        stretched = _apply_tempo_ffmpeg(pcm16, out_sr, multiplier)
        if stretched:
            return stretched

    import lameenc

    encoder = lameenc.Encoder()
    encoder.set_bit_rate(VIENEU_TARGET_MP3_BITRATE)
    encoder.set_in_sample_rate(out_sr)
    encoder.set_channels(1)
    encoder.set_quality(5)
    return bytes(encoder.encode(pcm16) + encoder.flush())


def _infer_vieneu_sync(clean_text: str, voice: str, rate: Optional[str]) -> bytes:
    """Run serialized local VieNeu-TTS inference and return encoded MP3 bytes."""
    engine = _get_vieneu_engine()
    target_voice = voice or VIENEU_DEFAULT_VOICE
    sample_rate = int(getattr(engine, "sample_rate", 48000) or 48000)
    with _infer_lock:
        waveform = engine.infer(clean_text, voice=target_voice)
    return encode_waveform_to_mp3(waveform, sample_rate=sample_rate, rate=rate)


async def preload_vieneu_engine() -> bool:
    """Warm up the local VieNeu-TTS engine in a worker thread without blocking startup."""
    try:
        await asyncio.to_thread(_get_vieneu_engine)
        return True
    except Exception as exc:
        logger.warning("[VieNeuTTS] Background preload failed: %s", exc)
        return False


async def synthesize_vieneu_tts_detailed(
    text: str,
    voice: str = VIENEU_DEFAULT_VOICE,
    *,
    rate: Optional[str] = None,
    timeout: float = 20.0,
) -> Tuple[Optional[str], Optional[str], Optional[str]]:
    """Synthesize Vietnamese speech locally via VieNeu-TTS v3 Turbo using fixed voice Truc Ly."""
    clean_text = clean_text_for_tts(text)
    if not clean_text:
        return None, "TTS_INPUT_EMPTY", "Cleaned text is empty"
    if not re.search(r"[^\W_]", clean_text, re.UNICODE):
        return None, "TTS_INPUT_EMPTY", "Cleaned text has no speakable characters"

    effective_timeout = max(0.02, float(timeout))
    target_voice = voice or VIENEU_DEFAULT_VOICE
    try:
        mp3_bytes = await asyncio.wait_for(
            asyncio.to_thread(_infer_vieneu_sync, clean_text, target_voice, rate),
            timeout=effective_timeout,
        )
        if mp3_bytes and len(mp3_bytes) > 100:
            return base64.b64encode(mp3_bytes).decode("utf-8"), None, None
        return None, "TTS_AUDIO_EMPTY", f"VieNeuTTS returned {len(mp3_bytes)} bytes (voice={target_voice})"
    except asyncio.CancelledError:
        raise
    except asyncio.TimeoutError:
        detail = f"VieNeuTTS timed out after {effective_timeout:.1f}s (voice={target_voice})"
        logger.warning("[TTSService] %s", detail)
        return None, "TTS_TIMEOUT", detail
    except ImportError:
        return None, "TTS_PROVIDER_ERROR", "vieneu library not installed"
    except Exception as exc:
        detail = f"VieNeuTTS error: {type(exc).__name__}: {exc} (voice={target_voice})"
        logger.warning("[TTSService] %s", detail)
        return None, "TTS_PROVIDER_ERROR", detail
