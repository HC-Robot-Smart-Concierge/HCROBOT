import asyncio, json, time, sysh


async def main():
    h = await sysh.H().start()
    await h.ui_login("admin")
    tok = await h.token("admin")
    for path in ("/operations/rooms", "/operations/reception/rooms"):
        s, rooms, t = await h.api("GET", path, None, tok)
        print(path, s, t[:200])
        if s == 200 and isinstance(rooms, list):
            break
    occ = [r for r in rooms if r.get("status") == "OCCUPIED"]
    non = [r for r in rooms if r.get("status") != "OCCUPIED"]
    print("occupied", [(r["room_number"], bool(r.get("pin_code")), bool(r.get("identity_number"))) for r in occ][:6], "vacant", [r["room_number"] for r in non][:4])
    r = next((x for x in occ if x.get("pin_code")), None)
    if not r:
        print("no occupied room with a PIN"); return
    rn, pin = r["room_number"], r["pin_code"]
    wrong = "0000" if pin != "0000" else "1111"

    async def v(room, p, **kw):
        s, j, t = await h.api("POST", "/operations/rooms/verify-pin", dict({"room_number": room, "pin": p}, **kw), tok)
        return s, j, t

    await asyncio.sleep(63)
    s6, j6, t6 = await v(rn, pin, create_ticket=False)
    h.rec("PIN_08", s6 == 200 and (j6 or {}).get("verified") is True, f"right PIN after the lock ended -> {s6}")
    s8, j8, t8 = await v(rn, pin, create_ticket=False)
    h.rec("PIN_20", s8 == 200 and not (j8 or {}).get("ticket_code"), f"verification only -> {s8}: {(j8 or {}).get('message', '')[:100]}; ticket_code={(j8 or {}).get('ticket_code')}")
    # maintenance ticket + duplicate
    s9, j9, t9 = await v(rn, pin, action="maintenance", items="UT test faulty air conditioner")
    print("maint", s9, t9[:300])
    h.rec("PIN_17", s9 == 200 and bool((j9 or {}).get("ticket_code")), f"maintenance request after verification -> {s9}; ticket={(j9 or {}).get('ticket_code')}; message={(j9 or {}).get('message', '')[:100]}")
    s10, j10, t10 = await v(rn, pin, action="maintenance", items="UT test faulty air conditioner")
    h.rec("PIN_18", s10 == 200 and ((j10 or {}).get("duplicate") or (j10 or {}).get("merged")), f"same fault again -> {s10}; duplicate={(j10 or {}).get('duplicate')}; merged={(j10 or {}).get('merged')}; ticket={(j10 or {}).get('ticket_code')}")
    s11, j11, t11 = await v(rn, pin, action="housekeeping", items="UT test 2 towels")
    print("hk", s11, t11[:300])
    h.rec("PIN_19", s11 == 200 and str((j11 or {}).get("ticket_code", "")).startswith("RS-"), f"towels after verification -> {s11}; ticket={(j11 or {}).get('ticket_code')}")
    h.save("res_b37b.json")


asyncio.run(main())
