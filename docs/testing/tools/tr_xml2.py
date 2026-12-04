import re, sys, zipfile, datetime, xml.etree.ElementTree as ET
from xml.sax.saxutils import escape
here = sys.argv[0].rsplit("/", 1)[0] if "/" in sys.argv[0] else "."
tpl, out = sys.argv[1:3]
src = open("ut_xml.py", encoding="utf-8").read()
exec(src[src.index("def col_i"):src.index("base = rd(")])
z = zipfile.ZipFile(tpl); rd = lambda n: z.read(n).decode("utf-8")
WHO = "KietHT"; today = datetime.date.today().strftime("%d/%m/%Y")
import os, json
RESULTS = json.load(open("ui_results.json", encoding="utf-8")) if os.path.exists("ui_results.json") else {}
FEATURES, NA = [], {}
for block in open(sys.argv[3], encoding="utf-8").read().split("## ")[1:]:
    head, *lines = block.strip().splitlines()
    name, prefix, group, sec, pre = head.split("|")
    if pre.startswith("!"):
        NA[name] = pre[1:]; pre = "Admin account and running system"
    cases = []
    for ln in lines:
        p = ln.split("|"); assert len(p) in (3, 4, 5), ln
        if re.match(r"^[A-Z]+_\d+$", p[0]):
            cases.append((p[1], p[2].split(";"), p[3], p[4] if len(p) == 5 else pre, p[0]))
        else:
            cases.append((p[0], p[1].split(";"), p[2], p[3] if len(p) == 4 else pre, None))
    FEATURES.append((name, prefix, f"Report 7, {sec} ({group})", [(name, cases)]))
    assert len(name) <= 31, name
n = len(FEATURES)
base = rd("xl/worksheets/sheet4.xml"); B = rows_of(base)
def feature_sheet(name, prefix, req, funcs):
    rows = {i: B[i] for i in range(1, 11) if i in B}
    r, k, na = 11, 0, 0
    counts = {"Passed": 0, "Failed": 0, "Pending": 0, "N/A": 0}
    for fn, cases in funcs:
        row = renum(blank(B[11]), r); rows[r] = set_cell(row, f"A{r}", fn); r += 1
        for d, steps, exp, pre, cid in cases:
            k += 1; row = renum(blank(B[13]), r); skip = fn in NA; na += skip
            status = "N/A" if skip else "Pending"
            vals = {"A": cid or f"{prefix}_{k:02d}", "B": d, "C": "\n".join(f"{i}. {s}" for i, s in enumerate(steps, 1)), "D": exp, "E": pre, "F": status, "I": status, "L": status}
            if skip: vals["O"] = NA[fn] + "; not executed"
            res_ = RESULTS.get(vals["A"])
            if res_:
                vals["F"] = res_[0]
                if res_[0] != "Pending":
                    vals["G"] = today; vals["H"] = WHO
                vals["O"] = ("Round 1 (local app, automated browser): " + res_[1])[:300]
            counts[vals["F"]] = counts.get(vals["F"], 0) + 1
            for c, v in vals.items(): row = set_cell(row, f"{c}{r}", v)
            rows[r] = with_height(row, max(44, 15 * (len(steps) + 1), 15 * -(-len(exp) // 36)))
            r += 1
    rows[2] = set_cell(rows[2], "B2", name); rows[3] = with_height(set_cell(rows[3], "B3", req), 30)
    rows[4] = set_cell(rows[4], "B4", k, formula='COUNTIF(A11:A1000,"*_??")')
    for rr, col in ((6, "F"), (7, "I"), (8, "L")):
        r_vals = (counts["Passed"], counts["Failed"], counts["Pending"], counts["N/A"]) if rr == 6 else (0, 0, k - na, na)
        for c, hdr, val in zip(("B", "C", "D", "E"), ("B5", "C5", "D5", "E5"), r_vals):
            rows[rr] = set_cell(rows[rr], f"{c}{rr}", val, formula=f"COUNTIF(${col}11:${col}998,{hdr})")
    x = sheet_data(base, rows)
    x = re.sub(r"<legacyDrawing [^>]*/>", "", x); x = re.sub(r'(<pageSetup [^>]*?) r:id="rId\d+"', r"\1", x)
    x = re.sub(r'sqref="G2:G3 [^"]*"', f'sqref="F12:F{r} I12:I{r} L12:L{r}"', x)
    x = re.sub(r'<dimension ref="[^"]+"/>', f'<dimension ref="A1:R{r}"/>', x)
    return x, dict(D=counts["Passed"], E=counts["Failed"], F=counts["Pending"], G=counts["N/A"], H=k), r - 1
sheets = [feature_sheet(*f) for f in FEATURES]
names = [f[0] for f in FEATURES]
total = {c: sum(s[1][c] for s in sheets) for c in "DEFGH"}
# Test Cases sheet
t = rd("xl/worksheets/sheet2.xml"); old = rows_of(t); rows = {k: v for k, v in old.items() if k < 9}
rows[3] = set_cell(rows[3], "D3", "Intelligent Hotel Concierge Robot (HCRobot)", formula="Cover!B4")
rows[4] = set_cell(rows[4], "D4", "FA26SE905", formula="Cover!B5")
rows[5] = with_height(set_cell(rows[5], "D5", "1. Server: FastAPI backend with PostgreSQL\n2. Web: latest Chrome or Edge\n3. Robot: Raspberry Pi 5 with ROS 2, LiDAR and ultrasonic sensors\n4. Test accounts for each role"), 66)
r, links, no = 9, [], 0
for fname, _, req, funcs in FEATURES:
    for fn, cases in funcs:
        no += 1; row = renum(blank(old[9]), r)
        for c, v in (("B", no), ("C", fn), ("D", fname), ("E", f"{req}: {len(cases)} test case(s)"), ("F", max([c[3] for c in cases], key=[c[3] for c in cases].count))): row = set_cell(row, f"{c}{r}", v)
        rows[r] = with_height(row, 30); links.append(f'<hyperlink ref="D{r}" location="\'{escape(fname)}\'!A1" display="{escape(fname)}"/>'); r += 1
tc = sheet_data(t, rows); tc = re.sub(r"<hyperlinks>.*?</hyperlinks>", "<hyperlinks>" + "".join(links) + "</hyperlinks>", tc, flags=re.S)
tc = re.sub(r"<legacyDrawing [^>]*/>", "", tc)
# Statistics
st = rd("xl/worksheets/sheet3.xml"); old = rows_of(st); shift = n - 2
move = lambda k: k + shift if k >= 13 else k
mvref = lambda s: re.sub(r"(\$?[A-H]\$?)(\d+)", lambda m: m[1] + str(move(int(m[2]))), s)
rows = {k: v for k, v in old.items() if k <= 10}
for k, row in old.items():
    if k >= 13: rows[k + shift] = re.sub(r"<f>(.*?)</f>", lambda m: "<f>" + mvref(m[1]) + "</f>", renum(row, k + shift))
for i, (name, (_, s, _)) in enumerate(zip(names, sheets)):
    rr = 11 + i; row = renum(blank(old[12]), rr)
    row = set_cell(row, f"B{rr}", i + 1); row = set_cell(row, f"C{rr}", name, formula=f"'{name}'!B2")
    for c, a in zip("DEFGH", ["B6", "C6", "D6", "E6", "B4"]): row = set_cell(row, f"{c}{rr}", s[c], formula=f"'{name}'!{a}")
    rows[rr] = row
last, sub = 10 + n, 14 + shift
for c in "DEFGH": rows[sub] = set_cell(rows[sub], f"{c}{sub}", total[c], formula=f"SUM({c}11:{c}{last})")
denom = max(1, total["H"] - total["G"])
cov = round((total["D"] + total["E"]) * 100.0 / denom, 2)
succ_cov = round(total["D"] * 100.0 / denom, 2)
rows[16 + shift] = set_cell(rows[16 + shift], f"E{16 + shift}", cov, formula=f"(D{sub}+E{sub})*100/(H{sub}-G{sub})")
rows[17 + shift] = set_cell(rows[17 + shift], f"E{17 + shift}", succ_cov, formula=f"D{sub}*100/(H{sub}-G{sub})")
rows[3] = set_cell(rows[3], "C3", "Intelligent Hotel Concierge Robot (HCRobot)"); rows[3] = set_cell(rows[3], "G3", WHO) if False else rows[3]
rows[3] = set_cell(rows[3], "E3", "Creator"); rows[4] = set_cell(rows[4], "C4", "FA26SE905")
rows[5] = set_cell(rows[5], "C5", "FA26SE905_Test Report_v2.0", formula='C4&"_Test Report_v2.0"'); rows[5] = set_cell(rows[5], "H5", today)
rows[6] = set_cell(rows[6], "C6", f"{n} feature sheets of Report 7 (3.2 to 3.6) with {total['H']} test cases. Round 1 ({today}): {total['D']} Passed, {total['E']} Failed, {total['F']} Pending.")
st = sheet_data(st, rows)
st = re.sub(r'<mergeCell ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/>', lambda m: f'<mergeCell ref="{m[1]}{move(int(m[2]))}:{m[3]}{move(int(m[4]))}"/>', st)
# Cover
cv = rd("xl/worksheets/sheet1.xml"); rows = rows_of(cv)
for ref, v in {"A12": today, "B12": "2.0", "C12": "Test cases", "D12": "M", "E12": "System test cases for 35 features of Report 7 (3.2 to 3.6)", "F12": "Report7_Final Project Report", "F6": "2.0", "B4": "Intelligent Hotel Concierge Robot (HCRobot)", "F4": WHO, "B5": "FA26SE905", "F5": today, "A11": today, "B11": "1.0", "C11": "Test cases", "D11": "A",
               "E11": "Create system test cases", "F11": "Report3_Software Requirement Specification"}.items():
    k = int(re.search(r"\d+", ref)[0]); rows[k] = set_cell(rows[k], ref, v)
rows[6] = set_cell(rows[6], "B6", "FA26SE905_Test Report_v2.0", formula='B5&"_Test Report_v2.0"')
cv = re.sub(r"<legacyDrawing [^>]*/>", "", sheet_data(cv, rows)) if False else sheet_data(cv, rows)
new = {"xl/worksheets/sheet1.xml": cv, "xl/worksheets/sheet2.xml": tc, "xl/worksheets/sheet3.xml": st}
drop = {"xl/worksheets/sheet4.xml", "xl/worksheets/sheet5.xml", "xl/worksheets/_rels/sheet4.xml.rels", "xl/worksheets/_rels/sheet5.xml.rels", "xl/calcChain.xml"}
for i, s in enumerate(sheets): new[f"xl/worksheets/ft{i + 1}.xml"] = s[0]
wb = rd("xl/workbook.xml"); wb = re.sub(r'<sheet [^>]*name="Feature [12]"[^>]*/>', "", wb)
wb = wb.replace("</sheets>", "".join(f'<sheet name="{escape(nm)}" sheetId="{20 + i}" r:id="rFt{i + 1}"/>' for i, nm in enumerate(names)) + "</sheets>")
wb = re.sub(r"<definedNames>.*?</definedNames>", "", wb, flags=re.S); wb = re.sub(r'activeTab="\d+"', 'activeTab="0"', wb)
wb = re.sub(r"<calcPr [^>]*/>", '<calcPr calcId="191029" fullCalcOnLoad="1"/>', wb); new["xl/workbook.xml"] = wb
rel = rd("xl/_rels/workbook.xml.rels"); rel = re.sub(r'<Relationship [^>]*Target="(worksheets/sheet[45]\.xml|calcChain\.xml)"/>', "", rel)
new["xl/_rels/workbook.xml.rels"] = rel.replace("</Relationships>", "".join(f'<Relationship Id="rFt{i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/ft{i + 1}.xml"/>' for i in range(n)) + "</Relationships>")
ct = rd("[Content_Types].xml")
for p in drop: ct = re.sub(rf'<Override PartName="/{re.escape(p)}"[^>]*/>', "", ct)
for p in ("xl/comments", ): pass
new["[Content_Types].xml"] = ct.replace("</Types>", "".join(f'<Override PartName="/xl/worksheets/ft{i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' for i in range(n)) + "</Types>")
if "docProps/app.xml" in z.namelist():
    app = rd("docProps/app.xml"); new["docProps/app.xml"] = re.sub(r"<HeadingPairs>.*?</HeadingPairs>|<TitlesOfParts>.*?</TitlesOfParts>", "", app, flags=re.S)
for i in (4, 5):
    for tg in re.findall(r'Target="\.\./([^"]+)"', rd(f"xl/worksheets/_rels/sheet{i}.xml.rels")):
        if "printerSettings" not in tg: drop.add("xl/" + tg)
ctx = new["[Content_Types].xml"]
for p in drop: ctx = re.sub(rf'<Override PartName="/{re.escape(p)}"[^>]*/>', "", ctx)
new["[Content_Types].xml"] = ctx
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as o:
    for nm in z.namelist():
        if nm not in drop and nm not in new: o.writestr(nm, z.read(nm))
    for nm, x in new.items():
        ET.fromstring(x.encode("utf-8")); o.writestr(nm, x.encode("utf-8"))
print("written", total, [(nm, s[1]["H"]) for nm, s in zip(names, sheets)])
E = None
