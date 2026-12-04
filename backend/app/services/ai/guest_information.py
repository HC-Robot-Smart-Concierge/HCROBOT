"""Low-latency information replies and explicit sightseeing taxi follow-ups."""

import logging
import re
from time import monotonic

from app.core.database import AsyncSessionLocal
from app.schemas.ai import ChatRequest, ChatResponse
from app.services.ai.prompt_guard import check_prompt_injection
from app.services.ai.scenario_service import scenario_service
from app.services.ai.session_manager import session_manager
from app.services.ai.tts_service import tts_service
from app.services.maintenance_request_service import normalize_text


logger = logging.getLogger(__name__)

_INFORMATION_SCENARIOS = frozenset({
    "scn-room-service-overview", "scn-aurora-address", "scn-beach-nonnuoc", "scn-beach-mykhe",
})
_ACCEPT_TAXI = re.compile(
    r"(?:da )?(?:co|vang|duoc|dong y|ok|okay)(?: (?:a|nhe|cam on))?"
    r"|(?:da )?(?:(?:co|vang|duoc|toi muon) )?(?:dat|goi) (?:taxi|xe)(?: giup(?: (?:toi|minh))?)?(?: (?:a|nhe|di|voi))?"
    r"|yes(?: please| thanks)?|sure(?: please)?|please do|book it"
    r"|(?:(?:yes |please |can you |could you ))?book (?:a |the )?taxi(?: for me)?(?: please)?"
)
_DECLINE_TAXI = re.compile(r"(?:da )?khong(?: can| can dau| dat nua)?(?: a| cam on)?|no(?: thanks| thank you)?|not now")
_OFFER_TTL = 90


async def warm_up_guest_information_audio() -> None:
    try:
        async with AsyncSessionLocal() as db:
            await scenario_service.batch_pre_generate_all(db, scenario_ids=_INFORMATION_SCENARIOS)
    except Exception:
        logger.exception("Could not warm up guest information audio")


async def guest_information_reply(
    request: ChatRequest, session_id: str, lang_name: str, lang_code: str,
) -> ChatResponse | None:
    session = session_manager.get_session(session_id)
    offer = session.pop("sightseeing_taxi_offer", None)
    if request.rag_context or check_prompt_injection(request.prompt):
        return None

    prompt = normalize_text(request.prompt)
    english = lang_code == "en-US"
    action = "none"
    eye_expr = None
    taxi_destination = None
    await_taxi_confirmation = False

    if offer and monotonic() < offer["expires_at"] and _ACCEPT_TAXI.fullmatch(prompt):
        taxi_destination = offer["destination"]["en" if english else "vi"]
        action = "book_taxi"
        reply = (f"I can help arrange a taxi to {taxi_destination}." if english
                 else f"Dạ, em sẽ hỗ trợ đặt taxi đến {taxi_destination} ạ.")
    elif offer and monotonic() < offer["expires_at"] and _DECLINE_TAXI.fullmatch(prompt):
        reply = "Of course. Is there anything else I can help with?" if english else "Dạ vâng. Quý khách có cần em hỗ trợ thêm gì không ạ?"
    else:
        hit = scenario_service.match_fast_path(prompt, lang_code, scenario_ids=_INFORMATION_SCENARIOS)
        if not hit or hit[3] != "none" or not isinstance(hit[4], dict):
            return None
        reply, _, _, action, payload = hit
        eye_expr = payload.get("eye_expression")
        destination = payload.get("taxi_offer_destination")
        if isinstance(destination, dict) and all(
            isinstance(destination.get(lang), str) and destination[lang].strip() for lang in ("vi", "en")
        ):
            session["sightseeing_taxi_offer"] = {"destination": destination, "expires_at": monotonic() + _OFFER_TTL}
            await_taxi_confirmation = True

    session_manager.add_turn(session_id, "user", request.prompt, language=lang_code)
    session_manager.add_turn(session_id, "assistant", reply, language=lang_code, intent_action=action)
    speech = await tts_service.synthesize_with_details(reply, language=lang_code, cache_only=True)
    return ChatResponse(
        response=reply,
        model_used="guest_information_fast_path",
        detected_language=lang_name,
        lang_code=lang_code,
        action=action,
        eye_expression=eye_expr,
        session_id=session_id,
        taxi_destination=taxi_destination,
        await_taxi_confirmation=await_taxi_confirmation,
        speech_audio=speech if speech["audio_base64"] else None,
        audio_base64=speech["audio_base64"],
        mime_type=speech["mime_type"],
    )
