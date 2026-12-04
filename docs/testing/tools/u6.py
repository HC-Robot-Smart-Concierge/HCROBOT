import asyncio, json, subprocess, time, urllib.request, sysh
from b31b_helpers import clickt, body

BE = "D:/FPT_Learning2026/FPT_Ky9/Đồ Án/repo/HCROBOT/backend"


def kill_backend():
    ps = "Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | Where-Object { $_.CommandLine -match 'spawn_main|run.py' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force; $_.ProcessId }"
    return subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True).stdout.split()


def up():
    try:
        return urllib.request.urlopen("http://localhost:8000/docs", timeout=3).status == 200
    except Exception:
        return False


def start_backend():
    if up():
        return True
    subprocess.Popen([BE + "/.venv/Scripts/python.exe", "run.py"], cwd=BE, stdout=open("be2.log", "ab"), stderr=subprocess.STDOUT, creationflags=0x00000008 | 0x00000200)
    for _ in range(40):
        time.sleep(3)
        if up():
            return True
    return False


async def pick(h, name, text):
    return await h.js("(()=>{const i=document.querySelector('input[type=file]');const d=new DataTransfer();d.items.add(new File([%s],%s,{type:'text/markdown'}));i.files=d.files;i.dispatchEvent(new Event('change',{bubbles:true}));return i.files.length})()" % (json.dumps(text), json.dumps(name)))


async def main():
    h = await sysh.H().start()
    import sys
    case = sys.argv[1]
    if case == 'login':
      await h.fresh()
    await h.fill(0, "admin")
    await h.fill(1, sysh.PW)
    print("killed", kill_backend(), "up?", up())
    await asyncio.sleep(2)
    await h.js("document.querySelector('button[type=submit]').click();1")
    await asyncio.sleep(5)
    b = await body(h)
    print("LOGIN21:", b[-200:])
    h.rec("LOGIN_21", "Không thể kết nối tới máy chủ xác thực" in b, "banner " + ("found" if "Không thể kết nối tới máy chủ xác thực" in b else "NOT found; page end: " + b[-150:]))
    # LOGOUT_07
    await h.ui_login("admin")
    await h.go("/admin/portal", 5)
    kill_backend()
    await asyncio.sleep(2)
    await clickt(h, "Log out", exact=True)
    await asyncio.sleep(4)
    p = await h.js("location.pathname")
    tok = await h.js("localStorage.length")
    print("LOGOUT07", p, tok)
    h.rec("LOGOUT_07", p in ("/", ""), f"backend down, Log out clicked -> page {p}; local storage entries left: {tok} (case expects the Landing page)")
    # KB_13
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
    print("KB13:", b[b.find("Upload error") - 20:][:120] if "Upload error" in b else b[-200:])
    h.rec("KB_13", "Upload error" in b and sel, f"message 'Upload error' shown: {'Upload error' in b}; file still selected: {sel}")
    # RAT_15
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
    print("RAT15:", b[-250:])
    h.rec("RAT_15", "Chưa Lưu Được Đánh Giá" in b, "window " + ("'Chưa Lưu Được Đánh Giá' shown" if "Chưa Lưu Được Đánh Giá" in b else "not found: " + b[-150:]))
    h.save("res_u6.json")


asyncio.run(main())
