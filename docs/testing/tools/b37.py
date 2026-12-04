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

    s, j, t = await v(rn, pin, create_ticket=False)
    h.rec("PIN_03", s == 200 and (j or {}).get("verified") is True, f"room {rn} correct PIN -> {s}: {(j or {}).get('message', t)[:100]}")
    idn = r.get("identity_number")
    if idn:
        s, j, t = await v(rn, idn.strip()[-4:], create_ticket=False)
        h.rec("PIN_04", s == 200 and (j or {}).get("verification_type") == "CCCD", f"last 4 digits of the ID -> {s}; type={(j or {}).get('verification_type')}")
    else:
        h.pend("PIN_04", "the chosen room has no ID number saved")
    s, j, t = await v(rn, "", create_ticket=False)
    s1, j1, t1 = await v(rn, wrong, create_ticket=False)
    print("wrong", s1, t1[:200])
    h.rec("PIN_05", s1 == 400 and "Mã PIN phòng không chính xác" in t1, f"wrong PIN -> {s1}: {t1[:120]}")
    s2, j2, t2 = await v(rn, rn, create_ticket=False)
    h.rec("PIN_10", s2 == 400 and "không chính xác" in t2, f"room number {rn} used as the PIN -> {s2}: {t2[:100]}")
    last = None
    for i in range(6):
        s3, j3, t3 = await v(rn, wrong, create_ticket=False)
        last = (s3, t3)
        print("try", i + 1, s3, t3[:90])
    h.rec("PIN_06", last[0] == 429 and "sai mã PIN 5 lần" in last[1], f"after repeated wrong PINs -> {last[0]}: {last[1][:150]}")
    s4, j4, t4 = await v(rn, pin, create_ticket=False)
    h.rec("PIN_07", s4 == 429 and "sai mã PIN 5 lần" in t4 and "s)" in t4, f"right PIN during lock -> {s4}: {t4[:160]}")
    await asyncio.sleep(63)
    s5, j5, t5 = await v(rn, wrong, create_ticket=False)
    h.rec("PIN_09", s5 == 400 and "không chính xác" in t5, f"one wrong PIN after the lock ended -> {s5}: {t5[:100]} (lock again on the next try would show a counter that was not reset)")
    # reset counter by success
    s6, j6, t6 = await v(rn, pin, create_ticket=False)
    h.rec("PIN_08", s6 == 200 and (j6 or {}).get("verified") is True, f"right PIN after the lock ended -> {s6}")
    if non:
        s7, j7, t7 = await v(non[0]["room_number"], "1234", create_ticket=False)
        print("nonchk", s7, t7[:300])
        h.rec("PIN_11", s7 == 400 and "chưa làm thủ tục nhận phòng" in t7 and "front_desk" in t7, f"room {non[0]['room_number']} not checked in -> {s7}: {t7[:150]}")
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
    h.pend("PIN_01", "screen check; not run by the script")
    h.pend("PIN_02", "screen check; not run by the script")
    h.pend("PIN_12", "screen check; not run by the script")
    for k in ("PIN_13", "PIN_14", "PIN_15"):
        h.pend(k, "needs an NFC card and the browser NFC permission")
    h.pend("PIN_16", "needs a conversation on the Robot screen")
    h.save("res_b37.json")


asyncio.run(main())
