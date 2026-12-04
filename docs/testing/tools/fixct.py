import sys, zipfile, re, shutil
p = sys.argv[1]
z = zipfile.ZipFile(p); names = set(z.namelist())
ct = z.read('[Content_Types].xml').decode('utf-8')
def keep(m):
    pn = re.search(r'PartName="/([^"]+)"', m[0])
    return m[0] if (not pn or pn[1] in names) else ''
ct2 = re.sub(r'<Override [^>]*/>', keep, ct)
tmp = p + '.tmp'
with zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED) as o:
    for n in z.namelist():
        o.writestr(n, ct2 if n == '[Content_Types].xml' else z.read(n))
z.close(); shutil.move(tmp, p)
z = zipfile.ZipFile(p); ct = z.read('[Content_Types].xml').decode()
print('missing overrides left:', [x for x in re.findall(r'PartName="/([^"]+)"', ct) if x not in set(z.namelist())])
