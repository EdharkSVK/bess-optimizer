"""Paired physical dispatch, project sizing and linked study views."""
from datetime import datetime, timezone
from statistics import median
from threading import Event

import numpy as np
import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.btm import BtmRequest, Size, evaluate
from backend.profiles import replay_load
from backend.pv_search import price_projects
from backend.solar_search import DispatchCache, prepare_search
from test_release16 import COSTS, EXAMPLES, job, upload
from test_release17 import btm


def test_charging_permissions_costs_and_view(tmp_path, monkeypatch):
    monkeypatch.setenv("FLEX_LIBRARY", str(tmp_path/"library.sqlite"))
    with TestClient(create_app(profile_path=tmp_path)) as c:
        prices = {k:(k+".csv",(EXAMPLES/(k+".csv")).read_bytes()) for k in ["daa","ida","idc"]}
        study = c.post("/api/studies", files=prices).json()
        pv = upload(c, "pv", datetime(2024,12,31,23,tzinfo=timezone.utc),15,96,lambda i:0.)
        body = dict(studyId=study["studyId"], technology="fixed", pvMWp=2, battery={},
                    importLimitMW=1, exportLimitMW=1, costs=COSTS, pvProfileId=pv["id"],
                    charging="compare", gridConnection=150, importFee=2,
                    search=dict(limit=50,step=50,durations=[2]))
        path="/api/hybrid/runs"
        assert c.post(path,json=dict(body,importLimitMW=0)).status_code==422
        assert c.post(path+"?estimate=true",json=body).json()["total"]==3
        key,result=job(c,c.post(path,json=body))
        base,green,gray=result["search"]["cells"]
        assert base["net"]==green["operating"]==green["gridCharge"]==0
        assert gray["gridCharge"]>0
        assert gray["capex"]==green["capex"]+150
        assert green["mw"]==gray["mw"] and green["mwh"]==gray["mwh"]
        trace=result["traces"]["2"][0]
        assert trace[9]==pytest.approx(2*gray["gridCharge"])
        assert gray["operating"]==pytest.approx(sum(trace[8].values())-trace[1]-trace[9])
        assert c.post(f"/api/solar/{key}/price",json=dict(costs=COSTS,budget=green["capex"])).json()["winner"]==0
        date=result["years"][0]["dates"][0]
        view=dict(tab="Dispatch",day=date,month=date[:7],year=2025,pins=[1,2],candidate=2,site=None)
        saved=c.post(f"/api/solar/{key}/save", json=dict(name="Pair",view=view)).json()["id"]
        clone=c.post(f"/api/library/{saved}/duplicate",json=dict(name="Copy")).json()["id"]
        _,manual=job(c,c.post(path,json=dict(body,search=None,charging="pv_grid",
                                           battery=dict(maxPowerMW=1,capacityMWh=2))))
        assert manual["years"][0]["margin"]==pytest.approx(gray["operating"])
        _,costly=job(c,c.post(path,json=dict(body,importFee=10000)))
        assert costly["search"]["cells"][2]["gridCharge"]==pytest.approx(0)
        adaptive=dict(body,search=dict(body["search"],adaptive=True,budget=2500))
        forecast=c.post(path+"?estimate=true",json=adaptive).json()
        _,run=job(c,c.post(path,json=adaptive))
        assert run["search"]["evaluations"] <= forecast["total"]
        green_sizes, gray_sizes = [{(r["mw"],r["mwh"]) for r in run["search"]["cells"]
                         if r["mw"] and r["policy"]==permission and r["tested"]}
                       for permission in ("pv","pv_grid")]
        assert green_sizes == gray_sizes
        assert (.94,1.88) in gray_sizes
        assert any(c["policy"]=="pv_grid" and c["eligible"] for c in run["search"]["cells"])
    with TestClient(create_app(profile_path=tmp_path)) as c:
        snapshot=c.post(f"/api/library/{clone}/open").json()
        assert snapshot["view"]==view
        run=snapshot["run"]["runId"]
        _,detail=job(c,c.post(f"{path}/{run}/detail",json=dict(candidate=2,year=2025,date=date)))
        assert len(detail["rows"])==96
        assert sum(r["gridChargeMW"] for r in detail["rows"])/4==pytest.approx(gray["gridCharge"])


def test_pv_first_combined_and_no_investment(tmp_path,monkeypatch):
    monkeypatch.setenv("FLEX_LIBRARY",str(tmp_path/"library.sqlite"))
    start=datetime(2025,1,1,tzinfo=timezone.utc)
    with TestClient(create_app(profile_path=tmp_path)) as c:
        load=upload(c,"load",start,60,8760,lambda i:.1)
        pv=upload(c,"pv",start,60,8760,lambda i:.5 if i%24==12 else 0)
        settings=btm(loadProfileId=load["id"],pvProfileId=pv["id"],exportLimitMW=0,
                     search=dict(unit="MW",limit=.5,step=.5,durations=[1,4],budget=5500)).model_dump()
        values=[]
        for goal in ("solar","staged","joint"):
            body=dict(settings,pvPlan=dict(goal=goal,limit=.6,step=.2))
            estimate=c.post("/api/btm/runs?estimate=true",json=body).json()
            key,result=job(c,c.post("/api/btm/runs",json=body))
            data=result["search"]
            winner=data["cells"][data["winner"]]
            assert winner["projectCapex"]<=5500.00001
            assert data["evaluations"]<=estimate["total"]
            assert data["cells"][0]["net"]==0
            assert data["winner"] in data["verified"]
            values.append(winner["net"])
        assert 0<values[0]<=values[1]<=values[2]
        assert data["cells"][data["stagedBest"]]["net"]==pytest.approx(values[1])
        assert winner["mw"]>0
        for index in {0,data["winner"]}:
            _,detail=job(c,c.post(f"/api/btm/runs/{key}/detail",
                                  json=dict(candidate=index,year=2025,site="Uploaded load")))
            assert detail["metrics"]["netSavings"]==pytest.approx(data["cells"][index]["net"])
            assert detail["metrics"]["batteryBenefit"]==pytest.approx(data["cells"][index]["batteryNet"])
            for r in detail["rows"]:
                assert r["loadMW"]==pytest.approx(r["importMW"]+r["batteryToLoadMW"]+r["pvToLoadMW"])
                assert r["pvMW"]==pytest.approx(r["pvChargeMW"]+r["pvToLoadMW"]+r["exportMW"]+r["curtailMW"])
        price=c.post(f"/api/solar/{key}/price",json=dict(costs=COSTS,budget=0)).json()
        assert price["winner"]==0 and price["repriced"]
        _,none=job(c,c.post("/api/btm/runs",json=dict(body,search=dict(settings["search"],budget=0))))
        assert none["search"]["winner"]==0
        assert c.post("/api/btm/runs",json=dict(body,costs=dict(COSTS,existingPV=True))).status_code==422


def test_joint_catalogue_pairs_each_site_before_aggregation():
    class Profiles:
        def loads(self):
            return {"day":np.tile([1.,2.,3.,4.],2190),"night":np.tile([4.,1.,1.,1.],2190)}
        def pv(self,tech,year):
            return np.tile([0.,.6,0.,0.],2190)

    profiles=Profiles()
    req=btm(pvPlan=dict(goal="joint",limit=.08,step=.04),
            search=dict(unit="MW",limit=.02,step=.01,durations=[1,2]))
    total,run=prepare_search((req,[2025],list(profiles.loads()),profiles),None,DispatchCache(),Event())
    data=run(lambda p:None)["search"]
    assert data["evaluations"]<=total
    for pv in (.04,.08):
        for power in (.01,.02):
            for duration in (1,2):
                size=Size(pvMWp=pv,batteryMW=power,batteryMWh=power*duration)
                rows=[evaluate(req,size,2025,replay_load(load,2025,100),profiles.pv(None,2025))
                      for load in profiles.loads().values()]
                cell=next(r for r in data["cells"] if r["pv"]==pv and r["mw"]==power and r["hours"]==duration)
                assert cell["net"]==pytest.approx(median(r["netSavings"] for r in rows))
                assert cell["batteryNet"]==pytest.approx(median(r["batteryBenefit"] for r in rows))
                assert data["cells"][data["winner"]]["net"]>=cell["net"]


def test_joint_refinements_cannot_change_the_original_staged_choice():
    # A late PV-only discovery can win overall without rewriting the staged experiment.
    data=dict(terms="",solarCandidates=[0,1],cells=[
        dict(id=i,pv=pv,mw=p,mwh=p,operating=income,increment=0.)
        for i,(pv,p,income) in enumerate([(0,0,0),(1,0,1000),(1,1,1600),(.9,0,1700)])
    ])
    priced=price_projects(data,btm().costs,None)
    assert priced["winner"]==priced["solarBest"]==3
    assert priced["stagedBest"]==2


def test_limit_and_incompatible_profiles():
    with pytest.raises(ValueError):
        BtmRequest.model_validate({**btm().model_dump(),"pvPlan":dict(goal="joint",step=.1,limit=1)})
    req=btm(pvPlan=dict(goal="joint",step=.1,limit=1),search=dict(limit=100,step=25,durations=[1,2,4]))
    with pytest.raises(ValueError,match="6,000"):
        prepare_search((req,[2024,2025],list(range(30)),None),None,DispatchCache(),Event())


@pytest.mark.parametrize("cancel", [True,False])
def test_pause_between_evaluations(monkeypatch,tmp_path,cancel):
    ready,release,continued=Event(),Event(),Event()

    def prepare(*args):
        def work(progress):
            ready.set()
            assert release.wait(5)
            progress({"completed":1})
            continued.set()
            return {"test":"finished"}
        return 2,work

    monkeypatch.setattr("backend.solar_api.prepare_search",prepare)
    monkeypatch.setenv("FLEX_LIBRARY",str(tmp_path/"library.sqlite"))
    with TestClient(create_app(profile_path=tmp_path)) as c:
        start=datetime(2025,1,1,tzinfo=timezone.utc)
        load=upload(c,"load",start,60,8760,lambda i:.1)
        pv=upload(c,"pv",start,60,8760,lambda i:.1)
        body=btm(loadProfileId=load["id"],pvProfileId=pv["id"],
                 search=dict(unit="MW",limit=.5,step=.5,durations=[1])).model_dump()
        response=c.post("/api/btm/runs",json=body)
        key=response.json()["runId"]
        assert ready.wait(5)
        path=f"/api/solar/{key}"
        assert c.post(path+"/pause?paused=true").json()["paused"]
        release.set()
        assert not continued.wait(.25)
        state=c.get("/api/runs/"+key).json()
        assert state["paused"] and state["completed"]==1
        if cancel:
            assert c.post(path+"/cancel").json()["cancelled"]
        else:
            assert not c.post(path+"/pause?paused=false").json()["paused"]
            assert job(c,response)[1]=={"test":"finished"}
    assert continued.is_set() != cancel
