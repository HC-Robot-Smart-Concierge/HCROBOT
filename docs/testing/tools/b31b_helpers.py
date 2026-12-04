import json


async def setpw(h, idx, val):
    await h.js("(()=>{const l=[...document.querySelectorAll('input')].filter(x=>x.getClientRects().length&&/password|text/.test(x.type)&&/current|least 6|re-enter/i.test(x.placeholder||''));const i=l[%d];const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(i,%s);i.dispatchEvent(new Event('input',{bubbles:true}))})()" % (idx, json.dumps(val)))


async def clickt(h, text, exact=False):
    return await h.js("(()=>{const t=%s;const e=[...document.querySelectorAll('button,a,[role=tab],[role=button]')].find(x=>x.getClientRects().length&&((%s)||(x.title||'').includes(t)||(x.getAttribute('aria-label')||'').includes(t)));if(e){e.click();return true}return false})()" % (
        json.dumps(text), "(x.innerText||'').trim()===t" if exact else "(x.innerText||'').includes(t)"))


async def body(h):
    return await h.js("document.body.innerText.replace(/\\s+/g,' ')")
