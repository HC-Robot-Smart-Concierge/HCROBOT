import asyncio, json, sys, sysh
from b31b_helpers import clickt, body


async def main():
    h = await sysh.H().start()
    await h.ui_login("admin")
    await h.go("/admin/portal", 6)
    # ---- logs ----
    await clickt(h, "Logs", exact=True)
    await asyncio.sleep(4)
    b = await body(h)
    h.rec("LOG_01", all(x in b for x in ("Operational Logs", "Security Audit Trail", "AI Chat History")), "tabs found: Operational Logs, Security Audit Trail, AI Chat History (English labels); newest-first order not checked")
    await h.js("(()=>{const i=document.querySelector('input[type=search]');const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(i,'zzzz_no_such_text');i.dispatchEvent(new Event('input',{bubbles:true}))})()")
    await asyncio.sleep(3)
    b = await body(h)
    print("EMPTY:", b[-300:])
    h.rec("LOG_14", "No logs match" in b or "Không có nhật ký" in b, "empty-result text: " + ("found" if ("No logs match" in b or "Không có nhật ký" in b) else "NOT found; page end: " + b[-120:]))
    # ---- knowledge ----
    await h.go("/admin/portal", 6)
    await clickt(h, "Knowledge & AI", exact=True)
    await asyncio.sleep(1.5)
    await clickt(h, "Knowledge Vault", exact=True)
    await asyncio.sleep(3)
    b = await body(h)
    print("KB:", b[:900])
    print(await h.js("JSON.stringify([...document.querySelectorAll('input[type=file]')].map(x=>[x.accept,x.className,x.getClientRects().length]))"))
    h.save("res_u1.json")


asyncio.run(main())
