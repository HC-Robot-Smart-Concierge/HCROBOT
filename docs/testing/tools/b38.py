import asyncio, json, time, sysh


async def main():
    h = await sysh.H().start()
    await h.ui_login("admin")
    tok = await h.token("admin")

    async def post(path, body):
        return await h.api("POST", path, body, tok)

    async def patch(path, body):
        return await h.api("PATCH", path, body, tok)

    # ---------- 3.7.4 taxi booking ----------
    s, j, t = await post("/operations/taxi/requests", {"booking_mode": "assistance", "room_number": "302", "description": "UT 2 guests"})
    print("assist", s, t[:200])
    h.rec("TXB_04", s == 201, f"API POST /operations/taxi/requests (assistance, room 302) -> {s}; ticket={(j or {}).get('ticket_code')}; robot speech not checked")
    h.rec("TXB_05", s == 201 and ("Nhờ đặt xe" in json.dumps(j or {}, ensure_ascii=False) or (j or {}).get("booking_mode") == "assistance"), f"assistance request created: mode={(j or {}).get('booking_mode')}; notification text for Concierge was not checked")
    s, j, t = await post("/operations/taxi/requests", {"booking_mode": "trip", "room_number": "302", "destination": "Sân bay Tân Sơn Nhất", "pickup_time": "08:00", "party_size": 2, "vehicle_type": "4-Seater Sedan"})
    print("trip", s, t[:300])
    trip = j or {}
    d = json.dumps(trip, ensure_ascii=False)
    h.rec("TXB_06", s == 201 and trip.get("destination") == "Sân bay Tân Sơn Nhất" and trip.get("party_size") == 2 and trip.get("vehicle_type") == "4-Seater Sedan", f"trip booking -> {s}; destination={trip.get('destination')}; pickup_time={trip.get('pickup_time')}; party={trip.get('party_size')}; vehicle={trip.get('vehicle_type')}")
    s, j, t = await post("/operations/taxi/requests", {"booking_mode": "assistance", "room_number": "301", "description": "x"})
    h.rec("TXB_07", s == 400 and "Room must be checked in before requesting taxi assistance" in t, f"assistance from room 301 (not checked in) -> {s}: {t[:120]}")
    s, j, t = await post("/operations/taxi/requests", {"booking_mode": "trip", "room_number": "302"})
    h.rec("TXB_08", s == 422 and "A destination is required for a trip booking" in t, f"trip without a destination -> {s}: {t[:140]}")
    s0, j0, t0 = await post("/operations/taxi/requests", {"booking_mode": "trip", "room_number": "302", "destination": "X", "party_size": 0})
    s1, j1, t1 = await post("/operations/taxi/requests", {"booking_mode": "trip", "room_number": "302", "destination": "X", "party_size": 101})
    h.rec("TXB_09", s0 == 422 and s1 == 422, f"passengers 0 -> {s0}; 101 -> {s1}")
    for k, n in (("TXB_01", "screen"), ("TXB_02", "screen"), ("TXB_03", "screen"), ("TXB_10", "backend stop"), ("TXB_11", "voice"), ("TXB_12", "45-second wait on the screen")):
        h.pend(k, "needs the %s check; not run by the script" % n)

    # ---------- 3.7.5 confirm taxi ----------
    tid = trip.get("ticket_code") or trip.get("id")
    base = "/operations/taxi/requests/" + str(tid)
    s, j, t = await patch(base, {"status": "Calling"})
    print("calling", s, t[:300])
    h.rec("TXC_01", s == 200 and (j or {}).get("status") in ("Calling", "Driver Assigned", "On The Way"), f"status Calling -> {s}: status={(j or {}).get('status')}; progress={(j or {}).get('progress')}")
    s, j, t = await patch(base, {"status": "Pending"})
    h.rec("TXC_05", s == 200 and (j or {}).get("status") == "Pending", f"back to Pending -> {s}: status={(j or {}).get('status')}")
    s, j, t = await patch(base, {"status": "thành công"})
    h.rec("TXC_03", s == 200 and (j or {}).get("status") == "Completed", f"status 'thành công' -> {s}: {(j or {}).get('status')}")
    s, j, t = await patch(base, {"status": "Pending", "assigned_driver": "UT Driver", "license_plate": "51A-000.00"})
    h.rec("TXC_06", s == 200 and (j or {}).get("assigned_driver") == "UT Driver" and (j or {}).get("license_plate") == "51A-000.00", f"driver and plate saved -> {s}: {(j or {}).get('assigned_driver')} / {(j or {}).get('license_plate')}")
    s, j, t = await patch(base, {"status": "Pending", "note": "UT note"})
    h.rec("TXC_07", s == 200 and "Ghi chú: UT note" in json.dumps(j or {}, ensure_ascii=False), f"note saved -> {s}; notes={(j or {}).get('notes')!r}")
    s, j, t = await patch(base, {"status": "Pending", "taxi_company": "UT Taxi", "driver_phone": "0900000000", "pickup_time": "09:00", "vehicle_type": "7-Seater SUV", "arranged_by": "UT Concierge"})
    h.rec("TXC_08", s == 200 and (j or {}).get("taxi_company") == "UT Taxi" and (j or {}).get("arranged_by") == "UT Concierge", f"arrangement saved -> {s}; company={(j or {}).get('taxi_company')}; by={(j or {}).get('arranged_by')}")
    s, j, t = await patch(base, {"status": "Pending", "taxi_company": "", "driver_phone": "", "pickup_time": "", "vehicle_type": ""})
    h.rec("TXC_09", s == 200 and not (j or {}).get("taxi_company") and not (j or {}).get("arranged_by"), f"blank arrangement fields -> {s}; company={(j or {}).get('taxi_company')!r}; by={(j or {}).get('arranged_by')!r}")
    s, j, t = await patch(base, {"status": "Pending", "assigned_driver": ""})
    h.rec("TXC_10", s == 200 and not (j or {}).get("assigned_driver"), f"driver left blank -> {s}; driver={(j or {}).get('assigned_driver')!r}")
    s, j, t = await patch(base, {"status": "Cancelled"})
    h.rec("TXC_04", s == 200 and (j or {}).get("status") == "Cancelled", f"cancel -> {s}: {(j or {}).get('status')}")
    s, j, t = await patch(base, {"status": "Completed"})
    h.rec("TXC_02", s == 200 and (j or {}).get("status") == "Completed", f"complete -> {s}: {(j or {}).get('status')}; progress={(j or {}).get('progress')}")
    s, j, t = await patch("/operations/taxi/requests/TX-00000", {"status": "Completed"})
    h.rec("TXC_11", s == 404 and "Không tìm thấy yêu cầu đặt xe Taxi" in t, f"unknown taxi request -> {s}: {t[:100]}")
    h.pend("TXC_12", "dashboard counters were not read by the script")

    # ---------- 3.7.3 confirm service request via tasks ----------
    s, j, t = await post("/operations/rooms/verify-pin", {"room_number": "302", "pin": "302", "action": "housekeeping", "items": "UT 2 towels for status test"})
    print("make ticket", s, t[:200])
    code = (j or {}).get("ticket_code")
    if not code:
        s, rooms, t = await h.api("GET", "/operations/rooms", None, tok)
        pin = next(r["pin_code"] for r in rooms if r["room_number"] == "302")
        s, j, t = await post("/operations/rooms/verify-pin", {"room_number": "302", "pin": pin, "action": "housekeeping", "items": "UT 2 towels for status test"})
        code = (j or {}).get("ticket_code")
    print("ticket", code)
    s, j, t = await h.api("PATCH", "/operations/tasks/" + str(code), {"status": "In Progress"}, tok)
    print("accept", s, t[:300])
    h.rec("CNF_01", s == 200 and "In Progress" in t, f"accept -> {s}: {t[:140]}")
    s, j, t = await h.api("PATCH", "/operations/tasks/" + str(code), {"status": "Completed"}, tok)
    h.rec("CNF_02", s == 200 and "Completed" in t, f"complete -> {s}: {t[:140]}")
    s, j, t = await h.api("PATCH", "/operations/tasks/" + str(code), {"status": "Pending"}, tok)
    h.rec("CNF_03", s == 200 and "Pending" in t, f"back to Pending -> {s}: {t[:160]}")
    s, j, t = await h.api("PATCH", "/operations/tasks/" + str(code), {"status": "Rejected", "reject_reason": "UT reason"}, tok)
    h.rec("CNF_06", s == 200 and "Rejected" in t, f"rejected with a reason -> {s}: {t[:160]}")
    s, j, t = await h.api("PATCH", "/operations/tasks/REQ-NOPE-000", {"status": "Completed"}, tok)
    print("unknown", s, t[:200])
    h.rec("CNF_12", s == 404 and "Không tìm thấy yêu cầu" in t, f"unknown request -> {s}: {t[:120]}")
    for k in ("CNF_04", "CNF_05", "CNF_07", "CNF_08", "CNF_09", "CNF_10", "CNF_11"):
        h.pend(k, "detail check on the staff screen or notification list; not run by the script")
    for k in ("SRQ_01", "SRQ_02", "SRQ_03", "SRQ_04", "SRQ_05", "SRQ_06", "SRQ_07", "SRQ_08", "SRQ_09"):
        h.pend(k, "needs the Robot screen and a department dashboard; not run by the script")
    h.save("res_b38.json")


asyncio.run(main())
