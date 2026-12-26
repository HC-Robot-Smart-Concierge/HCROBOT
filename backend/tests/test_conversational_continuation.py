import pytest
from app.services.ai.session_manager import session_manager
from app.services.ai.ai_chat_service import _detect_destination_poi, get_dynamic_suggested_prompts
from app.services.ai.scenario_service import scenario_service
from app.services.ai.ollama_service import ollama_service
from app.services.ai.gemini_service import gemini_service


class TestConversationalContinuation:
    """Unit tests for Dynamic Conversational Continuation and Demographics Context."""

    def test_session_manager_topic_and_destination_memory(self):
        session_id = "test_continuation_session_01"
        session_manager.reset_session(session_id)

        session_manager.set_active_topic(session_id, "infinity_pool", "pool")
        assert session_manager.get_active_topic(session_id) == "infinity_pool"
        assert session_manager.get_last_destination_key(session_id) == "pool"

        session_manager.reset_session(session_id)

    def test_multi_turn_affirmation_poi_detection(self):
        session_id = "test_continuation_session_02"
        session_manager.reset_session(session_id)

        # Store pool as last proposed destination
        session_manager.set_active_topic(session_id, "infinity_pool", "pool")

        # Guest replies "Có, chỉ đường đi"
        detected_poi = _detect_destination_poi("Có, chỉ đường đi", session_id=session_id)
        assert detected_poi == "pool"

        # Guest replies "dẫn đường"
        detected_poi = _detect_destination_poi("dẫn đường giúp em", session_id=session_id)
        assert detected_poi == "pool"

        session_manager.reset_session(session_id)

    def test_dynamic_suggested_prompts_generation(self):
        # Pool facility suggestions
        chips_pool = get_dynamic_suggested_prompts(
            prompt="hồ bơi ở đâu",
            reply="Hồ bơi vô cực nằm ở Tầng 5.",
            action="guide_to_destination",
            destination_key="pool",
            lang_code="vi-VN",
            age_group="young_adult",
            gender="female",
        )
        assert len(chips_pool) >= 2
        assert any("bản đồ" in c.lower() or "đường" in c.lower() or "tầng 5" in c.lower() for c in chips_pool)

        # English language suggestions
        chips_en = get_dynamic_suggested_prompts(
            prompt="where is the gym",
            reply="The fitness center is on Floor 4.",
            action="guide_to_destination",
            destination_key="gym",
            lang_code="en-US",
            age_group="young_adult",
            gender="male",
        )
        assert len(chips_en) >= 2
        assert any("gym" in c.lower() or "map" in c.lower() or "direction" in c.lower() for c in chips_en)

    def test_fast_path_scenario_appends_continuation_hook(self):
        original_cache = list(scenario_service._cache)
        try:
            scenario_service.reload_cache_sync(
                [
                    {
                        "id": "fp_pool",
                        "title": "Hồ bơi vô cực",
                        "match_keywords": ["hồ bơi ở đâu", "be boi o dau"],
                        "match_type": "contains",
                        "response_vi": "Hồ bơi vô cực nằm ở Tầng 5, mở cửa từ 06:00 đến 21:00.",
                        "response_en": "The infinity pool is on Floor 5, open from 06:00 to 21:00.",
                        "category": "facility",
                        "is_fast_path": True,
                        "is_active": True,
                        "priority": 100,
                    }
                ]
            )

            match = scenario_service.match_fast_path("hồ bơi ở đâu", "vi-VN")
            assert match is not None
            response_text = match[0]
            assert "Tầng 5" in response_text
            assert "Quý khách có muốn" in response_text or "chỉ đường" in response_text
        finally:
            scenario_service.reload_cache_sync(original_cache)

    def test_system_prompt_injects_guest_profile_and_continuation_rule(self):
        # Ollama system prompt
        prompt_vi = ollama_service._build_system_prompt(
            lang_code="vi-VN",
            age_group="young_adult",
            gender="female",
        )
        assert "[Hồ sơ khách]" in prompt_vi
        assert "young_adult" in prompt_vi
        assert "female" in prompt_vi
        assert "CONVERSATIONAL CONTINUATION" in prompt_vi

        # Gemini system prompt
        prompt_en = gemini_service._build_system_prompt(
            lang_code="en-US",
            age_group="senior",
            gender="male",
        )
        assert "[Guest Profile]" in prompt_en
        assert "senior" in prompt_en
        assert "male" in prompt_en
        assert "CONVERSATIONAL ENGAGEMENT" in prompt_en


class TestFastPathWorkflowRagAlignment:
    """Regression tests ensuring Workflow, Fast-Path, Scenarios, and RAG/DB do not conflict."""

    @pytest.mark.asyncio
    async def test_explicit_feedback_and_no_more_help_return_show_feedback_action(self):
        from app.services.ai.concierge_router_nodes import ensure_followup_question, fast_path_node

        for prompt in (
            "Tôi muốn đánh giá dịch vụ",
            "Mở bảng đánh giá",
            "I want to leave feedback",
            "Không cần hỗ trợ nữa ạ",
            "No thanks",
        ):
            res = await fast_path_node({"prompt": prompt, "session_id": "test_fb_align"})
            assert res["fast_path_hit"] is True
            assert res["action"] == "show_feedback"
            assert res["trigger_menu"] == "feedback"
            assert res["destination_key"] is None
            assert ensure_followup_question(res["response"], action=res["action"]) == res["response"]

    def test_thanks_scenario_does_not_hijack_multi_intent_queries(self):
        from app.services.ai.scenario_matcher import match_fast_path_scenarios

        scenarios = [
            {
                "id": "scn-thanks",
                "title": "Thanks",
                "match_keywords": ["cảm ơn", "thank you"],
                "match_type": "keyword",
                "response_vi": "Dạ không có gì ạ!",
                "action_type": "none",
                "is_fast_path": True,
                "is_active": True,
                "priority": 95,
            },
            {
                "id": "scn-pool",
                "title": "Pool",
                "match_keywords": ["hồ bơi"],
                "match_type": "keyword",
                "response_vi": "Hồ bơi ở tầng 5 ạ.",
                "action_type": "show_map",
                "action_payload": {"destination_key": "infinity_pool"},
                "is_fast_path": True,
                "is_active": True,
                "priority": 85,
            },
        ]

        pure_thanks = match_fast_path_scenarios(scenarios, "Cảm ơn em", "vi-VN")
        assert pure_thanks is not None
        assert "không có gì" in pure_thanks[0].lower()

        mixed_nav = match_fast_path_scenarios(scenarios, "Cảm ơn, cho hỏi hồ bơi ở đâu?", "vi-VN")
        assert mixed_nav is not None
        assert mixed_nav[3] == "show_map"
        assert "tầng 5" in mixed_nav[0].lower()

        mixed_fb = match_fast_path_scenarios(scenarios, "Cảm ơn, cho tôi đánh giá dịch vụ", "vi-VN")
        assert mixed_fb is None

    def test_facility_ads_respect_operational_faq_and_custom_admin_scenarios(self):
        from types import SimpleNamespace
        from app.services.ai import ollama_fast_path
        from app.services.rag import facility_ads_sync

        original_ads = list(facility_ads_sync._ACTIVE_FACILITY_ADS_CACHE)
        original_scenarios = list(scenario_service._cache)
        try:
            facility_ads_sync.set_facility_ads_cache([
                SimpleNamespace(
                    id="AD-TEST-SPA",
                    title="Spa Herbal Promo",
                    title_en="Spa Herbal Promo",
                    description="Giảm 20% gói massage thảo mộc.",
                    description_en="20% off herbal massage.",
                    facility_key="spa",
                    media_type="IMAGE",
                    media_url="/images/spa.jpg",
                    thumbnail_url="/images/spa.jpg",
                    is_active=True,
                ),
            ])
            # Operational FAQ (hours / price / free) must NOT be hijacked by ad fast-path.
            assert facility_ads_sync.match_facility_ads_fast_path("Spa mở cửa mấy giờ?", "vi-VN") is None
            assert facility_ads_sync.match_facility_ads_fast_path("Spa giá bao nhiêu tiền?", "vi-VN") is None
            assert facility_ads_sync.match_facility_ads_fast_path("What are spa opening hours?", "en-US") is None

            # Promo query still matches facility ads when no custom admin override exists.
            promo_hit = facility_ads_sync.match_facility_ads_fast_path("Spa có ưu đãi gì?", "vi-VN")
            assert promo_hit is not None
            assert "Giảm 20%" in promo_hit[0]

            # Admin-edited custom scenario takes precedence over facility ad fast-path.
            scenario_service.reload_cache_sync([
                {
                    "id": "custom-spa-promo",
                    "title": "Admin Custom Spa",
                    "match_keywords": ["spa có ưu đãi gì"],
                    "match_type": "keyword",
                    "response_vi": "Ưu đãi riêng của Admin: Giảm 35% cho khách lưu trú.",
                    "action_type": "none",
                    "is_fast_path": True,
                    "is_active": True,
                    "is_custom_edited": True,
                    "priority": 90,
                }
            ])
            custom_hit = ollama_fast_path.check_fast_path_full(
                "Spa có ưu đãi gì?", "vi-VN", ollama_service.detect_language
            )
            assert custom_hit is not None
            assert "Giảm 35%" in custom_hit[0]
        finally:
            facility_ads_sync._ACTIVE_FACILITY_ADS_CACHE = original_ads
            scenario_service.reload_cache_sync(original_scenarios)

    @pytest.mark.asyncio
    async def test_ollama_respects_allow_fast_path_false_when_rag_empty(self, monkeypatch):
        from unittest.mock import AsyncMock
        from app.core.config import settings

        called_fast = False

        def fail_if_called(*args, **kwargs):
            nonlocal called_fast
            called_fast = True
            return ("STALE FAST PATH", "Tiếng Việt", "vi-VN")

        monkeypatch.setattr(ollama_service, "check_fast_path", fail_if_called)
        monkeypatch.setattr(settings, "LLM_PROVIDER", "ollama")
        monkeypatch.setattr(ollama_service, "_ollama_offline_until", 0)
        ollama_chat = AsyncMock(return_value={"message": {"content": "LLM reply"}})
        monkeypatch.setattr(ollama_service._client, "chat", ollama_chat)

        reply, _, _ = await ollama_service.generate_response(
            prompt="Xin chào",
            rag_context="",
            language="vi-VN",
            allow_fast_path=False,
        )
        assert called_fast is False
        assert "LLM reply" in reply
        ollama_chat.assert_awaited_once()

    @pytest.mark.asyncio
    async def test_sync_facility_ads_triggers_chroma_reindex_on_change(self, tmp_path, monkeypatch):
        from types import SimpleNamespace
        from unittest.mock import AsyncMock
        from app.services.rag import facility_ads_sync, obsidian_service as obs_mod

        vi_file = tmp_path / "hotel_facilities_floor_layout_vi.md"
        en_file = tmp_path / "hotel_facilities_floor_layout_rag.md"
        vi_file.write_text("# Facilities VI\n", encoding="utf-8")
        en_file.write_text("# Facilities EN\n", encoding="utf-8")

        ad = SimpleNamespace(
            id="AD-SYNC-1",
            title="Sky Bar Jazz",
            title_en="Sky Bar Jazz",
            description="Nhạc Jazz mỗi tối thứ 6.",
            description_en="Live Jazz every Friday night.",
            facility_key="sky_bar",
            target_gender="ALL",
            target_age_group="ALL",
            media_type="IMAGE",
            media_url="/images/jazz.jpg",
            thumbnail_url="/images/jazz.jpg",
            is_active=True,
        )
        db = SimpleNamespace(
            execute=AsyncMock(return_value=SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: [ad])))
        )
        reindexed_dirs = []
        monkeypatch.setattr(
            obs_mod.obsidian_service,
            "sync_vault_to_chroma",
            lambda vault_dir=None: reindexed_dirs.append(vault_dir),
        )

        original_ads = list(facility_ads_sync._ACTIVE_FACILITY_ADS_CACHE)
        try:
            res = await facility_ads_sync.sync_facility_ads_to_rag(db, vault_dir=str(tmp_path), reindex=True)
            assert res["vi_updated"] is True
            assert res["en_updated"] is True
            assert res["reindexed"] is True
            assert reindexed_dirs == [str(tmp_path)]
        finally:
            facility_ads_sync._ACTIVE_FACILITY_ADS_CACHE = original_ads

    @pytest.mark.asyncio
    async def test_stream_uses_unified_fast_path_and_passes_language_to_retrieval(self, monkeypatch):
        import json
        from unittest.mock import AsyncMock
        from app.schemas.ai import ChatRequest
        from app.services.ai import ai_chat_stream

        monkeypatch.setattr(
            ai_chat_stream.session_manager, "validate_room_session", AsyncMock(return_value=None)
        )
        monkeypatch.setattr(
            ai_chat_stream.tts_service, "synthesize", AsyncMock(return_value=(None, "audio/mp3", "vieneu"))
        )

        # 1. Explicit feedback streams action='show_feedback' + trigger_menu='feedback'
        events = [
            json.loads(chunk.removeprefix("data: "))
            async for chunk in ai_chat_stream.generate_chat_stream(
                ChatRequest(prompt="Tôi muốn đánh giá dịch vụ", session_id="stream_fb_test")
            )
        ]
        done = events[-1]
        assert done["event"] == "done"
        assert done["action"] == "show_feedback"
        assert done["trigger_menu"] == "feedback"

        # 2. Vietnamese FAQ query passes lang_code='vi-VN' to retrieval_node (not defaulting to en-US)
        captured_retrieval = {}

        async def fake_retrieval(state):
            captured_retrieval.update(state)
            return {"rag_context": "Khách sạn có bãi biển riêng."}

        async def fake_stream(**kwargs):
            assert kwargs.get("allow_fast_path") is False
            yield "Dạ khách sạn gần bãi biển Non Nước ạ."

        monkeypatch.setattr(ai_chat_stream, "retrieval_node", fake_retrieval)
        monkeypatch.setattr(ai_chat_stream.ollama_service, "generate_response_stream", fake_stream)
        monkeypatch.setattr(
            ai_chat_stream,
            "fast_path_node",
            AsyncMock(return_value={"fast_path_hit": False, "lang_name": "Tiếng Việt", "lang_code": "vi-VN"}),
        )

        faq_events = [
            json.loads(chunk.removeprefix("data: "))
            async for chunk in ai_chat_stream.generate_chat_stream(
                ChatRequest(prompt="Gần khách sạn có chỗ nào tham quan không?", session_id="stream_rag_test")
            )
        ]
        assert faq_events[-1]["event"] == "done"
        assert captured_retrieval.get("lang_code") == "vi-VN"

    @pytest.mark.asyncio
    async def test_update_scenario_resyncs_reactivated_and_deactivated_cache_entries(self, monkeypatch):
        from types import SimpleNamespace
        from unittest.mock import AsyncMock
        from app.schemas.scenario import DialogueScenarioUpdate

        fake_item = SimpleNamespace(
            id="scn-toggle-cache",
            title="Toggle Cache",
            category="faq",
            match_keywords=["toggle cache test"],
            match_type="keyword",
            response_vi="Đã bật lại kịch bản.",
            response_en="Re-enabled scenario.",
            action_type="none",
            action_payload=None,
            is_fast_path=True,
            is_active=False,
            is_system=False,
            is_custom_edited=True,
            priority=99,
            updated_at=None,
        )
        fake_db = SimpleNamespace(commit=AsyncMock(), refresh=AsyncMock(), rollback=AsyncMock())
        original_cache = list(scenario_service._cache)
        try:
            scenario_service.reload_cache_sync([])
            monkeypatch.setattr(scenario_service, "get_scenario", AsyncMock(return_value=fake_item))
            monkeypatch.setattr(scenario_service, "pre_generate_scenario_audio", AsyncMock())

            await scenario_service.update_scenario(
                fake_db, "scn-toggle-cache", DialogueScenarioUpdate(is_active=True)
            )
            assert any(e["id"] == "scn-toggle-cache" for e in scenario_service._cache)

            await scenario_service.update_scenario(
                fake_db, "scn-toggle-cache", DialogueScenarioUpdate(is_active=False)
            )
            assert all(e["id"] != "scn-toggle-cache" for e in scenario_service._cache)
        finally:
            scenario_service.reload_cache_sync(original_cache)


class TestVideoCallRecordingAndServerTimestamps:
    """Regression tests for video call UTC timestamp serialization, local date filters, and recording uploads."""

    def test_session_item_serializes_naive_datetimes_with_utc_z(self):
        from datetime import datetime
        from app.api.v1.endpoints.operations.concierge_video_calls import HumanSupportSessionItem

        item = HumanSupportSessionItem(
            id="SUP-TEST01",
            session_code="LIVE-TEST01",
            room_number="Main Lobby Kiosk",
            guest_name="Hotel Guest",
            category="Live Call Support",
            origin_robot_code="RC-001",
            sentiment="Neutral",
            wait_time_label="00m 10s",
            status="Resolved",
            created_at=datetime(2026, 12, 5, 9, 53, 52),
            call_started_at=datetime(2026, 12, 5, 9, 53, 52),
            call_ended_at=datetime(2026, 12, 5, 9, 55, 0),
        )
        dumped = item.model_dump(mode="json")
        assert dumped["created_at"] == "2026-12-05T09:53:52Z"
        assert dumped["call_started_at"] == "2026-12-05T09:53:52Z"
        assert dumped["call_ended_at"] == "2026-12-05T09:55:00Z"

    def test_date_only_filter_spans_full_server_local_day(self):
        from app.api.v1.endpoints.operations.concierge_video_calls import _parse_iso_naive

        start_dt = _parse_iso_naive("2026-12-05")
        end_dt = _parse_iso_naive("2026-12-05", end_of_day=True)
        assert start_dt is not None and end_dt is not None
        diff_sec = (end_dt - start_dt).total_seconds()
        assert 86399 <= diff_sec < 86400

    @pytest.mark.asyncio
    async def test_upload_call_recording_preserves_server_start_time_and_computes_duration(self, tmp_path, monkeypatch):
        from datetime import datetime, timedelta, timezone
        from io import BytesIO
        from types import SimpleNamespace
        from unittest.mock import AsyncMock
        from fastapi import BackgroundTasks, UploadFile
        from app.api.v1.endpoints.operations import concierge_recordings

        monkeypatch.chdir(tmp_path)
        server_start = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(seconds=42)
        existing_session = SimpleNamespace(
            id="SUP-UNIT01",
            session_code="LIVE-UNIT01",
            linked_request_id=None,
            status="Active",
            recording_status="none",
            recording_url=None,
            recording_public_id=None,
            recording_duration=0,
            thumbnail_url=None,
            call_started_at=server_start,
            call_ended_at=None,
            messages=[],
        )
        session_repo = SimpleNamespace(
            get_by_id_or_code=AsyncMock(return_value=existing_session),
            create=AsyncMock(),
            commit=AsyncMock(),
            refresh=AsyncMock(),
        )
        sr_repo = SimpleNamespace(get_by_id_or_code=AsyncMock(return_value=None))
        bg = BackgroundTasks()
        upload = UploadFile(file=BytesIO(b"\x1a\x45\xdf\xa3" + b"0" * 2048), filename="call_SUP-UNIT01.webm")

        res = await concierge_recordings.upload_call_recording(
            session_id="SUP-UNIT01",
            background_tasks=bg,
            video_file=upload,
            duration=0,
            call_started_at="2020-01-01T00:00:00Z",
            call_ended_at="2020-01-01T00:01:00Z",
            messages=None,
            session_repo=session_repo,
            sr_repo=sr_repo,
        )
        assert res["recording_status"] == "saving"
        # Must preserve authoritative server call_started_at instead of skewed client clock
        assert existing_session.call_started_at == server_start
        assert existing_session.recording_duration >= 40
        assert len(bg.tasks) == 1

    def test_lan_peer_ips_does_not_hardcode_personal_tailscale_ip(self, monkeypatch):
        import subprocess
        from app.services import video_call_manager as vcm

        monkeypatch.setattr(subprocess, "check_output", lambda *a, **k: "")
        assert "100.94.28.91" not in vcm.get_lan_peer_ips()
