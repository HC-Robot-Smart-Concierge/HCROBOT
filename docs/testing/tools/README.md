# Cong cu sinh Report 5 (Unit Test va System Test theo Report 4)

- Unit test: backend/tests/report5/ut_spec.py (gitignored). Chay pytest, sau do gen_ut.sh sinh Report5_Unit Test_v4.xlsx (utdata.py + ut_xml.py + ut_tpl.xlsx).
- System test: cases_seq31..310.txt -> gen_tr.sh (tr_xml2.py + tr_tpl.xlsx) sinh Report5_Test Report_Seq_v1.xlsx.
- Ket qua chay that: ui_results.json (id -> [Passed/Failed/Pending, ghi chu]); tr_xml2.py doc file nay, ghi ngay chay va tester.
- run_ui.py: chay case an toan qua Chrome DevTools (port 9333) tren app local. Can backend 8000, frontend 3000.
- Cac script dang tro toi thu muc scratchpad cu; sua duong dan SP khi dung lai.
