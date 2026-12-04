#!/bin/bash
cd "/c/Users/tuank/AppData/Local/Temp/claude/c83bb1548e9b5276/7d421bde-c8bc-4bb8-aeb9-7e4050c1eb09/scratchpad"
cat cases_seq31.txt cases_seq32.txt cases_seq33.txt cases_seq34.txt cases_seq35.txt cases_seq36.txt cases_seq37.txt cases_seq38.txt cases_seq39.txt cases_seq310.txt > cases_seq_all.txt
OUT="D:/FPT_Learning2026/FPT_Ky9/Đồ Án/repo/HCROBOT/docs/testing/output/Report5_Test Report_Seq_v1.xlsx"
PYTHONIOENCODING=utf-8 python tr_xml2.py tr_tpl.xlsx "$OUT" cases_seq_all.txt 2>&1 | tail -1 | sed 's/.*written //' | cut -c1-400
python post.py "$OUT"
