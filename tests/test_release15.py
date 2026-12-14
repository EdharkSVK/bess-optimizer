"""Regression tests for the unified price inputs and full sizing grid."""
from datetime import datetime, timedelta
from io import BytesIO
import json
from time import sleep
from zipfile import ZipFile
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient
import pytest

from backend.app import create_app
from backend.domain import Battery
from backend.economics import Costs, reprice_search
from backend.reserve_data import Grid


ZONE = ZoneInfo("Europe/Prague")
START = datetime(2025, 1, 1, tzinfo=ZONE)
COSTS = Costs(mode="parametric", energy=5, power=5, connection=0, fixed=0, life=10, discount=0)


def job(client, response):
    assert response.status_code == 202, response.text
    key = response.json()["runId"]
    for _ in range(500):
        row = client.get("/api/runs/"+key).json()
        assert row["status"] != "failed", row["error"]
        if row["status"] == "completed":
            return key, row["result"]
        sleep(.02)
    pytest.fail("Calculation timed out")


@pytest.mark.parametrize("minutes", [15, 30, 60, 120, 240])
def test_one_market_csv_matches_delivery_grid(minutes, csv_prices):
    grid = Grid(START, START + timedelta(days=1))
    grid.upload_prices(csv_prices(minutes=minutes, prices=[0, 7], aware=False), "up", ZONE)
    assert grid.quarter(grid.first, "up", False, False)[0] == 0
    assert grid.quarter(grid.first + minutes, "up", False, False)[0] == 7
    assert grid.quarter(grid.first, "fcr", False, False) is None
    assert grid.quarter(grid.first, "up", True, False) is None


def test_explicit_interval_does_not_fill_gaps_and_keeps_activation():
    grid = Grid(START, START + timedelta(days=1))
    raw = b"datetime,price,fraction,activation_price\n2024-12-31T23:00Z,2,.5,-10"
    grid.upload_prices(raw, "down", ZONE, 15)
    assert grid.quarter(grid.first, "down", True, False) == (2., .5, -10., None)
    assert grid.quarter(grid.first+15, "down", True, False) is None
    with pytest.raises(ValueError, match="Overlapping"):
        grid.upload_prices(raw, "down", ZONE, 15)
    with pytest.raises(ValueError, match="Missing price"):
        grid.upload_prices(b"datetime,price\n2025-01-01T04:00,", "fcr", ZONE, 15)


def test_preview_only_selected_markets_and_remove_saved_service(csv_prices):
    with TestClient(create_app()) as c:
        sid = c.post("/api/studies",files={"daa":("da.csv",csv_prices(prices=[0]))}).json()["studyId"]
        base = dict(studyId=sid, battery=Battery(capacityMWh=2).model_dump(), durations=[2], operation={})
        options = dict(source="csv", blockMinutes=240, services=["up","fcr"], calls=False)
        url = "/api/sizing/reserves"
        uploads = [("files", ("a.csv",csv_prices(minutes=60,prices=[7]))),
                   ("files", ("b.csv",csv_prices(minutes=240,prices=[5])))]
        payload = dict(base,options=options,priceFiles=[dict(service=k) for k in ("up","fcr")])
        assert c.post(url,data={"config":json.dumps(payload)},files=uploads[:1]).status_code == 422
        key, preview = job(c,c.post(url+"?preview=true",data={"config":json.dumps(payload)},files=uploads))
        assert preview["joint"]["coverage"] == {"up":6,"fcr":6}
        config = dict(base,options=dict(options,services=["fcr"]),reuseRun=key)
        _, result = job(c,c.post(url,data={"config":json.dumps(config)}))
        assert result["joint"]["coverage"] == {"fcr":6}
        assert set(result["joint"]["prices"][0]) == {"date","fcr"}
        day = result["scenarios"][0]["daily"][0]
        assert day["upFee"] == day["downFee"] == 0
        assert day["fcrFee"] == pytest.approx(120.)
        assert set(preview["joint"]["coverage"]) == {"up","fcr"}
        _, plain = job(c,c.post("/api/sizing",json=base))
        assert "joint" not in plain and plain["scenarios"][0]["totalRevenue"] == 0


def test_all_dispatch_round_trip_and_cost_sensitivity(tmp_path, monkeypatch, csv_prices):
    monkeypatch.setenv("FLEX_LIBRARY", str(tmp_path/"library.sqlite"))
    with TestClient(create_app()) as c:
        sid = c.post("/api/studies",files={"daa":("da.csv",csv_prices())}).json()["studyId"]
        body = dict(studyId=sid,battery=Battery(maxPowerMW=3).model_dump(),operation={},durations=[1,2,3],
                    search=dict(stepMW=1,budget=30000,costs=COSTS.model_dump()))
        key, result = job(c,c.post("/api/sizing",json=body))
        path = "/api/sizing/"+key
        grid = result["search"]["grid"]
        saved = c.post(path+"/save",json={"name":"Grid"}).json()["id"]
        clone = c.post("/api/library/"+saved+"/duplicate",json={"name":"Independent"}).json()["id"]
        assert clone != saved
        c.delete("/api/library/"+saved)
        item = c.post("/api/library/"+clone+"/open").json()
        assert item["name"] == "Independent"
        reopened = "/api/sizing/"+item["run"]["runId"]
        for i, cell in enumerate(grid):
            r = c.get(reopened+"/candidate/"+str(i))
            if not cell["eligible"]:
                assert r.status_code == 404
                continue
            assert r.json()["metadata"]["battery"]["maxPowerMW"] == cell["mw"]
            assert r.json()["metadata"]["battery"]["capacityMWh"] == cell["mwh"]
            assert r.json()["wearAdjustedMargin"] == pytest.approx(cell["margin"])
        assert c.get(reopened+"/candidate/-1").status_code == 404
        cheap = dict(COSTS.model_dump(),energy=1)
        ranking = c.post(reopened+"/economics",json=cheap).json()["ranking"]
        assert len(ranking["top"]) == 5
        assert ranking["untested"] == sum(not row["eligible"] for row in grid)
        assert all(grid[x]["eligible"] for x in ranking["top"])
        assert all(row["net"] is None for row in ranking["cells"] if not row["tested"])
        frontier = [ranking["cells"][i] for i in ranking["frontier"]]
        assert frontier and all(b["net"] > a["net"] and b["capex"] > a["capex"] for a,b in zip(frontier,frontier[1:]))
        high = dict(cheap,connection=30000)
        assert c.post(reopened+"/economics",json=high).json()["ranking"]["top"] == []
        assert c.get("/api/runs/"+key).json()["result"] == result
        with ZipFile(BytesIO(c.post(reopened+"/workbook",json=cheap).content)) as book:
            assert b"28_Current_sizing" in book.read("xl/workbook.xml")
            assert b"29_Budget_frontier" in book.read("xl/workbook.xml")


def test_rerank_changes_winner_and_keeps_no_build():
    search = dict(budget=1000000, costs=COSTS.model_dump(), grid=[
        dict(mw=1, mwh=mwh, revenue=v, margin=v-10) for mwh,v in [(1,100),(2,120)]])
    def rank(energy,fixed=0):
        costs = COSTS.model_copy(update={"energy":energy,"fixed":fixed})
        return reprice_search(search, costs, [dict(date="2025-01-01")], None)
    assert rank(5)["top"] == [1,0]
    assert rank(100)["top"] == [0,1]
    assert rank(100, 50000)["frontier"] == []


def test_named_file_ignores_excluded_services():
    grid = Grid(START, START + timedelta(days=1))
    raw = b"datetime,minutes,up_eur_mw_h,fcr_eur_mw_h\n2025-01-01T00:00+01:00,240,6,9"
    grid.upload_prices(raw, "up", ZONE)
    assert grid.quarter(grid.first, "up", False, False)[0] == 6
    assert grid.quarter(grid.first, "fcr", False, False) is None
    grid.upload(raw, ["fcr"])
    assert grid.quarter(grid.first, "fcr", False, False)[0] == 9


def test_intraday_preview_uses_included_native_grids(csv_prices):
    with TestClient(create_app()) as c:
        data = c.post("/api/studies",files={
            "daa":("da.csv",csv_prices(minutes=60)), "ida":("ida.csv",csv_prices(prices=[-5]))}).json()
        assert len(data["prices"]["2025-01-01"]) == 24
        assert data["intraday"] == {"ida":{"2025-01-01":[-5]*96}}
