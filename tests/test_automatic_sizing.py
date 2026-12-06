"""Independent economics, search objectives and finalist/detail contracts."""
import pytest
from pydantic import ValidationError

from backend.btm import BtmRequest, Costs, Size, fixed_cost
from test_solar import catalog


def rates(**overrides):
    return dict(pvCapexPerMWp=1_000_000, pvOpexPerMWpYear=15_000,
                batteryCapexPerMW=0, batteryCapexPerMWh=250_000,
                batteryOpexPercentCapex=3, pvLifeYears=25, batteryLifeYears=15,
                discountRate=0, **overrides)


def auto_request(**overrides):
    data = dict(presetId='manufacturing-1', technology='industrial', annualLoadMWh=1000,
                importTariff=150, exportTariff=30, mode='automatic', costs=rates(),
                search=dict(maxPvMWp=1, maxBatteryMW=1, maxBatteryMWh=4))
    return BtmRequest(**(data | overrides))


def test_percentage_opex_tracks_energy_and_power_capex():
    size = Size(pvMWp=2, batteryMW=2, batteryMWh=4)
    costs = Costs(**(rates() | dict(batteryCapexPerMW=10_000)))
    annualized, opex = fixed_cost(size, costs)
    assert annualized == pytest.approx(148_000)
    assert opex == pytest.approx(60_600)
    costs = costs.model_copy(update=dict(batteryCapexPerMWh=500_000))
    assert fixed_cost(size, costs)[1] == pytest.approx(90_600)
    assert fixed_cost(Size(pvMWp=2), costs)[1] == 30_000


def test_legacy_absolute_battery_opex_remains_supported():
    data = rates(); data.pop('batteryOpexPercentCapex'); data['batteryOpexPerMWhYear'] = 123
    assert fixed_cost(Size(pvMWp=1, batteryMW=1, batteryMWh=2), Costs(**data))[1] == 15_246


@pytest.mark.parametrize('change', [dict(batteryOpexPerMWhYear=7500),
    dict(batteryOpexPercentCapex=None), dict(batteryOpexPercentCapex=-1), dict(batteryOpexPercentCapex=101)])
def test_costs_reject_ambiguous_or_invalid_opex(change):
    with pytest.raises(ValidationError):
        Costs(**(rates() | change))


def test_automatic_request_does_not_need_manual_sizes():
    request = auto_request()
    assert request.sizes == []
    assert request.search.maxPvMWp == 1


@pytest.mark.parametrize('change', [dict(costs=None),
    dict(presetId=None), dict(sizes=[dict(pvMWp=1)]),
    dict(search=dict(maxPvMWp=0, maxBatteryMW=1, maxBatteryMWh=4)),
    dict(search=dict(maxPvMWp=1, maxBatteryMW=float('inf'), maxBatteryMWh=4))])
def test_automatic_request_requires_costs_profile_and_physical_bounds(change):
    with pytest.raises(ValidationError):
        auto_request(**change)


def objective(size, _phase):
    if size is None:
        value = 0.
    elif not size.batteryMW:
        value = 10 - 100 * (size.pvMWp - .375) ** 2
    else:
        value = 20 - 100 * ((size.pvMWp - .75) ** 2 + (size.batteryMW - .375) ** 2 +
                            (size.batteryMWh - .625) ** 2)
    return dict(medianNetSavings=value, annualFixedCost=0,
                scenarios=[dict(year=2021, site='test', netSavings=value)])


def test_search_refines_separate_known_optima_without_duplicate_evaluations():
    from backend.sizing import bounded_search
    bounds = auto_request(search=dict(maxPvMWp=1, maxBatteryMW=1, maxBatteryMWh=1)).search
    calls = []
    def score(size, phase):
        calls.append(None if size is None else tuple(size.model_dump().values()))
        return objective(size, phase)
    result = bounded_search(bounds, score)
    assert result['tested'][result['pvOnly']]['size'] == dict(pvMWp=.375, batteryMW=0, batteryMWh=0)
    assert result['tested'][result['pvBess']]['size'] == dict(pvMWp=.75, batteryMW=.375, batteryMWh=.625)
    assert len(calls) == len(set(calls)) == len(result['tested']) <= 192
    for row in result['tested']:
        size = row['size']
        assert size is None or (0 < size['pvMWp'] <= 1 and 0 <= size['batteryMW'] <= 1
                               and 0 <= size['batteryMWh'] <= 1)
    assert bounded_search(bounds, objective) == result


def test_search_grid_only_ties_and_upper_bound_winners():
    from backend.sizing import bounded_search
    bounds = auto_request().search
    zero = bounded_search(bounds, lambda *_: dict(medianNetSavings=0., annualFixedCost=0., scenarios=[]))
    assert zero['pvOnly'] != 0  # Best built design is separate from zero build.
    assert zero['tested'][0]['size'] is None
    increasing = bounded_search(bounds, lambda size, _phase: dict(
        medianNetSavings=sum(size.model_dump().values()) if size else 0,
        annualFixedCost=0., scenarios=[]))
    assert increasing['tested'][increasing['pvOnly']]['size']['pvMWp'] == 1
    assert increasing['tested'][increasing['pvBess']]['size'] == dict(pvMWp=1, batteryMW=1, batteryMWh=4)


def test_search_does_not_hide_failed_scenarios():
    from backend.sizing import bounded_search
    def fail(*_):
        raise RuntimeError('scenario failure')
    with pytest.raises(RuntimeError, match='scenario failure'):
        bounded_search(auto_request().search, fail)


def test_wide_limits_do_not_skip_a_profitable_small_pv_design():
    from backend.sizing import bounded_search
    def small_system(size, _phase):
        value = 0 if size is None else 2000 * size.pvMWp - 20000 * size.pvMWp ** 2 - 1000 * (size.batteryMW + size.batteryMWh)
        return dict(medianNetSavings=value, annualFixedCost=0, scenarios=[])
    result = bounded_search(auto_request(search=dict(maxPvMWp=10,maxBatteryMW=3,maxBatteryMWh=12)).search, small_system)
    pv = result['tested'][result['pvOnly']]
    assert pv['size'] is not None, 'A grid-only result misses the profitable small PV system'
    assert pv['size']['pvMWp'] == pytest.approx(.05, abs=.005)
    assert pv['medianNetSavings'] > 49


def test_positive_design_categories_remain_distinct_from_no_build():
    from backend.sizing import bounded_search
    result = bounded_search(auto_request().search, lambda size, _phase: dict(
        medianNetSavings=-sum(size.model_dump().values()) if size else 0,
        annualFixedCost=0, scenarios=[]))
    assert result['tested'][0]['size'] is None
    assert result['tested'][result['pvOnly']]['size']['pvMWp'] > 0
    assert result['tested'][result['pvOnly']]['size']['batteryMW'] == 0
    assert result['tested'][result['pvBess']]['size']['batteryMW'] > 0


def test_solver_roundoff_does_not_prefer_free_oversized_power():
    from backend.sizing import bounded_search
    result = bounded_search(auto_request(search=dict(maxPvMWp=1,maxBatteryMW=1,maxBatteryMWh=1)).search,
        lambda size, _phase: dict(medianNetSavings=(100+size.batteryMW*1e-10 if size.batteryMW else 50) if size else 0,
                                  annualFixedCost=0, scenarios=[]))
    winner = result['tested'][result['pvBess']]
    assert winner['size']['batteryMW'] <= 1/16
    assert winner['medianNetSavings'] == pytest.approx(100,abs=1e-6)


def test_automatic_ranges_require_no_manual_equipment_selection(catalog):
    from fastapi.testclient import TestClient
    from backend.app import create_app
    req = auto_request(search=None, importTariff=0, exportTariff=0, years=[2021])
    with TestClient(create_app(profile_path=catalog.path)) as client:
        _, state = wait_auto(client, client.post('/api/btm/runs', json=req.model_dump()))
        result = state['result']; search = result['search']
        assert search['boundsSource'] == 'automatic'
        assert all(v > 0 for v in search['bounds'].values())
        assert result['ranking'][0] == 0
        assert search['pvOnlyCandidate'] != 0
        assert search['pvBessCandidate'] != 0
        assert result['request']['search'] is None


def test_real_dispatch_search_finds_known_storage_value():
    import numpy as np
    from backend.btm import evaluate
    from backend.domain import Battery
    from backend.sizing import bounded_search
    req = auto_request(search=dict(maxPvMWp=1, maxBatteryMW=1, maxBatteryMWh=1),
        annualLoadMWh=1, importTariff=100, exportTariff=0,
        costs=rates() | dict(pvCapexPerMWp=10, pvOpexPerMWpYear=0,
            batteryCapexPerMWh=20, batteryOpexPercentCapex=0, pvLifeYears=1, batteryLifeYears=1),
        battery=Battery(roundtripEfficiency=1, wearCostPerMWh=0))
    def score(size, _phase):
        metrics = evaluate(req, size, 2021, np.array([0., 1.]), np.array([1., 0.]))
        return dict(medianNetSavings=metrics['netSavings'],
                    annualFixedCost=metrics['annualizedCapex'] + metrics['fixedOpex'], scenarios=[])
    result = bounded_search(req.search, score)
    assert result['tested'][result['pvOnly']]['medianNetSavings'] < 0
    assert result['tested'][0]['medianNetSavings'] == 0
    best = result['tested'][result['pvBess']]
    assert best['size'] == dict(pvMWp=1, batteryMW=1, batteryMWh=1)
    assert best['medianNetSavings'] == pytest.approx(70)


def wait_auto(client, response):
    import time
    assert response.status_code == 202, response.text
    run_id = response.json()['runId']
    for _ in range(6000):
        state = client.get(f'/api/runs/{run_id}').json()
        assert state['status'] != 'failed', state
        if state['status'] == 'completed':
            return run_id, state
        time.sleep(.01)
    pytest.fail('Sizing integration did not finish in one minute')


def test_automatic_api_stores_finalists_paired_baseline_and_exact_detail(catalog):
    from fastapi.testclient import TestClient
    from backend.app import create_app
    req = auto_request(costs=rates() | dict(pvCapexPerMWp=100, batteryCapexPerMWh=100,
                                           pvOpexPerMWpYear=0, batteryOpexPercentCapex=0))
    with TestClient(create_app(profile_path=catalog.path)) as client:
        run_id, state = wait_auto(client, client.post('/api/btm/runs', json=req.model_dump()))
        result = state['result']; search = result['search']
        assert 1 < search['testedDesignCount'] <= 192
        assert 0 < search['pvOnlyStepMWp'] < 1/32
        assert 0 < search['localSteps']['batteryMWh'] <= .5
        assert result['scenarioCount'] == 2
        assert len(result['candidates']) in (3, 4)
        assert all(len(e['scenarios']) == 2 for e in search['tested'])
        assert state['completed'] == state['total'] == search['evaluationCount']
        assert 'sizing.py' in result['provenance']['modelFiles']
        assert search['boundaryWarnings']
        index = search['pvBessCandidate']
        candidate = result['candidates'][index]
        pair = next(p for p in result['comparisons'] if p['candidate'] == index)
        assert result['candidates'][pair['baseline']]['size']['pvMWp'] == candidate['size']['pvMWp']
        _, detail_state = wait_auto(client, client.post(f'/api/btm/runs/{run_id}/detail',
            json=dict(candidate=index, year=2021, site='manufacturing-1')))
        detail = detail_state['result']
        row = next(r for r in candidate['scenarios'] if r['year'] == 2021)
        assert detail['metrics']['netSavings'] == pytest.approx(row['netSavings'])
        assert max(r['pvMW'] for r in detail['rows']) == pytest.approx(.5 * candidate['size']['pvMWp'])
        assert sum(r['loadMW'] for r in detail['rows']) == pytest.approx(1000)
        assert len(detail['rows']) == 8760
        bad = client.post(f'/api/btm/runs/{run_id}/detail',
            json=dict(candidate=128, year=2021, site='manufacturing-1'))
        assert bad.status_code == 422


def test_automatic_api_can_recommend_doing_nothing(catalog):
    from fastapi.testclient import TestClient
    from backend.app import create_app
    req = auto_request(importTariff=0, exportTariff=0, years=[2021])
    with TestClient(create_app(profile_path=catalog.path)) as client:
        _, state = wait_auto(client, client.post('/api/btm/runs', json=req.model_dump()))
        result = state['result']
        assert result['ranking'][0] == 0
        assert result['search']['pvOnlyCandidate'] != 0
        assert result['candidates'][result['search']['pvOnlyCandidate']]['size']['pvMWp'] > 0
        assert result['search']['noBuildRecommended'] is True
        assert result['candidates'][0]['summary']['netSavings']['median'] == 0


def test_automatic_evidence_retains_exact_uploaded_request(catalog):
    from fastapi.testclient import TestClient
    from backend.app import create_app
    hourly = [float(1 + i % 24) for i in range(8760)]
    req = auto_request(presetId=None, customLoad=dict(year=2021, hourly=hourly),
                       importTariff=0, exportTariff=0, years=[2021])
    with TestClient(create_app(profile_path=catalog.path)) as client:
        _, state = wait_auto(client, client.post('/api/btm/runs', json=req.model_dump()))
        stored = state['result']['request']
        assert stored == req.model_dump()
        assert BtmRequest(**stored).customLoad.hourly == hourly


def test_failed_automatic_scenario_returns_no_partial_result(catalog, monkeypatch):
    import time
    from fastapi.testclient import TestClient
    from backend.app import create_app
    def fail(*args, **kwargs):
        raise RuntimeError('test dispatch scenario failed')
    monkeypatch.setattr('backend.btm.evaluate', fail)
    with TestClient(create_app(profile_path=catalog.path)) as client:
        response = client.post('/api/btm/runs', json=auto_request().model_dump())
        assert response.status_code == 202
        for _ in range(100):
            state = client.get(f"/api/runs/{response.json()['runId']}").json()
            if state['status'] == 'failed':
                break
            time.sleep(.01)
        assert state['status'] == 'failed'
        assert state['error'] == 'test dispatch scenario failed'
        assert state.get('result') is None
        assert state['completed'] < state['total']
