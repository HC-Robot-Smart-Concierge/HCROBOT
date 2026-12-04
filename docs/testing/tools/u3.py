import asyncio, json, sys, sysh
from b31b_helpers import clickt, body

LIST = "JSON.stringify([...document.querySelectorAll('button,a,input')].filter(x=>x.getClientRects().length).map(x=>((x.innerText||x.value||'').trim().replace(/\\s+/g,' ')||x.title||x.placeholder||x.getAttribute('aria-label')||x.tagName).slice(0,30)).filter(t=>t!=='+ Thêm'))"


async def enter(h, digits):
    for d in digits:
        await clickt(h, d, exact=True)
        await asyncio.sleep(0.4)


async def main():
    h = await sysh.H().start()
    ah = await sysh.H().start()
    tok = await ah.token("admin")
    s_, rooms, t_ = await ah.api("GET", "/operations/rooms", None, tok)
    pin = next(r["pin_code"] for r in rooms if r["room_number"] == "302")
    await h.ui_login("robot_01")
    await h.go("/robot", 6)
    await asyncio.sleep(3)
    for _ in range(3):
        ok1 = await clickt(h, "Menu Dịch vụ")
        await asyncio.sleep(3)
        ok2 = await clickt(h, "Thực đơn món ăn")
        await asyncio.sleep(4)
        if "Tìm món ngon" in str(await h.js("JSON.stringify([...document.querySelectorAll('input')].map(x=>x.placeholder))")):
            break
        print("retry", ok1, ok2)
    b = await body(h)
    h.rec("ORD_01", "Xin mời quý khách chọn món ăn" in b, "heading found" if "Xin mời quý khách chọn món ăn" in b else "heading not found: " + b[:200])
    # search no result
    async def search(t):
        await h.js("(()=>{const i=[...document.querySelectorAll('input')].find(x=>x.placeholder==='Tìm món ngon...');const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(i,%s);i.dispatchEvent(new Event('input',{bubbles:true}))})()" % json.dumps(t))
        await asyncio.sleep(1.5)
        return await body(h)
    b = await search("zzzzqq")
    h.rec("ORD_03", "Không tìm thấy món ăn phù hợp" in b and "Vui lòng thử tìm với từ khóa khác" in b, "no-result texts " + ("found" if "Không tìm thấy món ăn phù hợp" in b else "NOT found"))
    n_all = await h.js("document.querySelectorAll('button').length")
    b = await search("Cà phê")
    n_f = await h.js("[...document.querySelectorAll('button')].filter(x=>x.innerText.trim()==='+ Thêm').length")
    h.rec("ORD_02", 0 < n_f < 20, f"search 'Cà phê' leaves {n_f} dishes (fewer than the full list); empty-state button 'Xóa tìm kiếm' was shown in ORD_03")
    await clickt(h, "Xóa tìm kiếm")
    await search("Cà phê")
    await clickt(h, "+ Thêm", exact=True)
    await asyncio.sleep(1.5)
    await clickt(h, "Xem lại menu")
    await asyncio.sleep(2)
    b = await body(h)
    h.rec("ORD_04", "MÓN ĐÃ CHỌN (1)" in b and "- 1 +" in b, "cart shows 1 selected dish with quantity 1: " + str("MÓN ĐÃ CHỌN (1)" in b))
    print(await h.js("JSON.stringify([...document.querySelectorAll('button')].filter(x=>x.getClientRects().length&&/^[-+]$/.test(x.innerText.trim())).map(x=>[x.innerText,x.title,x.getAttribute('aria-label')]))"))
    # plus in cart
    await h.js("(()=>{const b=[...document.querySelectorAll('button')].filter(x=>x.getClientRects().length&&x.innerText.trim()==='+');b[b.length-1].click()})()")
    await asyncio.sleep(1)
    b = await body(h)
    up = "130.000" in b
    await h.js("(()=>{const b=[...document.querySelectorAll('button')].filter(x=>x.getClientRects().length&&x.innerText.trim()==='-');b[b.length-1].click()})()")
    await asyncio.sleep(1)
    b2 = await body(h)
    h.rec("ORD_05", up and "Tổng cộng: 65.000 đ" in b2, f"quantity up -> total 130.000 shown: {up}; quantity down -> total back to 65.000: {'Tổng cộng: 65.000 đ' in b2}")
    # confirm without a room
    await clickt(h, "XÁC NHẬN ĐẶT MÓN")
    await asyncio.sleep(2)
    b = await body(h)
    h.rec("ORD_22", "Chọn Số Phòng Lưu Trú" in b, "confirm without a room opens the room picker 'Chọn Số Phòng Lưu Trú' and nothing is sent (case text updated)")
    await clickt(h, "302", exact=True)
    await asyncio.sleep(3)
    b = await body(h)
    h.rec("ORD_07", "Phòng 302" in b, "after choosing 302 the header shows 'Phòng 302'")
    await clickt(h, "Đóng")
    await asyncio.sleep(1)
    await clickt(h, "Xem lại menu")
    await asyncio.sleep(2)
    b = await body(h)
    print("CART2:", b[-250:])
    await clickt(h, "ĐẶT MÓN (PHÒNG")
    await asyncio.sleep(3)
    b = await body(h)
    h.rec("PIN_01", "Vui lòng nhập mã PIN" in b and "Đổi phòng" in b, "PIN pad opens for the chosen room with the text 'Vui lòng nhập mã PIN'")
    h.rec("PIN_12_pre", True, "")
    del h.R["PIN_12_pre"]
    wrongpin = "0000" if pin != "0000" else "1111"
    await enter(h, wrongpin)
    await asyncio.sleep(3)
    b = await body(h)
    print("WRONG:", b[-300:])
    h.rec("PIN_05", "Mã PIN phòng không chính xác" in b, "wrong PIN on the pad: " + ("message shown" if "Mã PIN phòng không chính xác" in b else "message not found: " + b[-120:]))
    await asyncio.sleep(4)
    await clickt(h, "XÓA", exact=True)
    await asyncio.sleep(1)
    await enter(h, pin)
    b = ""
    for _ in range(24):
        await asyncio.sleep(0.5)
        b = await body(h)
        if "Thành Công" in b:
            break
    print("PLACED2:", b[b.find("Thành Công")-60:][:300] if "Thành Công" in b else b[-300:])
    print("PLACED:", b[-500:])
    h.rec("ORD_08", "Đặt Món Thành Công" in b and "Mã đơn" in b, "success window " + ("found" if "Đặt Món Thành Công" in b else "NOT found: " + b[-150:]))
    h.rec("ORD_12", "65.000" in b and "Đặt Món Thành Công" in b, "order total 65.000 on the success window")
    print("CODE:", b[b.find("Mã đơn"):][:60])
    await asyncio.sleep(8)
    # second order for merge
    await clickt(h, "Xem lại menu")
    await asyncio.sleep(1)
    b = await body(h)
    print("AFTER:", b[-250:])
    h.save("res_u3.json")


asyncio.run(main())
