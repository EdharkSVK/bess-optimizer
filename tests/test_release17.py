"""Fixed-PV investment, incremental dispatch, repricing and persistence."""
from datetime import datetime, timezone
from threading import Event

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.btm import Costs, Size, BtmRequest, fixed_cost, SolarSearch
from backend.economics import Costs as Standalone, screen
from backend.solar_search import DispatchCache, prepare_search, grid, reprice
from backend.engine import CalculationError
from test_release16 import COSTS, EXAMPLES, job, upload, duplicate


def test_costs_only_charge_battery_once():
    costs = Costs(**COSTS, connection=1000, fixed=200)
    pv = Size(pvMWp=2)
    both = Size(pvMWp=2, batteryMW=2, batteryMWh=4)
    assert fixed_cost(pv, costs) == (1000, 100)
    assert fixed_cost(both, costs) == (1600, 340)
    assert fixed_cost(both, costs.model_copy(update={"existingPV": True})) == (600, 340)


def btm(**options):
    return BtmRequest(technology="industrial", annualLoadMWh=100, importTariff=120,
                      exportTariff=20, sizes=[dict(pvMWp=2)], costs=COSTS, **options)


def test_constraints():
    for step, durations in [(0,[1]), (1,[1]), (10,[1,1]),(10,[-1])]:
        with pytest.raises(ValueError):
            SolarSearch(limit=100, step=step, durations=durations)
    request = btm(search=dict(limit=75, step=30, durations=[2,1]))
    data = grid(request)
    assert [c["mw"] for c in data["cells"]] == [0,.6,.6,1.2,1.2,1.5,1.5]
    assert reprice(data, request.costs, 0)["winner"] == 0
    assert reprice(data, request.costs, 900)["untested"] == 1


@pytest.mark.parametrize("extra", [[],["ida"],["idc"],["ida","idc"]])
def test_auto_hybrid(extra, tmp_path, monkeypatch):
    monkeypatch.setenv("FLEX_LIBRARY", str(tmp_path/"library.sqlite"))
    with TestClient(create_app(profile_path=tmp_path)) as c:
        prices = {k:(k+".csv",(EXAMPLES/(k+".csv")).read_bytes()) for k in ["daa",*extra]}
        study = c.post("/api/studies", files=prices).json()
        pv = upload(c, "pv", datetime(2024,12,31,23,tzinfo=timezone.utc),15,96,lambda i:(i%4)/4)
        body = dict(studyId=study["studyId"], technology="fixed", pvMWp=2, battery={},
                    importLimitMW=1, exportLimitMW=1, costs=COSTS, pvProfileId=pv["id"],
                    search=dict(limit=50,step=25,durations=[1,2],budget=1500))
        key, result = job(c,c.post("/api/hybrid/runs",json=body))
        data = result["search"]
        base, _, _, cell, skipped = data["cells"]
        assert not skipped["tested"] and not skipped["eligible"]
        assert data["annualYears"] == 0 and cell["irrPercent"] is None
        assert cell["net"] == pytest.approx(cell["operating"]-base["operating"]-160/365)
        assert base["net"] == base["discharge"] == 0
        assert cell["projectNet"] == pytest.approx(base["projectNet"]+cell["net"])
        terms=dict(costs=dict(COSTS, existingPV=True, connection=1e8),budget=None)
        priced=c.post(f"/api/solar/{key}/price",json=terms).json()
        assert priced["untested"]==1 and priced["winner"]==0 and priced["cells"][0]["projectCapex"]==0
        _, repeat = job(c,c.post("/api/hybrid/runs",json=body))
        assert repeat["search"]["cached"]==4
        clone=c.post(f"/api/solar/{key}/save", json={"name":"Test","pricing":terms}).json()["id"]
    with TestClient(create_app(profile_path=tmp_path)) as c:
        snapshot=c.post(f"/api/library/{clone}/open").json()
        assert snapshot["run"]["result"]["search"]==priced
        run=snapshot["run"]["runId"]
        path=f"/api/hybrid/runs/{run}/detail"
        for i in [0,3]:
            _, detail = job(c,c.post(path,json=dict(year=2025,date="2025-01-01",candidate=i)))
            assert detail["metrics"]["margin"] == pytest.approx(data["cells"][i]["operating"])
        assert c.post(path,json=dict(year=2025,date="2025-01-01",candidate=4)).status_code==422


def test_auto_btm(tmp_path, monkeypatch):
    monkeypatch.setenv("FLEX_LIBRARY", str(tmp_path/"library.sqlite"))
    start=datetime(2025,1,1,tzinfo=timezone.utc)
    with TestClient(create_app(profile_path=tmp_path)) as c:
        load=upload(c,"load",start,60,8760,lambda i:.1)
        pv=upload(c,"pv",start,60,8760,lambda i:.5 if i%24==12 else 0)
        body=btm(loadProfileId=load["id"],pvProfileId=pv["id"],
                 search=dict(unit="MW",limit=.5,step=.5,durations=[1,2])).model_dump()
        key,result=job(c,c.post("/api/btm/runs",json=body))
        data=result["search"]
        assert data["winner"] and data["annualYears"]==1
        assert data["cells"][2]["paybackYears"]>0
        clone=duplicate(c,key)
    with TestClient(create_app(profile_path=tmp_path)) as c:
        snapshot=c.post(f"/api/library/{clone}/open").json()
        run=snapshot["run"]["runId"]
        _,detail=job(c,c.post(f"/api/btm/runs/{run}/detail",json=dict(year=2025,site="Uploaded load",candidate=2)))
        assert detail["metrics"]["batteryBenefit"]==pytest.approx(data["cells"][2]["net"])
        assert detail["metrics"]["netSavings"]==pytest.approx(data["cells"][2]["projectNet"])


def test_standalone_capacity_opex_reconciles():
    costs = Standalone(fixed=200, variable=10, life=10, discount=0, energy=1, power=.5, connection=1000)
    cases = [dict(index=i, battery=dict(capacityMWh=mwh, maxPowerMW=2),
                  daily=[{"date":"2025-01-01"}], totalRevenue=gross, wearCost=0)
             for i, (mwh,gross) in enumerate([(2,100),(4,120)])]
    a,b = screen(cases,costs)["rows"]
    assert a["fixed"] == pytest.approx(220/365)
    assert b["fixed"] == pytest.approx(240/365)
    assert b["capex"] == pytest.approx(6000)
    assert b["net"] == pytest.approx(120 - (600+240)/365)
    assert b["maxAdded"] == pytest.approx((20*365-20)*10)


def test_coarse_and_paired_ranking(monkeypatch):
    from backend.solar_inputs import StudyProfiles
    import backend.solar_search as sizing
    import numpy as np

    request=btm(search=dict(limit=100,step=20,durations=[1,2,3,4,5],refine=True))
    profiles=StudyProfiles({2025:np.ones(8760)}, {str(i):np.full(8760,i) for i in [1,2,3]}, {})
    monkeypatch.setattr(sizing, "replay_load", lambda values, *_:values)

    def fake(req, size, year, load, pv):
        site=int(load[0])-1
        operating=[100, 200, 300][site]
        if size.batteryMW:
            assert req.costs is None
            operating += [500,20,10][site] + 5000 - 2000*((size.batteryMW-1.2)**2+(size.batteryMWh-3.6)**2)
        return dict(netSavings=operating,wear=0,batteryToLoadMWh=0,curtailedMWh=0)

    monkeypatch.setattr(sizing, "evaluate", fake)
    event=Event()
    context=(request,[2025],tuple(profiles.loads()),profiles)
    cache=DispatchCache()
    _,work=prepare_search(context, None, cache, event)
    result=work(lambda _:None)["search"]
    best=result["cells"][result["winner"]]
    assert best["mw"] == pytest.approx(1.2)
    assert best["increment"] == pytest.approx(5020)  # median paired change, not a difference of medians
    assert 0<result["untested"]<25
    assert result["cached"]==0
    _,repeat=prepare_search(context, None, cache, event)
    assert repeat(lambda _:None)["search"]["cached"]==result["evaluations"]
    _,changed=prepare_search((request.model_copy(update={"importTariff":42}),*context[1:]),None,cache,event)
    assert changed(lambda _:None)["search"]["cached"]==0
    with pytest.raises(CalculationError,match="cancelled"):
        work(lambda _:event.set())


def test_weather_years_use_paired_periods_and_battery_returns(monkeypatch):
    from backend.domain import Study, MarketDay
    from backend.hybrid import HybridRequest
    from backend.solar_inputs import StudyProfiles
    from datetime import timedelta
    import backend.solar_search as sizing
    import numpy as np

    req = HybridRequest(studyId="test", technology="fixed", pvMWp=1, battery={}, costs=COSTS,
                        importLimitMW=0, exportLimitMW=1, studyMode="weather",
                        search=dict(unit="MW",limit=1,step=1,durations=[1]))
    dates = [(datetime(2025,1,1)+timedelta(days=i)).date().isoformat() for i in range(365)]
    study = Study("test","Europe/Prague",{d:{"daa":MarketDay((20.,)*96,60)} for d in dates},{})
    profiles = StudyProfiles({y:np.full(8760,v) for y,v in [(2021,.1),(2022,.2),(2023,.3)]},{},{})
    scenarios = {y:dates for y in profiles.years()}
    coverage = [dict(modelledDays=365,expectedDays=365) for _ in scenarios]

    def fake(request, markets, pv, solver, label):
        extra = 1 if request.battery.maxPowerMW else 0
        return dict(margin=float(pv[0]*100)+extra*5,wear=0,dischargeMWh=0,curtailMWh=0)

    monkeypatch.setattr(sizing, "hybrid_day", fake)
    monkeypatch.setattr(sizing, "new_solver", lambda:None)
    _,work = prepare_search((req,study,scenarios,profiles),coverage,DispatchCache(),Event())
    data = work(lambda _:None)["search"]
    row = data["cells"][1]
    assert data["period"] == data["annualYears"] == 1
    assert row["operating"] == pytest.approx(25*365)
    assert row["net"] == pytest.approx(365*5-150-10)
    assert row["paybackYears"] == pytest.approx(1500/(365*5-10))
    assert data["frontier"] == [1]
