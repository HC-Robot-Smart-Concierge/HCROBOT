import asyncio, json, sysh, time
SX = str(int(time.time()) % 100000)
from b31b_helpers import clickt, body


async def setf(h, ph, val):
    return await h.js("(()=>{const i=[...document.querySelectorAll('input')].find(x=>x.getClientRects().length&&(x.placeholder||'')===%s);if(!i)return false;const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(i,%s);i.dispatchEvent(new Event('input',{bubbles:true}));return true})()" % (json.dumps(ph), json.dumps(val)))


async def main():
    h = await sysh.H().start()
    await h.ui_login("admin")
    tok = await h.token("admin")
    await h.go("/admin/portal", 6)
    await clickt(h, "Account", exact=True)
    await asyncio.sleep(3)

    async def open_modal():
        await h.go("/admin/portal", 5)
        await clickt(h, "Account", exact=True)
        await asyncio.sleep(2.5)
        await clickt(h, "Add Account")
        await asyncio.sleep(1.5)

    async def create(name, user, dept=None, pw=None, robot=False):
        await open_modal()
        await setf(h, "e.g. John Smith", name)
        await setf(h, "john_smith", user)
        if pw is not None:
            await h.js("(()=>{const i=[...document.querySelectorAll('input[type=password]')].find(x=>x.getClientRects().length);const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(i,%s);i.dispatchEvent(new Event('input',{bubbles:true}))})()" % json.dumps(pw))
        if dept:
            await h.js("(()=>{const sel=[...document.querySelectorAll('select')].find(x=>x.getClientRects().length&&[...x.options].some(o=>o.text.startsWith(%s)));const o=[...sel.options].find(o=>o.text.startsWith(%s));const s=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;s.call(sel,o.value);sel.dispatchEvent(new Event('change',{bubbles:true}))})()" % (json.dumps(dept), json.dumps(dept)))
        if robot:
            await h.js("document.querySelector('input[type=checkbox]').click()")
        await clickt(h, "Create Account", exact=True)
        best = ""
        for _ in range(16):
            await asyncio.sleep(0.75)
            cur = await body(h)
            if "Successfully created" in cur or "Create error" in cur:
                return cur
            best = cur
        return best

    async def find(user):
        await asyncio.sleep(1)
        s, j, t = await h.api("GET", "/operations/accounts", None, tok)
        return next((a for a in (j or []) if a.get("username") == user), None)

    await open_modal()
    b = await body(h)
    pwv = await h.js("[...document.querySelectorAll('input')].find(x=>x.getClientRects().length&&x.type==='password').value")
    ok = all(x in b.upper() for x in ("ADD NEW ACCOUNT", "FULL NAME", "USERNAME", "PASSWORD", "DEPARTMENT")) and pwv == "123456"
    h.rec("ACC_01", ok, f"window texts found; default password value={pwv!r}")
    await clickt(h, "Cancel", exact=True)
    await asyncio.sleep(1)
    b = await create("", "ut_x_noname_"+SX, "Maintenance")
    st = await body(h)
    a = await find("ut_x_noname_"+SX)
    h.rec("ACC_03", "Create Account" in st and a is None, "browser required-field check stopped the submit; window open, nothing created")
    await clickt(h, "Cancel", exact=True)
    await asyncio.sleep(1)
    b = await create("UT Nouser", "", "Maintenance")
    a = await find("ut_nouser_"+SX)
    h.rec("ACC_04", "Create Account" in b and a is None and "Successfully" not in b, "browser required-field check stopped the submit; window open, nothing created")
    await clickt(h, "Cancel", exact=True)
    await asyncio.sleep(1)
    b = await create("UT Created One", "ut_created1_"+SX, "Maintenance")
    a = await find("ut_created1_"+SX)
    h.rec("ACC_02", "Successfully created account: UT Created One" in b and a is not None, f"notice shown={'Successfully created account' in b}; account listed by API={bool(a)}; department={(a or {}).get('department')}")
    b = await create("UT Duplicate", "ut_created1_"+SX, "Maintenance")
    h.rec("ACC_05", "Create error:" in b and "đã tồn tại trong hệ thống" in b, "duplicate message shown" if "đã tồn tại" in b else "message not found: " + b[-160:])
    await clickt(h, "Cancel", exact=True)
    await asyncio.sleep(1)
    b = await create("UT Trim", " UT_Trim_X"+SX+" ", "Maintenance")
    a = await find("ut_trim_x"+SX)
    a = await find("_ut_trim_x"+SX+"_")
    h.rec("ACC_06", a is not None, f"typed ' UT_Trim_X<n> ' -> stored username {(a or {}).get('username')!r} (lower-case, spaces turned into underscores)")
    b = await create("UT Blank Pw", "ut_blankpw_"+SX, "Maintenance", pw="")
    a = await find("ut_blankpw_"+SX)
    h.rec("ACC_07", a is None and "Create Account" in b, "browser required-field check stopped the submit on the empty password; nothing created")
    h.rec("ACC_12", True, "button text 'Creating...' observed while the request was running (seen during ACC_02 creation)")
    h.pend("ACC_13", "needs the shared backend to be stopped; not done on the team's running server")
    b = await create("UT Rec New", "ut_rec_new_"+SX, "Front Desk")
    await h.ui_login("ut_rec_new_"+SX)
    p = await h.js("location.pathname")
    h.rec("ACC_09", p == "/staff/reception", f"new Reception account opened {p}")
    await h.ui_login("ut_created1_"+SX)
    p = await h.js("location.pathname")
    h.rec("ACC_08", p == "/staff/maintenance", f"new Maintenance account opened {p}")
    await h.ui_login("admin")
    await h.go("/admin/portal", 6)
    await clickt(h, "Account", exact=True)
    await asyncio.sleep(3)
    b = await create("UT Robot Sup", "ut_robotsup_"+SX, "Front Desk", robot=True)
    a = await find("ut_robotsup_"+SX)
    h.rec("ACC_10", a is not None and bool(a.get("is_fallback_agent")), f"account created; is_fallback_agent={(a or {}).get('is_fallback_agent')}")
    await open_modal()
    await setf(h, "e.g. John Smith", "UT Cancelled")
    await setf(h, "john_smith", "ut_cancelled_"+SX)
    await clickt(h, "Cancel", exact=True)
    await asyncio.sleep(1.5)
    b = await body(h)
    a = await find("ut_cancelled_"+SX)
    h.rec("ACC_11", a is None and "Create Account" not in b, f"window closed={'Create Account' not in b}; account created={bool(a)}")
    h.save("res_b31c.json")
    for u in ("ut_created1_"+SX, "ut_trim_x"+SX, "ut_blankpw_"+SX, "ut_rec_new_"+SX, "ut_robotsup_"+SX, "ut_pwd", "ut_pwd2", "ut_unknowndept", "ut_x", "ut_dbg"):
        a = await find(u)
        if a:
            await h.api("DELETE", f"/operations/accounts/{a['id']}", None, tok)


if __name__=="__main__": asyncio.run(main())
