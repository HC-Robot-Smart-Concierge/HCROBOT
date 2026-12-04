import asyncio, json, os, sysh
from b31b_helpers import clickt, body

LIST = "JSON.stringify([...document.querySelectorAll('button,a,[role=button]')].filter(x=>x.getClientRects().length).map(x=>((x.innerText||'').trim().replace(/\\s+/g,' ')||x.title||x.getAttribute('aria-label')||'').slice(0,30)).filter(Boolean))"
VID = "JSON.stringify([...document.querySelectorAll('video')].map(v=>[v.videoWidth,v.videoHeight,!!v.srcObject,v.muted]))"


async def main():
    os.environ["CDP_PORT"] = "9333"
    robot = await sysh.H().start()
    os.environ["CDP_PORT"] = "9334"
    staff = await sysh.H().start()
    await robot.ui_login("robot_01")
    await staff.ui_login("concierge")
    await robot.go("/robot", 6)
    await asyncio.sleep(3)
    await clickt(robot, "Menu Dịch vụ")
    await asyncio.sleep(3)
    await clickt(robot, "Gọi lễ tân trực tiếp")
    await asyncio.sleep(6)
    rb = await body(robot)
    print("R-connecting:", "Đang kết nối với nhân viên" in rb)
    await clickt(staff, "Accept video call")
    await asyncio.sleep(10)
    print("staff open:", await clickt(staff, "Open call"))
    await asyncio.sleep(6)
    rb, sb = await body(robot), await body(staff)
    print("R:", rb[-420:])
    print("S:", sb[-420:])
    print("Rbtn", await robot.js(LIST))
    print("Sbtn", await staff.js(LIST))
    print("Rvid", await robot.js(VID), "Svid", await staff.js(VID))
    # mic toggle on robot
    await clickt(robot, "Tắt micro")
    await asyncio.sleep(1.5)
    print("Rbtn after mic:", await robot.js(LIST))
    print("R text:", (await body(robot))[-200:])
    print("S text after robot mic off:", (await body(staff))[-200:])
    await clickt(robot, "Tắt loa")
    await asyncio.sleep(1)
    print("Rbtn after speaker:", await robot.js(LIST))
    await clickt(staff, "Tắt máy ảnh")
    await asyncio.sleep(1.5)
    print("Sbtn after cam:", await staff.js(LIST), await staff.js(VID))
    for lbl in ("Chọn ngôn ngữ", "Ngôn ngữ"):
        print("lang click", lbl, await clickt(staff, lbl))
    await asyncio.sleep(1.5)
    print("S lang:", (await body(staff))[-500:])
    print("Sbtn lang:", await staff.js(LIST))
    # leave from staff
    await clickt(staff, "Rời khỏi cuộc gọi")
    await asyncio.sleep(4)
    print("R after leave:", (await body(robot))[-300:])
    print("S after leave:", (await body(staff))[-300:])


asyncio.run(main())
