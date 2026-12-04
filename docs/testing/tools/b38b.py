import asyncio, json, sysh
async def main():
    h = await sysh.H().start(); await h.ui_login("admin"); tok = await h.token("admin")
    s,j,t = await h.api("POST","/operations/taxi/requests",{"booking_mode":"trip","room_number":"302","destination":"UT Hotel"},tok)
    base="/operations/taxi/requests/"+j["ticket_code"]
    s,j,t = await h.api("PATCH",base,{"status":"Pending","taxi_company":"","driver_phone":"","pickup_time":"","vehicle_type":"","arrangement_note":"","arranged_by":""},tok)
    print(s, j.get("taxi_company"), j.get("arranged_by"), j.get("driver_phone"))
    h.rec("TXC_09", s==200 and not j.get("taxi_company") and not j.get("arranged_by") and not j.get("driver_phone"), f"new request, all arrangement fields blank -> {s}; company={j.get('taxi_company')!r}; arranged_by={j.get('arranged_by')!r}")
    s,j,t = await h.api("PATCH",base,{"status":"Calling"},tok)
    print("calling", s, j.get("status"), {k:v for k,v in j.items() if "progress" in k})
    h.save("res_b38b.json")
asyncio.run(main())
