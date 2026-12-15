#!/usr/bin/env python3
"""Gera data/bus.json a partir da API da Carris Metropolitana.

Uso: python3 gen_bus.py [--days N] [--out PATH]
Formato de saída:
{
  "generated_at": ISO, "from": "YYYYMMDD", "to": "YYYYMMDD",
  "calendars": {"c0": ["YYYYMMDD", ...], ...},
  "patterns": [{
     "id": "3620_0_1", "line": "3620", "color": "#C61D23", "text_color": "#FFFFFF",
     "headsign": "...", "long_name": "...",
     "stops": [{"id": "140857", "name": "..."}],      # ordem do percurso (stop_sequence = índice+1)
     "trips": [["c0", [325, 327, ...]], ...]          # minutos desde a meia-noite do dia de serviço
  }]                                                   # por paragem (null se não serve); pode ser >= 1440
}
"""
import argparse, datetime, json, re, sys, urllib.request
from zoneinfo import ZoneInfo

API = 'https://api.carrismetropolitana.pt'
PATTERNS = ['3620_0_1', '3620_0_2', '3626_0_1', '3626_0_2']
SMALL = {'de', 'da', 'do', 'das', 'dos', 'e', 'a', 'o'}
KEEP_UPPER = {'EN10', 'ADQC', 'X', 'P0', 'P2', 'P3', 'P4'}


def get(path):
    req = urllib.request.Request(API + path, headers={'User-Agent': 'horarios-static-gen'})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def nice(name):
    """Converte nomes TODO EM MAIÚSCULAS para algo legível; mantém os restantes."""
    if name != name.upper():
        return name
    out = []
    for i, w in enumerate(re.split(r'(\s+|[()\-/])', name)):
        core = w.strip()
        if not core or not re.search(r'[A-ZÀ-Ý]', core):
            out.append(w)
        elif core in KEEP_UPPER or re.search(r'\d', core) and re.fullmatch(r'[A-Z]+\d+', core):
            out.append(w)
        elif core.lower() in SMALL and i > 0:
            out.append(w.lower())
        else:
            out.append(w[:1] + w[1:].lower())
    return ''.join(out).replace('Avª', 'Av.ª').replace('Qta ', 'Qta. ')


def mins(t):
    h, m, s = (int(x) for x in t.split(':'))
    return h * 60 + m + (1 if s >= 30 else 0)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--days', type=int, default=200)
    ap.add_argument('--out', default='data/bus.json')
    a = ap.parse_args()

    today = datetime.datetime.now(ZoneInfo('Europe/Lisbon')).date()
    d0 = (today - datetime.timedelta(days=1)).strftime('%Y%m%d')  # ontem: serviço depois da meia-noite
    d1 = (today + datetime.timedelta(days=a.days)).strftime('%Y%m%d')

    stops = {s['id']: s for s in get('/v2/stops')}
    lines = {l['id']: l for l in get('/v2/lines')}

    cal_ids = {}
    calendars = {}
    out_patterns = []
    last = d0
    for pid in PATTERNS:
        p = get('/v2/patterns/' + pid)
        p = p[0] if isinstance(p, list) else p
        line = lines.get(p['line_id'], {})
        path = sorted(p['path'], key=lambda x: x['stop_sequence'])
        seq_index = {x['stop_sequence']: i for i, x in enumerate(path)}
        st = [{'id': x['stop_id'], 'name': nice(stops.get(x['stop_id'], {}).get('long_name') or x['stop_id'])} for x in path]
        trips = []
        for t in p['trips']:
            dates = sorted(d for d in t['valid_on'] if d0 <= d <= d1)
            if not dates:
                continue
            last = max(last, dates[-1])
            key = tuple(dates)
            if key not in cal_ids:
                cal_ids[key] = 'c%d' % len(cal_ids)
                calendars[cal_ids[key]] = list(key)
            times = [None] * len(path)
            for s in t['schedule']:
                i = seq_index.get(s['stop_sequence'])
                if i is not None and path[i]['stop_id'] == s['stop_id']:
                    times[i] = mins(s['arrival_time'])
            trips.append([cal_ids[key], times])
        trips.sort(key=lambda x: next((v for v in x[1] if v is not None), 0))
        out_patterns.append({
            'id': pid, 'line': p['line_id'], 'color': p.get('color') or line.get('color'),
            'text_color': p.get('text_color') or line.get('text_color'),
            'headsign': p['headsign'], 'long_name': p.get('long_name') or line.get('long_name'),
            'stops': st, 'trips': trips,
        })
        print(pid, p['headsign'], len(st), 'paragens', len(trips), 'viagens', file=sys.stderr)

    doc = {
        'generated_at': datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat(),
        'from': d0, 'to': last, 'calendars': calendars, 'patterns': out_patterns,
    }
    txt = json.dumps(doc, ensure_ascii=False, separators=(',', ':'))
    with open(a.out, 'w', encoding='utf-8') as f:
        f.write(txt)
    print('escrito', a.out, len(txt.encode()), 'bytes;', len(calendars), 'calendários', file=sys.stderr)


if __name__ == '__main__':
    main()
