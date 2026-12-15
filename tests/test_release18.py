"""Full-history replay, chronological decisions and continuous sizing controls."""
from datetime import datetime, timezone
from threading import Event

import numpy as np
import pyomo.environ as pyo
import pytest
from fastapi.testclient import TestClient

from backend import engine
from backend.app import create_app
from backend.btm import continuous_size, evaluate, Size
from backend.day_cache import DailyCache
from backend.domain import Battery, MarketDay, Study
from backend.engine import optimize
from backend.hybrid import HybridRequest, hybrid_day, new_solver
from backend.joint import optimize_joint
from backend.reserve import Operation
from backend.sizing import compare
from test_realism import assemble
from test_release16 import COSTS, EXAMPLES, job, upload
from test_release17 import btm


def prices():
    return {k:(k+".csv",(EXAMPLES/(k+".csv")).read_bytes()) for k in ("daa","ida","idc")}


@pytest.mark.parametrize("mw", [1, 5])
def test_same_grid_connection_same_stages(mw):
    with TestClient(create_app()) as c:
        sid = c.post("/api/studies", files=prices()).json()["studyId"]
        study = c.app.state.studies[sid]["study"]
        day, markets = next(iter(study.days.items()))
        b = Battery(maxPowerMW=mw, capacityMWh=mw)
        ref = optimize(study, b)
        req = HybridRequest(studyId=sid, technology="fixed", charging="pv_grid", pvMWp=0,
                            importLimitMW=mw, exportLimitMW=mw, battery=b)
        result = hybrid_day(req, markets, np.zeros(96), new_solver(), day, True)
        assert result["metrics"]["margin"] == pytest.approx(ref["wearAdjustedMargin"])
        for row, point in zip(result["rows"], ref["daily"][0]["schedule"], strict=True):
            for key, name in (("gridChargeMW","chargeMW"), ("dischargeMW","dischargeMW"), ("socMWh","socEndMWh")):
                assert row[key] == pytest.approx(point[name])
            for market, trade in point["trades"].items():
                for field, value in trade.items():
                    assert row[market+"_"+field.removesuffix("MW")] == pytest.approx(value)


def test_pv_no_lookahead_and_matched_placebo():
    prices = MarketDay(tuple([-10.]*12+[20.]*60+[85.]*24), 15)
    other = MarketDay(tuple(reversed(prices.prices)), 15)
    b = Battery(maxCyclesPerDay=1)
    req = HybridRequest(studyId="test", technology="fixed", charging="pv_grid", pvMWp=1,
                        importLimitMW=.8, exportLimitMW=.9, battery=b)
    def run(**markets):
        return hybrid_day(req, markets, np.full(96,.2), new_solver(), "2025-01-01", True)
    da = run(daa=prices)
    first = run(daa=prices, ida=prices)
    changed = run(daa=prices, ida=prices, idc=other)
    assert da["metrics"]["margin"] == pytest.approx(first["metrics"]["margin"])
    for a,z in zip(first["rows"], changed["rows"], strict=True):
        assert all(z[k] == v for k,v in a.items() if k.startswith(("daa_", "ida_")))


@pytest.mark.parametrize("carry", [True,False])
def test_joint_screen_reconciles_with_serial(carry):
    days = {f"2025-01-{i:02}":dict(daa=MarketDay(tuple([-5.]*32+[i*10.]*64), 60)) for i in range(1,9)}
    study = Study("x", "Europe/Prague", days, dict(markets=["daa"]))
    op = Operation(target=0, carry=carry)
    b = Battery(maxCyclesPerDay=1)
    cache = DailyCache(workers=2)
    try:
        full = optimize_joint(study,b,None,lambda _:None,op)
        for _ in range(2):
            screen = compare(study,[b],dict(operation=op.model_dump(),cache=cache,cancel=Event(),
                             score_only=True),lambda _:None)["scenarios"][0]
            for k in ("cycles","wearCost","totalRevenue","wearAdjustedMargin"):
                assert screen[k] == pytest.approx(full[k])
        assert cache.hits >= 8
    finally:
        cache.close()


def test_adaptive_replay_and_reopen(monkeypatch, tmp_path):
    monkeypatch.setenv("FLEX_LIBRARY", str(tmp_path/"data.db"))
    with TestClient(create_app()) as c:
        sid = c.post("/api/studies", files=prices()).json()["studyId"]
        body = dict(studyId=sid, battery=dict(maxPowerMW=2), durations=[1,3],
                    search=dict(adaptive=True, stepMW=1, budget=1000000,
                                costs=dict(energy=1, power=1, fixed=0, connection=0, discount=0, life=10)))
        body["search"]["screenMinutes"] = .000001
        _,paused = job(c,c.post("/api/sizing",json=body))
        assert paused["paused"] and not paused["scenarios"]
        del body["search"]["screenMinutes"]
        run,res = job(c,c.post("/api/sizing",json=body))
        assert res["cachedDays"] >= 1
        search = res["search"]
        assert search["tested"] > search["seedCount"] == 4
        cells = search["grid"]
        assert cells[search["verified"][0]]["net"] == max(r["net"] for r in cells)
        assert all(r["capex"] <= 1000000 and 1 <= r["hours"] <= 3 for r in cells)
        _,again = job(c,c.post("/api/sizing",json=body))
        assert again["cachedDays"] >= search["tested"] and again["search"] == search
        saved = c.post(f"/api/sizing/{run}/save", json={"name":"Test"}).json()["id"]
    with TestClient(create_app()) as c:
        reopened = c.post(f"/api/library/{saved}/open").json()["run"]
        i = next(i for i in range(len(cells)) if i not in search["verified"])
        path = f'/api/sizing/{reopened["runId"]}/candidate/{i}'
        job(c,c.post(path))
        assert c.get(path).json()["wearAdjustedMargin"] == pytest.approx(cells[i]["margin"])


@pytest.mark.parametrize("cycles,budget", [(0,None), (1,150), (None, None), (.4,5)])
def test_continuous_btm_replay(cycles,budget):
    request = btm(search=dict(unit="MW",limit=.5,step=.5,durations=[1,4],budget=budget,adaptive=True),
                  battery=Battery(maxCyclesPerDay=cycles))
    request.costs.connection = 10
    load = np.full(240, .1)
    pv = np.zeros(240)
    pv[12::24] = .25
    p,e,net = continuous_size(request,2025,load,pv,.5)
    def value(p,e):
        return evaluate(request,Size(pvMWp=2,batteryMW=p,batteryMWh=e),2025,load,pv)["batteryBenefit"]
    if p:
        assert p-1e-8 <= e <= 4*p+1e-8
        assert budget is None or 500*p+1000*e+10 <= budget+1e-6
        assert max(0,value(p,e)) == pytest.approx(net, abs=.001)
    for power in (.05,.1,.2,.3,.5):
        for hours in (1,2,3,4):
            if budget is None or 500*power+1000*power*hours+10 <= budget:
                assert value(power,power*hours) <= net+.001


def test_continuous_annual_certificate(tmp_path):
    start = datetime(2025,1,1,tzinfo=timezone.utc)
    with TestClient(create_app(profile_path=tmp_path)) as c:
        load = upload(c, "load", start, 60, 8760, lambda i:.1)
        pv = upload(c, "pv", start, 60, 8760, lambda i:.5 if i%24==12 else 0)
        body = btm(loadProfileId=load["id"],pvProfileId=pv["id"],
                   search=dict(unit="MW",limit=.5,step=.5,durations=[1,4],adaptive=True)).model_dump()
        key,result = job(c,c.post("/api/btm/runs",json=body))
        data = result["search"]
        assert data["proven"] and data["winner"] in data["verified"]
        assert data["cells"][data["winner"]]["net"] == pytest.approx(data["bound"],abs=.005)
        changed = c.post(f"/api/solar/{key}/price",json=dict(costs=COSTS,budget=10)).json()
        assert not changed["proven"] and changed["winner"] == 0


def example(first_da=10., pin=None, later=60.):
    b = Battery(capacityMWh=.9, maxPowerMW=1, roundtripEfficiency=.81, wearCostPerMWh=20, maxCyclesPerDay=1)
    da = MarketDay((first_da,)*4 + (10.,)*4 + (100.,)*88, 60)
    ida = MarketDay((later,)*4 + (10.,)*4 + (100.,)*88, 15)
    zero = (0.,)*96
    ctx = engine.StageContext('daa', b, da, zero, zero)
    if pin is None:
        x = engine.solve_stage(ctx, engine.solver_path())
    else:
        # Force one of the feasible purchases only for the diagnostic, using
        # the repository's existing model-capture helper. Hourly parity applies.
        model = assemble(ctx)
        model.cha_daa[1 + 4*pin].fix(1)
        res = pyo.SolverFactory("glpk", executable=engine.solver_path()).solve(model)
        pyo.assert_optimal_termination(res)
        x = engine.capture_and_validate(model, ctx)
    y = engine.solve_stage(engine.StageContext('ida', b, ida, tuple(x['charge']), tuple(x['discharge'])),
                           engine.solver_path())
    return x, y


def test_equal_first_stage_profit_can_change_later_cash():
    best, _ = example()
    a, b = example(pin=0)
    c, d = example(pin=1)
    np.testing.assert_allclose([best['wearAdjustedGain'], a['wearAdjustedGain'], c['wearAdjustedGain'],
                                b['wearAdjustedGain'], d['wearAdjustedGain']], [53, 53, 53, 50, 0], atol=1e-6)
    for field in ('charge', 'discharge', 'soc'):
        np.testing.assert_allclose(b[field], d[field], atol=1e-7)
    x, y = example(first_da=11)
    z, w = example(first_da=11, pin=0)
    xx, _ = example(first_da=11, later=0)
    np.testing.assert_allclose([x['wearAdjustedGain']+y['wearAdjustedGain'], z['wearAdjustedGain']+w['wearAdjustedGain']],
                               [53, 102], atol=1e-6)
    for field in ('charge', 'discharge', 'soc', 'revenue'):
        np.testing.assert_allclose(x[field], xx[field], atol=1e-7)



def test_parallel_hybrid_replays_and_keeps_affordable_boundary():
    from backend.solar_inputs import StudyProfiles
    from backend.solar_search import DispatchCache, prepare_search
    dates = [f"2025-01-{i:02}" for i in range(2,10)]
    req = HybridRequest(studyId="test", technology="fixed", pvMWp=1, battery={}, costs=COSTS,
                        importLimitMW=1, exportLimitMW=1, charging="pv_grid",
                        search=dict(unit="MW",limit=1,step=1,durations=[1],adaptive=True,budget=150))
    days = {d:{"daa":MarketDay((20.,)*48+(100.,)*48,60)} for d in dates}
    study = Study("test","Europe/Prague",days,{})
    profiles = StudyProfiles({2025:np.full(8760,.1)},{},{})
    context = (req,study,{2025:dates},profiles)
    pool = DailyCache(workers=2)
    try:
        _,work = prepare_search(context,[dict(modelledDays=8,expectedDays=365)],DispatchCache(),Event(),pool)
        data = work(lambda _:None)["search"]
        assert data["cells"][1]["mw"] == pytest.approx(.1)
        assert data["winner"] in data["verified"]
        assert all(c["capex"] <= 150.001 for c in data["cells"])
        assert work(lambda _:None)["search"]["cached"] >= 16
    finally:
        pool.close()


def test_matched_day_ahead_with_equal_intraday_prices():
    market = MarketDay((-8.,)*16+(10.,)*40+(90.,)*40,15)
    day = "2025-01-03"
    base = Study("x","Europe/Prague",{day:dict(daa=market)},dict(markets=["daa"]))
    same = Study("y","Europe/Prague",{day:dict(daa=market,ida=market)},dict(markets=["daa","ida"]))
    b = Battery(capacityMWh=2, maxCyclesPerDay=1)
    reference = optimize_joint(base,b,None,lambda _:None,Operation(target=0))
    result = compare(same,[b],dict(details={},cancel=Event()),lambda _:None)["scenarios"][0]
    assert result["daily"][0]["matchedDayAhead"] == pytest.approx(reference["wearAdjustedMargin"])
    assert result["wearAdjustedMargin"] == pytest.approx(reference["wearAdjustedMargin"])
