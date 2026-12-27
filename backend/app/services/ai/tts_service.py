"""AI Voice Concierge TTS orchestration, settings persistence, and multi-tier audio caching."""

import asyncio
import base64
import hashlib
import json
import logging
import os
import re
from typing import Any, Dict, Optional, Tuple

from app.core.config import settings
from .tts_providers import (
    clean_text_for_tts as _clean_text,
    common_warmup_phrases,
    is_vietnamese as _is_vi,
    rate_float_to_percentage as _rate_to_pct,
)
from .vieneu_tts_provider import (
    VIENEU_DEFAULT_VOICE,
    is_valid_vieneu_voice,
    list_vieneu_preset_voices,
    preload_vieneu_engine,
    synthesize_vieneu_tts_detailed,
)

logger = logging.getLogger(__name__)

VOICE_POLICY = "vieneu-v3-turbo-v1"


class TTSService:
    """One local VieNeu engine, with independent Vietnamese and English presets."""

    def __init__(self, load_persisted: bool = True):
        self.default_vi_voice = VIENEU_DEFAULT_VOICE
        self.default_en_voice = VIENEU_DEFAULT_VOICE
        self.current_rate = 0.85
        self.current_rate_str = self.rate_float_to_percentage(self.current_rate)
        self.default_volume: str = "+0%"

        self._memory_cache: Dict[str, str] = {}
        self._inflight_tasks: Dict[str, asyncio.Task] = {}
        self._inflight_waiters: Dict[str, int] = {}
        self._warmup_task: Optional[asyncio.Task] = None

        current_dir = os.path.dirname(os.path.abspath(__file__))
        self._cache_dir = os.path.join(current_dir, "..", "..", "..", "static", "audio_cache")
        try:
            os.makedirs(self._cache_dir, exist_ok=True)
        except Exception as e:
            logger.warning(f"[TTSService] Cannot create audio_cache dir: {e}")

        self._config_file = os.path.join(current_dir, "..", "..", "..", "data", "ai_voice_config.json")
        if load_persisted:
            self._load_voice_config_from_disk()

    def _load_voice_config_from_disk(self) -> None:
        try:
            if not os.path.isfile(self._config_file):
                return
            with open(self._config_file, "r", encoding="utf-8") as f:
                saved = json.load(f)
            if not isinstance(saved, dict):
                return
            saved_vi_voice = str(saved.get("vi_voice") or "").strip()
            if is_valid_vieneu_voice(saved_vi_voice):
                self.default_vi_voice = saved_vi_voice
            saved_en_voice = str(saved.get("en_voice") or "").strip()
            self.default_en_voice = saved_en_voice if is_valid_vieneu_voice(saved_en_voice) else self.default_vi_voice
            if saved.get("speech_rate") is not None:
                clamped = max(0.5, min(2.0, float(saved["speech_rate"])))
                self.current_rate = clamped
                self.current_rate_str = self.rate_float_to_percentage(clamped)
                settings.TTS_RATE = self.current_rate_str
            logger.info(
                f"[TTSService] Loaded voice settings from disk: vi_voice={self.default_vi_voice}, en_voice={self.default_en_voice}, "
                f"rate={self.current_rate}, volume={self.default_volume}"
            )
        except Exception as e:
            logger.warning(f"[TTSService] Failed to load voice config from disk: {e}")

    def _save_voice_config_to_disk(self) -> None:
        try:
            os.makedirs(os.path.dirname(self._config_file), exist_ok=True)
            payload = {
                "vi_voice": self.default_vi_voice,
                "en_voice": self.default_en_voice,
                "speech_rate": self.current_rate,
                "rate_percentage": self.current_rate_str,
                "volume": self.default_volume,
            }
            with open(self._config_file, "w", encoding="utf-8") as f:
                json.dump(payload, f, ensure_ascii=False, indent=2)
            logger.info(f"[TTSService] Saved voice settings to disk: {self._config_file}")
        except Exception as e:
            logger.error(f"[TTSService] Failed to save voice config to disk: {e}")

    clean_text_for_tts = staticmethod(_clean_text)
    rate_float_to_percentage = staticmethod(_rate_to_pct)
    is_vietnamese = staticmethod(_is_vi)

    def get_voice_settings(self) -> dict:
        """Lấy cấu hình giọng nói, tốc độ và danh sách giọng VieNeu khả dụng của robot."""
        return {
            "speech_rate": self.current_rate,
            "rate_percentage": self.current_rate_str,
            "vi_voice": self.default_vi_voice,
            "en_voice": self.default_en_voice,
            "volume": getattr(self, "default_volume", "+0%"),
            "available_vi_voices": list_vieneu_preset_voices(),
        }

    def update_voice_settings(
        self,
        speech_rate: Optional[float] = None,
        vi_voice: Optional[str] = None,
        en_voice: Optional[str] = None,
        volume: Optional[str] = None,
    ) -> dict:
        """Cập nhật tốc độ đọc, giọng VieNeu cho từng ngôn ngữ và âm lượng của robot trên toàn hệ thống."""
        clamped_rate = self.current_rate if speech_rate is None else max(0.5, min(2.0, float(speech_rate)))
        self.current_rate = clamped_rate
        rate_str = self.rate_float_to_percentage(clamped_rate)
        self.current_rate_str = rate_str
        settings.TTS_RATE = rate_str
        if vi_voice is not None and is_valid_vieneu_voice(vi_voice):
            self.default_vi_voice = str(vi_voice).strip()
        if en_voice is not None and is_valid_vieneu_voice(en_voice):
            self.default_en_voice = str(en_voice).strip()
        if volume is not None:
            # Gain is applied only on the playback device.
            self.default_volume = "+0%"
        self._save_voice_config_to_disk()
        logger.info(
            f"[TTSService] Cập nhật cấu hình giọng nói AI: rate={clamped_rate} ({rate_str}), "
            f"vi_voice={self.default_vi_voice}, en_voice={self.default_en_voice}, volume={self.default_volume}"
        )

        self.start_warmup()
        return self.get_voice_settings()

    def _resolve_voice_and_lang(self, clean_text: str, language: Optional[str], voice: Optional[str]) -> Tuple[str, str]:
        # The caller chooses a language for the whole turn, never per text chunk.
        from .llm_prompt_helpers import resolve_request_language, detect_bilingual_language
        _, lang_code = resolve_request_language(clean_text, language, detect_bilingual_language)
        english = lang_code == "en-US"
        default = self.default_en_voice if english else self.default_vi_voice
        target = str(voice).strip() if is_valid_vieneu_voice(voice) else default
        return target, "en" if english else "vi"

    def _resolve_rate(self, rate: Optional[str]) -> str:
        match = re.fullmatch(r"([+-]\d+)%", str(rate or ""))
        return self.rate_float_to_percentage(1 + int(match.group(1)) / 100) if match else self.current_rate_str

    @staticmethod
    def _get_cache_key(text: str, language: str, voice: str, rate: str = "+0%", volume: str = "+0%") -> str:
        raw = f"{VOICE_POLICY}:{language}:{voice}:{rate}:{volume}:{text.strip()}"
        return hashlib.md5(raw.encode("utf-8")).hexdigest()

    def _get_from_cache(self, cache_key: str) -> Optional[str]:
        if cache_key in self._memory_cache:
            return self._memory_cache[cache_key]
        disk_path = os.path.join(self._cache_dir, f"{cache_key}.mp3")
        if os.path.isfile(disk_path):
            try:
                with open(disk_path, "rb") as f:
                    data = f.read()
                if data and len(data) > 100:
                    b64 = base64.b64encode(data).decode("utf-8")
                    self._memory_cache[cache_key] = b64
                    return b64
            except Exception as e:
                logger.warning(f"[TTSService] Failed to read disk cache: {e}")
        return None

    def _save_to_cache(self, cache_key: str, audio_b64: str) -> None:
        if not audio_b64:
            return
        self._memory_cache[cache_key] = audio_b64
        disk_path = os.path.join(self._cache_dir, f"{cache_key}.mp3")
        try:
            with open(disk_path, "wb") as f:
                f.write(base64.b64decode(audio_b64))
        except Exception as e:
            logger.warning(f"[TTSService] Failed to write disk cache: {e}")

    def get_audio_cache_info(
        self,
        text: str,
        language: Optional[str] = None,
        voice: Optional[str] = None,
        rate: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Kiểm tra thông tin file audio đã lưu trong thư mục static/audio_cache.
        Trả về: {"exists": bool, "file_path": str, "audio_url": str, "file_size": int, "cache_key": str, "voice": str}
        """
        clean_text = self.clean_text_for_tts(text)
        if not clean_text:
            return {
                "exists": False,
                "file_path": "",
                "audio_url": "",
                "file_size": 0,
                "cache_key": "",
                "voice": "",
            }

        target_voice, lang_short = self._resolve_voice_and_lang(clean_text, language, voice)
        target_rate = self._resolve_rate(rate)
        target_volume = self.default_volume
        cache_key = self._get_cache_key(clean_text, lang_short, target_voice, target_rate, target_volume)
        disk_path = os.path.join(self._cache_dir, f"{cache_key}.mp3")

        exists = os.path.isfile(disk_path) and os.path.getsize(disk_path) > 100
        file_size = os.path.getsize(disk_path) if exists else 0
        audio_url = f"/static/audio_cache/{cache_key}.mp3" if exists else ""

        return {
            "exists": exists,
            "file_path": disk_path if exists else "",
            "audio_url": audio_url,
            "file_size": file_size,
            "cache_key": cache_key,
            "voice": target_voice,
        }

    async def pre_generate_audio_file(
        self,
        text: str,
        language: Optional[str] = None,
        voice: Optional[str] = None,
        rate: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Sinh trước file audio MP3 cho văn bản và lưu trực tiếp vào thư mục backend/static/audio_cache.
        """
        info = self.get_audio_cache_info(text, language=language, voice=voice, rate=rate)
        if info["exists"]:
            return info

        await self.synthesize(text, language=language, voice=voice, rate=rate, timeout=90.0)
        return self.get_audio_cache_info(text, language=language, voice=voice, rate=rate)

    @staticmethod
    def _ok_result(audio_b64: str, provider_used: str, audio_url: Optional[str] = None) -> Dict[str, Any]:
        return {
            "audio_base64": audio_b64,
            "mime_type": "audio/mp3",
            "provider_used": provider_used,
            "audio_url": audio_url or "",
            "error_code": None,
            "error_detail": None,
        }

    async def synthesize_with_details(
        self,
        text: str,
        provider: Optional[str] = None,
        voice: Optional[str] = None,
        language: Optional[str] = None,
        rate: Optional[str] = None,
        timeout: float = 18.0,
        cache_only: bool = False,
    ) -> Dict[str, Any]:
        """Synthesize locally. The legacy provider argument cannot override VieNeu."""
        clean_text = self.clean_text_for_tts(text)
        if not clean_text:
            logger.warning("[TTSService] TTS_INPUT_EMPTY: Input text is empty after cleaning")
            return {
                "audio_base64": "",
                "mime_type": "audio/mp3",
                "provider_used": "none",
                "audio_url": "",
                "error_code": "TTS_INPUT_EMPTY",
                "error_detail": "Input text is empty after cleaning",
            }

        target_rate = self._resolve_rate(rate)
        target_voice, lang_short = self._resolve_voice_and_lang(clean_text, language, voice)
        target_volume = self.default_volume

        cache_key = self._get_cache_key(clean_text, lang_short, target_voice, target_rate, target_volume)
        metadata = {
            "voice": target_voice,
            "language": "en-US" if lang_short == "en" else "vi-VN",
            "rate": target_rate,
            "voice_policy": VOICE_POLICY,
            "text": text,
        }
        cached_audio = self._get_from_cache(cache_key)
        audio_static_url = f"/static/audio_cache/{cache_key}.mp3"
        if cached_audio:
            logger.info(f"[TTSService Cache Hit] provider=vieneu len={len(clean_text)} voice={target_voice}")
            return {**self._ok_result(cached_audio, "vieneu_cached", audio_url=audio_static_url), **metadata}
        if cache_only:
            return {**metadata, "audio_base64": None, "mime_type": "audio/mp3"}

        last_error_code: Optional[str] = None
        last_error_detail: Optional[str] = None

        waiters = getattr(self, "_inflight_waiters", None)
        if waiters is None:
            waiters = {}
            self._inflight_waiters = waiters
        if float(timeout) < 2.0:
            effective_timeout = float(timeout)
            attempt_timeout = float(timeout)
        else:
            clean_len = len(clean_text)
            effective_timeout = max(float(timeout), min(35.0, clean_len * 0.12 + 12.0))
            attempt_timeout = max(8.0, effective_timeout - 2.0)

        inflight = None
        counted = False
        try:
            inflight = self._inflight_tasks.get(cache_key)
            if inflight is None or inflight.done():
                inflight = asyncio.create_task(
                    self._synthesize_and_cache_vieneu_tts_detailed(
                        clean_text, target_voice, target_rate, cache_key, attempt_timeout=attempt_timeout
                    )
                )
                self._inflight_tasks[cache_key] = inflight

            waiters[cache_key] = waiters.get(cache_key, 0) + 1
            counted = True
            audio_b64, err_code, err_detail = await asyncio.wait_for(
                asyncio.shield(inflight), timeout=effective_timeout
            )
            if audio_b64:
                return {**self._ok_result(audio_b64, "vieneu", audio_url=audio_static_url), **metadata}
            last_error_code = err_code or "TTS_AUDIO_EMPTY"
            last_error_detail = err_detail or f"vieneu returned no audio for voice={target_voice}"
        except asyncio.TimeoutError:
            last_error_code = "TTS_TIMEOUT"
            last_error_detail = f"vieneu timed out after {timeout:.2f}s (voice={target_voice})"
            logger.warning(f"[TTSService] {last_error_code}: {last_error_detail} len={len(clean_text)}")
        except Exception as e:
            last_error_code = "TTS_PROVIDER_ERROR"
            last_error_detail = f"vieneu exception: {type(e).__name__}: {e}"
            logger.warning(f"[TTSService] {last_error_code}: {last_error_detail}")
        finally:
            if counted:
                remaining_waiters = max(0, waiters.get(cache_key, 1) - 1)
                if remaining_waiters == 0:
                    waiters.pop(cache_key, None)
                    if inflight is not None and not inflight.done():
                        inflight.cancel()
                        if self._inflight_tasks.get(cache_key) is inflight:
                            self._inflight_tasks.pop(cache_key, None)
                else:
                    waiters[cache_key] = remaining_waiters

        final_error_code = last_error_code or "TTS_AUDIO_EMPTY"
        final_error_detail = last_error_detail or "TTS synthesis produced empty audio"
        logger.warning(f"[TTSService] Synthesis failed: code={final_error_code} detail={final_error_detail}")
        return {
            "audio_base64": "",
            "mime_type": "audio/mp3",
            "provider_used": "vieneu",
            "audio_url": "",
            "error_code": final_error_code,
            "error_detail": final_error_detail,
        }

    async def synthesize(
        self,
        text: str,
        provider: Optional[str] = None,
        voice: Optional[str] = None,
        language: Optional[str] = None,
        rate: Optional[str] = None,
        timeout: float = 18.0,
    ) -> Tuple[str, str, str]:
        """Tổng hợp giọng đọc từ văn bản kèm bộ đệm âm thanh siêu tốc."""
        res = await self.synthesize_with_details(
            text=text, provider=provider, voice=voice, language=language, rate=rate, timeout=timeout
        )
        return res["audio_base64"], res["mime_type"], res["provider_used"]

    async def _synthesize_and_cache_vieneu_tts_detailed(
        self,
        clean_text: str,
        voice: str,
        rate: str,
        cache_key: str,
        attempt_timeout: Optional[float] = None,
    ) -> Tuple[Optional[str], Optional[str], Optional[str]]:
        try:
            audio_b64, err_code, err_detail = await self._synthesize_vieneu_tts_detailed(
                clean_text,
                voice,
                rate=rate,
                timeout=attempt_timeout if attempt_timeout is not None else 20.0,
            )
            if audio_b64:
                self._save_to_cache(cache_key, audio_b64)
                return audio_b64, None, None
            return None, err_code, err_detail
        except asyncio.CancelledError:
            raise
        except Exception as e:
            logger.debug(f"[TTSService] VieNeuTTS single-flight task exception: {e}")
            return None, "TTS_PROVIDER_ERROR", f"{type(e).__name__}: {e}"
        finally:
            if self._inflight_tasks.get(cache_key) is asyncio.current_task():
                self._inflight_tasks.pop(cache_key, None)

    async def _synthesize_vieneu_tts_detailed(
        self, text: str, voice: str, rate: Optional[str] = None, timeout: float = 20.0
    ) -> Tuple[Optional[str], Optional[str], Optional[str]]:
        return await synthesize_vieneu_tts_detailed(
            text, voice, rate=rate, timeout=timeout
        )

    async def preload_vieneu(self) -> bool:
        """Warm up local VieNeu-TTS engine in background."""
        return await preload_vieneu_engine()

    async def synthesize_chunk(self, text: str, voice: Optional[str] = None, language: Optional[str] = None) -> bytes:
        """Streaming uses exactly the same voice policy, cache and timeout as regular speech."""
        result = await self.synthesize_with_details(text, voice=voice, language=language)
        return base64.b64decode(result["audio_base64"]) if result["audio_base64"] else b""

    def start_warmup(self) -> None:
        """Use one queue for startup and voice changes. Never keep a DB session open here."""
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        if self._warmup_task and not self._warmup_task.done():
            self._warmup_task.cancel()
        self._warmup_task = loop.create_task(self.warm_up_common_phrases())

    def common_speech(self):
        from .service_speech import service_speech

        prompts = [(text, lang) for text, lang, _ in common_warmup_phrases(
            self.default_vi_voice, self.default_en_voice
        )]
        prompts.extend(service_speech())
        return prompts

    async def warm_up_common_phrases(self) -> None:
        from .scenario_service import scenario_service

        if not await self.preload_vieneu():
            return
        prompts = self.common_speech()
        prompts.extend(scenario_service.fast_path_speech())
        await self.prepare_audio_cache(prompts)

    async def prepare_audio_cache(self, prompts):

        # Check the disk first. A bulk warmup must not queue hundreds of jobs ahead
        # of interactive calls or retain every MP3 in memory on a warm restart.
        generated = failed = cached = 0
        for phrase, lang in dict.fromkeys(prompts):
            try:
                if self.get_audio_cache_info(phrase, language=lang)["exists"]:
                    cached += 1
                    continue
                while self._inflight_tasks:
                    await asyncio.sleep(0.2)
                result = await self.pre_generate_audio_file(phrase, language=lang)
                if result["exists"]:
                    generated += 1
                else:
                    failed += 1
                await asyncio.sleep(0.1)
            except Exception:
                failed += 1
                logger.exception("VieNeu audio warmup failed for language %s", lang)
        logger.info("VieNeu warmup finished: %d generated, %d failed", generated, failed)
        return {"newly_generated": generated, "already_cached": cached, "failed": failed}


tts_service = TTSService()
