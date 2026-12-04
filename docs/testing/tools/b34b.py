import asyncio, json, time, sysh


async def main():
    h = await sysh.H().start()
    await h.ui_login("admin")
    tok = await h.token("admin")
    s, orig, t = await h.api("GET", "/operations/robot/profile", None, tok)
    print("orig", s, json.dumps(orig, ensure_ascii=False)[:500])
    keep = {k: orig.get(k) for k in ("name", "status", "current_location", "is_online", "notes")}
    keep["battery_level"] = int(str(orig.get("battery", "100")).replace("%", "") or 100)

    async def put(body):
        return await h.api("PUT", "/operations/robot/profile", body, tok)

    async def notes():
        s, j, t = await h.api("GET", "/operations/notifications?department=Admin", None, tok)
        return s, (j if isinstance(j, list) else []), t

    s, j, t = await h.api("GET", "/operations/robot/profile", None, tok)
    need = ["name", "model_type", "serial_number", "firmware_version", "status", "battery", "current_location", "is_online", "ip_address", "notes"]
    miss = [k for k in need if k not in (j or {}) and not (k == "model_type" and "model" in (j or {}))]
    h.rec("PROF_01", s == 200 and not miss, f"API GET /operations/robot/profile -> {s}; missing keys: {miss}; keys={list((j or {}).keys())[:14]}")
    newname = orig["name"] + " UT"
    s, j, t = await put({"name": newname})
    s2, j2, t2 = await h.api("GET", "/operations/robot/profile", None, tok)
    h.rec("PROF_02", s == 200 and j2.get("name") == newname, f"PUT -> {s}; name now {j2.get('name')!r}; UI notice text not checked")
    hb = j.get("last_heartbeat") if j else None
    hb2 = (j2 or {}).get("last_heartbeat")
    h.rec("PROF_11", bool(hb2) and hb2 != (orig.get("last_heartbeat")), f"last_heartbeat before={orig.get('last_heartbeat')} after save={hb2}")
    s, j, t = await put({"battery_level": 150})
    h.pend("PROF_03", f"backend rejects 150 with HTTP {s} (field limit 0..100); the clamp to 100 is a web-screen step that was not run")
    s, j, t = await put({"battery_level": -5})
    h.pend("PROF_04", f"backend rejects -5 with HTTP {s} (field limit 0..100); the clamp to 0 is a web-screen step that was not run")
    s, j, t = await put({"status": "idle"})
    h.rec("PROF_05", s == 200 and j.get("status") == "IDLE", f"status 'idle' saved as {(j or {}).get('status')!r}")
    h.pend("PROF_06", "quick action buttons are on the web screen; not run by the script")
    b0 = len((await notes())[1])
    await put({"battery_level": 80, "status": "IDLE"})
    s, j, t = await put({"status": "ERROR"})
    await asyncio.sleep(1)
    s2, nl, t2 = await notes()
    hit = [n for n in nl if "CẢNH BÁO ROBOT" in (n.get("title") or "")]
    h.rec("PROF_07", s == 200 and bool(hit), f"status ERROR -> {s}; matching Admin notifications: {len(hit)} (list status {s2}, total {len(nl)})")
    await put({"status": "IDLE"})
    s, j, t = await put({"status": "OFFLINE"})
    await asyncio.sleep(1)
    s2, nl, t2 = await notes()
    hit = [n for n in nl if "CẢNH BÁO KẾT NỐI" in (n.get("title") or "")]
    h.rec("PROF_08", s == 200 and bool(hit), f"status OFFLINE -> {s}; matching Admin notifications: {len(hit)}")
    await put({"status": "IDLE", "is_online": True, "battery_level": 80})
    n_before = len([n for n in (await notes())[1] if "PIN YẾU" in (n.get("title") or "")])
    s, j, t = await put({"battery_level": 14})
    await asyncio.sleep(1)
    nl = (await notes())[1]
    n_after = len([n for n in nl if "PIN YẾU" in (n.get("title") or "")])
    h.rec("PROF_09", s == 200 and n_after == n_before + 1, f"battery 80 -> 14: low-battery notifications {n_before} -> {n_after}")
    await put({"battery_level": 80})
    n_before = len([n for n in (await notes())[1] if "PIN YẾU" in (n.get("title") or "")])
    s, j, t = await put({"battery_level": 15})
    await asyncio.sleep(1)
    n_after = len([n for n in (await notes())[1] if "PIN YẾU" in (n.get("title") or "")])
    h.rec("PROF_10", s == 200 and n_after == n_before, f"battery 80 -> 15: low-battery notifications {n_before} -> {n_after}")
    h.pend("PROF_12", "needs the shared backend to be stopped")
    # restore
    s, j, t = await put({"name": orig["name"], "status": orig["status"], "battery_level": keep["battery_level"], "is_online": orig.get("is_online"), "current_location": orig.get("current_location")})
    print("restore", s, j.get("name"), j.get("status"), j.get("battery"))
    h.save("res_b34b.json")


asyncio.run(main())
