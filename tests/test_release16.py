"""Solar datasets, optional intraday stages and portable library snapshots."""
from datetime import datetime, timedelta, timezone
from pathlib import Path
import time

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app

EXAMPLES = Path(__file__).parents[1] / "public/examples"
COSTS = dict(pvCapexPerMWp=10000, batteryCapexPerMW=500, batteryCapexPerMWh=1000,
             pvOpexPerMWpYear=50, batteryOpexPerMWhYear=10, pvLifeYears=20, batteryLifeYears=10,
             discountRate=0)


def job(client, response):
    assert response.status_code == 202, response.text
    key = response.json()["runId"]
    for _ in range(600):
        run = client.get("/api/runs/"+key).json()
        assert run["status"] != "failed", run["error"]
        if run["status"] == "completed":
            return key, run["result"]
        time.sleep(.025)
    pytest.fail("Job timed out")


def upload(c, kind, start, step, count, value):
    header = "datetime," + ("load_mw" if kind=="load" else "capacity_factor")
    rows = [f"{(start + timedelta(minutes=step*i)).isoformat()},{value(i)}" for i in range(count)]
    response = c.post("/api/profiles/upload/"+kind, files={"file": (kind+".csv","\n".join([header,*rows]))})
    assert response.status_code == 200, response.text
    return response.json()


def duplicate(c, key):
    saved = c.post(f"/api/solar/{key}/save", json={"name":"Original"}).json()["id"]
    clone = c.post(f"/api/library/{saved}/duplicate", json={"name":"Copy"}).json()["id"]
    assert c.delete("/api/library/"+saved).status_code == 200
    return clone


@pytest.mark.parametrize("extra", [[],["ida"],["idc"],["ida","idc"]])
def test_market_subsets_and_native_pv_after_restart(extra, tmp_path, monkeypatch):
    monkeypatch.setenv("FLEX_LIBRARY", str(tmp_path/"library.sqlite"))
    with TestClient(create_app(profile_path=tmp_path)) as c:
        prices = {k:(k+".csv",(EXAMPLES/(k+".csv")).read_bytes()) for k in ["daa",*extra]}
        study = c.post("/api/studies", files=prices).json()
        pv = upload(c, "pv", datetime(2024,12,31,23,tzinfo=timezone.utc),15,96,lambda i:(i%4)/4)
        body = dict(studyId=study["studyId"], technology="fixed", pvMWp=2, battery={},
                    importLimitMW=1, exportLimitMW=2, costs=COSTS, pvProfileId=pv["id"])
        key, result = job(c,c.post("/api/hybrid/runs",json=body))
        row = result["years"][0]
        assert list(row["marketRevenue"]) == ["daa",*extra]
        assert row["pvMWh"] == pytest.approx(18)
        assert row["margin"] == pytest.approx(sum(row["marketRevenue"].values())-row["wear"])
        assert row["net"] == pytest.approx(row["margin"]-row["capitalCharge"]-row["fixedOpex"])
        assert row["fixedOpex"] == pytest.approx(140/365)
        clone = duplicate(c,key)
    with TestClient(create_app(profile_path=tmp_path)) as c:
        snapshot=c.post(f"/api/library/{clone}/open").json()
        assert snapshot["kind"]=="hybrid" and snapshot["run"]["result"]==result
        run=snapshot["run"]["runId"]
        _,detail=job(c,c.post(f"/api/hybrid/runs/{run}/detail",json=dict(year=2025,date="2025-01-01")))
        assert [x["pvMW"] for x in detail["rows"][:4]] == [0,.5,1,1.5]
        assert detail["metrics"]["margin"] == pytest.approx(row["margin"])
        assert row["typical"][1]["pvMW"] == .5


def test_uploaded_site_profiles_billing_and_reopen(tmp_path, monkeypatch):
    monkeypatch.setenv("FLEX_LIBRARY", str(tmp_path/"library.sqlite"))
    start=datetime(2025,1,1,tzinfo=timezone.utc)
    with TestClient(create_app(profile_path=tmp_path)) as c:
        load=upload(c,"load",start,15,35040,lambda i:(i%4+1)*.04)
        pv=upload(c,"pv",start,60,8760,lambda i:.5 if i%24==12 else 0)
        assert load["total"] == pytest.approx(876)
        body=dict(loadProfileId=load["id"],pvProfileId=pv["id"],annualLoadMWh=100,
                  importTariff=150,exportTariff=20,technology="industrial",
                  sizes=[dict(pvMWp=1,batteryMW=1,batteryMWh=2)],costs=COSTS)
        key,result=job(c,c.post("/api/btm/runs",json=body))
        assert result["setup"]["annualLoadMWh"]==pytest.approx(876)
        assert result["candidates"][0]["summary"]["baselineBill"]["median"]==pytest.approx(876*150)
        grid,solar,battery=[item["scenarios"][0] for item in result["candidates"]]
        assert grid["batteryBenefit"]==solar["batteryBenefit"]==0
        assert battery["batteryBenefit"]==pytest.approx(battery["netSavings"]-solar["netSavings"])
        clone=duplicate(c,key)
        _,scaled=job(c,c.post("/api/btm/runs",json=dict(body,rescaleLoad=True)))
        assert scaled["setup"]["annualLoadMWh"]==100
    with TestClient(create_app(profile_path=tmp_path)) as c:
        snapshot=c.post(f"/api/library/{clone}/open").json()
        assert snapshot["kind"]=="btm" and snapshot["run"]["result"]==result
        run=snapshot["run"]["runId"]
        _,data=job(c,c.post(f"/api/btm/runs/{run}/detail",json=dict(year=2025,site="Uploaded load",candidate=2)))
        assert data["rows"][0]["loadMW"]==pytest.approx(.1)
        assert data["metrics"]["netSavings"]==pytest.approx(result["candidates"][2]["summary"]["netSavings"]["median"])


@pytest.mark.parametrize("kind,column,second", [
    ("pv","capacity_factor","00:00,1"), ("pv","capacity_factor","00:30,1"),
    ("pv","capacity_factor","01:00,-1"), ("pv","capacity_factor","01:00,nan"),
    ("load","load_mw","01:00,1"), ("load","capacity_factor","01:00,1")])
def test_bad_profiles(kind,column,second):
    with TestClient(create_app()) as c:
        text=f"datetime,{column}\n2025-01-01T00:00,1\n2025-01-01T{second}"
        assert c.post("/api/profiles/upload/"+kind,files={"file":("a.csv",text)}).status_code==422
