import asyncio, json, os, sysh
from b31b_helpers import clickt, body

LIST = "JSON.stringify([...document.querySelectorAll('button,a,[role=button]')].filter(x=>x.getClientRects().length).map(x=>((x.innerText||'').trim().replace(/\\s+/g,' ')||x.title||x.getAttribute('aria-label')||'').slice(0,28)).filter(Boolean))"


async def main():
    os.environ["CDP_PORT"] = "9333"
    robot = await sysh.H().start()
    os.environ["CDP_PORT"] = "9334"
    staff = await sysh.H().start()
    await robot.ui_login("robot_01")
    await staff.ui_login("concierge")
    print("staff path", await staff.js("location.pathname"))
    await robot.go("/robot", 6)
    await asyncio.sleep(3)
    await clickt(robot, "Menu Dịch vụ")
    await asyncio.sleep(3)
    print("click call", await clickt(robot, "Gọi lễ tân trực tiếp"))
    await asyncio.sleep(6)
    print("ROBOT:", (await body(robot))[-400:])
    print(await robot.js(LIST))
    await asyncio.sleep(3)
    print("STAFF:", (await body(staff))[:600])
    print(await staff.js(LIST))
    print("accept", await clickt(staff, "Accept video call"))
    await asyncio.sleep(10)
    print("ROBOT2:", (await body(robot))[-500:])
    print(await robot.js(LIST))
    print("STAFF2:", (await body(staff))[-700:])
    print(await staff.js(LIST))
    print(await robot.js("JSON.stringify([...document.querySelectorAll('video')].map(v=>[v.videoWidth,v.videoHeight,v.paused,!!v.srcObject]))"))
    print(await staff.js("JSON.stringify([...document.querySelectorAll('video')].map(v=>[v.videoWidth,v.videoHeight,v.paused,!!v.srcObject]))"))


asyncio.run(main())
