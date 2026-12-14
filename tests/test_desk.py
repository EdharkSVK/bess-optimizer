import io
import sqlite3
import time
from datetime import date, timedelta
from xml.etree import ElementTree
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient

from backend import desk, sizing
from backend.app import create_app
from backend.desk_feed import midnight, snapshot
from backend.domain import Battery, make_study
from backend.engine import optimize


def points(day, step=3600, low=-20, high=80):
    first = midnight(day)
    return [(t, step, low if t-first < 43200 else high)
            for t in range(first, midnight(day+timedelta(days=1)), step)]


def feed(monkeypatch, rows):
    def read(zone, start, end):
        return dict(zone=zone, start=start.isoformat(), end=end.isoformat(), rows=rows,
                    unit="EUR/MWh", dataset="test", revision=3, changed=None)
    monkeypatch.setattr(desk, "load_window", read)


def test_scoped_snapshot(tmp_path):
    path = tmp_path / "cache.sqlite"
    day = date(2025, 1, 1)
    with sqlite3.connect(path) as db:
        db.executescript("""CREATE TABLE observations(zone, kind, source, start_utc, duration_s, value);
                         CREATE TABLE cache_revision(id, dataset, revision, changed_at);
                         INSERT INTO cache_revision VALUES(1, 'frozen', 5, NULL);""")
        db.executemany("INSERT INTO observations VALUES(?,?,?,?,?,?)",
                       [(z, k, "", *r) for z, k in [("CZ","price"), ("SK","price"), ("CZ","generation")]
                        for r in points(day) + points(day + timedelta(days=1))])
    data = snapshot("CZ", day, day, path)
    assert data["rows"] == points(day)
    assert data["revision"] == 5
    with pytest.raises(ValueError):
        snapshot("XX", day, day, path)


@pytest.mark.parametrize("clock", [date(2025,3,30), date(2025,10,26)])
def test_requested_bounds_native_and_clock_change(monkeypatch, clock):
    delta = timedelta(days=1)
    feed(monkeypatch, points(clock-delta)+points(clock,900)+points(clock+delta,900)+points(clock+2*delta,900)[::4])
    study = desk.desk_study("CZ", clock-2*delta, clock+3*delta, {})
    assert study.preview["desk"]["completePriceDays"] == 3
    assert [day["daa"].product_minutes for day in study.days.values()] == [60,15]
    assert len(study.preview["excludedDates"]) == 4
    assert "Clock-change" in study.preview["excludedDates"][1]["reasons"][0]
    assert "native" in study.preview["excludedDates"][2]["reasons"][0]


def test_empty_and_split(monkeypatch):
    day = date(2018,9,30)
    feed(monkeypatch, [])
    assert not desk.desk_study("CZ", day, day, {}).preview["canRun"]
    feed(monkeypatch, points(day))
    for zone in ("DE-LU", "AT"):
        assert not desk.desk_study(zone, day, day, {}).days


def wait(client, key):
    for _ in range(600):
        state = client.get("/api/runs/"+key).json()
        if state["status"] == "completed":
            return state["result"]
        assert state["status"] != "failed", state
        time.sleep(.025)
    pytest.fail("timeout")


@pytest.mark.parametrize("low,high,gross,margin", [(50,50,0,0),(10,25,0,0),(20,100,160,120),
                                                    (-20,80,200,160),(-80,-20,120,80)])
def test_sweep_and_workbook(monkeypatch, csv_prices, low, high, gross, margin):
    day = date(2025,1,1)
    rows = points(day,3600,low,high)
    feed(monkeypatch, rows)
    b = Battery(maxCyclesPerDay=1, capacityMWh=2, roundtripEfficiency=1)
    standalone = optimize(make_study({"daa": ("direct.csv",csv_prices(minutes=60,prices=[low]*12+[high]*12))}),b)
    with TestClient(create_app()) as client:
        preview = client.post("/api/studies",data=dict(zone="CZ",start=str(day),end=str(day))).json()
        assert preview["prices"][str(day)] == [low]*12+[high]*12
        rows.clear()  # a refresh after preview cannot change either scenario
        body = dict(studyId=preview["studyId"],battery=b.model_dump(),durations=[2,1])
        key = client.post("/api/sizing", json=body).json()["runId"]
        a, c = wait(client,key)["scenarios"]
        assert c["wearAdjustedMargin"] == pytest.approx(margin)
        assert c["totalRevenue"] == pytest.approx(gross)
        assert c["incremental"] == pytest.approx(margin-a["wearAdjustedMargin"])
        detail = client.get("/api/sizing/"+key+"/detail/1").json()
        for field in ("cycles","wearCost","wearAdjustedMargin","totalRevenue"):
            assert detail[field] == pytest.approx(standalone[field])
        with ZipFile(io.BytesIO(client.get("/api/sizing/"+key+"/workbook").content)) as book:
            assert book.testzip() is None
            assert len([n for n in book.namelist() if n.startswith("xl/charts/chart")]) == 2
            assert b'ptCount val="0"' not in book.read("xl/charts/chart1.xml")
            def values(n):
                return ElementTree.fromstring(book.read(f"xl/worksheets/sheet{n}.xml")).findall(".//{*}row")
            assert len(values(8)) == 193
            assert len(values(9)) == 25
            assert float(values(2)[2].find("./{*}c[@r='D3']/{*}v").text) == pytest.approx(margin)
        assert client.post("/api/sizing",json={**body,"durations":[1,1]}).status_code == 422


def test_csv_fallback_partial_failure(monkeypatch,csv_prices):
    monkeypatch.delenv("DESK_PRICE_URL",raising=False)
    def flaky(study, battery, progress):
        if battery.capacityMWh == 2:
            raise RuntimeError("test failure")
        return optimize(study,battery,progress)
    from backend.day_cache import DailyCache
    monkeypatch.setattr(DailyCache,"calculate",staticmethod(flaky))
    with TestClient(create_app()) as client:
        data = dict(zone="CZ",start="2025-01-01",end="2025-01-02")
        assert client.post("/api/studies",data=data).status_code == 503
        csv = {"daa":("input.csv",csv_prices())}
        assert client.post("/api/studies",data=data,files=csv).status_code == 422
        preview = client.post("/api/studies",files=csv).json()
        key = client.post("/api/sizing",json=dict(studyId=preview["studyId"],battery={},durations=[1,2,4])).json()["runId"]
        first, failed, last = wait(client,key)["scenarios"]
        assert failed["error"] == "test failure"
        assert last["incremental"] == pytest.approx((last["wearAdjustedMargin"]-first["wearAdjustedMargin"])/3)


def test_mixed_desk_and_intraday(monkeypatch, csv_prices):
    start = date(2025,9,30)
    end = start + timedelta(days=1)
    feed(monkeypatch, points(start)+points(end,900))
    data = {"ida":("ida.csv",csv_prices(day=end.isoformat(),minutes=15))}
    s = desk.desk_study("PL",start,end,data)
    assert s.preview["desk"]["completePriceDays"] == 2
    assert s.preview["includedDates"] == [str(end)]
    assert s.days[str(end)]["daa"].product_minutes == 15
    assert "IDA" in s.preview["excludedDates"][0]["reasons"][0]


def test_cooperative_cancel_preserves_completed_scenarios(monkeypatch, csv_prices):
    from threading import Event
    study = make_study({"daa":("test.csv",csv_prices())})
    context = {"cancel":Event(), "details":{}}
    def progress(update):
        if update["scenario"] == 2:
            context["cancel"].set()
    result = sizing.compare(study,[Battery(capacityMWh=h) for h in (1,2,4)],context,progress)
    assert result["cancelled"]
    assert len(result["scenarios"]) == 1
    assert set(context["details"]) == {0}


def test_saved_snapshot_restart_rename_and_delete(tmp_path, monkeypatch, csv_prices):
    monkeypatch.setenv("FLEX_LIBRARY", str(tmp_path / "studies.sqlite"))
    with TestClient(create_app()) as client:
        preview = client.post("/api/studies",files={"daa":("input.csv",csv_prices(prices=[-20]*12+[80]*12))}).json()
        key = client.post("/api/sizing",json=dict(studyId=preview["studyId"],battery={},durations=[1,2])).json()["runId"]
        expected = wait(client, key)
        saved = client.post(f"/api/sizing/{key}/save", json={"name":"Test study"}).json()["id"]
    with TestClient(create_app()) as client:
        assert client.get("/api/library").json()[0]["id"] == saved
        path = "/api/library/" + saved
        assert client.patch(path, json={"name":"Updated"}).is_success
        loaded = client.post(path + "/open").json()
        assert loaded["name"] == "Updated"
        assert loaded["study"] == preview
        assert loaded["run"]["result"] == expected
        url = "/api/sizing/" + loaded["run"]["runId"]
        assert client.get(url+"/detail/1").json()["coverage"] == preview["preview"]
        assert client.get(url+"/workbook").is_success
        assert client.delete(path).is_success
        assert client.post(path + "/open").status_code == 404


def test_revenue_components_with_closures(csv_prices):
    from threading import Event
    study = make_study({"daa":("a",csv_prices(minutes=60,prices=[-40]*12+[80]*12)),
                        "ida":("b",csv_prices(prices=[100]*48+[-30]*48))})
    result = sizing.compare(study,[Battery()],{"cancel":Event(), "details":{}}, lambda _:None)
    d = result["scenarios"][0]["daily"][0]
    assert d["negativeBuys"] > 0 and d["sales"] > 0
    assert sum(d[k] for k in ("negativeBuys","sales","purchases","negativeSales")) - d["wearCost"] == pytest.approx(d["wearAdjustedMargin"])


def test_native_standalone_screen_agrees_with_sizing(csv_prices):
    from backend.screening import ScreenRequest, screen
    study = make_study({"daa":("q.csv",csv_prices(prices=[-30,10,20,80]))})
    result = screen(ScreenRequest(kind="Standalone BESS",power=1,duration=2,hurdle=0),None,study,lambda _:None)
    assert result["rows"][0]["value"] == pytest.approx(optimize(study,Battery(capacityMWh=2))["wearAdjustedMargin"])
