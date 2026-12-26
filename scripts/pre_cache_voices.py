"""Prepare the same bilingual VieNeu replies as the kiosk, or check coverage."""
import argparse
import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from app.core.database import AsyncSessionLocal, engine
from app.services.ai.scenario_matcher import scenario_speech_texts
from app.services.ai.scenario_service import _scenario_to_cache_dict, scenario_service
from app.services.ai.tts_service import tts_service


async def main(check=False):
    try:
        async with AsyncSessionLocal() as db:
            items = await scenario_service.list_scenarios(db=db, is_active=True)
            rows = [_scenario_to_cache_dict(item) for item in items if item.id != "scn-lost-keycard"]
    finally:
        await engine.dispose()

    scenario_service.reload_cache_sync(rows)
    prompts = tts_service.common_speech()
    prompts.extend(scenario_service.fast_path_speech())
    # Keep offline sync available for enabled scenarios outside the fast path too.
    for row in rows:
        if not row["is_fast_path"]:
            prompts.extend((text, lang) for lang, text in scenario_speech_texts(row).items())
    prompts = list(dict.fromkeys(prompts))
    ready = sum(tts_service.get_audio_cache_info(text, language=lang)["exists"] for text, lang in prompts)
    print(f"VieNeu {tts_service.current_rate_str} | {len(rows)} active scenarios | "
          f"{ready}/{len(prompts)} clips ready (including common service prompts)", flush=True)
    if check or ready == len(prompts):
        return 0
    counts = await tts_service.prepare_audio_cache(prompts)
    print(f"Created {counts['newly_generated']} clips, {counts['failed']} failed.")
    return int(bool(counts["failed"]))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Only report ready MP3 files")
    raise SystemExit(asyncio.run(main(parser.parse_args().check)))
