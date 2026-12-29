"""Pobiera progi MoE i odznak biegłości z API Wargaming i zapisuje thresholds.json. Tylko biblioteka standardowa.

Identyfikator aplikacji przychodzi ze zmiennej WG_APP_ID (sekret repozytorium) i nigdy nie jest wypisywany ani zapisywany.
"""
import json
import os
import sys
import time
import urllib.parse
import urllib.request

API = 'https://api.worldoftanks.eu/wot/'
MOE = (20, 40, 55, 65, 75, 85, 95, 100)
XP = (50, 80, 95, 99)
OUT = 'thresholds.json'
MIN_TANKS = 300     # mniej oznacza awarię API, a nie prawdziwe dane


def ask(method, **params):
    params['application_id'] = os.environ['WG_APP_ID'].strip()
    url = API + method + '/?' + urllib.parse.urlencode(params)
    problem = ''
    for attempt in range(4):
        time.sleep(0.3 + attempt * 5)
        try:
            with urllib.request.urlopen(url, timeout=30) as response:
                answer = json.load(response)
        except (OSError, ValueError) as e:      # bez treści wyjątku, mogłaby zawierać adres z identyfikatorem
            problem = type(e).__name__
            continue
        if answer.get('status') == 'ok':
            return answer
        problem = (answer.get('error') or {}).get('message')
    raise SystemExit('API %s: %s' % (method, problem))


def table(tanks, kind, percentiles):
    result = {}
    for i in range(0, len(tanks), 100):
        data = ask('tanks/mastery', distribution=kind, percentile=','.join(map(str, percentiles)),
                   tank_id=','.join(map(str, tanks[i:i + 100])))['data']['distribution']
        for tank, row in data.items():
            row = {int(p): v for p, v in (row or {}).items()}
            values = [row.get(p) for p in percentiles]
            if all(values) and values == sorted(values):
                result[tank] = values
    return result


def main():
    tanks, page, pages = [], 1, 1
    while page <= pages:
        answer = ask('encyclopedia/vehicles', fields='tank_id', limit=100, page_no=page)
        tanks += [v['tank_id'] for v in answer['data'].values()]
        pages, page = answer['meta']['page_total'], page + 1
    tanks.sort()
    moe, xp = table(tanks, 'damage', MOE), table(tanks, 'xp', XP)
    if min(len(moe), len(xp)) < MIN_TANKS:
        raise SystemExit('Za malo czolgow: MoE %d, XP %d. Stary plik zostaje.' % (len(moe), len(xp)))
    data = {'version': 1, 'source': 'Wargaming.net Public API', 'region': 'eu', 'time': int(time.time()),
            'moePercentiles': MOE, 'xpPercentiles': XP, 'moe': moe, 'xp': xp}
    with open(OUT, 'w') as f:
        json.dump(data, f, separators=(',', ':'), sort_keys=True)
    print('MoE: %d, odznaki: %d czolgow' % (len(moe), len(xp)))


if __name__ == '__main__':
    sys.exit(main())
