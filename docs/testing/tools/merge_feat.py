import sys
f, after_func = sys.argv[1], sys.argv[2]
p = 'tests/report5/ut_spec.py'
s = open(p, encoding='utf-8').read()
t = open(f, encoding='utf-8').read()
helpers = t.split('#@@HELPERS')[1].split('#@@FUNCS')[0].strip('\n') + '\n\n'
funcs = t.split('#@@FUNCS')[1].split('#@@ROWS')[0].strip('\n') + '\n'
rows = t.split('#@@ROWS')[1].strip('\n') + '\n'
first_row = rows.split("('")[2].split("'")[0] if False else None
assert helpers.split('\n')[0] not in s or True
s = s.replace('EN = language_pair("en")', helpers + 'EN = language_pair("en")', 1)
fa = f"    '{after_func}': ("
i = s.index(fa); j = s.index('\n', i) + 1
s = s[:j] + funcs + s[j:]
k = s.rindex(']'); s = s[:k] + rows + s[k:]
open(p, 'w', encoding='utf-8').write(s)
print('merged', f)
