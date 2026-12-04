import asyncio, json, time, sysh


async def main():
    h = await sysh.H().start()
    await h.ui_login("admin")
    tok = await h.token("admin")
    s, menu, t = await h.api("GET", "/operations/kitchen/menu-items", None, tok)
    items = [m for m in (menu or []) if (m.get("price") or 0) > 0]
    print("menu", s, len(menu or []), [(m.get("name") or m.get("item_name"), m.get("price")) for m in items[:5]])
    it = items[0]
    name = it.get("name") or it.get("item_name")
    price = float(it["price"])
    room = "409"
    body = {"room_number": room, "items": [{"name": name, "qty": 2}], "note": "UT test order"}
    s, j, t = await h.api("POST", "/operations/room-service/orders", body, tok)
    print("order1", s, t[:300])
    total = (j or {}).get("total_amount")
    h.rec("ORD_08", s == 201 and bool((j or {}).get("order_number")), f"API POST /operations/room-service/orders -> {s}; order number {(j or {}).get('order_number')}; the screen text 'Đặt Món Thành Công!' was not checked")
    h.rec("ORD_12", s == 201 and total == price * 2, f"2 x {name} priced {price:.0f}: total_amount={total}")
    gname = (j or {}).get("guest_name")
    rphone = (j or {}).get("room_phone")
    h.rec("ORD_18", (gname or "").startswith("Khách Phòng") and (rphone or "").startswith("Ext") if gname else False, f"room {room}: guest_name={gname!r}, room_phone={rphone!r} (if the room has a guest record the check does not apply)")
    body2 = {"room_number": room, "items": [{"name": name, "qty": 1}], "note": "UT test order 2"}
    s2, j2, t2 = await h.api("POST", "/operations/room-service/orders", body2, tok)
    print("order2", s2, t2[:400])
    merged = bool((j2 or {}).get("is_merged")) or (j2 or {}).get("id") == (j or {}).get("id")
    h.rec("ORD_13", s2 in (200, 201) and merged, f"second order within 10 min -> {s2}; same order id={(j2 or {}).get('id') == (j or {}).get('id')}; is_merged={(j2 or {}).get('is_merged')}")
    its = (j2 or {}).get("items") or []
    line = [x for x in its if x.get("name") == name or x.get("item_name") == name]
    q = (line[0].get("qty") or line[0].get("quantity")) if line else None
    h.rec("ORD_15", q == 3, f"same dish merged: quantity on the line = {q} (2 + 1); total_amount={(j2 or {}).get('total_amount')}")
    s3, j3, t3 = await h.api("GET", "/operations/room-service/services", None, tok)
    svc = [x for x in (j3 or []) if (x.get("price") or 0) > 0]
    free = [x for x in (j3 or []) if not x.get("price")]
    print("svc", s3, len(j3 or []), svc[:1], free[:1])
    if svc:
        b = {"room_number": room, "items": [{"name": svc[0]["name"], "qty": 1}], "is_service_request": True, "note": "UT test service"}
        s4, j4, t4 = await h.api("POST", "/operations/room-service/orders", b, tok)
        print("service", s4, t4[:300])
        h.rec("ORD_19", s4 in (200, 201) and (j4 or {}).get("is_service_request") is True and (j4 or {}).get("total_amount") == float(svc[0]["price"]), f"service request -> {s4}; is_service_request={(j4 or {}).get('is_service_request')}; total={(j4 or {}).get('total_amount')} (price {svc[0]['price']})")
        b["note"] = "UT test service 2"
        s5, j5, t5 = await h.api("POST", "/operations/room-service/orders", b, tok)
        h.rec("ORD_21", s5 in (200, 201) and ((j5 or {}).get("is_merged") or (j5 or {}).get("id") == (j4 or {}).get("id")), f"second service request within 10 min -> {s5}; same id={(j5 or {}).get('id') == (j4 or {}).get('id')}")
    if free:
        b = {"room_number": "408", "items": [{"name": free[0]["name"], "qty": 1}], "is_service_request": True, "note": "UT test free"}
        s6, j6, t6 = await h.api("POST", "/operations/room-service/orders", b, tok)
        print("free", s6, t6[:200])
        h.rec("ORD_20", s6 in (200, 201) and (j6 or {}).get("total_amount") == 0, f"complimentary service -> {s6}; total={(j6 or {}).get('total_amount')} (the word 'Miễn phí' is a screen text, not checked)")
    for k, n in (("ORD_01", "screen"), ("ORD_02", "screen"), ("ORD_03", "screen"), ("ORD_04", "screen"), ("ORD_05", "screen"), ("ORD_06", "screen"), ("ORD_07", "screen"), ("ORD_09", "dashboard"), ("ORD_10", "dashboard"), ("ORD_11", "dashboard"), ("ORD_14", "dashboard"), ("ORD_16", "10-minute wait"), ("ORD_17", "a checked-in guest"), ("ORD_22", "screen"), ("ORD_23", "screen"), ("ORD_24", "backend stop"), ("ORD_25", "screen")):
        h.pend(k, "needs the %s check; not run by the script" % n)
    h.save("res_b36.json")


asyncio.run(main())
