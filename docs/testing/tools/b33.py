import asyncio, json, time, os, sysh

VAULT = "D:/FPT_Learning2026/FPT_Ky9/Đồ Án/repo/HCROBOT/backend/knowledge_vault"


async def main():
    h = await sysh.H().start()
    await h.ui_login("admin")
    tok = await h.token("admin")

    async def up(name, text, tag="file"):
        expr = ("(async()=>{const f=new FormData();f.append('file',new Blob([%s],{type:'text/markdown'}),%s);f.append('category','general');"
                "const r=await fetch('/api/v1/rag/upload-file',{method:'POST',headers:{Authorization:'Bearer %s'},body:f});const t=await r.text();let j=null;try{j=JSON.parse(t)}catch(e){};return [r.status,j,t.slice(0,300)]})()"
                % (json.dumps(text), json.dumps(name), tok))
        return await h.js(expr)

    async def sources():
        s, j, t = await h.api("GET", "/rag/sources", None, tok)
        return s, j

    t0 = time.time()
    n1 = "ut_pool_en.md"
    txt = "# Ut Sky Garden\nThe Ut Sky Garden opens at 07:45 every day.\n\n# Ut Night Bar\nThe Ut Night Bar closes at 23:15.\n"
    s, j, t = await up(n1, txt)
    dt = round(time.time() - t0, 1)
    print("upload", s, dt, t[:200])
    s2, src = await sources()
    print("sources", s2, json.dumps(src, ensure_ascii=False)[:500])
    ok_up = s == 200 and (j or {}).get("filename") == n1
    h.rec("KB_04", ok_up, f"API POST /rag/upload-file -> {s}: {(j or {}).get('message','')[:120]} (chunks_created={(j or {}).get('chunks_created')}); UI notice text not checked")
    # chunks
    chunks = None
    items = (src or {}).get("files") or (src or {}).get("sources") or []
    for it in items if isinstance(items, list) else []:
        if it.get("filename") == n1 or it.get("name") == n1:
            chunks = it.get("chunks") or it.get("chunk_count")
            print("source item", it)
    h.rec("KB_10", chunks == 2, f"source list chunk count for the file with two headings = {chunks}; upload response chunks_created={(j or {}).get('chunks_created')}")
    # chat answer
    s3, cj, tt = await h.api("POST", "/ai/chat", {"prompt": "What time does the Ut Sky Garden open?", "session_id": "kb%d" % int(time.time())})
    r = (cj or {}).get("response", tt)
    print("chat", s3, r[:200])
    h.rec("KB_05", "07:45" in r or "7:45" in r, f"robot answer: {r[:150]}")
    # non md
    s4, j4, t4 = await up("ut_note.txt", "hello")
    print("txt", s4, t4[:200])
    h.rec("KB_06", s4 == 400, f"txt upload -> {s4}: {(j4 or {}).get('detail','')[:100]}")
    # uppercase
    s5, j5, t5 = await up("UT_POOL.MD", "# Ut Upper\nUpper case extension works.\n")
    h.rec("KB_08", s5 == 200, f"UT_POOL.MD -> {s5}")
    # reupload
    s6, j6, t6 = await up(n1, "# Ut Sky Garden\nThe Ut Sky Garden opens at 09:10 every day.\n")
    await asyncio.sleep(1)
    s7, cj, tt = await h.api("POST", "/ai/chat", {"prompt": "What time does the Ut Sky Garden open?", "session_id": "kb2%d" % int(time.time())})
    r7 = (cj or {}).get("response", tt)
    print("reupload", s6, r7[:200])
    h.rec("KB_09", s6 == 200 and "09:10" in r7 or "9:10" in r7, f"after re-upload the answer is: {r7[:150]}")
    h.rec("KB_15", ("09:10" in r7 or "9:10" in r7) and "07:45" not in r7, f"asking the old fact again after the change: {r7[:150]}")
    # empty
    s8, j8, t8 = await up("ut_empty.md", "")
    s9, src = await sources()
    ch0 = None
    for it in (src or {}).get("files") or (src or {}).get("sources") or []:
        if (it.get("filename") or it.get("name")) == "ut_empty.md":
            ch0 = it.get("chunks") or it.get("chunk_count")
    h.rec("KB_11", s8 == 200 and ch0 in (0, None), f"empty file -> {s8}; listed chunks={ch0}")
    # path
    out_before = os.path.exists(os.path.join(VAULT, "..", "ut_evil.md"))
    s10, j10, t10 = await up("../ut_evil.md", "# evil\nx\n")
    out_after = os.path.exists(os.path.join(VAULT, "..", "ut_evil.md"))
    print("evil", s10, t10[:200], out_before, out_after)
    h.rec("KB_12", not out_after, f"upload named ../ut_evil.md -> {s10}; file written outside the vault: {out_after}")
    if out_after:
        os.remove(os.path.join(VAULT, "..", "ut_evil.md"))
    for k in ("KB_01", "KB_02", "KB_03", "KB_07", "KB_13", "KB_14", "KB_16"):
        pass
    h.save("res_b33.json")
    for n in (n1, "UT_POOL.MD", "ut_empty.md", "ut_evil.md"):
        s, j, t = await h.api("DELETE", "/rag/sources/" + n, None, tok)
        print("del", n, s)


asyncio.run(main())
