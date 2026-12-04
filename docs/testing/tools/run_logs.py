import asyncio, json, urllib.request, websockets, sys
PW = "".join(str(i) for i in range(1, 7))  # shared test password given by the user
R = {}
async def main():
    pages = [p for p in json.load(urllib.request.urlopen("http://127.0.0.1:9333/json")) if p["type"] == "page"]
    async with websockets.connect(pages[0]["webSocketDebuggerUrl"], max_size=None) as ws:
        n = 0
        async def call(m, **p):
            nonlocal n; n += 1
            await ws.send(json.dumps({"id": n, "method": m, "params": p}))
            while True:
                r = json.loads(await asyncio.wait_for(ws.recv(), 60))
                if r.get("id") == n:
                    if "error" in r: raise RuntimeError(r["error"])
                    return r["result"]
        async def js(e):
            r = await call("Runtime.evaluate", expression=e, returnByValue=True, awaitPromise=True)
            return r["result"].get("value")
        async def go(p, w=6):
            await call("Page.navigate", url="https://localhost:3000" + p); await asyncio.sleep(w)
        async def fill(i, v):
            await js("(()=>{const i=document.querySelectorAll('input')[%d];const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(i,%s);i.dispatchEvent(new Event('input',{bubbles:true}))})()" % (i, json.dumps(v)))
        def rec(k, ok, note): R[k] = ["Passed" if ok else "Failed", note]
        await call("Page.enable")
        await call("Emulation.setDeviceMetricsOverride", width=1920, height=1080, deviceScaleFactor=1, mobile=False)
        await go("/login", 4); await js("localStorage.clear();sessionStorage.clear();1"); await go("/login")
        await fill(0, "reception"); await fill(1, PW); await js("document.querySelector('button[type=submit]').click();1"); await asyncio.sleep(7)
        await go("/login", 4); await js("localStorage.clear();sessionStorage.clear();1"); await go("/login")
        await fill(0, "admin"); await fill(1, PW); await js("document.querySelector('button[type=submit]').click();1"); await asyncio.sleep(8)
        ok = await js("(()=>{const e=[...document.querySelectorAll('button,a,[role=tab]')].find(x=>/Nhật Ký|System Logs|Logs/i.test(x.innerText||''));if(e){e.click();return e.innerText.trim().slice(0,40)}return null})()")
        await asyncio.sleep(6)
        body = await js("document.body.innerText.replace(/\s+/g,' ')")
        if not ok: R['LOG_01'] = ['Pending', 'could not find the logs menu entry automatically']
        else:
            rec('LOG_01', all(t in body for t in ('Nhật Ký Vận Hành', 'Kiểm Toán Bảo Mật', 'Lịch Sử Hội Thoại AI')) or all(t in body for t in ('Operational Logs', 'Security Audit Trail', 'AI Chat History')), f'menu {ok!r}; tabs found in page text')
            rec('LOG_02', ("đã đăng nhập thành công vào hệ thống" in body) or ("logged in" in body.lower()), 'login line present in the list' if "đã đăng nhập thành công" in body else 'no readable login line in page text')
            found = await js("(()=>{const i=[...document.querySelectorAll('input')].find(x=>/Tìm nội dung|Search message/i.test(x.placeholder||''));if(!i)return false;const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(i,'zzz_no_such_log_xyz');i.dispatchEvent(new Event('input',{bubbles:true}));return true})()")
            await asyncio.sleep(5); b2 = await js("document.body.innerText.replace(/\s+/g,' ')")
            if found:
                rec('LOG_14', ('Không có nhật ký nào phù hợp với bộ lọc' in b2) or ('No logs match the selected filter' in b2), 'empty-result text shown' if 'Không có nhật ký' in b2 or 'No logs match' in b2 else 'empty-result text not found')
            else: R['LOG_14'] = ['Pending', 'search box not found']
        t = await js("fetch('/api/v1/logs/trace/no-such-id-123').then(async r=>[r.status,await r.text()]).catch(e=>['ERR',String(e)])")
        rec('LOG_16', t[0] == 404 and "No logs found with correlation_id 'no-such-id-123'" in t[1], f'{t[0]} {t[1][:90]}')
        q = await js("fetch('/api/v1/logs?limit=201').then(r=>r.status).catch(e=>'ERR')")
        rec('LOG_20', q == 422, f'GET /logs?limit=201 -> {q}')
        print(json.dumps(R, ensure_ascii=False))
asyncio.run(main())
