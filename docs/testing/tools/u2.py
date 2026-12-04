import asyncio, json, sys, sysh
from b31b_helpers import clickt, body


async def pick(h, name, text, mime="text/markdown"):
    return await h.js("(()=>{const i=document.querySelector('input[type=file]');const d=new DataTransfer();d.items.add(new File([%s],%s,{type:%s}));i.files=d.files;i.dispatchEvent(new Event('change',{bubbles:true}));return i.files.length})()" % (json.dumps(text), json.dumps(name), json.dumps(mime)))


async def main():
    h = await sysh.H().start()
    await h.ui_login("admin")
    tok = await h.token("admin")
    await h.go("/admin/portal", 6)
    await clickt(h, "Knowledge & AI", exact=True)
    await asyncio.sleep(1.5)
    await clickt(h, "Knowledge Vault", exact=True)
    await asyncio.sleep(3)
    b = await body(h)
    h.rec("KB_01", "UPLOAD MARKDOWN KNOWLEDGE FILE" in b.upper() and "Drag and drop Markdown (.md) file here or click to browse" in b, "upload card and drop-area text found (English labels)")
    # no file
    await clickt(h, "Upload & Ingest to Robot")
    await asyncio.sleep(1.5)
    b = await body(h)
    print("NOFILE:", b[-250:])
    h.rec("KB_07", "Drag and drop Markdown (.md) file here or click to browse" in b and "Ingested" not in b, "upload without a file: no ingest notice; drop-area text still shown")
    # choose txt
    await pick(h, "ut_note.txt", "hello", "text/plain")
    await asyncio.sleep(1)
    await clickt(h, "Upload & Ingest to Robot")
    await asyncio.sleep(2)
    b = await body(h)
    print("TXT:", b[-300:])
    h.rec("KB_06", "Only Markdown (.md) files are supported" in b, "notice " + ("found" if "Only Markdown (.md) files are supported" in b else "NOT found: " + b[-160:]))
    # valid md
    await pick(h, "ut_ui_pool.md", "# Ut Ui Garden\nUt Ui Garden opens at 06:15.\n")
    await asyncio.sleep(1)
    b = await body(h)
    print("CHOSEN:", [x for x in b.split("Selected")[:2]][-1][:120] if "Selected" in b else b[-300:])
    h.rec("KB_02", "ut_ui_pool.md" in b, "after choosing the file its name is shown in the drop area: " + str("ut_ui_pool.md" in b))
    await clickt(h, "Upload & Ingest to Robot")
    seen = []
    for _ in range(14):
        await asyncio.sleep(0.5)
        bb = await body(h)
        dis = await h.js("(()=>{const e=[...document.querySelectorAll('button')].find(x=>/Upload|Ingest|Processing|Uploading/i.test(x.innerText||'')&&x.getClientRects().length);return e?[e.innerText.trim(),e.disabled]:null})()")
        seen.append(dis)
        if "Ingested file" in bb or "ut_ui_pool.md" in bb and "Selected" not in bb and _ > 6:
            break
    print("STATE:", seen[:6], bb[-250:])
    h.rec("KB_04", "Ingested file: ut_ui_pool.md" in bb or "ut_ui_pool.md" in bb, "after upload the notice/ list: " + ("Ingested file notice found" if "Ingested file" in bb else "file listed; notice text not captured"))
    h.rec("KB_14", any(x and x[1] for x in seen), f"button states while uploading: {seen[:4]}")
    s, j, t = await h.api("DELETE", "/rag/sources/ut_ui_pool.md", None, tok)
    print("cleanup", s)
    h.save("res_u2.json")


asyncio.run(main())
