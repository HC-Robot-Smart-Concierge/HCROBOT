import asyncio, json, time, sysh


async def main():
    h = await sysh.H().start()
    await h.ui_login("admin")
    tok = await h.token("admin")
    M = "ut_map_%d" % (int(time.time()) % 100000)
    made_w, made_z = [], []

    async def wp(i, x, y, typ="WAYPOINT", name=None):
        s, j, t = await h.api("POST", "/map/waypoints", {"id": i, "name": name or i, "x": x, "y": y, "yaw": 0, "floor": "1", "type": typ, "map_id": M}, tok)
        if s == 200:
            made_w.append(i)
        return s, j, t

    async def zone(i, typ, x, y, w, hh, speed=None):
        s, j, t = await h.api("POST", "/map/zones", {"id": i, "name": i, "type": typ, "x": x, "y": y, "width": w, "height": hh, "yaw": 0, "speed_limit": speed, "floor": "1", "map_id": M}, tok)
        if s == 200:
            made_z.append(i)
        return s, j, t

    s, j, t = await wp(M + "_ep1", 1.0, 1.0, "WAYPOINT", "UT Endpoint")
    print("ep", s, t[:160])
    h.rec("EPZ_01", s == 200 and (j or {}).get("type") == "WAYPOINT", f"API POST /map/waypoints -> {s}; type={(j or {}).get('type')}")
    s, j, t = await wp(M + "_ch", 2.0, 2.0, "CHARGER")
    h.rec("EPZ_02", s == 200 and (j or {}).get("type") == "CHARGER", f"charger saved -> {s}; type={(j or {}).get('type')}")
    s, j, t = await wp(M + "_pk", 3.0, 3.0, "PARK")
    h.rec("EPZ_03", s == 200 and (j or {}).get("type") == "PARK", f"parking saved -> {s}; type={(j or {}).get('type')}")
    s, j, t = await zone(M + "_ko", "KEEP_OUT", 10.0, 10.0, 4.0, 4.0)
    print("ko", s, t[:200])
    h.rec("EPZ_07", s == 200, f"keep-out zone saved -> {s}")
    s, j, t = await wp(M + "_inko", 11.0, 11.0)
    print("inko", s, t[:300])
    h.rec("EPZ_04", s == 400 and "Keep-out Zone" in t, f"endpoint in keep-out -> {s}: {t[:140]}")
    s, j, t = await zone(M + "_ns", "NO_STOP", 20.0, 10.0, 4.0, 4.0)
    h.rec("EPZ_08", s == 200, f"no-stop zone saved -> {s}")
    s, j, t = await wp(M + "_inns", 21.0, 11.0)
    print("inns", s, t[:300])
    h.rec("EPZ_05", s == 400 and "No-Stop Zone" in t, f"endpoint in no-stop -> {s}: {t[:160]}")
    s, j, t = await zone(M + "_sp", "SPEED_LIMIT", 30.0, 10.0, 4.0, 4.0, 0.5)
    print("sp", s, t[:200])
    h.rec("EPZ_09", s == 200 and (j or {}).get("speed_limit") == 0.5, f"speed zone saved -> {s}; limit={(j or {}).get('speed_limit')}")
    s, j, t = await wp(M + "_insp", 31.0, 11.0)
    h.rec("EPZ_06", s == 200, f"endpoint in speed zone -> {s}")
    s, j, t = await zone(M + "_sp2", "SPEED_LIMIT", 40.0, 10.0, 4.0, 4.0, 1.5)
    print("sp2", s, t[:300])
    h.rec("EPZ_10", s == 400 and "0.01" in t, f"speed limit 1.5 -> {s}: {t[:140]}")
    s, j, t = await zone(M + "_w0", "KEEP_OUT", 50.0, 10.0, 0.0, 4.0)
    print("w0", s, t[:300])
    h.rec("EPZ_11", s in (400, 422) and "dương" in t or "positive" in t.lower(), f"zone with width 0 -> {s}: {t[:140]}")
    s, j, t = await zone(M + "_over", "KEEP_OUT", 1.0, 1.0, 2.0, 2.0)
    print("over", s, t[:300])
    h.rec("EPZ_12", s == 400 and "đè lên endpoint" in t, f"keep-out over endpoint -> {s}: {t[:160]}")
    s, j, t = await h.api("DELETE", "/map/waypoints/" + M + "_ep1", None, tok)
    s2, j2, t2 = await h.api("GET", "/map/waypoints?map_id=" + M, None, tok)
    h.rec("EPZ_13", s == 200 and M + "_ep1" not in [w["id"] for w in (j2 or [])], f"delete endpoint -> {s}; still listed={M + '_ep1' in [w['id'] for w in (j2 or [])]}")
    if M + "_ep1" in made_w:
        made_w.remove(M + "_ep1")
    s, j, t = await h.api("DELETE", "/map/zones/" + M + "_sp", None, tok)
    s2, j2, t2 = await h.api("GET", "/map/zones?map_id=" + M, None, tok)
    h.rec("EPZ_14", s == 200 and M + "_sp" not in [z["id"] for z in (j2 or [])], f"delete zone -> {s}; still listed={M + '_sp' in [z['id'] for z in (j2 or [])]}")
    if M + "_sp" in made_z:
        made_z.remove(M + "_sp")
    h.save("res_b34.json")
    for i in made_w:
        await h.api("DELETE", "/map/waypoints/" + i, None, tok)
    for i in made_z:
        await h.api("DELETE", "/map/zones/" + i, None, tok)
    s, j, t = await h.api("GET", "/map/zones?map_id=" + M, None, tok)
    print("left zones", len(j or []))
    s, j, t = await h.api("GET", "/map/waypoints?map_id=" + M, None, tok)
    print("left wps", len(j or []))


asyncio.run(main())
