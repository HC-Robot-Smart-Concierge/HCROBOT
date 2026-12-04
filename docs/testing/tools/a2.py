import asyncio, json, sysh
from b31b_helpers import clickt, body

SET = "(()=>{const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;const t=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;"


async def setph(h, ph, val, ta=False):
    d = "t" if ta else "s"
    tag = "textarea" if ta else "input"
    return await h.js(SET + "const e=[...document.querySelectorAll('%s')].find(x=>x.getClientRects().length&&x.placeholder===%s);if(!e)return false;%s.call(e,%s);e.dispatchEvent(new Event('input',{bubbles:true}));return true})()" % (tag, json.dumps(ph), d, json.dumps(val)))


async def sel(h, idx, text):
    return await h.js("(()=>{const l=[...document.querySelectorAll('.fixed select, form select')].filter(x=>x.getClientRects().length);const e=l[%d];const o=[...e.options].find(o=>o.text.includes(%s));const s=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;s.call(e,o.value);e.dispatchEvent(new Event('change',{bubbles:true}));return o.text})()" % (idx, json.dumps(text)))


async def main():
    h = await sysh.H().start()
    await h.ui_login("admin")
    tok = await h.token("admin")
    await h.go("/admin/portal", 6)
    await clickt(h, "Robot Advertisements", exact=True)
    await asyncio.sleep(4)
    await clickt(h, "Upload Media")
    await asyncio.sleep(2)
    await h.js("""(async()=>{const c=document.createElement('canvas');c.width=64;c.height=64;const x=c.getContext('2d');x.fillStyle='#c33';x.fillRect(0,0,64,64);const b=await new Promise(r=>c.toBlob(r,'image/png'));const f=new File([b],'ut_ad.png',{type:'image/png'});const i=document.querySelector('input[type=file]');const d=new DataTransfer();d.items.add(f);i.files=d.files;i.dispatchEvent(new Event('change',{bubbles:true}));return i.files.length})()""")
    await asyncio.sleep(1.5)
    await setph(h, "e.g. Royal Afternoon Tea, 5-Star Dinner Buffet...", "  UT UI Ad  ")
    await setph(h, "Summary of promotional message or discount offer...", "UT mô tả", ta=True)
    await setph(h, "e.g. Sky Lounge Bar — Craft Beers & Fine Wines", "UT UI Ad EN")
    print("facility", await sel(h, 0, "Infinity Pool"))
    print("gender", await sel(h, 1, "Female"))
    print("age", await sel(h, 2, "Adult (36"))
    await h.js("""(()=>{const f=[...document.querySelectorAll('form')].find(x=>x.innerText.includes('Start Upload'));const n=[...f.querySelectorAll('input[type=number]')];const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(n[0],'20');n[0].dispatchEvent(new Event('input',{bubbles:true}));s.call(n[1],'9');n[1].dispatchEvent(new Event('input',{bubbles:true}));})()""")
    await h.js("(()=>{const f=[...document.querySelectorAll('form')].find(x=>x.innerText.includes('Start Upload'));const c=[...f.querySelectorAll('input[type=checkbox]')];const last=c[c.length-1];if(!last.checked)last.click()})()")
    cb = await h.js("(()=>{const f=[...document.querySelectorAll('form')].find(x=>x.innerText.includes('Start Upload'));return [...f.querySelectorAll('input[type=checkbox]')].map(x=>x.checked)})()")
    print("checkboxes", cb)
    await asyncio.sleep(1)
    await clickt(h, "Start Upload")
    got = ""
    for _ in range(20):
        await asyncio.sleep(0.7)
        b = await body(h)
        if "uploaded" in b.lower() or "Upload failed" in b or "error" in b.lower():
            got = b
            break
    print("NOTICE:", got[got.lower().find("success") - 20:][:200] if got else b[-300:])
    ok_notice = "Successfully uploaded ad" in got
    s, j, t = await h.api("GET", "/advertisements", None, tok)
    mine = next((a for a in (j or []) if "UT UI Ad" in (a.get("title") or "")), None)
    print("AD:", json.dumps(mine, ensure_ascii=False)[:600])
    h.rec("ADV_02", ok_notice and bool(mine), f"image upload from the form: notice 'Successfully uploaded ad' shown={ok_notice}; ad listed by API={bool(mine)}; provider={(mine or {}).get('storage_provider')}")
    if mine:
        h.rec("ADV_04", mine["title"] == "UT UI Ad", f"title typed with spaces saved as {mine['title']!r}")
        h.rec("ADV_05", mine["duration_seconds"] == 20, f"duration field 20 -> {mine['duration_seconds']}")
        h.rec("ADV_06", mine["priority"] == 9, f"priority field 9 -> {mine['priority']} (display order itself checked in the API test)")
        h.rec("ADV_09", mine["target_gender"].lower() == "female" and "adult" in mine["target_age_group"].lower(), f"gender={mine['target_gender']}, age={mine['target_age_group']}")
        h.rec("ADV_10", bool(mine.get("facility_key")), f"facility_key={mine.get('facility_key')}")
        h.rec("ADV_11", mine.get("title_en") == "UT UI Ad EN", f"title_en={mine.get('title_en')!r}")
        h.rec("ADV_07", mine["is_active"] is True, f"'Activate immediately after upload' ticked -> is_active={mine['is_active']}")
        h.rec("ADV_19", (mine.get("storage_provider") or "") in ("local", "cloudinary", "external"), f"stored with provider {mine.get('storage_provider')} and url {str(mine.get('media_url'))[:60]}")
        # toggle and delete through UI
        await asyncio.sleep(1)
        await h.go("/admin/portal", 5)
        await clickt(h, "Robot Advertisements", exact=True)
        await asyncio.sleep(4)
        await h.js("(()=>{const i=document.querySelector('input[type=text][placeholder*=Search]');if(!i)return;const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(i,'UT UI Ad');i.dispatchEvent(new Event('input',{bubbles:true}))})()")
        await asyncio.sleep(2)
        await clickt(h, "Active")
        await asyncio.sleep(2)
        b = await body(h)
        print("TOGGLE:", b[-300:])
        s, j2, t = await h.api("GET", "/advertisements/" + mine["id"], None, tok)
        h.rec("ADV_16", (j2 or {}).get("is_active") != mine["is_active"], f"clicking the status button changed is_active from {mine['is_active']} to {(j2 or {}).get('is_active')}")
        await clickt(h, "Delete advertisement")
        await asyncio.sleep(2.5)
        s, j3, t = await h.api("GET", "/advertisements/" + mine["id"], None, tok)
        h.rec("ADV_17", s == 404, f"Delete advertisement + confirm dialog {getattr(h,'dialogs',None)} -> API status {s}; toast text not checked")
    h.save("res_a2.json")
    print("left", mine and mine["id"])


asyncio.run(main())
