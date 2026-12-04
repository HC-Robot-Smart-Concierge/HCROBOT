"""Shared harness for system-test batches: Chrome DevTools (port 9333) + authenticated API calls through the frontend proxy."""
import asyncio, json, urllib.request, websockets, os
PW = "".join(str(i) for i in range(1, 7))  # shared test password of this local app, given by the user
BASE = "https://localhost:3000"
RES_FILE = "ui_results.json"


class H:
    def __init__(self):
        self.n = 0
        self.R = {}

    async def start(self):
        pages = [p for p in json.load(urllib.request.urlopen("http://127.0.0.1:%s/json" % os.environ.get("CDP_PORT","9333"))) if p["type"] == "page"]
        self.ws = await websockets.connect(pages[0]["webSocketDebuggerUrl"], max_size=None)
        await self.call("Page.enable")
        await self.call("Emulation.setDeviceMetricsOverride", width=1920, height=1080, deviceScaleFactor=1, mobile=False)
        return self

    async def call(self, m, **p):
        self.n += 1
        await self.ws.send(json.dumps({"id": self.n, "method": m, "params": p}))
        while True:
            r = json.loads(await asyncio.wait_for(self.ws.recv(), 90))
            if r.get("method") == "Page.javascriptDialogOpening":
                await self.ws.send(json.dumps({"id": 900000 + len(getattr(self, "dialogs", [])), "method": "Page.handleJavaScriptDialog", "params": {"accept": True}}))
                self.dialogs = getattr(self, "dialogs", []) + [r["params"].get("message")]
                continue
            if r.get("id") == self.n:
                if "error" in r:
                    raise RuntimeError(r["error"])
                return r["result"]

    async def js(self, e):
        r = await self.call("Runtime.evaluate", expression=e, returnByValue=True, awaitPromise=True)
        return r["result"].get("value")

    async def go(self, p, w=6):
        await self.call("Page.navigate", url=BASE + p)
        await asyncio.sleep(w)

    async def fresh(self):
        await self.go("/login", 3)
        await self.js("localStorage.clear();sessionStorage.clear();1")
        await self.go("/login", 4)

    async def fill(self, i, v):
        await self.js("(()=>{const i=document.querySelectorAll('input')[%d];const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(i,%s);i.dispatchEvent(new Event('input',{bubbles:true}))})()" % (i, json.dumps(v)))

    async def ui_login(self, u, pw=PW):
        await self.fresh()
        await self.fill(0, u)
        await self.fill(1, pw)
        await self.js("document.querySelector('button[type=submit]').click();1")
        await asyncio.sleep(7)
        return await self.js("location.pathname")

    async def api(self, method, path, body=None, token=None):
        h = {}
        if token:
            h["Authorization"] = "Bearer " + token
        if body is not None:
            h["Content-Type"] = "application/json"
        data = json.dumps(json.dumps(body)) if body is not None else "undefined"
        expr = ("fetch(%s,{method:%s,headers:%s,body:%s}).then(async r=>{let t=await r.text();let j=null;try{j=JSON.parse(t)}catch(e){};return [r.status,j,t.slice(0,400)]}).catch(e=>['ERR',null,String(e)])"
                % (json.dumps("/api/v1" + path), json.dumps(method), json.dumps(h), data))
        return await self.js(expr)

    async def token(self, u, pw=PW):
        s, j, t = await self.api("POST", "/auth/login", {"username": u, "password": pw})
        return (j or {}).get("access_token")

    def rec(self, k, ok, note):
        self.R[k] = ["Passed" if ok else "Failed", note[:280]]

    def pend(self, k, note):
        self.R[k] = ["Pending", note[:280]]

    def save(self, name):
        old = json.load(open(RES_FILE, encoding="utf-8")) if os.path.exists(RES_FILE) else {}
        old.update(self.R)
        json.dump(old, open(RES_FILE, "w", encoding="utf-8"), ensure_ascii=False)
        json.dump(self.R, open(name, "w", encoding="utf-8"), ensure_ascii=False)
        for k, v in self.R.items():
            print(k, v[0], "|", v[1][:100])
