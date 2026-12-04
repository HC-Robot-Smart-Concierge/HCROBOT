import asyncio, json, time, sysh


async def main():
    h = await sysh.H().start()
    await h.ui_login("admin")
    tok = await h.token("admin")

    async def notes(dept):
        s, j, t = await h.api("GET", "/operations/notifications?department=" + dept, None, tok)
        return j if isinstance(j, list) else []

    async def titles(dept):
        return [n.get("title") or "" for n in await notes(dept)]

    async def fb(stars, comment=None, room="302", cat="Service"):
        body = {"rating": stars, "category": cat, "guest_name": "UT Guest"}
        if comment is not None:
            body["comment"] = comment
        if room is not None:
            body["room_number"] = room
        s, j, t = await h.api("POST", "/ai/feedback", body, tok)
        await asyncio.sleep(1.5)
        return s, j, t

    before = {d: await titles(d) for d in ("Concierge", "Reception", "Admin")}

    def new(after, d):
        b = list(before[d])
        out = []
        for x in after:
            if x in b:
                b.remove(x)
            else:
                out.append(x)
        return out

    s, j, t = await fb(5)
    h.rec("RAT_03", s == 201 and (j or {}).get("rating") == 5, f"5 stars -> {s}: saved rating {(j or {}).get('rating')}; thank-you window not checked")
    a = {d: await titles(d) for d in before}
    h.rec("RAT_04_pre", True, "")
    del h.R["RAT_04_pre"]
    s, j, t = await fb(4)
    a4 = {d: await titles(d) for d in before}
    n4 = [x for d in before for x in new(a4[d], d) if "Đánh giá" in x]
    h.rec("RAT_04", s == 201 and not n4, f"4 stars -> {s}; new rating alerts: {n4}")
    s, j, t = await fb(3, "UT three stars comment")
    a3 = await titles("Concierge")
    n3 = [x for x in new(a3, "Concierge") if "Đánh giá" in x]
    print("3 star alerts", n3)
    h.rec("RAT_05", s == 201 and any("3 Sao" in x and "Phòng 302" in x for x in n3), f"3 stars -> {s}; new Concierge alerts: {n3}")
    s, j, t = await fb(1, "UT one star")
    allt = {d: await titles(d) for d in before}
    n1 = {d: [x for x in new(allt[d], d) if "Đánh giá" in x] for d in before}
    print("1 star alerts", n1)
    h.rec("RAT_06", s == 201 and all(any("1 Sao" in x for x in n1[d]) for d in before), f"1 star -> {s}; new alerts: {n1}")
    s, j, t = await fb(2, "UT two stars comment text")
    allt2 = {d: await titles(d) for d in before}
    n2 = {d: [x for x in new(allt2[d], d) if "2 Sao" in x] for d in before}
    h.rec("RAT_07", s == 201 and all(bool(n2[d]) for d in ("Reception", "Admin")) and any("Đánh giá thấp" in x for x in n2["Reception"] + n2["Admin"]), f"2 stars -> {s}; new alerts with 2 stars: {n2}")
    cn = [n for n in await notes("Concierge") if "2 Sao" in (n.get("title") or "")]
    d2 = (cn[0].get("description") or "") if cn else ""
    print("concierge 2 star text:", d2[:300])
    h.rec("RAT_08", "UT two stars comment text" in d2 and "302" in d2, f"Concierge alert text: {d2[:200]}")
    s, j, t = await fb(3, "UT lobby", room=None)
    cn = [n for n in await notes("Concierge") if "3 Sao" in (n.get("title") or "")]
    txt = " ".join((n.get("title") or "") + " " + (n.get("description") or "") for n in cn[:3])
    h.rec("RAT_09", s == 201 and "Kiosk Sảnh" in txt, f"3 stars without a room -> {s}; alert text contains 'Kiosk Sảnh': {'Kiosk Sảnh' in txt}")
    s, j, t = await fb(3, None)
    cn = [n for n in await notes("Concierge") if "3 Sao" in (n.get("title") or "")]
    txt = " ".join((n.get("description") or "") for n in cn[:3])
    h.rec("RAT_10", s == 201 and "Khách không để lại ghi chú chi tiết" in txt, f"3 stars without a comment -> {s}; default sentence found: {'Khách không để lại ghi chú chi tiết' in txt}")
    s, lst, t = await h.api("GET", "/ai/feedback", None, tok)
    ok = s == 200 and any((x.get("comment") == "UT one star") for x in (lst or []))
    h.rec("RAT_11", ok, f"GET /ai/feedback -> {s}; the new rating is listed with fields {list((lst or [{}])[0].keys())[:8]}")
    s0, j0, t0 = await h.api("POST", "/ai/feedback", {"rating": 0, "category": "Service"}, tok)
    s6, j6, t6 = await h.api("POST", "/ai/feedback", {"rating": 6, "category": "Service"}, tok)
    h.rec("RAT_17", s0 == 422 and s6 == 422, f"rating 0 -> {s0}; rating 6 -> {s6}")
    for k in ("RAT_01", "RAT_02", "RAT_12", "RAT_13", "RAT_14", "RAT_15", "RAT_16"):
        h.pend(k, "needs the Robot screen or a stopped/failed service; not run by the script")

    # ---------- 3.8.1 human support (live call request) ----------
    sid = "ut_hsr_%d" % int(time.time())
    await h.api("POST", "/ai/chat", {"prompt": "Where is the gym?", "session_id": sid}, tok)
    s, j, t = await h.api("POST", "/ai/chat", {"prompt": "Tôi muốn nói chuyện với nhân viên", "session_id": sid}, tok)
    print("hsr", s, t[:400])
    j = j or {}
    h.rec("HSR_01", s == 200 and j.get("trigger_video_call") is True, f"chat 'Tôi muốn nói chuyện với nhân viên' -> {s}; trigger_video_call={j.get('trigger_video_call')}; action={j.get('action')}")
    code = j.get("ticket_code")
    h.rec("HSR_07", bool(j.get("support_session_id")), f"support_session_id={j.get('support_session_id')}; ticket_code={code}")
    s, reqs, t = await h.api("GET", "/operations/concierge/requests", None, tok)
    mine = next((r for r in (reqs or []) if r.get("ticket_code") == code), None) if isinstance(reqs, list) else None
    print("concierge request", s, json.dumps(mine, ensure_ascii=False)[:500] if mine else t[:200])
    h.rec("HSR_02", bool(mine) and (mine or {}).get("status") == "Pending", f"request {code} listed for Concierge with status {(mine or {}).get('status')}")
    h.rec("HSR_04", bool(mine) and (mine.get("guest_name") == "Hotel Guest") and ("Robot Voice Assistant" in json.dumps(mine, ensure_ascii=False)), f"guest_name={(mine or {}).get('guest_name')}; room={(mine or {}).get('room_number')}; source={(mine or {}).get('source')}")
    h.rec("HSR_05", bool(mine) and str((mine or {}).get("priority")).lower() == "high", f"priority={(mine or {}).get('priority')}")
    ct = [n for n in await notes("Concierge") if code and code in (n.get("title") or "")]
    h.rec("HSR_03", bool(ct) and "Cuộc gọi hỗ trợ mới" in (ct[0].get("title") or ""), f"Concierge notification: {(ct[0].get('title') if ct else None)}")
    h.rec("HSR_09", bool(mine) and "Main Lobby Kiosk" in json.dumps(mine, ensure_ascii=False), f"room shown: {(mine or {}).get('room_number')}")
    tr = json.dumps(mine or {}, ensure_ascii=False)
    h.rec("HSR_06", "gym" in tr.lower(), f"earlier conversation line in the request transcript: {'gym' in tr.lower()}")
    for k, n in (("HSR_08", "answering the call on two screens"), ("HSR_10", "room verification before the call"), ("HSR_11", "the unanswered-call wait on the Robot screen"), ("HSR_12", "backend stop")):
        h.pend(k, "needs " + n + "; not run by the script")
    h.save("res_b39.json")


asyncio.run(main())
