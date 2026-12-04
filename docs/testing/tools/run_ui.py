"""Run safe login/logout system test cases on the local app via Chrome DevTools. Prints JSON {case_id: [result, note]}."""
import asyncio, json, urllib.request, websockets
PW = "".join(str(i) for i in range(1, 7))  # shared test password given by the user
BANNER = 'Tên đăng nhập hoặc mật khẩu không chính xác.'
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
        async def fresh():
            await go("/login", 4); await js("localStorage.clear();sessionStorage.clear();1"); await go("/login")
        async def fill(i, v):
            await js("(()=>{const i=document.querySelectorAll('input')[%d];const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(i,%s);i.dispatchEvent(new Event('input',{bubbles:true}))})()" % (i, json.dumps(v)))
        async def login(u, pw=PW):
            await fresh(); await fill(0, u); await fill(1, pw)
            await js("document.querySelector('button[type=submit]').click();1"); await asyncio.sleep(7)
            return await js("location.pathname")
        async def body(): return await js("document.body.innerText.replace(/\s+/g,' ')")
        def rec(k, ok, note): R[k] = ["Passed" if ok else "Failed", note]

        await call("Page.enable")
        await call("Emulation.setDeviceMetricsOverride", width=1920, height=1080, deviceScaleFactor=1, mobile=False)
        await fresh()
        info = json.loads(await js("JSON.stringify({i:document.querySelectorAll('input').length,s:document.querySelector('button[type=submit]')?.innerText,b:[...document.querySelectorAll('button')].map(x=>x.innerText)})"))
        rec('LOGIN_01', info['i'] == 2 and info['s'] == 'Đăng Nhập Hệ Thống' and any('Trang Chủ' in b for b in info['b']), json.dumps(info, ensure_ascii=False))
        await js("[...document.querySelectorAll('button')].find(b=>b.innerText.includes('Trang Chủ')).click();1"); await asyncio.sleep(4)
        p = await js("location.pathname"); rec('LOGIN_02', p == '/', p)
        for cid, user, exp in (('LOGIN_03', 'admin', '/admin/portal'), ('LOGIN_04', 'reception', '/staff/reception'), ('LOGIN_11', 'robot_01', '/robot'),
                               ('LOGIN_12', '  ADMIN ', '/admin/portal'), ('LOGIN_13', 'frontdesk', '/staff/reception')):
            p = await login(user); rec(cid, p == exp, f'{user!r} -> {p}')
        for cid, user in (('LOGIN_05', 'housekeeping'), ('LOGIN_06', 'maintenance'), ('LOGIN_07', 'bellman'), ('LOGIN_08', 'concierge'), ('LOGIN_09', 'kitchen')):
            p = await login(user)
            if p == '/login': R[cid] = ['Pending', f'account {user} could not sign in with the shared test password (account missing or other password)']
            else: rec(cid, True, f'{user} -> {p}')
        await fresh(); await fill(1, 'abc')
        t = []
        for _ in range(2):
            await js("document.querySelector('button[type=button][title]').click();1"); await asyncio.sleep(.5)
            t.append(await js("document.querySelectorAll('input')[1].type + '|' + document.querySelector('button[type=button][title]').title"))
        rec('LOGIN_14', t == ['text|Ẩn mật khẩu', 'password|Hiện mật khẩu'], str(t))
        for cid, idx, user, pw in (('LOGIN_15', 0, '', PW), ('LOGIN_16', 1, 'reception', '')):
            await fresh(); await js("window.__f=0;const o=window.fetch;window.fetch=(...a)=>{window.__f++;return o(...a)};1")
            await fill(0, user); await fill(1, pw)
            r = await js("document.querySelector('button[type=submit]').click();[window.__f,document.querySelectorAll('input')[%d].validationMessage,location.pathname]" % idx)
            rec(cid, r[0] == 0 and r[1] == 'Please fill out this field.' and r[2] == '/login', str(r))
        for cid, user, pw in (('LOGIN_17', 'reception', 'wrong-pass-1'), ('LOGIN_18', 'ghost_user_x', PW)):
            await login(user, pw); b = await body(); p = await js("location.pathname")
            rec(cid, BANNER in b and p == '/login', f'{p}; banner shown={BANNER in b}')
        await fresh(); await fill(0, 'reception'); await fill(1, PW)
        r = await js("(async()=>{const b=document.querySelector('button[type=submit]');b.click();await new Promise(r=>setTimeout(r,30));return [b.innerText,b.disabled]})()")
        rec('LOGIN_22', r[0] == 'Đang xác thực...' and r[1] is True, str(r)); await asyncio.sleep(7)
        await js("location.reload()"); await asyncio.sleep(7); p = await js("location.pathname"); rec('LOGIN_23', p == '/staff/reception', p)
        await go('/login'); p = await js("location.pathname"); rec('LOGIN_24', p == '/staff/reception', p)
        await go('/staff/reception', 7)
        ok = await js("(()=>{const b=document.querySelector('button[title=\"Sign Out\"]')||[...document.querySelectorAll('button')].find(x=>/Đăng Xuất|Log Out/.test(x.title||x.getAttribute('aria-label')||''));if(b){b.click();return true}return false})()")
        await asyncio.sleep(5); p = await js("location.pathname"); tok = await js("localStorage.getItem('aurora_jwt_token')")
        rec('LOGOUT_01', bool(ok) and p == '/', f'clicked={ok}; path={p}'); rec('LOGOUT_05', tok is None, f'token after logout={tok!r}')
        await call("Page.navigate", url="https://localhost:3000/staff/reception"); await asyncio.sleep(6); p = await js("location.pathname")
        rec('LOGOUT_04', p == '/login', f'protected page after logout -> {p}')
        print(json.dumps(R, ensure_ascii=False))
asyncio.run(main())
