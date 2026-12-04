import asyncio, json, sysh
async def up(h, tok, blobexpr, ctype, name):
    expr = ("(async()=>{const f=new FormData();f.append('video_file',new Blob([%s],{type:'%s'}),'%s');f.append('duration','5');"
            "const r=await fetch('/api/v1/operations/concierge/recordings/UT-NOSESSION',{method:'POST',headers:{Authorization:'Bearer %s'},body:f});return [r.status,(await r.text()).slice(0,200)]})()" % (blobexpr, ctype, name, tok))
    return await h.js(expr)
async def main():
    h = await sysh.H().start(); await h.ui_login("admin"); tok = await h.token("admin")
    s,t = await up(h,tok,'"hello text"',"text/plain","note.txt")
    h.rec("VCR_18", s==400 and "Định dạng file không hợp lệ, yêu cầu file video" in t, f"text file as the recording -> {s}: {t[:120]}")
    s,t = await up(h,tok,'""',"video/webm","empty.webm")
    h.rec("VCR_19", s==400 and "File video trống không có dữ liệu" in t, f"empty recording -> {s}: {t[:120]}")
    s,t = await up(h,tok,'new Uint8Array(101*1024*1024)',"video/webm","big.webm")
    h.rec("VCR_20", s==413 and "File video vượt quá giới hạn 100MB" in t, f"101 MB recording -> {s}: {t[:120]}")
    h.save("res_b38c.json")
asyncio.run(main())
