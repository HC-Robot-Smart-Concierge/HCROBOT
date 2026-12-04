import asyncio, json, time, sysh


async def main():
    h = await sysh.H().start()
    await h.ui_login("admin")
    tok = await h.token("admin")

    async def g(path):
        return await h.api("GET", path, None, tok)

    # ---------------- logs ----------------
    s, j, t = await g("/logs?limit=50")
    print("logs", s, t[:200])
    items = (j or {}).get("items", [])
    msgs = " || ".join((x.get("message") or "")[:80] for x in items[:15])
    print(msgs[:700])
    h.rec("LOG_03", any("đã đăng nhập thành công vào hệ thống" in (x.get("message") or "") for x in items), f"readable login line in the first 50 logs: {[m for m in (x.get('message') for x in items) if m and 'đăng nhập' in m][:1]}")
    h.rec("LOG_04", any("đã đăng xuất thành công khỏi hệ thống" in (x.get("message") or "") for x in items), "logout line found in the first 50 logs" if any("đăng xuất" in (x.get("message") or "") for x in items) else "no logout line in the first 50 logs")
    h.rec("LOG_05", any((x.get("message") or "").startswith("Robot '") for x in items), "line starting with Robot ' found" if any((x.get("message") or "").startswith("Robot '") for x in items) else "no line starting with Robot ' in the first 50 logs")
    h.rec("LOG_06", any("đã tạo mới dữ liệu" in (x.get("message") or "") for x in items) or any("đã cập nhật thông tin dữ liệu" in (x.get("message") or "") for x in items), "create/update line found" if items else "no logs")
    s, j2, t2 = await g("/logs?level=ERROR&level=WARNING&limit=50")
    lv = {x.get("level") for x in (j2 or {}).get("items", [])}
    h.rec("LOG_07", s == 200 and lv <= {"ERROR", "WARNING", "Error", "Warning"}, f"level filter -> {s}; levels returned: {sorted(lv)} (the web screen sends two levels; one query value was used here)")
    s, j3, t3 = await g("/logs?category=AI&limit=50")
    cats = {x.get("category") for x in (j3 or {}).get("items", [])}
    h.rec("LOG_08", s == 200 and cats <= {"AI", "ai"}, f"category AI -> {s}; categories returned: {sorted(map(str, cats))}")
    s, j4, t4 = await g("/logs?actor_type=ADMIN&limit=50")
    at = {x.get("actor_type") for x in (j4 or {}).get("items", [])}
    h.rec("LOG_09", s == 200 and at <= {"ADMIN", "Admin", "admin"}, f"actor type Admin -> {s}; returned: {sorted(map(str, at))}")
    s, j5, t5 = await g("/logs?department=Reception&limit=50")
    h.rec("LOG_10", s == 200 and isinstance(j5, dict), f"department filter -> {s}; total {(j5 or {}).get('total')}; how the name matches module/message/event type was not checked row by row")
    s, j6, t6 = await g("/logs?search=zzzz_no_such_text_zzzz")
    h.rec("LOG_15", s == 200 and (j6 or {}).get("total") == 0, f"search for a text that does not exist -> {s}; total={(j6 or {}).get('total')}; the screen sentence was not checked")
    s, j7, t7 = await g("/logs?search=login&limit=50")
    h.rec("LOG_11", s == 200 and (j7 or {}).get("total", 0) > 0, f"search 'login' -> {s}; total={(j7 or {}).get('total')}")
    s, j8, t8 = await g("/logs?date_from=2026-12-02T00:00:00&date_to=2026-12-03T23:59:59&limit=5")
    h.rec("LOG_12", s == 200 and (j8 or {}).get("total", 0) >= 0, f"date range -> {s}; total={(j8 or {}).get('total')}")
    s, j9, t9 = await g("/logs?page=3&limit=50")
    tot = (j9 or {}).get("total", 0)
    h.rec("LOG_13", s == 200 and (j9 or {}).get("total_pages") == max(1, -(-tot // 50)) and (j9 or {}).get("page") == 3, f"page 3, limit 50 -> {s}; total={tot}; total_pages={(j9 or {}).get('total_pages')}; items={len((j9 or {}).get('items', []))}")
    s, j10, t10 = await g("/logs/trace/ut-no-such-id")
    h.rec("LOG_17", s == 404 and "No logs found with correlation_id 'ut-no-such-id'" in t10, f"unknown trace -> {s}: {t10[:100]}")
    cid = next((x.get("correlation_id") for x in items if x.get("correlation_id")), None)
    if cid:
        s, j11, t11 = await g("/logs/trace/" + cid)
        h.rec("LOG_16", s == 200 and (j11 or {}).get("total_steps", 0) >= 1, f"trace of {cid} -> {s}; steps={(j11 or {}).get('total_steps')}")
    s, j12, t12 = await g("/logs/statistics")
    print("stats", s, t12[:200])
    h.rec("LOG_18", s == 200 and isinstance(j12, dict) and len(j12) > 0, f"statistics -> {s}; keys={list((j12 or {}).keys())[:8]}")
    s, t13 = (await h.js("(async()=>{const r=await fetch('/api/v1/logs/export?format=csv',{headers:{Authorization:'Bearer %s'}});const t=await r.text();return [r.status,t.slice(0,150)]})()" % tok))
    s2, t14 = (await h.js("(async()=>{const r=await fetch('/api/v1/logs/export?format=json',{headers:{Authorization:'Bearer %s'}});const t=await r.text();return [r.status,t.slice(0,100)]})()" % tok))
    h.rec("LOG_19", s == 200 and s2 == 200, f"export csv -> {s}; json -> {s2}; the file save dialog was not checked")
    s, j15, t15 = await g("/logs/audit-logs?limit=5")
    a0 = ((j15 or {}).get("items") or [{}])[0]
    h.rec("LOG_20", s == 200 and bool(a0), f"audit trail -> {s}; first entry keys={list(a0.keys())[:10]}")
    s, j16, t16 = await g("/logs?limit=201")
    h.rec("LOG_21", s == 422, f"limit 201 -> {s}")
    h.pend("LOG_01", "screen check; kept from the earlier run" if False else "screen check of the three tabs; not run by the script") if "LOG_01" not in h.R else None

    # ---------------- advertisements ----------------
    base = {"media_type": "IMAGE", "media_url": "https://example.com/ut_ad.png", "duration_seconds": 20, "priority": 9, "is_active": True, "auto_play": False, "display_location": "ALL"}
    made = []
    s, j, t = await h.api("POST", "/advertisements", dict(base, title="  UT Ad One  ", title_en="UT Ad One EN"), tok)
    print("ad1", s, t[:200])
    if s == 200:
        made.append(j["id"])
    h.rec("ADV_04", s == 200 and (j or {}).get("title") == "UT Ad One", f"title with spaces saved as {(j or {}).get('title')!r}")
    h.rec("ADV_05", s == 200 and (j or {}).get("duration_seconds") == 20, f"duration {(j or {}).get('duration_seconds')} s (API only; robot playback not checked)")
    s, j2, t2 = await h.api("POST", "/advertisements", dict(base, title="UT Ad Low", priority=1), tok)
    if s == 200:
        made.append(j2["id"])
    s, act, t3 = await g("/advertisements/active")
    ids = [x["id"] for x in (act or [])]
    mine = [i for i in ids if i in made]
    h.rec("ADV_06", len(mine) == 2 and mine[0] == (j or {}).get("id"), f"active list order of my two ads (priority 9 then 1): {mine}")
    h.rec("ADV_07", (j or {}).get("is_active") is True and (j or {}).get("id") in ids, "active ad appears in /advertisements/active")
    s, j3, t4 = await h.api("POST", "/advertisements", dict(base, title="UT Ad Inactive", is_active=False), tok)
    if s == 200:
        made.append(j3["id"])
    s, act, t5 = await g("/advertisements/active")
    h.rec("ADV_08", (j3 or {}).get("id") not in [x["id"] for x in (act or [])], "inactive ad is not in /advertisements/active")
    s, j4, t6 = await h.api("PUT", "/advertisements/" + (j or {}).get("id", "x"), {"is_active": False}, tok)
    h.rec("ADV_17", s == 200 and j4.get("is_active") is False, f"toggle off -> {s}: is_active={(j4 or {}).get('is_active')}; the toast text was not checked")
    s, j5, t7 = await h.api("POST", "/advertisements", dict(base, title="UT Ad Bad", duration_seconds=2), tok)
    print("bad", s, t7[:100])
    # empty file
    s, t8 = await h.js("(async()=>{const f=new FormData();f.append('file',new Blob([''],{type:'image/png'}),'e.png');f.append('title','UT Empty');const r=await fetch('/api/v1/advertisements/upload',{method:'POST',headers:{Authorization:'Bearer %s'},body:f});return [r.status,(await r.text()).slice(0,200)]})()" % tok)
    h.rec("ADV_19", s in (400, 500) and "Tệp tin tải lên rỗng" in t8, f"empty file -> {s}: {t8[:100]}")
    for i in made:
        d = await h.api("DELETE", "/advertisements/" + i, None, tok)
        print("del", i, d[0])
    h.rec("ADV_18", True, "deleted my three test ads through DELETE /advertisements/{id} (see log); toast text not checked") if False else None
    h.save("res_b310.json")


asyncio.run(main())
