#!/bin/bash
# usage: gen_ut.sh <tag> ; regenerates Unit Test workbook from the current ut_spec.py
cd "D:/FPT_Learning2026/FPT_Ky9/Đồ Án/repo/HCROBOT/backend"
SP="/c/Users/tuank/AppData/Local/Temp/claude/c83bb1548e9b5276/7d421bde-c8bc-4bb8-aeb9-7e4050c1eb09/scratchpad"
.venv/Scripts/python.exe -m pytest tests/report5 -q --no-header -p no:cacheprovider -W ignore --junitxml="$SP/ut_$1.xml" 2>&1 | tail -1
.venv/Scripts/python.exe "$SP/utdata.py" "$SP/ut_$1.xml" "$SP/utdata_$1.json" | tail -3
cd "$SP" && PYTHONIOENCODING=utf-8 python ut_xml.py ut_tpl.xlsx utdata_$1.json "D:/FPT_Learning2026/FPT_Ky9/Đồ Án/repo/HCROBOT/docs/testing/output/Report5_Unit Test_v4.xlsx" 2>&1 | tail -1 | sed 's/.*xlsx //'
python post.py "D:/FPT_Learning2026/FPT_Ky9/Đồ Án/repo/HCROBOT/docs/testing/output/Report5_Unit Test_v4.xlsx"
