"""Local VieNeu-TTS v3 Turbo provider for fixed Vietnamese female voice (Truc Ly)."""

import asyncio
import base64
import json
import logging
import pathlib
import re
import shutil
import subprocess
import threading
from typing import Any, Dict, List, Optional, Tuple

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
_preset_voices_cache: Optional[List[Dict[str, Any]]] = None


def _parse_voice_metadata(description: str) -> Tuple[str, str]:
    """Extract normalized gender and region tags from VieNeu voice description."""
    lower = (description or "").lower()
    gender = "female" if "nữ" in lower else ("male" if "nam" in lower else "unknown")
    parts = [part.strip().lower() for part in (description or "").split("·")]
    region_part = parts[1] if len(parts) > 1 else lower
    if "bắc" in region_part:
        region = "north"
    elif "trung" in region_part:
        region = "central"
    elif "nam" in region_part:
        region = "south"
    else:
        region = "unknown"
    return gender, region


def _default_fallback_voices() -> List[Dict[str, Any]]:
    return [
        {
            "id": VIENEU_DEFAULT_VOICE,
            "name": VIENEU_DEFAULT_VOICE,
            "description": "Nữ · Bắc · Phong cách tự nhiên",
            "gender": "female",
            "region": "north",
            "featured": 2,
            "provider": "vieneu",
        }
    ]


def list_vieneu_preset_voices() -> List[Dict[str, Any]]:
    """Dynamically load all preset voices bundled with VieNeu-TTS v3 Turbo."""
    global _preset_voices_cache
    if _preset_voices_cache is not None:
        return [dict(item) for item in _preset_voices_cache]

    try:
        import vieneu

        voices_path = pathlib.Path(vieneu.__file__).parent / "assets" / "voices_v3_turbo.json"
        raw = json.loads(voices_path.read_text(encoding="utf-8"))
        presets = raw.get("presets", raw) if isinstance(raw, dict) else {}
        if not isinstance(presets, dict) or not presets:
            _preset_voices_cache = _default_fallback_voices()
            return [dict(item) for item in _preset_voices_cache]

        items: List[Dict[str, Any]] = []
        for idx, (name, meta) in enumerate(presets.items()):
            desc = str(meta.get("description", "")).strip() if isinstance(meta, dict) else ""
            raw_feat = meta.get("featured") if isinstance(meta, dict) else None
            try:
                featured = int(raw_feat) if raw_feat is not None and int(raw_feat) > 0 else None
            except (TypeError, ValueError):
                featured = None
            gender, region = _parse_voice_metadata(desc)
            items.append({
                "id": str(name),
                "name": str(name),
                "description": desc,
                "gender": gender,
                "region": region,
                "featured": featured,
                "provider": "vieneu",
                "_order": idx,
            })

        items.sort(
            key=lambda v: (
                0 if v["id"] == VIENEU_DEFAULT_VOICE else 1,
                0 if v["featured"] is not None else 1,
                v["featured"] if v["featured"] is not None else 9999,
                v["_order"],
            )
        )
        cleaned = [{k: val for k, val in item.items() if k != "_order"} for item in items]
        _preset_voices_cache = cleaned or _default_fallback_voices()
    except Exception as exc:
        logger.warning("[VieNeuTTS] Failed to load voices_v3_turbo.json, using default fallback: %s", exc)
        _preset_voices_cache = _default_fallback_voices()

    return [dict(item) for item in _preset_voices_cache]


def is_valid_vieneu_voice(voice: Optional[str]) -> bool:
    """Return True if the given voice name exists in the installed VieNeu v3 Turbo catalog."""
    if not voice or not str(voice).strip():
        return False
    candidate = str(voice).strip()
    return any(item["id"] == candidate for item in list_vieneu_preset_voices())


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
