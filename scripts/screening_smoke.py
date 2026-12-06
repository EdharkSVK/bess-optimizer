"""Full-year synthetic integration check; never a historical revenue estimate."""
import argparse
import json
import time
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import httpx


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--url', default='http://localhost:8083')
    parser.add_argument('--report', default='.tools/screening-smoke.json')
    args = parser.parse_args()
    client = httpx.Client(base_url=args.url, timeout=60)
    report = {'priceSource': 'Deterministic synthetic 2021 prices; not historical revenue', 'checks': {}}

    def job(endpoint, body):
        started = time.monotonic()
        response = client.post(endpoint, json=body)
        response.raise_for_status()
        run_id = response.json()['runId']
        while time.monotonic() - started < 1800:
            state = client.get(f'/api/runs/{run_id}').json()
            if state['status'] == 'failed':
                raise AssertionError(state['error'])
            if state['status'] == 'completed':
                return run_id, state['result'], round(time.monotonic() - started, 2)
            time.sleep(.5)
        raise AssertionError('Study exceeded 30 minutes')

    catalog = client.get('/api/profiles').json()
    body = dict(presetId='manufacturing-2', technology='industrial', annualLoadMWh=1000,
                importTariff=150, exportTariff=45, sizes=[dict(pvMWp=1, batteryMW=.5, batteryMWh=1)],
                battery=dict(roundtripEfficiency=.85, wearCostPerMWh=20))
    run_id, result, seconds = job('/api/btm/runs', body)
    assert result['scenarioCount'] == len(catalog['years'])
    assert len(result['candidates']) == 3
    assert len(result['comparisons']) == 1
    _, detail, _ = job(f'/api/btm/runs/{run_id}/detail', dict(candidate=2, year=2021, site='manufacturing-2'))
    assert len(detail['rows']) == 8760
    assert abs(sum(r['loadMW'] for r in detail['rows']) - 1000) < 1e-6
    report['checks']['btm'] = dict(seconds=seconds, weatherYears=result['years'],
        comparison=result['comparisons'][0]['benefit'], loadMWh=sum(r['loadMW'] for r in detail['rows']))
    print('BTM full-year / all-weather check:', report['checks']['btm'], flush=True)

    # 365 local dates; the established calendar validator excludes the two DST dates.
    start = datetime(2021, 1, 1, tzinfo=ZoneInfo('Europe/Prague'))
    files = {}
    for market, offset in (('daa',0),('ida',3),('idc',-2)):
        lines = ['datetime,price']
        for day in range(365):
            local = start + timedelta(days=day)
            for q in range(96):
                stamp = local + timedelta(minutes=q*15)
                price = (-10 if 10 <= q//4 < 15 else 120 if 18 <= q//4 < 22 else 40) + offset
                lines.append(f'{stamp.isoformat()},{price}')
        files[market] = (f'synthetic-{market}.csv', '\n'.join(lines).encode(), 'text/csv')
    response = client.post('/api/studies', files=files, data={'timezone':'Europe/Prague'})
    response.raise_for_status()
    study = response.json()
    body = dict(studyId=study['studyId'], technology='fixed', pvMWp=1, importLimitMW=0,
                exportLimitMW=1, charging='pv', studyMode='historical',
                battery=dict(capacityMWh=1, maxPowerMW=.5, roundtripEfficiency=.85, wearCostPerMWh=20))
    run_id, result, seconds = job('/api/hybrid/runs', body)
    assert result['coverage'][0]['modelledDays'] == 363
    assert result['cases'][0]['years'][0]['dates'] == result['cases'][1]['years'][0]['dates']
    assert result['cases'][0]['years'][0]['dischargeMWh'] == 0
    a,b = (c['years'][0]['margin'] for c in result['cases'])
    assert abs(b-a-result['incrementalBattery']['years'][0]['margin']) < 1e-6
    _, detail, detail_seconds = job(f'/api/hybrid/runs/{run_id}/detail', dict(year=2021,date='2021-01-04'))
    assert len(detail['socBoundaries']) == 97
    report['checks']['utility'] = dict(seconds=seconds, detailSeconds=detail_seconds,
        coverage=result['coverage'], pvOnlyMargin=a, withBatteryMargin=b,
        batteryBenefit=result['incrementalBattery']['margin'], blocks=len(result['assumptions']['blocks']['2021']))
    path = Path(args.report); path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(report, indent=2), encoding='utf-8')
    print(json.dumps(report, indent=2), flush=True)


if __name__ == '__main__':
    main()
