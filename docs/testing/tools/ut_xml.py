import re, sys, json, zipfile, datetime, xml.etree.ElementTree as ET
from xml.sax.saxutils import escape
tpl, data, out = sys.argv[1:4]
F = json.load(open(data, encoding="utf-8"))
z = zipfile.ZipFile(tpl)
rd = lambda n: z.read(n).decode("utf-8")
today = (datetime.date.today() - datetime.date(1899, 12, 30)).days
WHO = "KietHT"
n = len(F)

def col_i(c):
    v = 0
    for ch in c: v = v * 26 + ord(ch) - 64
    return v
def col_s(i):
    s = ""
    while i: i, r = divmod(i - 1, 26); s = chr(65 + r) + s
    return s
def rows_of(xml): return {int(m[1]): m[0] for m in re.finditer(r'<row r="(\d+)"[^>]*?(?:/>|>.*?</row>)', xml, re.S)}
CELL = r'<c r="%s"(?: [^>]*?)?(?:/>|>.*?</c>)'

def set_cell(row, ref, value=None, formula=None, style=None):
    """Replace (or add) one cell in a row's XML, keeping its style."""
    m = re.search(CELL % ref, row, re.S)
    st = style
    if m and st is None:
        s = re.search(r' s="(\d+)"', m[0].split(">")[0]); st = s[1] if s else None
    a = f'<c r="{ref}"' + (f' s="{st}"' if st else "")
    if formula is not None:
        cached = "" if value is None else f"<v>{escape(str(value))}</v>"
        t = ' t="str"' if isinstance(value, str) else ""
        cell = f"{a}{t}><f>{escape(formula)}</f>{cached}</c>"
    elif value is None: cell = a + "/>"
    elif isinstance(value, (int, float)): cell = f"{a}><v>{value}</v></c>"
    else: cell = f'{a} t="inlineStr"><is><t xml:space="preserve">{escape(value)}</t></is></c>'
    if m: return row[:m.start()] + cell + row[m.end():]
    if row.endswith("/>") and not row.endswith("</row>"): row = row[:-2] + "></row>"
    c = col_i(re.match(r"[A-Z]+", ref)[0])
    for x in re.finditer(r'<c r="([A-Z]+)\d+"', row):
        if col_i(x[1]) > c: return row[:x.start()] + cell + row[x.start():]
    return row.replace("</row>", cell + "</row>")

def renum(row, new):
    row = re.sub(r'<row r="\d+"', f'<row r="{new}"', row, 1)
    return re.sub(r'<c r="([A-Z]+)\d+"', lambda m: f'<c r="{m[1]}{new}"', row)
def blank(row): return re.sub(r'<c r="([A-Z]+\d+)"((?: s="\d+")?)(?: t="\w+")?(?:/>|>.*?</c>)', r'<c r="\1"\2/>', row, flags=re.S)
def with_height(row, h):
    row = re.sub(r' ht="[\d.]+"| customHeight="1"', "", row)
    return row.replace("<row ", f'<row ht="{h}" customHeight="1" ', 1)
def sheet_data(xml, rows): return re.sub(r"<sheetData>.*</sheetData>", lambda m: "<sheetData>" + "".join(rows[k] for k in sorted(rows)) + "</sheetData>", xml, flags=re.S)
def merges(xml, refs): return re.sub(r"<mergeCells.*?</mergeCells>", f'<mergeCells count="{len(refs)}">' + "".join(f'<mergeCell ref="{r}"/>' for r in refs) + "</mergeCells>", xml, flags=re.S)

def style_of(row_xml, col_letter):
    m = re.search(rf'<c r="{col_letter}\d+"[^>]*? s="(\d+)"', row_xml)
    return m[1] if m else None

base = rd("xl/worksheets/sheet5.xml"); B = rows_of(base)
def function_sheet(f, idx):
    cases = f["cases"]; k = len(cases); ncols = max(15, k); last_col = col_s(5 + ncols)
    inputs = list(dict.fromkeys(c["input"] for c in cases)); expects = list(dict.fromkeys(c["expected"] for c in cases))
    rows = {i: B[i] for i in range(1, 10) if i in B}
    types = [c["type"] for c in cases]; passed = sum(c["result"] == "P" for c in cases); failed = k - passed
    spec = [("head", "Condition", "Precondition"), ("val", "Module can be imported; test environment is set up", set(range(k))), ("head", "", "Input")]
    spec += [("val", v, {i for i, c in enumerate(cases) if c["input"] == v}) for v in inputs]
    spec += [("head", "Confirm", "Return / Result")]
    spec += [("val", v, {i for i, c in enumerate(cases) if c["expected"] == v}) for v in expects]
    merged = [m for m in re.findall(r'<mergeCell ref="([A-Z]+\d+:[A-Z]+\d+)"/>', base) if int(re.search(r"\d+", m)[0]) < 9]
    r = 10
    st_head, st_val = style_of(B[10], "T"), style_of(B[20], "T")
    for kind, a, b in spec:
        row = renum(blank(B[10] if kind == "head" else B[20]), r)
        for i in range(15, ncols):
            row = set_cell(row, f"{col_s(6 + i)}{r}", None, style=(st_head if kind == "head" else st_val))
        if kind == "head":
            row = set_cell(row, f"A{r}", a or None); row = set_cell(row, f"B{r}", b)
        else:
            row = set_cell(row, f"D{r}", a); merged.append(f"D{r}:E{r}")
            row = with_height(row, max(15, 13.5 * -(-len(a) // 34)))
            for i in b: row = set_cell(row, f"{col_s(6 + i)}{r}", "O")
        rows[r] = row; r += 1
    res = r
    for off in range(4):
        row = renum(blank(B[39 + off]), res + off)
        st_res = style_of(B[39 + off], "T")
        for i in range(15, ncols):
            row = set_cell(row, f"{col_s(6 + i)}{res + off}", None, style=st_res)
        label = ["Result", None, None, None][off]
        if label: row = set_cell(row, f"A{res}", label)
        row = set_cell(row, f"B{res + off}", ["Type(N : Normal, A : Abnormal, B : Boundary)", "Passed/Failed", "Executed Date", "Defect ID"][off])
        for i, c in enumerate(cases):
            ref = f"{col_s(6 + i)}{res + off}"
            if off == 0: row = set_cell(row, ref, c["type"])
            if off == 1: row = set_cell(row, ref, c["result"])
            if off == 2:
                d = datetime.date.today().strftime("%d/%m/%Y"); row = set_cell(row, ref, d)
        rows[res + off] = row; merged.append(f"B{res + off}:D{res + off}")
    st_r9 = style_of(B[9], "T")
    for i in range(ncols):
        rows[9] = set_cell(rows[9], f"{col_s(6 + i)}9", cases[i]["id"] if i < k else None, style=(st_r9 if i >= 15 else None))
    p, q = res, res + 1
    rows[2] = set_cell(rows[2], "C2", f["code"], formula=f"Functions!E{11 + idx}")
    rows[2] = set_cell(rows[2], "L2", f["name"], formula=f"Functions!D{11 + idx}")
    rows[3] = set_cell(rows[3], "C3", WHO); rows[3] = set_cell(rows[3], "L3", WHO)
    rows[4] = set_cell(rows[4], "C4", f["loc"])
    lack = round(f["loc"] * 100 / 1000 - k, 2)
    rows[4] = set_cell(rows[4], "L4", lack, formula='IF(Functions!E6<>"N/A",SUM(C4*Functions!E6/1000,- O7),"N/A")')
    rows[5] = set_cell(rows[5], "C5", f["req"]); rows[5] = with_height(rows[5], 32)
    stats = {"A7": (passed, f'COUNTIF(F{q}:HQ{q},"P")'), "C7": (failed, f'COUNTIF(F{q}:HQ{q},"F")'), "F7": (k - passed - failed, "SUM(O7,- A7,- C7)"),
             "L7": (types.count("N"), f'COUNTIF(E{p}:HQ{p},"N")'), "M7": (types.count("A"), f'COUNTIF(E{p}:HQ{p},"A")'), "N7": (types.count("B"), f'COUNTIF(E{p}:HQ{p},"B")'), "O7": (k, "COUNTA(E9:HT9)")}
    for ref, (v, fm) in stats.items(): rows[7] = set_cell(rows[7], ref, v, formula=fm)
    x = sheet_data(base, rows); x = merges(x, merged)
    x = re.sub(r"<legacyDrawing [^>]*/>", "", x)
    x = x.replace('sqref="F39:T39"', f'sqref="F{p}:{last_col}{p}"').replace('sqref="F40:T40"', f'sqref="F{q}:{last_col}{q}"').replace('sqref="F10:T38"', f'sqref="F10:{last_col}{p - 1}"')
    x = re.sub(r'<dimension ref="[^"]+"/>', f'<dimension ref="A1:{col_s(max(23, 5 + ncols))}{res + 3}"/>', x)
    x = re.sub(r'<col min="4" max="4" width="[\d.]+"', '<col min="4" max="4" width="36"', x)
    x = re.sub(r'<cols>.*?</cols>', lambda m: re.sub(r'<col min="(?:[6-9]|[1-9]\d|1\d\d|2[0-4]\d|25[0-6])"[^>]*/>', '', m[0]).replace('</cols>', f'<col min="6" max="{5 + ncols}" width="6.5" style="85" customWidth="1"/><col min="{6 + ncols}" max="256" width="11" style="85" customWidth="1"/></cols>'), x, flags=re.S)
    return x, dict(P=passed, F=failed, U=k - passed - failed, N=types.count("N"), A=types.count("A"), B=types.count("B"), T=k)

sheets = [function_sheet(f, i) for i, f in enumerate(F)]
shift = n - 3
def shift_ref(text): return re.sub(r"(\$?[A-I]\$?)(\d+)", lambda m: m[1] + str(int(m[2]) + shift if int(m[2]) >= 14 else int(m[2])), text)
def shifted(xml):
    rows, old = {}, rows_of(xml)
    for k, row in old.items():
        if k >= 14:
            row = renum(row, k + shift)
            row = re.sub(r"<f>(.*?)</f>", lambda m: "<f>" + shift_ref(m[1]) + "</f>", row)
        rows[k + shift if k >= 14 else k] = row
    for i in range(3, n): rows[11 + i if True else 0] = renum(old[13] if 13 in old else old[12], 11 + i) if xml is fl_src else renum(old[14 - 1], 11 + i) if False else rows.get(11 + i, "")
    xml = re.sub(r'<mergeCell ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/>', lambda m: f'<mergeCell ref="{m[1]}{int(m[2]) + (shift if int(m[2]) >= 14 else 0)}:{m[3]}{int(m[4]) + (shift if int(m[4]) >= 14 else 0)}"/>', xml)
    return xml, rows, old

# Functions sheet
fl_src = rd("xl/worksheets/sheet3.xml"); old = rows_of(fl_src); rows = {}
for k, row in old.items():
    if k <= 13: rows[k] = row
    else: rows[k + shift] = renum(row, k + shift)
for i, f in enumerate(F):
    r = 11 + i; row = renum(blank(old[12]), r)
    vals = [i + 1, f["req"], f["cls"], f["name"], f["code"], f["code"], f"Source: backend/{f['path']}", "Module can be imported; test environment is set up"]
    for j, v in enumerate(vals): row = set_cell(row, f"{col_s(1 + j)}{r}", v)
    rows[r] = with_height(row, 58)
rows[4] = set_cell(rows[4], "E4", "Intelligent Hotel Concierge Robot (HCRobot)", formula="Cover!B4")
rows[5] = set_cell(rows[5], "E5", "FA26SE905", formula="Cover!B5")
rows[6] = set_cell(rows[6], "E6", 100)
rows[7] = with_height(set_cell(rows[7], "E7", "1. Python 3.14 virtual environment (backend/.venv)\n2. pytest 9.1.1\n3. No database or server is required: the tested modules are pure Python\nRun: cd backend, then python -m pytest tests/report5"), 62)
fl = sheet_data(fl_src, rows)
fl = re.sub(r'<mergeCell ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/>', lambda m: f'<mergeCell ref="{m[1]}{int(m[2]) + (shift if int(m[2]) >= 14 else 0)}:{m[3]}{int(m[4]) + (shift if int(m[4]) >= 14 else 0)}"/>', fl)
links = "<hyperlinks>" + "".join(f'<hyperlink ref="F{11 + i}" location="\'{f["code"]}\'!A1" display="{f["code"]}"/>' for i, f in enumerate(F)) + "</hyperlinks>"
fl = re.sub(r"<hyperlinks>.*?</hyperlinks>", "", fl, flags=re.S)
fl = re.sub(r"(<phoneticPr [^>]*/>|<pageMargins )", lambda m: links + m[1], fl, 1) if "<phoneticPr" not in fl else re.sub(r"(<phoneticPr [^>]*/>)", lambda m: m[1] + links, fl, 1)

# Statistics sheet
st_src = rd("xl/worksheets/sheet4.xml"); old = rows_of(st_src); rows = {}
for k, row in old.items():
    if k <= 11: rows[k] = row
    elif k >= 14:
        row = renum(row, k + shift)
        rows[k + shift] = re.sub(r"<f>(.*?)</f>", lambda m: "<f>" + shift_ref(m[1]) + "</f>", row)
for i, (f, (_, s)) in enumerate(zip(F, sheets)):
    r = 12 + i; row = renum(blank(old[12]), r)
    row = set_cell(row, f"A{r}", i + 1); row = set_cell(row, f"B{r}", f["code"])
    for c, key, src in zip("CDEFGHI", "PFUNABT", ["A7", "C7", "F7", "L7", "M7", "N7", "O7"]):
        row = set_cell(row, f"{c}{r}", s[key], formula=f"'{f['code']}'!{src}")
    rows[r] = row
total = {key: sum(s[key] for _, s in sheets) for key in "PFUNABT"}
last, sub = 11 + n, 17 + shift
for c, key in zip("CDEFGHI", "PFUNABT"): rows[sub] = set_cell(rows[sub], f"{c}{sub}", total[key], formula=f"SUM({c}12:{c}{last})")
pct = lambda a: round(a * 100 / total["T"], 2)
for off, (v, fm) in enumerate([(pct(total["P"] + total["F"]), f"(C{sub}+D{sub})*100/(I{sub})"), (pct(total["P"]), f"C{sub}*100/(I{sub})"), (pct(total["N"]), f"F{sub}*100/I{sub}"), (pct(total["A"]), f"G{sub}*100/I{sub}"), (pct(total["B"]), f"H{sub}*100/I{sub}")]):
    r = 19 + shift + off; rows[r] = set_cell(rows[r], f"D{r}", v, formula=fm)
rows[4] = set_cell(rows[4], "B4", "Intelligent Hotel Concierge Robot (HCRobot)", formula="Cover!B4"); rows[4] = set_cell(rows[4], "F4", WHO)
rows[5] = set_cell(rows[5], "B5", "FA26SE905", formula="Cover!B5")
rows[6] = set_cell(rows[6], "B6", "FA26SE905_Unit Test_v2.0", formula='B5&"_Unit Test_v2.0"'); rows[6] = set_cell(rows[6], "F6", datetime.date.today().strftime("%d/%m/%Y"))
rows[7] = set_cell(rows[7], "B7", f"Backend unit tests: {n} function groups (prompt guard, speech language, security, session management)")
st = sheet_data(st_src, rows)
st = re.sub(r'<mergeCell ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/>', lambda m: f'<mergeCell ref="{m[1]}{int(m[2]) + (shift if int(m[2]) >= 14 else 0)}:{m[3]}{int(m[4]) + (shift if int(m[4]) >= 14 else 0)}"/>', st)

# Cover
cv_src = rd("xl/worksheets/sheet2.xml"); rows = rows_of(cv_src); d = datetime.date.today().strftime("%d/%m/%Y")
for ref, v in {"B4": "Intelligent Hotel Concierge Robot (HCRobot)", "F4": WHO, "B5": "FA26SE905", "F5": d, "F6": "2.0", "A11": d, "B11": "2.0", "C11": "Unit test cases", "D11": "A",
               "E11": "Create unit test cases and record the execution results", "F11": "Report3_SRS; Report4_SDD"}.items():
    r = int(re.search(r"\d+", ref)[0]); rows[r] = set_cell(rows[r], ref, v)
rows[6] = set_cell(rows[6], "B6", "FA26SE905_Unit Test_v2.0", formula='B5&"_Unit Test_v2.0"')
cv = sheet_data(cv_src, rows)

# package
new = {"xl/worksheets/sheet2.xml": cv, "xl/worksheets/sheet3.xml": fl, "xl/worksheets/sheet4.xml": st}
drop = {f"xl/worksheets/sheet{i}.xml" for i in (5, 6, 7, 8)} | {f"xl/worksheets/_rels/sheet{i}.xml.rels" for i in (5, 6, 7, 8)} | {"xl/calcChain.xml"}
for i in (5, 6, 7, 8):
    for t in re.findall(r'Target="\.\./([^"]+)"', rd(f"xl/worksheets/_rels/sheet{i}.xml.rels")): drop.add("xl/" + t)
for i, (x, _) in enumerate(sheets): new[f"xl/worksheets/ut{i + 1}.xml"] = x
wb = rd("xl/workbook.xml")
wb = re.sub(r'<sheet name="(Function 1|Function 2|Function3|Example)"[^>]*/>', "", wb)
wb = wb.replace("</sheets>", "".join(f'<sheet name="{f["code"]}" sheetId="{20 + i}" r:id="rUt{i + 1}"/>' for i, f in enumerate(F)) + "</sheets>")
wb = re.sub(r"<definedNames>.*?</definedNames>", "", wb, flags=re.S)
wb = re.sub(r'activeTab="\d+"', 'activeTab="1"', wb); wb = re.sub(r'firstSheet="\d+"', 'firstSheet="0"', wb)
wb = re.sub(r"<calcPr [^>]*/>", '<calcPr calcId="191029" fullCalcOnLoad="1"/>', wb)
new["xl/workbook.xml"] = wb
rel = rd("xl/_rels/workbook.xml.rels")
rel = re.sub(r'<Relationship Id="rId\d+" [^>]*Target="(worksheets/sheet[5678]\.xml|calcChain\.xml)"/>', "", rel)
rel = rel.replace("</Relationships>", "".join(f'<Relationship Id="rUt{i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/ut{i + 1}.xml"/>' for i in range(n)) + "</Relationships>")
new["xl/_rels/workbook.xml.rels"] = rel
ct = rd("[Content_Types].xml")
for p in drop: ct = re.sub(rf'<Override PartName="/{re.escape(p)}"[^>]*/>', "", ct)
ct = ct.replace("</Types>", "".join(f'<Override PartName="/xl/worksheets/ut{i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' for i in range(n)) + "</Types>")
new["[Content_Types].xml"] = ct
for name in z.namelist():
    if name.startswith("xl/charts/"):
        new[name] = re.sub(r"(Statistics'?!\$[A-I]\$)(\d+)(?::(\$[A-I]\$)(\d+))?", lambda m: m[1] + str(int(m[2]) + (shift if int(m[2]) >= 14 else 0)) + (f":{m[3]}{int(m[4]) + (shift if int(m[4]) >= 14 else 0)}" if m[3] else ""), rd(name))
app = rd("docProps/app.xml"); app = re.sub(r"<HeadingPairs>.*?</HeadingPairs>|<TitlesOfParts>.*?</TitlesOfParts>", "", app, flags=re.S); new["docProps/app.xml"] = app
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as o:
    for name in z.namelist():
        if name in drop or name in new: continue
        o.writestr(name, z.read(name))
    for name, x in new.items():
        if name.endswith(".xml") or name.endswith(".rels"):
            try: ET.fromstring(x.encode("utf-8"))
            except ET.ParseError as e:
                col = e.position[1]; print(name, e, x.splitlines()[1][col - 250:col + 80]); raise
        o.writestr(name, x.encode("utf-8"))
print("written", out, total)
