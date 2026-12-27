import asyncio
import base64
from unittest.mock import AsyncMock, patch

import pytest

from app.schemas.ai import ChatRequest
from app.services.ai.ai_chat_service import process_chat_request
from app.services.ai.tts_service import TTSService, tts_service


def test_voice_settings_uses_safe_zero_volume_and_standard_voices():
    settings = TTSService(load_persisted=False).get_voice_settings()
    assert settings["volume"] == "+0%"
    assert settings["speech_rate"] == 0.85
    assert settings["rate_percentage"] == "-15%"
    assert settings["vi_voice"] == "Trúc Ly"
    assert settings["en_voice"] == "Trúc Ly"


def test_update_voice_settings_keeps_safe_zero_volume(tmp_path):
    svc = TTSService(load_persisted=False)
    svc._config_file = str(tmp_path / "voices.json")
    updated = svc.update_voice_settings(volume="+35%")
    assert updated["volume"] == "+0%"
    assert updated["speech_rate"] == 0.85
    svc.update_voice_settings(speech_rate=0.9)
    assert svc.update_voice_settings(en_voice="Hải Đăng")["rate_percentage"] == "-10%"


def test_clean_text_preserves_clean_vietnamese():
    cleaned = tts_service.clean_text_for_tts("Dạ vâng, Rora rất vui được phục vụ quý khách ạ!")
    assert "Rora" in cleaned or "Ro-ra" in cleaned
    assert "*" not in cleaned
    assert "#" not in cleaned


@pytest.mark.asyncio
async def test_english_legacy_request_uses_vieneu_and_cache_is_language_specific(tmp_path):
    svc = TTSService(load_persisted=False)
    svc._cache_dir = str(tmp_path)
    audio = base64.b64encode(b"ID3" + b"0" * 240).decode()
    synth = AsyncMock(return_value=(audio, None, None))
    with patch.object(svc, "_synthesize_vieneu_tts_detailed", synth):
        first = await svc.synthesize_with_details(
            "Aurora", language="en-US", provider="edge", voice="en-US-JennyNeural"
        )
        cached = await svc.synthesize_with_details("Aurora", language="en")
        other = await svc.synthesize_with_details("Aurora", language="vi")
    assert first["provider_used"] == other["provider_used"] == "vieneu"
    assert first["voice"] == other["voice"] == "Trúc Ly"
    assert first["language"] == "en-US"
    assert first["rate"] == "-15%"
    assert cached["provider_used"] == "vieneu_cached"
    assert cached["audio_url"] == first["audio_url"] != other["audio_url"]
    assert svc.get_audio_cache_info("Aurora", language="en-US", rate="-015%")["audio_url"] == first["audio_url"]
    assert synth.await_count == 2
    assert len(list(tmp_path.glob("*.mp3"))) == 2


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

    synth_mock = AsyncMock(return_value={"audio_base64": "", "mime_type": "audio/mp3", "provider_used": "vieneu"})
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
    synth_mock_2 = AsyncMock(return_value={"audio_base64": "", "mime_type": "audio/mp3", "provider_used": "vieneu"})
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
async def test_synthesize_with_details_cancels_orphaned_vieneu_task_on_timeout(tmp_path):
    """When wait_for times out and no other caller waits, inflight VieNeu task must be cancelled."""
    svc = TTSService(load_persisted=False)
    svc._cache_dir = str(tmp_path)
    cancelled_flag = False

    async def slow_vieneu(*args, **kwargs):
        nonlocal cancelled_flag
        try:
            await asyncio.sleep(2.0)
            return base64.b64encode(b"late" * 50).decode("utf-8"), None, None
        except asyncio.CancelledError:
            cancelled_flag = True
            raise

    with patch.object(svc, "_synthesize_vieneu_tts_detailed", new=slow_vieneu):
        res = await svc.synthesize_with_details(
            "Welcome to Aurora Grand Hotel.",
            provider="edge",
            language="en-US",
            timeout=0.05,
        )
        await asyncio.sleep(0.02)

    assert res["error_code"] == "TTS_TIMEOUT"
    assert cancelled_flag is True
    assert svc._inflight_tasks == {}


@pytest.mark.asyncio
async def test_english_failure_returns_error_without_switching_provider(tmp_path):
    svc = TTSService(load_persisted=False)
    svc._cache_dir = str(tmp_path)
    synth = AsyncMock(return_value=(None, "TTS_PROVIDER_ERROR", "inference failed"))
    with patch.object(svc, "_synthesize_vieneu_tts_detailed", synth):
        result = await svc.synthesize_with_details("Welcome!", language="en-US")
    assert result["provider_used"] == "vieneu"
    assert result["error_code"] == "TTS_PROVIDER_ERROR"
    assert not result["audio_base64"]
    synth.assert_awaited_once()


def test_migrate_legacy_english_voice_on_load(tmp_path):
    path = tmp_path / "voices.json"
    path.write_text('{"vi_voice":"Thùy Dung", "en_voice":"en-US-JennyNeural"}', encoding="utf-8")
    svc = TTSService(load_persisted=False)
    svc._config_file = str(path)
    svc._load_voice_config_from_disk()
    assert svc.default_en_voice == svc.default_vi_voice == "Thùy Dung"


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
    assert first["voice_policy"] == "vieneu-v3-turbo-v1"
    assert second["provider_used"] == "vieneu_cached"
    assert second["voice"] == "Trúc Ly"
    mock_vieneu.assert_awaited_once()


@pytest.mark.parametrize("rate, expected_seconds", [("-20%", 2.5), ("+25%", 1.6)])
def test_vieneu_applies_speech_rate_without_external_executable(rate, expected_seconds):
    from io import BytesIO

    import av
    import numpy as np
    from app.services.ai.vieneu_tts_provider import encode_waveform_to_mp3

    t = np.arange(48000) / 24000
    audio = encode_waveform_to_mp3(0.2 * np.sin(2 * np.pi * 440 * t), sample_rate=24000, rate=rate)
    with av.open(BytesIO(audio), format="mp3") as decoded:
        duration = sum(frame.samples / frame.sample_rate for frame in decoded.decode(audio=0))
    assert duration == pytest.approx(expected_seconds, abs=0.1)


def test_vieneu_encode_waveform_to_mp3_returns_compact_mp3():
    import numpy as np
    from app.services.ai.vieneu_tts_provider import encode_waveform_to_mp3

    t = np.linspace(0, 0.5, 24000, dtype=np.float32)
    sine = 0.2 * np.sin(2 * np.pi * 440.0 * t)
    mp3 = encode_waveform_to_mp3(sine, sample_rate=48000, rate="+0%")
    assert isinstance(mp3, bytes)
    assert len(mp3) > 200


@pytest.mark.asyncio
async def test_tts_endpoint_reports_actual_vieneu_voice_to_legacy_clients():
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
        "voice_policy": "vieneu-v3-turbo-v1",
        "text": "Xin chào quý khách.",
    }
    with patch("app.api.v1.endpoints.ai.tts_service.synthesize_with_details", new=AsyncMock(return_value=fake_res)):
        resp = await synthesize_voice_speech(
            TTSRequest(text="Xin chào quý khách.", provider="edge", voice="vi-VN-HoaiMyNeural", language="vi-VN")
        )

    assert resp.audio_base64 == fake_mp3
    assert resp.voice == "Trúc Ly"
    assert resp.provider_used == "vieneu_cached"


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
async def test_admin_can_update_persist_and_preview_any_vieneu_voice(tmp_path, monkeypatch):
    monkeypatch.setattr(TTSService, "warm_up_common_phrases", AsyncMock())
    svc = TTSService(load_persisted=False)
    svc._cache_dir = str(tmp_path / "cache")
    svc._config_file = str(tmp_path / "ai_voice_config.json")

    updated = svc.update_voice_settings(speech_rate=1.1, vi_voice="Thùy Dung", en_voice="Hải Đăng")
    assert updated["vi_voice"] == "Thùy Dung"
    assert updated["en_voice"] == "Hải Đăng"
    assert len(updated["available_vi_voices"]) >= 20

    # Reload from disk must restore Admin's chosen VieNeu voice
    reloaded = TTSService(load_persisted=False)
    reloaded._config_file = svc._config_file
    reloaded._load_voice_config_from_disk()
    assert reloaded.default_vi_voice == "Thùy Dung"
    assert reloaded.default_en_voice == "Hải Đăng"

    # Invalid/legacy voice must be ignored and keep current configured voice
    after_invalid = reloaded.update_voice_settings(speech_rate=1.0, vi_voice="vi-VN-HoaiMyNeural")
    assert after_invalid["vi_voice"] == "Thùy Dung"
    assert after_invalid["en_voice"] == "Hải Đăng"

    # Previewing a different valid VieNeu voice via /tts must synthesize with that preview voice without changing default
    fake_mp3 = base64.b64encode(b"ID3" + (b"\x33" * 240)).decode("utf-8")
    mock_vieneu = AsyncMock(return_value=(fake_mp3, None, None))
    reloaded._cache_dir = str(tmp_path / "cache2")
    with patch.object(reloaded, "_synthesize_vieneu_tts_detailed", new=mock_vieneu):
        english = await reloaded.synthesize_with_details("Welcome.", language="en-US")
        assert english["voice"] == "Hải Đăng"
        assert mock_vieneu.await_args.args[1] == "Hải Đăng"
        preview_en = await reloaded.synthesize_with_details("Hello.", language="en-US", voice="Ngọc Trân")
        assert preview_en["voice"] == "Ngọc Trân"
        assert reloaded.default_en_voice == "Hải Đăng"
        preview = await reloaded.synthesize_with_details(
            "Xin chào quý khách.",
            language="vi-VN",
            voice="Ngọc Trân",
            timeout=10.0,
        )

    assert preview["voice"] == "Ngọc Trân"
    assert reloaded.default_vi_voice == "Thùy Dung"
    assert mock_vieneu.await_args.args[1] == "Ngọc Trân"


@pytest.mark.asyncio
async def test_admin_and_kiosk_reuse_final_bilingual_fast_path_audio(tmp_path, monkeypatch):
    from app.services.ai.concierge_router_nodes import ensure_followup_question
    from app.services.ai.scenario_matcher import scenario_speech_texts
    from app.services.ai.scenario_service import ScenarioService, _build_orm_from_seed

    scenarios = ScenarioService()
    seed = {
        "id": "test-wifi", "title": "Wifi", "category": "faq",
        "match_keywords": ["wifi"], "response_vi": "Có wifi miễn phí.", "response_en": "WiFi is free.",
    }
    scenarios.reload_cache_sync([seed])
    svc = TTSService(load_persisted=False)
    svc._cache_dir = str(tmp_path)
    audio = base64.b64encode(b"ID3" + b"1" * 160).decode()
    synth = AsyncMock(return_value=(audio, None, None))
    monkeypatch.setattr(svc, "_synthesize_vieneu_tts_detailed", synth)
    monkeypatch.setattr("app.services.ai.scenario_service.tts_service", svc)
    item = _build_orm_from_seed(seed)
    await scenarios.pre_generate_scenario_audio(item)
    status = scenarios.attach_audio_status(item)
    assert status["has_audio_vi"] and status["has_audio_en"]
    assert (await svc.prepare_audio_cache(scenarios.fast_path_speech()))["already_cached"] == 2

    for lang, suffix in (("vi-VN", "vi"), ("en-US", "en")):
        reply, _, _, action, _ = scenarios.match_fast_path("wifi", lang)
        final = ensure_followup_question(reply, action=action, lang_code=lang)
        assert final != seed[f"response_{suffix}"]
        hit = await svc.synthesize_with_details(final, language=lang, cache_only=True)
        assert hit["provider_used"] == "vieneu_cached"
        assert hit["audio_url"] == status[f"audio_url_{suffix}"]
        miss = await svc.synthesize_with_details(final, language=lang, rate="+0%", cache_only=True)
        assert not miss["audio_base64"]
    assert synth.await_count == 2
    assert not scenario_speech_texts({**seed, "action_type": "current_time"})
    assert scenario_speech_texts({**seed, "id": "scn-aurora-address"})["vi-VN"] == seed["response_vi"]


@pytest.mark.asyncio
@pytest.mark.parametrize("question,lang", [
    ("Cho tôi gọi món", "vi-VN"), ("Can I order food?", "en-US"), ("Please open the menu", "en-US"),
])
async def test_kiosk_menu_never_waits_for_catalog_llm_or_cold_synthesis(question, lang, tmp_path, monkeypatch):
    from app.api.v1.endpoints.ai import chat_with_robot
    from app.services.ai.service_speech import service_prompt, service_speech
    from app.services.ai.session_manager import session_manager

    svc = TTSService(load_persisted=False)
    svc._cache_dir = str(tmp_path)
    synth = AsyncMock(side_effect=AssertionError("Unexpected synthesis"))
    llm = AsyncMock(side_effect=AssertionError("Unexpected LLM call"))
    monkeypatch.setattr(svc, "_synthesize_vieneu_tts_detailed", synth)
    monkeypatch.setattr("app.services.ai.ai_chat_service.tts_service", svc)
    monkeypatch.setattr("app.services.ai.concierge_graph.ollama_service.generate_response", llm)
    monkeypatch.setattr(session_manager, "add_turn", lambda *args, **kwargs: None)
    monkeypatch.chdir(tmp_path)
    db = AsyncMock()
    prompt = service_prompt("food_menu", lang)
    assert (prompt, lang) in set(service_speech())
    req = ChatRequest(prompt=question, session_id=f"cold-menu-{lang}", audio_mode="cached")
    cold = await chat_with_robot(req, db)
    assert cold.action == "open_food_menu" and cold.response == prompt
    assert cold.speech_audio["text"] == prompt and not cold.speech_audio["audio_base64"]

    audio = base64.b64encode(b"ID3" + b"1" * 160).decode()
    svc._save_to_cache(svc.get_audio_cache_info(prompt, language=lang)["cache_key"], audio)
    req.session_id = f"ready-menu-{lang}"
    ready = await chat_with_robot(req, db)
    assert ready.audio_base64 is None and ready.speech_audio["audio_base64"] == audio
    assert ready.model_used in ("service_fsm", "scenario_fast_path")
    llm.assert_not_awaited()
    synth.assert_not_awaited()
    db.execute.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("lang", ["vi-VN", "en-US"])
@pytest.mark.parametrize("action,menu,vi,en", [
    ("room_service", "food_menu", "gọi món", "food menu"),
    ("room_service", "room_service", "dịch vụ phòng", "room service"),
    ("maintenance", "maintenance", "menu bảo trì", "maintenance menu"),
    ("bellman", "bellman", "menu hành lý", "luggage services"),
])
async def test_verified_room_opens_menu_with_prewarmed_audio(action, menu, vi, en, lang, monkeypatch):
    from app.services.ai.concierge_graph import service_fsm_node
    from app.services.ai.service_speech import service_speech
    from app.services.ai.session_manager import session_manager

    monkeypatch.setattr(session_manager, "_sessions", {})
    session_manager.set_room_authenticated("menu-test", "302", None)
    prompt = vi if lang == "vi-VN" else en
    result = await service_fsm_node({
        "session_id": "menu-test", "action": action, "lang_code": lang,
        "prompt": prompt, "items": prompt,
    })
    assert result["trigger_menu"] == menu
    assert result["room_number"] == result["target_room_number"] == "302"
    assert (result["response"], lang) in set(service_speech())


@pytest.mark.asyncio
async def test_browse_shortcut_still_checks_products_and_quoted_offers():
    from unittest.mock import MagicMock
    from app.services.ai.catalog_match import resolve_catalog_request

    result = MagicMock()
    result.mappings.return_value.all.return_value = []
    db = AsyncMock()
    db.execute.return_value = result
    for prompt in ("Mở menu sửa chữa", "Tôi muốn đặt dịch vụ", "Cho tôi gọi đồ ăn", "Please open the menu"):
        assert await resolve_catalog_request(db, prompt) is None
    db.execute.assert_not_awaited()
    await resolve_catalog_request(db, "Cho tôi gọi món phở bò")
    await resolve_catalog_request(db, "Order food and coffee")
    previous = {"offers": [["dining", "a", 100, "goi mon", ""]], "qty": 1}
    assert (await resolve_catalog_request(db, "Gọi món", previous_choice=previous))["reason"] == "unavailable"
    assert db.execute.await_count == 3


@pytest.mark.asyncio
@pytest.mark.parametrize("language", ["vi-VN", "en-US"])
async def test_wakeup_service_asks_only_for_the_missing_detail(language):
    from app.services.ai.concierge_graph import service_fsm_node
    from app.services.ai.service_speech import room_number_prompt, service_prompt, service_speech

    state = {"session_id": "wakeup-menu-test", "lang_code": language, "action": "wake_up"}
    ask_time = await service_fsm_node(state)
    ask_room = await service_fsm_node({**state, "items": "06:30"})
    assert ask_time["waiting_for_wakeup_time"] and ask_time["response"] == service_prompt("wake_up", language)
    assert ask_room["missing_room_number"] and ask_room["response"] == room_number_prompt("wake_up", language)
    for result in (ask_time, ask_room):
        assert (result["response"], language) in set(service_speech())


def test_menu_commands_select_the_right_cached_language():
    from app.services.ai.speech_language import detect_turn_language

    for prompt in ("Open menu", "Can I order a meal?", "Order food"):
        assert detect_turn_language(prompt, "vi-VN")[1] == "en-US"
    assert detect_turn_language("Tôi muốn mở menu", "en-US")[1] == "vi-VN"
