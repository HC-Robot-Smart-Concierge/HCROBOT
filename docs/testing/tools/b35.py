import asyncio, json, time, sysh


async def main():
    h = await sysh.H().start()
    await h.ui_login("admin")
    tok = await h.token("admin")
    P = "ut-wf-%d" % (int(time.time()) % 100000)
    made = []
    greet = {"step_id": "s1", "type": "GREET", "title": "Greet", "params": {}}
    route = {"step_id": "s2", "type": "FOLLOW_ROUTE", "title": "Follow route", "params": {}}

    async def post(body):
        s, j, t = await h.api("POST", "/workflows", body, tok)
        if s == 200 and (j or {}).get("id"):
            made.append(j["id"])
        return s, j, t

    s, j, t = await post({"id": P + "-a", "name": "UT Flow", "trigger_type": "MANUAL", "is_active": True, "steps": [greet]})
    print("create", s, t[:200])
    h.rec("WFC_01", s == 200 and j.get("name") == "UT Flow", f"API POST /workflows -> {s}; saved name {(j or {}).get('name')}; UI notice not checked")
    s, j, t = await post({"id": P + "-b", "name": "UT Draft", "trigger_type": "MANUAL", "is_active": False, "steps": [route]})
    print("draft", s, t[:200])
    h.rec("WFC_02", s == 200 and j.get("is_active") is False, f"draft with an unconfigured route step -> {s}; is_active={(j or {}).get('is_active')}")
    s, j, t = await post({"id": P + "-c", "name": "UT Active Route", "trigger_type": "MANUAL", "is_active": True, "steps": [route]})
    print("active-route", s, t[:260])
    h.rec("WFC_05", s == 422 and "chưa cấu hình" in t, f"activate with unconfigured route -> {s}: {t[:150]}")
    s, j, t = await post({"id": P + "-d", "name": "UT Sched", "trigger_type": "SCHEDULE", "is_active": True, "steps": [greet], "execution_config": {"schedules": []}})
    print("sched", s, t[:260])
    h.rec("WFC_09", s == 422 and "ít nhất một lịch đang bật" in t, f"schedule workflow without schedule -> {s}: {t[:150]}")
    two = {"time": "09:00", "days": [1], "timezone": "UTC", "enabled": True}
    s, j, t = await post({"id": P + "-e", "name": "UT Dup", "trigger_type": "SCHEDULE", "is_active": True, "steps": [greet], "execution_config": {"schedules": [two, two]}})
    print("dup", s, t[:260])
    h.rec("WFC_10", s == 422 and "không được trùng" in t, f"two identical schedules -> {s}: {t[:160]}")
    s, j, t = await h.api("POST", "/workflows/schedule-preview", {"execution_config": {"execution_mode": "SCREEN", "schedules": [two]}}, tok)
    print("preview", s, t[:260])
    h.rec("WFC_11", s == 200 and "occurrences" in (j or {}) and j.get("dispatch_enabled") is False, f"schedule-preview -> {s}; occurrences={len((j or {}).get('occurrences', []))}; dispatch_enabled={(j or {}).get('dispatch_enabled')} (screen mode, no robot command)")
    s, j, t = await h.api("POST", "/workflows", {"id": "guest-demo-ut", "name": "UT Reserved", "trigger_type": "MANUAL", "is_active": True, "steps": [greet]}, tok)
    print("reserved", s, t[:200])
    h.rec("WFC_12", s == 422 and "reserved for the simulator" in t, f"id guest-demo-ut -> {s}: {t[:120]}")
    s, j, t = await h.api("PUT", "/workflows/" + P + "-a", {"name": "UT Flow Renamed"}, tok)
    h.rec("WFC_13", s == 200 and j.get("name") == "UT Flow Renamed" and j.get("updated_at") != None, f"rename -> {s}: {(j or {}).get('name')}; updated_at={(j or {}).get('updated_at')}")
    s, j, t = await h.api("GET", "/workflows", None, tok)
    s0, j0, t0 = await h.api("DELETE", "/workflows/" + P + "-a", None, tok)
    s1, j1, t1 = await h.api("GET", "/workflows/" + P + "-a", None, tok)
    h.rec("WFC_14", s0 == 200 and s1 == 404, f"delete -> {s0}: {t0[:80]}; get after delete -> {s1}")
    if s0 == 200:
        made.remove(P + "-a")
    # robot execution mismatch (robot id other than RC-001)
    s, j, t = await h.api("POST", "/workflows", {"id": P + "-r", "name": "UT Robot", "trigger_type": "MANUAL", "is_active": True, "steps": [greet], "execution_config": {"execution_mode": "ROBOT", "robot_id": "RC-009"}}, tok)
    print("robot mismatch", s, t[:260])
    h.rec("WFR_12", s == 422, f"workflow for robot RC-009 -> {s}: {t[:170]} (the schema only allows RC-001; the sentence 'Robot được chọn không khớp cấu hình workflow.' was not shown)")
    # route repeat count validator
    badroute = {"step_id": "s3", "type": "FOLLOW_ROUTE", "title": "Route", "params": {"route_id": "nonexistent", "repeat_count": 0}}
    s, j, t = await post({"id": P + "-f", "name": "UT Repeat", "trigger_type": "MANUAL", "is_active": False, "steps": [badroute]})
    print("repeat", s, t[:260])
    h.rec("WFC_07", s == 422 and "từ 1 đến 100" in t, f"repeat_count 0 -> {s}: {t[:150]}")
    badroute["params"]["repeat_count"] = 1
    s, j, t = await post({"id": P + "-g", "name": "UT Gone", "trigger_type": "MANUAL", "is_active": False, "steps": [badroute]})
    print("gone", s, t[:260])
    h.rec("WFC_08", s == 422 and "không còn khả dụng" in t, f"deleted/unknown route id -> {s}: {t[:170]}")
    for k in ("WFC_03", "WFC_04", "WFC_06", "WFC_15", "WFC_16", "WFC_17"):
        h.pend(k, "screen check or needs a running robot/backend stop; not run by the script")
    for k in ("WFR_01", "WFR_02", "WFR_03", "WFR_04", "WFR_05", "WFR_06", "WFR_07", "WFR_08", "WFR_09", "WFR_10", "WFR_11", "WFR_13", "WFR_14", "WFR_15", "WFR_16"):
        h.pend(k, "needs the ROS 2 robot runtime and a real scheduled minute; not run")
    h.save("res_b35.json")
    for i in made:
        await h.api("DELETE", "/workflows/" + i, None, tok)
    s, j, t = await h.api("GET", "/workflows", None, tok)
    print("left ut-wf", [w["id"] for w in (j or []) if w["id"].startswith("ut-wf")])


asyncio.run(main())
