import asyncio, json, subprocess, sys, sysh
from b31b_helpers import clickt, body


def kill_backend():
    ps = "Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | Where-Object { $_.CommandLine -match 'spawn_main|run.py' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force; $_.ProcessId }"
    return subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True).stdout.split()


async def pick(h, name, text):
    return await h.js("(()=>{const i=document.querySelector('input[type=file]');const d=new DataTransfer();d.items.add(new File([%s],%s,{type:'text/markdown'}));i.files=d.files;i.dispatchEvent(new Event('change',{bubbles:true}));return i.files.length})()" % (json.dumps(text), json.dumps(name)))


async def main():
    case = sys.argv[1]
    h = await sysh.H().start()
    if case == "login":
        await h.fresh()
        await h.fill(0, "admin")
        await h.fill(1, sysh.PW)
        kill_backend()
        await asyncio.sleep(2)
        await h.js("document.querySelector('button[type=submit]').click();1")
        await asyncio.sleep(5)
        b = await body(h)
        h.rec("LOGIN_21", "Không thể kết nối tới máy chủ xác thực" in b, "banner " + ("found" if "Không thể kết nối tới máy chủ xác thực" in b else "NOT found; page end: " + b[-150:]))
    elif case == "logout":
        await h.ui_login("admin")
        await h.go("/admin/portal", 5)
        kill_backend()
        await asyncio.sleep(2)
        await clickt(h, "Log out", exact=True)
        await asyncio.sleep(4)
        p = await h.js("location.pathname")
        n = await h.js("localStorage.length")
        h.rec("LOGOUT_07", p in ("/", ""), f"backend down, Log out clicked -> page {p}; local storage entries left: {n} (case expects the Landing page)")
    elif case == "kb":
        await h.ui_login("admin")
        await h.go("/admin/portal", 5)
        await clickt(h, "Knowledge & AI", exact=True)
        await asyncio.sleep(1.5)
        await clickt(h, "Knowledge Vault", exact=True)
        await asyncio.sleep(3)
        await pick(h, "ut_down.md", "# x\ny\n")
        await asyncio.sleep(1)
        kill_backend()
        await asyncio.sleep(2)
        await clickt(h, "Upload & Ingest to Robot")
        await asyncio.sleep(5)
        b = await body(h)
        sel = "ut_down.md" in b
        h.rec("KB_13", "Upload error" in b and sel, f"message 'Upload error' shown: {'Upload error' in b}; file still selected: {sel}")
    elif case == "rat":
        await h.ui_login("robot_01")
        await h.go("/robot", 6)
        await asyncio.sleep(3)
        await clickt(h, "Menu Dịch vụ")
        await asyncio.sleep(3)
        await clickt(h, "Hoàn tất")
        await asyncio.sleep(3)
        kill_backend()
        await asyncio.sleep(2)
        await clickt(h, "2 sao")
        await asyncio.sleep(3)
        b = await body(h)
        h.rec("RAT_15", "Chưa Lưu Được Đánh Giá" in b, "window " + ("'Chưa Lưu Được Đánh Giá' shown" if "Chưa Lưu Được Đánh Giá" in b else "not found: " + b[-150:]))
    h.save("res_u7_%s.json" % case)


asyncio.run(main())
