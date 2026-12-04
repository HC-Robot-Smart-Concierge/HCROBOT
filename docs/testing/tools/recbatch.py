import json, sys
# usage: recbatch.py file.txt  ; lines: ID|Status|note
p = "ui_results.json"
r = json.load(open(p, encoding="utf-8"))
for l in open(sys.argv[1], encoding="utf-8"):
    l = l.strip()
    if not l or l.startswith("#"):
        continue
    k, s, n = l.split("|", 2)
    r[k] = [s, n[:280]]
json.dump(r, open(p, "w", encoding="utf-8"), ensure_ascii=False)
from collections import Counter
print(Counter(v[0] for v in r.values()), len(r))
