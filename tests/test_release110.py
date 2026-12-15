"""Independent, short hourly examples for the continuous design and its certificates."""
from threading import Event

import numpy as np
import pytest

from backend.btm import BtmRequest, Size, evaluate
from backend.continuous_project import solar_sizes, solve_project
from backend.pv_search import prepare_projects, price_projects
from backend.refinement import packages


@pytest.fixture
def site():
    load = np.full(48, .2)
    sun = np.tile([0.]*6+[.2,.4,.6,.8]+[1.]*4+[.8,.6,.4,.2]+[0.]*6, 2)
    req = BtmRequest(technology="industrial", annualLoadMWh=load.sum(), importTariff=180,
                     exportTariff=20, exportLimitMW=.05, battery={"wearCostPerMWh":10,"maxCyclesPerDay":1},
                     costs=dict(discountRate=.08, pvLifeYears=25, batteryLifeYears=15, fixed=5, connection=50,
                                pvCapexPerMWp=2500, pvOpexPerMWpYear=25, batteryCapexPerMW=500,
                                batteryCapexPerMWh=400, batteryOpexPerMWhYear=10),
                     pvPlan=dict(goal="joint", limit=1.5, step=.5),
                     search=dict(limit=100,step=50,durations=[1,4],budget=2400,
                                 powerBlockKW=50,energyBlockKWh=100),
                     sizes=[Size(pvMWp=1)])
    return req, load, sun


def score(site, pv, p=0, e=0):
    req, load, sun = site
    return evaluate(req, Size(pvMWp=pv,batteryMW=p,batteryMWh=e), 2025, load, sun)["netSavings"]


def test_joint_bounds_and_budget(site):
    req, load, sun = site
    pv,p,e,peak = solve_project(req,2025,load,sun,1.5)
    assert 0 < p <= pv and p <= e <= 4*p
    assert pv*2500 + p*500 + e*400 + 50 <= 2400.00001
    assert score(site,pv,p,e) == pytest.approx(peak)
    assert peak > score(site,solar_sizes(load,sun,req,.96))
    for scale in (.3,.5,.7):
        for power in (.05,.15,.25):
            for h in (1,2,4):
                if scale*2500 + power*(500+h*400) + 50 <= 2400:
                    assert score(site,scale,power,power*h) <= peak+1e-6
    target = .95*peak
    x,y,z,cost = solve_project(req,2025,load,sun,1.5,target)
    assert score(site,x,y,z) >= target-1e-6
    assert x*2500 + y*500 + z*400 + 50 == pytest.approx(cost)
    assert cost < pv*2500 + p*500 + e*400 + 50
    assert solve_project(req,2025,load,sun,1.5,peak*2) is None


def test_pv_breakpoints_and_no_build(site):
    req,load,sun = site
    pv = solar_sizes(load,sun,req,.96)
    best = score(site,pv)
    assert best >= max(score(site,x) for x in np.linspace(.001,.96,101))-1e-8
    small = solar_sizes(load,sun,req,.96,.8*best)
    assert small < pv and score(site,small) == pytest.approx(.8*best)
    assert solar_sizes(load,sun,req,.96,best+1) is None
    assert solar_sizes(load,sun*0,req,.96) == 0


def test_pricing_and_equipment_replayed(site,monkeypatch):
    req,load,sun = site

    class Profiles:
        def loads(self):
            return {"site":load}

        def pv(self,*args):
            return sun

    class Cache:
        def get(self,key,fn):
            return fn(),False

    monkeypatch.setattr("backend.pv_search.replay_load",lambda data,*args:data)
    limit, run = prepare_projects((req,[2025],["site"],Profiles()),Cache(),Event())
    data = run(lambda progress:None)["search"]
    assert data["evaluations"] <= limit
    assert data["proven"] and data["targetProven"]
    assert {data["winner"],data["lean"]} <= set(data["verified"])
    blocks = [c for c in data["cells"] if c.get("package")]
    assert blocks
    for cell in blocks:
        assert cell["mw"]*20 == pytest.approx(round(cell["mw"]*20))
        assert cell["mwh"]*10 == pytest.approx(round(cell["mwh"]*10))
        assert cell["net"] == pytest.approx(score(site,cell["pv"],cell["mw"],cell["mwh"]))
    reduced = price_projects(data,req.costs,0)
    assert reduced["repriced"] and not reduced["proven"] and not reduced["targetProven"]
    assert reduced["winner"] == reduced["lean"] == 0
    assert not packages(.05,.2,req.search,lambda h:.049,[1,4])


def test_hybrid_connection_inside_first_grid_step():
    from backend.domain import MarketDay, Study
    from backend.hybrid import HybridRequest
    from backend.solar_inputs import StudyProfiles
    from backend.solar_search import DispatchCache, prepare_search
    from test_release16 import COSTS

    req = HybridRequest(studyId="test", technology="fixed", pvMWp=3, battery={}, costs=COSTS,
                        importLimitMW=.1, exportLimitMW=.1, charging="compare", importFee=0,
                        search=dict(unit="MW",limit=3,step=.75,durations=[1,2,4],adaptive=True,
                                    powerBlockKW=50,energyBlockKWh=100))
    day="2025-10-01"
    prices = MarketDay((20.,)*76+(140.,)*4+(20.,)*16,15)
    study = Study("test","Europe/Prague",{day:{"daa":prices}},{})
    profiles = StudyProfiles({2025:np.zeros(8760)},{},{})
    total, work = prepare_search((req,study,{2025:[day]},profiles),
                                 [dict(modelledDays=1,expectedDays=365)],DispatchCache(),Event())
    data = work(lambda _:None)["search"]
    win = data["cells"][data["winner"]]
    assert data["evaluations"] <= total
    assert win["policy"]=="pv_grid" and win["net"] > 0
    assert win["mw"] < .75 and win["id"] in data["verified"]
    assert {c["policy"] for c in data["cells"] if c.get("package")} == {"pv","pv_grid"}


def test_standalone_whole_blocks(tmp_path,monkeypatch):
    from fastapi.testclient import TestClient
    from backend.app import create_app
    from test_release16 import EXAMPLES, job

    monkeypatch.setenv("FLEX_LIBRARY", str(tmp_path/"library.sqlite"))
    with TestClient(create_app()) as client:
        sid = client.post("/api/studies",files={"daa":("daa.csv",(EXAMPLES/"daa.csv").read_bytes())}).json()["studyId"]
        body = dict(studyId=sid,battery=dict(maxPowerMW=2),durations=[1,3],
                    search=dict(adaptive=True,stepMW=1,budget=1000000,powerBlockKW=300,energyBlockKWh=400,
                                costs=dict(energy=1,power=1,fixed=0,connection=0,discount=0,life=10)))
        _,res = job(client,client.post("/api/sizing",json=body))
        blocks = [c for c in res["search"]["grid"] if c.get("package")]
        assert blocks and all(0<c["mw"]<=2 and 1<=c["hours"]<=3 and c["net"] is not None for c in blocks)


def test_fixed_pv_target_only_charges_battery_investment(site):
    req, load, sun = site
    pv = .5
    req.search.budget = 500
    req.costs.existingPV = True
    target = score(site,pv)+150
    x,p,e,bound = solve_project(req,2025,load,sun,pv,target+pv*req.costs.pvOpexPerMWpYear,fixed_pv=pv)
    assert x==pv and 0 < bound <= 500
    assert 500*p+400*e+50 == pytest.approx(bound)
    assert score(site,x,p,e) == pytest.approx(target)
