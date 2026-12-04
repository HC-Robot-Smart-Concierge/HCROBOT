import sys, zipfile, re, shutil
p = sys.argv[1]
z = zipfile.ZipFile(p)
wb = z.read('xl/workbook.xml').decode('utf-8'); rel = z.read('xl/_rels/workbook.xml.rels').decode('utf-8'); ct = z.read('[Content_Types].xml').decode('utf-8')
wb = re.sub(r'<externalReferences>.*?</externalReferences>', '', wb, flags=re.S)
rel = re.sub(r'<Relationship [^>]*externalLink[^>]*/>', '', rel)
drop = {n for n in z.namelist() if 'externalLink' in n}
keep = set(z.namelist()) - drop
ct = re.sub(r'<Override [^>]*/>', lambda m: m[0] if (not re.search(r'PartName="/([^"]+)"', m[0]) or re.search(r'PartName="/([^"]+)"', m[0])[1] in keep) else '', ct)
tmp = p + '.tmp'
with zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED) as o:
    for n in z.namelist():
        if n in drop: continue
        d = {'xl/workbook.xml': wb, 'xl/_rels/workbook.xml.rels': rel, '[Content_Types].xml': ct}
        o.writestr(n, d[n].encode('utf-8') if n in d else z.read(n))
z.close(); shutil.move(tmp, p)
z = zipfile.ZipFile(p)
print(p.split('/')[-1], 'ok; externalLink parts:', [n for n in z.namelist() if 'externalLink' in n], 'sheets:', len(re.findall(r'<sheet ', z.read('xl/workbook.xml').decode())))
