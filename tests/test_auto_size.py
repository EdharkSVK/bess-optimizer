"""Constrained search, detailed results and annual return eligibility."""
from datetime import date, timedelta
from io import BytesIO
from time import sleep
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.auto_size import Search, candidates
from backend.domain import Battery
from backend.economics import Costs, annual_periods, evaluate


COSTS = Costs(energy=100, power=50, connection=1000, fixed=5000, life=15, discount=8)


def test_power_steps_and_budget():
    search = Search(stepMW=1, budget=376000, costs=COSTS)
    grid, groups = candidates(Battery(maxPowerMW=2.5), [1, 2], search, True)
    assert [c["mw"] for c in grid] == [1, 1, 2, 2, 2.5, 2.5]
    assert [len(g) for g in groups] == [2, 1, 1]
    assert grid[-2]["capex"] == search.budget
    for step, budget in [(.5, 376000), (1, 150999), (3, 376000)]:
        with pytest.raises(ValueError):
            candidates(Battery(maxPowerMW=2.5), [1, 2], Search(stepMW=step,budget=budget,costs=COSTS), True)
    with pytest.raises(ValueError):
        Search(stepMW=1, budget=50000, costs=Costs())


def test_auto_search_round_trip(csv_prices, tmp_path, monkeypatch):
    monkeypatch.setenv("FLEX_LIBRARY", str(tmp_path/"study.db"))
    with TestClient(create_app()) as client:
        sid = client.post("/api/studies", files={"daa":("da.csv",csv_prices(prices=[0]))}).json()["studyId"]
        body = dict(studyId=sid, battery=Battery(maxPowerMW=2).model_dump(), durations=[2,1], operation={},
                    search=dict(stepMW=1,budget=301000,costs=COSTS.model_dump()))
        run = client.post("/api/sizing", json=body).json()["runId"]
        for _ in range(300):
            row = client.get("/api/runs/"+run).json()
            if row["status"] in ("failed", "completed"):
                break
            sleep(.03)
        assert row["status"] == "completed", row.get("error")
        result = row["result"]
        search = result["search"]
        assert search["tested"] == row["total"] == 3
        assert search["index"] == 0 and not search["positive"]
        assert search["grid"][-1]["net"] is None
        assert all(c["irrPercent"] is None for c in search["grid"])
        assert [s["battery"]["capacityMWh"] for s in result["scenarios"]] == [1,2]
        path = "/api/sizing/"+run
        assert client.get(path+"/detail/1").json()["metadata"]["battery"]["maxPowerMW"] == 1
        with ZipFile(BytesIO(client.get(path+"/workbook").content)) as book:
            assert b"27_Auto_sizing" in book.read("xl/workbook.xml")
        key = client.post(path+"/save",json={"name":"auto"}).json()["id"]
        reopened = client.post("/api/library/"+key+"/open").json()
        assert reopened["run"]["result"]["search"] == search
        assert reopened["costs"] == COSTS.model_dump()


def test_annual_window_and_missing_reserve_blocks():
    days = [dict(date=str(date(2025,10,1)+timedelta(days=i)),cycles=1,wearAdjustedMargin=200,
                 totalRevenue=200,wearCost=0) for i in range(365) if i not in (25,179)]
    assert annual_periods(days) == 1
    assert annual_periods(days[1:]) == 0
    s = dict(index=0, battery=Battery().model_dump(), daily=days,totalRevenue=72600,wearCost=0)
    joint = dict(config=dict(blockMinutes=240, services=["up","down","fcr"]),
                 blocks=2178, coverage=dict(up=2155,down=2155,fcr=2178))
    assert evaluate(dict(scenarios=[s]), COSTS)["base"]["annualYears"] == 1
    result = evaluate(dict(joint=joint,scenarios=[s]), COSTS)
    assert result["base"]["annualYears"] == 0
    assert result["base"]["rows"][0]["irrPercent"] is None
    assert result["base"]["rows"][0]["net"] is not None
