import asyncio
import base64
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.schemas.ai import ChatRequest
from app.services.ai.ai_chat_service import process_chat_request
from app.services.ai.tts_providers import synthesize_azure_speech_detailed, synthesize_edge_tts_detailed
from app.services.ai.tts_service import TTSService, tts_service


def test_voice_settings_uses_safe_zero_volume_and_standard_voices():
    settings = tts_service.get_voice_settings()
    assert settings["volume"] == "+0%"
    assert settings["vi_voice"] == "Trúc Ly"
    assert settings["en_voice"] == "en-US-JennyNeural"


def test_update_voice_settings_keeps_safe_zero_volume_for_edge_tts():
    updated = tts_service.update_voice_settings(volume="+35%")
    assert updated["volume"] == "+0%"


def test_clean_text_preserves_clean_vietnamese():
    cleaned = tts_service.clean_text_for_tts("Dạ vâng, Rora rất vui được phục vụ quý khách ạ!")
    assert "Rora" in cleaned or "Ro-ra" in cleaned
    assert "*" not in cleaned
    assert "#" not in cleaned


@pytest.mark.asyncio
async def test_edge_tts_uses_zero_volume_and_retries_same_voice():
    """EdgeTTS must always use volume='+0%' and must NOT swap HoaiMyNeural <-> NamMinhNeural on retry."""
    calls = []

    class FakeCommunicate:
        def __init__(self, text, voice, rate="+0%", volume="+0%"):
            calls.append({"text": text, "voice": voice, "rate": rate, "volume": volume})

        async def stream(self):
            if len(calls) == 1:
                raise RuntimeError("transient network error")
            yield {"type": "audio", "data": b"x" * 200}

    fake_edge_tts = MagicMock()
    fake_edge_tts.Communicate = FakeCommunicate

    with patch.dict("sys.modules", {"edge_tts": fake_edge_tts}):
        b64, err_code, err_detail = await synthesize_edge_tts_detailed(
            "Xin chào quý khách!",
            "vi-VN-HoaiMyNeural",
            rate="+0%",
            default_volume="+35%",
        )

    assert err_code is None
    assert err_detail is None
    assert b64 == base64.b64encode(b"x" * 200).decode("utf-8")
    assert len(calls) == 2
    assert calls[0]["voice"] == "vi-VN-HoaiMyNeural"
    assert calls[1]["voice"] == "vi-VN-HoaiMyNeural"
    assert calls[0]["volume"] == "+0%"
    assert calls[1]["volume"] == "+0%"


@pytest.mark.asyncio
async def test_failed_tts_is_not_cached(tmp_path):
    """Failed TTS must NEVER be stored in memory or on disk."""
    svc = TTSService(load_persisted=False)
    svc._cache_dir = str(tmp_path)

    with patch.object(
        svc,
        "_synthesize_vieneu_tts_detailed",
        new=AsyncMock(return_value=(None, "TTS_PROVIDER_ERROR", "vieneu failed")),
    ):
        result = await svc.synthesize_with_details(
            "Chào mừng quý khách đến khách sạn.",
            provider="vieneu",
            language="vi-VN",
        )

    assert result["audio_base64"] == ""
    assert result["error_code"] == "TTS_PROVIDER_ERROR"
    assert svc._memory_cache == {}
    assert list(tmp_path.glob("*.mp3")) == []


@pytest.mark.asyncio
async def test_redis_ai_cache_hit_auto_lang_prefers_cached_lang_code_or_reply():
    """With language='auto', Redis AI cache hit must prefer cached_ai['lang_code'] or detect from reply."""
    req = ChatRequest(prompt="wifi?", language="auto", session_id="test_auto_lang_cache_1")
    cached_payload = {
        "full_text": "Dạ, mật khẩu Wi-Fi của khách sạn là GrandHotel2026 ạ.",
        "lang_code": "vi-VN",
        "action": "conversation",
    }

    synth_mock = AsyncMock(return_value={"audio_base64": "", "mime_type": "audio/mp3", "provider_used": "edge"})
    with (
        patch(
            "app.services.cache.redis_service.redis_service.get_ai_cache",
            new=AsyncMock(return_value=cached_payload),
        ),
        patch("app.services.ai.ai_chat_service.tts_service.synthesize_with_details", new=synth_mock),
    ):
        resp = await process_chat_request(None, req)

    assert resp.model_used == "redis_cloud_cache"
    assert resp.lang_code == "vi-VN"
    assert resp.detected_language == "Tiếng Việt"
    synth_mock.assert_awaited_once()
    assert synth_mock.await_args.kwargs["language"] == "vi-VN"

    # Case 2: cached_ai omits lang_code -> must detect from reply (Vietnamese), not prompt ("wifi?")
    req2 = ChatRequest(prompt="wifi?", language="auto", session_id="test_auto_lang_cache_2")
    cached_payload_no_lang = {
        "full_text": "Dạ, mật khẩu Wi-Fi của khách sạn là GrandHotel2026 ạ.",
        "action": "conversation",
    }
    synth_mock_2 = AsyncMock(return_value={"audio_base64": "", "mime_type": "audio/mp3", "provider_used": "edge"})
    with (
        patch(
            "app.services.cache.redis_service.redis_service.get_ai_cache",
            new=AsyncMock(return_value=cached_payload_no_lang),
        ),
        patch("app.services.ai.ai_chat_service.tts_service.synthesize_with_details", new=synth_mock_2),
    ):
        resp2 = await process_chat_request(None, req2)

    assert resp2.model_used == "redis_cloud_cache"
    assert resp2.lang_code == "vi-VN"
    assert resp2.detected_language == "Tiếng Việt"
    synth_mock_2.assert_awaited_once()
    assert synth_mock_2.await_args.kwargs["language"] == "vi-VN"


@pytest.mark.asyncio
async def test_show_map_reply_has_no_pending_service_action(monkeypatch):
    from app.services.ai.ai_chat_service import concierge_graph
    from app.services.cache.redis_service import redis_service

    monkeypatch.setattr(redis_service, "get_ai_cache", AsyncMock(return_value=None))
    monkeypatch.setattr(redis_service, "set_ai_cache", AsyncMock())
    monkeypatch.setattr(concierge_graph, "ainvoke", AsyncMock(return_value={
        "action": "show_map", "destination_key": "infinity_pool", "response": "Hồ bơi ở tầng 5.",
    }))
    monkeypatch.setattr(tts_service, "synthesize_with_details", AsyncMock(return_value={
        "audio_base64": "", "mime_type": "audio/mp3",
    }))
    result = await process_chat_request(None, ChatRequest(
        prompt="Dẫn tôi tới hồ bơi", session_id="test_show_map_response",
    ))
    assert result.action == "show_map"
    assert result.destination_key == "infinity_pool"
    assert result.pending_service_action is None


@pytest.mark.asyncio
async def test_edge_tts_attempt_timeout_bounds_stalled_stream():
    """Per-attempt timeout must bound a stalled EdgeTTS stream without leaving callers hung."""
    class StalledCommunicate:
        def __init__(self, text, voice, rate="+0%", volume="+0%"):
            pass

        async def stream(self):
            await asyncio.Event().wait()
            yield {"type": "audio", "data": b"never"}

    fake_edge_tts = MagicMock()
    fake_edge_tts.Communicate = StalledCommunicate

    with patch.dict("sys.modules", {"edge_tts": fake_edge_tts}):
        b64, err_code, err_detail = await synthesize_edge_tts_detailed(
            "Dạ vâng ạ.",
            "vi-VN-HoaiMyNeural",
            attempt_timeout=0.05,
        )

    assert b64 is None
    assert err_code == "TTS_TIMEOUT"
    assert "attempt 3 timed out" in err_detail


@pytest.mark.asyncio
async def test_synthesize_with_details_cancels_orphaned_edge_task_on_timeout(tmp_path):
    """When wait_for times out and no other caller waits, inflight EdgeTTS task must be cancelled."""
    svc = TTSService(load_persisted=False)
    svc._cache_dir = str(tmp_path)
    cancelled_flag = False

    async def slow_edge(*args, **kwargs):
        nonlocal cancelled_flag
        try:
            await asyncio.sleep(2.0)
            return base64.b64encode(b"late" * 50).decode("utf-8"), None, None
        except asyncio.CancelledError:
            cancelled_flag = True
            raise

    with patch.object(svc, "_synthesize_edge_tts_detailed", new=slow_edge):
        res = await svc.synthesize_with_details(
            "Welcome to Aurora Grand Hotel.",
            provider="edge",
            language="en-US",
            timeout=0.05,
            allow_fallback=False,
        )
        await asyncio.sleep(0.02)

    assert res["error_code"] == "TTS_TIMEOUT"
    assert cancelled_flag is True
    assert svc._inflight_tasks == {}


@pytest.mark.asyncio
async def test_azure_speech_detailed_not_configured():
    with patch("app.services.ai.tts_providers.settings.AZURE_SPEECH_KEY", None):
        b64, err_code, err_detail = await synthesize_azure_speech_detailed(
            "Xin chào", "vi-VN-HoaiMyNeural", api_key=None
        )
    assert b64 is None
    assert err_code == "AZURE_NOT_CONFIGURED"


@pytest.mark.asyncio
async def test_azure_speech_detailed_success():
    fake_audio = b"fake_azure_audio_bytes_1234567890" * 10
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.content = fake_audio

    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            pass

        async def post(self, url, headers=None, content=None):
            assert "southeastasia.tts.speech.microsoft.com" in url
            assert headers["Ocp-Apim-Subscription-Key"] == "test_azure_key"
            assert "vi-VN-HoaiMyNeural" in content.decode("utf-8")
            return mock_resp

    with patch("httpx.AsyncClient", FakeAsyncClient):
        b64, err_code, err_detail = await synthesize_azure_speech_detailed(
            "Dạ vâng, em chào quý khách!",
            "vi-VN-HoaiMyNeural",
            api_key="test_azure_key",
            region="southeastasia",
        )

    assert err_code is None
    assert err_detail is None
    assert b64 == base64.b64encode(fake_audio).decode("utf-8")


@pytest.mark.asyncio
async def test_multi_endpoint_falls_back_to_azure_when_edge_slow(tmp_path):
    svc = TTSService(load_persisted=False)
    svc._cache_dir = str(tmp_path)

    async def hanging_edge(*args, **kwargs):
        await asyncio.sleep(5.0)
        return None, "TTS_TIMEOUT", "Edge timed out"

    fake_azure_audio = base64.b64encode(b"azure_singapore_jenny_fast" * 10).decode("utf-8")
    mock_azure = AsyncMock(return_value=(fake_azure_audio, None, None))

    with (
        patch("app.services.ai.tts_service.settings.AZURE_SPEECH_KEY", "valid_azure_key"),
        patch.object(svc, "_synthesize_edge_tts_detailed", new=hanging_edge),
        patch.object(svc, "_synthesize_azure_speech_detailed", new=mock_azure),
    ):
        res = await svc.synthesize_with_details(
            "What attractions are nearby?",
            language="en-US",
            timeout=10.0,
        )

    assert res["audio_base64"] == fake_azure_audio
    assert res["provider_used"] == "azure_speech"
    assert res["voice"] == "en-US-JennyNeural"
    mock_azure.assert_awaited_once()


@pytest.mark.asyncio
async def test_multi_endpoint_falls_back_to_azure_when_edge_fails_early(tmp_path):
    svc = TTSService(load_persisted=False)
    svc._cache_dir = str(tmp_path)

    async def failing_edge(*args, **kwargs):
        return None, "TTS_PROVIDER_ERROR", "NoAudioReceived"

    fake_azure_audio = base64.b64encode(b"azure_singapore_immediate_fallback" * 10).decode("utf-8")
    mock_azure = AsyncMock(return_value=(fake_azure_audio, None, None))

    with (
        patch("app.services.ai.tts_service.settings.AZURE_SPEECH_KEY", "valid_azure_key"),
        patch.object(svc, "_synthesize_edge_tts_detailed", new=failing_edge),
        patch.object(svc, "_synthesize_azure_speech_detailed", new=mock_azure),
    ):
        res = await svc.synthesize_with_details(
            "Please introduce yourself.",
            language="en-US",
            timeout=10.0,
        )

    assert res["audio_base64"] == fake_azure_audio
    assert res["provider_used"] == "azure_speech"
    assert res["voice"] == "en-US-JennyNeural"
    mock_azure.assert_awaited_once()


@pytest.mark.asyncio
async def test_vietnamese_routes_to_vieneu_truc_ly_and_caches(tmp_path):
    svc = TTSService(load_persisted=False)
    svc._cache_dir = str(tmp_path)
    fake_mp3 = base64.b64encode(b"ID3" + (b"\x11" * 240)).decode("utf-8")
    mock_vieneu = AsyncMock(return_value=(fake_mp3, None, None))

    with patch.object(svc, "_synthesize_vieneu_tts_detailed", new=mock_vieneu):
        first = await svc.synthesize_with_details(
            "Xin chào quý khách tại Aurora.",
            language="vi-VN",
            timeout=10.0,
        )
        second = await svc.synthesize_with_details(
            "Xin chào quý khách tại Aurora.",
            language="vi-VN",
            timeout=10.0,
        )

    assert first["audio_base64"] == fake_mp3
    assert first["voice"] == "Trúc Ly"
    assert first["provider_used"] == "vieneu"
    assert first["voice_policy"] == "fixed-female-v1"
    assert second["provider_used"] == "vieneu_cached"
    assert second["voice"] == "Trúc Ly"
    mock_vieneu.assert_awaited_once()


def test_vieneu_encode_waveform_to_mp3_returns_compact_mp3():
    import numpy as np
    from app.services.ai.vieneu_tts_provider import encode_waveform_to_mp3

    t = np.linspace(0, 0.5, 24000, dtype=np.float32)
    sine = 0.2 * np.sin(2 * np.pi * 440.0 * t)
    mp3 = encode_waveform_to_mp3(sine, sample_rate=48000, rate="+0%")
    assert isinstance(mp3, bytes)
    assert len(mp3) > 200


@pytest.mark.asyncio
async def test_tts_endpoint_bridges_legacy_hoaimy_voice_to_vieneu_truc_ly():
    from app.api.v1.endpoints.ai import synthesize_voice_speech
    from app.schemas.ai import TTSRequest

    fake_mp3 = base64.b64encode(b"ID3" + (b"\x22" * 240)).decode("utf-8")
    fake_res = {
        "audio_base64": fake_mp3,
        "mime_type": "audio/mp3",
        "provider_used": "vieneu_cached",
        "audio_url": "/static/audio_cache/test.mp3",
        "error_code": None,
        "error_detail": None,
        "voice": "Trúc Ly",
        "language": "vi-VN",
        "rate": "+0%",
        "voice_policy": "fixed-female-v1",
        "text": "Xin chào quý khách.",
    }
    with patch("app.api.v1.endpoints.ai.tts_service.synthesize_with_details", new=AsyncMock(return_value=fake_res)):
        resp = await synthesize_voice_speech(
            TTSRequest(text="Xin chào quý khách.", provider="edge", voice="vi-VN-HoaiMyNeural", language="vi-VN")
        )

    assert resp.audio_base64 == fake_mp3
    assert resp.voice == "vi-VN-HoaiMyNeural"
    assert resp.provider_used == "edge_cached"


def test_list_vieneu_preset_voices_loads_full_catalog():
    from app.services.ai.vieneu_tts_provider import is_valid_vieneu_voice, list_vieneu_preset_voices

    voices = list_vieneu_preset_voices()
    assert len(voices) >= 20
    assert voices[0]["id"] == "Trúc Ly"
    ids = {v["id"] for v in voices}
    assert "Thùy Dung" in ids
    assert "Ngọc Trân" in ids
    assert "Hải Đăng" in ids
    assert is_valid_vieneu_voice("Thùy Dung") is True
    assert is_valid_vieneu_voice("vi-VN-HoaiMyNeural") is False


@pytest.mark.asyncio
async def test_admin_can_update_persist_and_preview_any_vieneu_voice(tmp_path):
    svc = TTSService(load_persisted=False)
    svc._cache_dir = str(tmp_path / "cache")
    svc._config_file = str(tmp_path / "ai_voice_config.json")

    updated = svc.update_voice_settings(speech_rate=1.1, vi_voice="Thùy Dung")
    assert updated["vi_voice"] == "Thùy Dung"
    assert updated["en_voice"] == "en-US-JennyNeural"
    assert len(updated["available_vi_voices"]) >= 20

    # Reload from disk must restore Admin's chosen VieNeu voice
    reloaded = TTSService(load_persisted=False)
    reloaded._config_file = svc._config_file
    reloaded._load_voice_config_from_disk()
    assert reloaded.default_vi_voice == "Thùy Dung"

    # Invalid/legacy voice must be ignored and keep current configured voice
    after_invalid = reloaded.update_voice_settings(speech_rate=1.0, vi_voice="vi-VN-HoaiMyNeural")
    assert after_invalid["vi_voice"] == "Thùy Dung"

    # Previewing a different valid VieNeu voice via /tts must synthesize with that preview voice without changing default
    fake_mp3 = base64.b64encode(b"ID3" + (b"\x33" * 240)).decode("utf-8")
    mock_vieneu = AsyncMock(return_value=(fake_mp3, None, None))
    reloaded._cache_dir = str(tmp_path / "cache2")
    with patch.object(reloaded, "_synthesize_vieneu_tts_detailed", new=mock_vieneu):
        preview = await reloaded.synthesize_with_details(
            "Xin chào quý khách.",
            language="vi-VN",
            voice="Ngọc Trân",
            timeout=10.0,
        )

    assert preview["voice"] == "Ngọc Trân"
    assert reloaded.default_vi_voice == "Thùy Dung"
    assert mock_vieneu.await_args.args[1] == "Ngọc Trân"
