"""Independent physical/economic cases for calendar presets and rolling settlement."""
from datetime import datetime
from types import SimpleNamespace

import numpy as np
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from backend.app import create_app
from backend.btm import BtmRequest, Size
from backend.domain import Battery, MarketDay, MARKETS, Study
from backend.hybrid import HybridRequest, consecutive_blocks, new_solver, rolling_days, solve_hybrid_stage
from backend.presets import calendar_replay, holidays, load_for, local_grid, parse_load_csv
from backend.profiles import HOUR, year_start
from test_solar import catalog, wait_job  # shared complete source-grid fixture


def test_target_calendar_keeps_weekends_and_holidays():
    source = np.array([1. if t.weekday() < 5 and t.date() not in holidays(t.year) else .1 for t in local_grid(2017)])
    values = calendar_replay(source, 2017, 2024)
    grid = local_grid(2024)
    for t, v in zip(grid, values):
        if t.year != 2024:
            continue
        assert v == pytest.approx(.1 if t.weekday() >= 5 or t.date() in holidays(2024) else 1.)
    assert len(values) == 8784


def test_measured_source_year_is_exact_rotated_trace(catalog):
    import json
    path=catalog.path / 'preset-manufacturing-1.json'
    pack=json.loads(path.read_text())
    original=np.arange(1.,8785.)
    pack['hourly']=original.tolist();path.write_text(json.dumps(pack))
    req=BtmRequest(presetId='manufacturing-1',technology='industrial',annualLoadMWh=1000,
        importTariff=150,exportTariff=30,sizes=[Size(pvMWp=1)])
    values=load_for(req,catalog,'manufacturing-1',2016)
    np.testing.assert_allclose(values, np.roll(original,-1)*1000/original.sum())
    assert len(np.unique(values))==8784
    assert values.sum()==pytest.approx(1000)


def test_other_year_preserves_observations_and_weekdays(catalog):
    import json
    from backend.presets import measured_indices
    pack=json.loads((catalog.path/'preset-manufacturing-2.json').read_text())
    indices=measured_indices(2021,pack['startUtc'])
    start=datetime.fromisoformat(pack['startUtc'])
    from backend.presets import ZONE
    for t,i in zip(local_grid(2021),indices):
        source=(start+int(i)*HOUR).astimezone(ZONE)
        assert source.weekday()==t.weekday() and source.hour==t.hour
    assert len(indices)==8760




@pytest.mark.parametrize('bad', ['datetime,loadMW\n2024-01-01T00:00:00,1',
                                'datetime,loadMW\n2024-01-01T00:00:00Z,nan', 'date,value\n0,1'])
def test_custom_load_rejects_ambiguous_or_incomplete_data(bad):
    with pytest.raises(ValueError):
        parse_load_csv(bad)


def test_profile_sources_are_mutually_exclusive():
    with pytest.raises(ValidationError, match='not several'):
        BtmRequest(presetId='office', sites=['LG 01'], technology='industrial', annualLoadMWh=1,
                   importTariff=1, exportTariff=0, sizes=[Size(pvMWp=1)])


def test_custom_load_complete_year_and_api():
    text = 'datetime,loadMW\n' + '\n'.join(f'{(year_start(2021)+i*HOUR).isoformat()},2' for i in range(8760))
    parsed = parse_load_csv(text)
    assert parsed['annualMWh'] == 17520
    with TestClient(create_app()) as client:
        response = client.post('/api/profiles/load/validate', files={'file': ('load.csv', text)})
        assert response.status_code == 200
        assert response.json()['year'] == 2021


def utility():
    return HybridRequest(studyId='test', technology='fixed', pvMWp=1, importLimitMW=0, exportLimitMW=1,
                         battery=Battery(capacityMWh=2, maxPowerMW=1, roundtripEfficiency=1, wearCostPerMWh=0))


def test_48_hour_stage_stores_pv_across_midnight_and_zero_storage_baseline():
    req = utility()
    pv = np.zeros(192); pv[88:92] = 1
    prices = tuple([0.] * 96 + [100.] * 96)
    data = MarketDay(prices, 15)
    stored = solve_hybrid_stage(req, 'idc', data, pv, np.zeros(192), 0, new_solver())
    assert stored['soc'][96] == pytest.approx(1)
    assert stored['discharge'][96:].sum() * .25 == pytest.approx(1)
    assert stored['gross'] == pytest.approx(100)
    baseline = solve_hybrid_stage(req, 'idc', data, pv, np.zeros(192), 0, new_solver(), storage=False)
    assert baseline['gross'] == 0 and baseline['soc'].max() == 0


def test_rolling_days_commit_once_and_carry_final_physical_soc():
    req = utility(); keys = ['2021-01-03', '2021-01-04']
    days = {day: {m: MarketDay(tuple([price]*96), 15) for m in MARKETS} for day, price in zip(keys, [0.,100.])}
    study = Study('test', 'Europe/Prague', days, {})
    # Local Jan 3 at 22:00 = UTC Jan 3 at 21:00.
    def profile(_tech, year):
        result = np.zeros(8760)
        result[int((datetime.fromisoformat('2021-01-03T21:00:00+00:00')-year_start(year))//HOUR)] = 1
        return result
    rows = list(rolling_days(req, study, SimpleNamespace(pv=profile), 2021, keys, new_solver()))
    assert len(rows) == 2
    assert rows[0][2][-1]['socMWh'] == pytest.approx(1)
    assert rows[1][2][0]['socStartMWh'] == pytest.approx(1)
    assert rows[1][2][-1]['socMWh'] == pytest.approx(0)
    assert sum(r[1]['margin'] for r in rows) == pytest.approx(100)
    assert sum(sum(q[f'{m}_revenue'] for m in MARKETS) for r in rows for q in r[2]) == pytest.approx(100)


def test_gaps_split_blocks_and_never_implicitly_bridge_storage():
    assert consecutive_blocks(['2021-01-05','2021-01-03']) == [['2021-01-03'], ['2021-01-05']]


def test_window_daily_limit_applies_to_each_day():
    req = utility().model_copy(update={'battery': Battery(capacityMWh=2, maxPowerMW=1,
        roundtripEfficiency=1, wearCostPerMWh=0, maxCyclesPerDay=.25)})
    pv = np.zeros(192); pv[8:16] = pv[104:112] = 1
    prices = np.zeros(192); prices[80:88] = prices[176:184] = 100
    r = solve_hybrid_stage(req, 'idc', MarketDay(tuple(prices),15), pv, np.zeros(192),0,new_solver())
    assert r['discharge'][:96].sum()*.25 == pytest.approx(.5)
    assert r['discharge'][96:].sum()*.25 == pytest.approx(.5)


def test_curated_preset_runs_through_api_and_exports_paired_benefit(catalog):
    with TestClient(create_app(profile_path=catalog.path)) as client:
        profiles = client.get('/api/profiles').json()
        assert len(profiles['presets']) == 6
        assert profiles['presets'][0]['available']
        assert not next(p for p in profiles['presets'] if p['id'] == 'office')['available']
        response = client.post('/api/btm/runs', json=dict(presetId='manufacturing-2', technology='industrial',
            annualLoadMWh=1000, importTariff=150, exportTariff=30, years=[2021],
            sizes=[dict(pvMWp=1, batteryMW=.5, batteryMWh=1)]))
        run_id, result = wait_job(client, response)
        pair = result['comparisons'][0]
        assert pair['benefit']['median'] == pytest.approx(result['candidates'][2]['summary']['netSavings']['median'] -
                                                         result['candidates'][1]['summary']['netSavings']['median'])
        assert result['provenance']['load']['kind'] == 'measured'
        _, detail = wait_job(client, client.post(f'/api/btm/runs/{run_id}/detail',
            json=dict(candidate=2, year=2021, site='manufacturing-2')))
        assert sum(r['loadMW'] for r in detail['rows']) == pytest.approx(1000)
        blocked = client.post('/api/btm/runs', json=dict(presetId='office', technology='industrial',
            annualLoadMWh=1000, importTariff=150, exportTariff=30, sizes=[dict(pvMWp=1)]))
        assert blocked.status_code == 422


def test_paired_benefit_is_not_difference_of_medians(catalog, monkeypatch):
    from backend import btm
    counts = {False: 0, True: 0}
    def evaluate(_request, size, *_args, earnings_curves, **_kwargs):
        value = 0.
        if size:
            storage = bool(size.batteryMW)
            value = ([10., 100., 201.] if storage else [0., 100., 101.])[counts[storage]]
            counts[storage] += 1
        earnings_curves.append(np.linspace(0, value, 365))
        return dict(netSavings=value, annualizedCapex=0.)
    monkeypatch.setattr(btm, 'evaluate', evaluate)
    req = BtmRequest(technology='industrial', annualLoadMWh=1000, importTariff=150, exportTariff=30,
                     sizes=[Size(pvMWp=1, batteryMW=1, batteryMWh=1)])
    result = btm.run_btm(req, catalog, [2021], ['LG 01', 'LG 02', 'LG 03'], lambda _: None)
    assert result['comparisons'][0]['benefit']['median'] == 10
    assert result['candidates'][2]['summary']['netSavings']['median'] - result['candidates'][1]['summary']['netSavings']['median'] == 0


def test_utility_costs_are_separate_and_prorated_without_annualizing(catalog, monkeypatch):
    from backend import hybrid
    from backend.btm import Costs
    def days(*_args, **_kwargs):
        yield '2021-01-03', dict(gross=100., wear=0., margin=100., marketRevenue=dict(daa=100., ida=0., idc=0.)), [dict(socStartMWh=0.)]
    monkeypatch.setattr(hybrid, 'rolling_days', days)
    req = utility().model_copy(update={'costs': Costs(pvCapexPerMWp=365, batteryCapexPerMW=365,
        batteryCapexPerMWh=0, pvOpexPerMWpYear=0, batteryOpexPerMWhYear=0,
        pvLifeYears=1, batteryLifeYears=1, discountRate=0)})
    result = hybrid.run_hybrid(req, Study('test','Europe/Prague',{},{}), catalog,
        {2021: ('2021-01-03',)}, [dict(year=2021,expectedDays=365, firstDate='2021-01-03')], lambda _: None)
    assert result['cases'][0]['years'][0]['netMargin'] == 99
    assert result['cases'][1]['years'][0]['netMargin'] == 98
    assert result['incrementalBattery']['margin']['median'] == 0
    assert result['incrementalBatteryNet']['median'] == -1
