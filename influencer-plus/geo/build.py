#!/usr/bin/env python3
"""Build geo/regions/<ISO2>.json from GeoNames open data (CC BY 4.0, geonames.org):
admin1CodesASCII.txt (states / provinces / emirates / regions) + cities15000.txt
(every city of 15,000+ people, with its state and population).

Per country: {"regions":[{"code","name","alt":[…],"cities":[top cities by population]}],
              "cities":{"<lower-case name or alias>": [regionCode, population, "Display Name"]}}
Aliases kept: ASCII alternate names of 3+ letters (Bombay → Mumbai, Bangalore → Bengaluru).
"""
import json, os, re, collections

HERE = os.path.dirname(os.path.abspath(__file__))
out_dir = os.path.join(HERE, 'regions')
os.makedirs(out_dir, exist_ok=True)
regions = collections.defaultdict(dict)
for line in open(os.path.join(HERE, 'admin1CodesASCII.txt'), encoding='utf-8'):
    p = line.rstrip('\n').split('\t')
    if len(p) < 3:
        continue
    cc, code = p[0].split('.', 1)
    regions[cc][code] = {'code': code, 'name': p[1], 'alt': sorted({p[2]} - {p[1]}), 'cities': [], 'pop': 0}
cities = collections.defaultdict(dict)
ascii_word = re.compile(r"^[A-Za-z][A-Za-z .'-]{2,40}$")
rows = []
for line in open(os.path.join(HERE, 'cities15000.txt'), encoding='utf-8'):
    p = line.rstrip('\n').split('\t')
    rows.append((p[8], p[10], p[1], p[2], p[3], int(p[14] or 0)))
rows.sort(key=lambda r: -r[5])
for cc, a1, name, asc, alts, pop in rows:
    reg = regions[cc].get(a1)
    if not reg:
        continue
    reg['pop'] += pop
    if len(reg['cities']) < 12:
        reg['cities'].append(name)
    names = {name, asc} | {a for a in alts.split(',') if ascii_word.match(a) and len(a) <= 30}
    for n in names:
        k = n.strip().lower()
        if len(k) >= 3 and k not in cities[cc]:   # biggest city wins a shared name
            cities[cc][k] = [a1, pop, name]
for cc, regs in regions.items():
    lst = sorted(regs.values(), key=lambda r: -r['pop'])
    with open(os.path.join(out_dir, f'{cc}.json'), 'w') as f:
        json.dump({'regions': [{k: r[k] for k in ('code', 'name', 'alt', 'cities', 'pop')} for r in lst], 'cities': cities.get(cc, {})}, f, ensure_ascii=False, separators=(',', ':'))
print(len(regions), 'countries')
