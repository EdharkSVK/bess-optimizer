from datetime import datetime, timedelta
from io import BytesIO
from threading import Event
from time import sleep
from zipfile import ZipFile
from zoneinfo import ZoneInfo
import json
import pytest
from fastapi.testclient import TestClient
from backend.app import create_app
from backend.domain import Battery, MarketDay, Study
from backend.reserve import backtest_day, inputs
from backend.reserve_api import Request, calculate, validate
from backend.reserve_data import Grid, activation, procurement, SERVICES, fetch


START = datetime(2025,12,5,tzinfo=ZoneInfo("Europe/Prague"))
DAY = "2025-12-05"
CELL = (0.,0.,None,None)
B = Battery(roundtripEfficiency=1,wearCostPerMWh=0,capacityMWh=2)
FLAT = MarketDay((0.,)*96,15)


def signals(**kwargs):
    return {k:[kwargs.get(k)]*96 for k in SERVICES}


def test_fcr_once_and_displaces_both_directions():
    data = signals(fcr=(7,0,None,None),up=(3,0,None,None),down=(3,0,None,None))
    totals,rows = backtest_day(B,FLAT,data,240,START)
    assert totals["marginEUR"] == pytest.approx(7*24)
    assert all(r["fcrMW"]==1 and not r["upMW"] and not r["downMW"] for r in rows)
    assert totals["opportunityEUR"] == pytest.approx(0)


def test_gives_up_arbitrage_only_when_paid_enough():
    market = MarketDay(tuple([0.]*48+[100.]*48),60)
    # Half-full start, 1 MWh of headroom to buy cheap, then sell for 100.
    # FCR only in first half. Holding FCR in last cheap block also constrains
    # energy at its end. At a high enough price all cheap blocks are sold.
    data = signals()
    data["fcr"][:48] = [(200.,0,None,None)]*48
    totals,rows = backtest_day(B,market,data,240,START)
    assert totals["baseEUR"] == pytest.approx(100.)
    assert totals["capacityEUR"] == pytest.approx(2400.)
    assert totals["opportunityEUR"] == pytest.approx(100.)
    assert totals["upliftEUR"] == pytest.approx(2300.)
    assert all(r["scheduledMW"]==pytest.approx(0) for r in rows[:48])
    data["fcr"][:48] = [(.01,0,None,None)]*48
    totals,rows = backtest_day(B,market,data,240,START)
    assert totals["opportunityEUR"] == pytest.approx(0.)
    assert totals["capacityEUR"] == pytest.approx(.08)
    assert rows[47]["fcrMW"]==0


@pytest.mark.parametrize("kind,price,expected",[("up",40,40),("down",-40,40),("down",40,-40)])
def test_signed_calls_hourly_and_settlement(kind,price,expected):
    data = signals()
    data[kind][:16] = [(100,.25,price,None)]*16
    totals,rows = backtest_day(B,MarketDay((0.,)*96,60),data,240,START)
    assert totals["activationEUR"]==pytest.approx(expected)
    assert totals["callEffectEUR"]==pytest.approx(expected)
    assert totals["upliftEUR"]==pytest.approx(400+expected)
    for i,r in enumerate(rows):
        assert r["scheduledMW"]==pytest.approx(rows[i-i%4]["scheduledMW"])
        assert r["actualMW"]==pytest.approx(r["scheduledMW"]+(r["upMWh"]+r["downMWh"])*4)


def test_energy_wear_and_negative_price_exclusivity():
    b=Battery(roundtripEfficiency=.81,wearCostPerMWh=10,maxCyclesPerDay=.5,capacityMWh=2)
    totals,rows=backtest_day(b,MarketDay((-100.,)*96,15),signals(),240,START)
    assert totals["cycles"] <= .500001
    assert totals["marginEUR"]==pytest.approx(100*(1/.9-.9)-10)
    assert rows[-1]["socEnd"]==pytest.approx(1.)
    assert totals["wearEUR"]==pytest.approx(10.)


def test_joint_weighting_and_incomplete_block():
    grid=Grid(START,START+timedelta(days=1))
    grid.upload(b"datetime,minutes,up_eur_mw_h,down_eur_mw_h\n2025-12-04T23:00Z,240,2,4")
    grid.upload(b"datetime,minutes,up_fraction,up_eur_mwh,down_fraction\n2025-12-05T00:00+01:00,5,1,90,0\n2025-12-05T00:05+01:00,10,0,-300,0\n2025-12-05T00:15+01:00,225,0,,")
    cfg=Request(index=0,start=DAY,end=DAY,services=["up","down"],source="csv")
    data,counts=inputs(grid,START,cfg)
    assert counts=={"up":1,"down":0}
    assert data["up"][0][:3]==pytest.approx((2,1/3,90))
    assert data["down"][0] is None
    with pytest.raises(ValueError,match="Overlapping"):
        grid.put("down_fraction",grid.first,1,0)


@pytest.mark.parametrize("stamp,frac",[("2025-12-05T00:00","0"),("2025-12-05T00:00Z","nan"),("2025-12-05T00:00Z","-1")])
def test_bad_csv(stamp,frac):
    with pytest.raises(ValueError):
        Grid(START,START+timedelta(days=1)).upload(f"datetime,minutes,up_fraction\n{stamp},15,{frac}".encode())


def test_ceps_minutes_product_steps_and_inclusive_endpoint():
    grid=Grid(START,START+timedelta(hours=1))
    xml=b"""<doc><type>A81</type><process.processType>A51</process.processType><area_Domain.mRID>10YCZ-CEPS-----N</area_Domain.mRID>
    <TimeSeries><businessType>B95</businessType><type_MarketAgreement.type>A01</type_MarketAgreement.type>
    <standard_MarketProduct.marketProductType>A01</standard_MarketProduct.marketProductType>
    <flowDirection.direction>A02</flowDirection.direction><currency_Unit.name>EUR</currency_Unit.name>
    <quantity_Measure_Unit.name>MAW</quantity_Measure_Unit.name><curveType>A03</curveType>
    <Period><timeInterval><start>2025-12-04T23:00Z</start><end>2025-12-05T03:00Z</end></timeInterval><resolution>PT60M</resolution>
    <Point><position>1</position><quantity>20</quantity><procurement_Price.amount>10</procurement_Price.amount>
    <imbalance_Price.category>A06</imbalance_Price.category></Point></Period></TimeSeries></doc>"""
    procurement(grid,xml,"A51")
    with pytest.raises(ValueError):
        procurement(grid,xml.replace(b"EUR",b"CZK"),"A51")
    for price,names in [(True,'<serie id="x" name="aFRR [EUR/MWh]"/>'),
                        (False,'<serie id="y" name="aFRR+ [MW]"/><serie id="x" name="aFRR- [MW]"/>')]:
        items=''.join(f'<item date="{(START+timedelta(minutes=i)).isoformat()}" x="{-30 if i==0 else -10}" y="0"/>' for i in range(61))
        activation(grid,'<doc>'+names+items+'</doc>',price)
    assert grid.quarter(grid.first,'down',True,True)==pytest.approx((10,8/15,-100/8,20))
    assert grid.quarter(grid.first+45,'down',True,True)==pytest.approx((10,.5,-10,20))


def test_zone_and_calendar_and_cancel():
    cfg=Request(index=0,start=DAY,end=DAY,services=["up"],source="cz")
    study=Study("s","Europe/Prague",{DAY:{"daa":FLAT}},{"desk":{"zone":"PL"}})
    with pytest.raises(ValueError,match="CZ"):
        validate(study,cfg)
    cfg.source="csv"
    event=Event()
    event.set()
    assert calculate(study,B,cfg,[DAY],[],lambda _:None,event) is None


def test_error_sanitised(monkeypatch):
    import urllib.error
    class Fail:
        def open(self,req,timeout):
            raise urllib.error.HTTPError(req.full_url,403,"bad secret",None,None)
    monkeypatch.setattr("urllib.request.build_opener",lambda *a:Fail())
    with pytest.raises(ValueError) as err:
        fetch(None,"ENTSO-E","https://example.com/?token=secret")
    assert "secret" not in str(err.value)


def test_csv_api_preserves_study_and_workbook(tmp_path,monkeypatch,csv_prices):
    monkeypatch.setenv("FLEX_LIBRARY",str(tmp_path/"study.db"))
    def job(response):
        assert response.status_code==202,response.text
        key=response.json()["runId"]
        for _ in range(800):
            state=c.get("/api/runs/"+key).json()
            assert state["status"]!="failed",state["error"]
            if state["status"]=="completed":
                return key,state["result"]
            sleep(.05)
        pytest.fail("timeout")
    with TestClient(create_app()) as c:
        sid=c.post("/api/studies",files={"daa":("p.csv",csv_prices(day=DAY))}).json()["studyId"]
        uid,base=job(c.post("/api/sizing",json=dict(studyId=sid,battery={},durations=[2])))
        assert "reserve" not in base
        path="/api/sizing/"+uid
        cfg=dict(index=0,start=DAY,end=DAY,source="csv",services=["up"],blockMinutes=15)
        raw=b"datetime,minutes,up_eur_mw_h,up_fraction,up_eur_mwh\n2025-12-05T00:00+01:00,15,1000,0,"
        _,out=job(c.post(path+"/reserve",data={"config":json.dumps(cfg)},files={"files":("a.csv",raw)}))
        assert out["reserve"]["coverage"]=={"up":1}
        assert out["reserve"]["blocks"]==96
        assert out["reserve"]["totals"]["capacityEUR"]==pytest.approx(250)
        with ZipFile(BytesIO(c.get(path+"/workbook").content)) as book:
            assert b"26_Reserve_dispatch" in book.read("xl/workbook.xml")
            assert any(b"25_Reserve_days" in book.read(f) for f in book.namelist() if f.startswith("xl/charts/chart"))
        saved=c.post(path+"/save",json={"name":"reserve test"}).json()["id"]
        result=c.post("/api/library/"+saved+"/open").json()["run"]["result"]
        assert result["reserve"]==out["reserve"] and result["scenarios"]==base["scenarios"]


def test_mixed_mw_files_and_native_quarters():
    grid=Grid(START,START+timedelta(days=1))
    grid.upload(b"datetime,minutes,down_eur_mw_h,down_procured_mw\n2025-12-05T00:00+01:00,240,1,100")
    grid.upload(b"datetime,minutes,down_eur_mwh,down_activated_mw\n2025-12-04T23:00Z,15,-20,35\n2025-12-04T23:15Z,15,12,105")
    assert grid.quarter(grid.first,"down",True,False)==pytest.approx((1,.35,-20,100))
    assert grid.quarter(grid.first+15,"down",True,False)==pytest.approx((1,1,12,100))
    grid.put("down_fraction",grid.first,15,.8)
    with pytest.raises(ValueError,match="either"):
        grid.quarter(grid.first,"down",True,False)


def test_joint_sizing_frozen_inputs_and_economics(tmp_path, monkeypatch, csv_prices):
    monkeypatch.setenv("FLEX_LIBRARY", str(tmp_path/"joint.db"))

    def job(response):
        assert response.status_code == 202, response.text
        key = response.json()["runId"]
        for _ in range(400):
            state = c.get("/api/runs/"+key).json()
            assert state["status"] != "failed", state["error"]
            if state["status"] == "completed":
                return "/api/sizing/"+key, state["result"]
            sleep(.05)
        pytest.fail("timeout")

    with TestClient(create_app()) as c:
        sid = c.post("/api/studies", files={"daa": ("p.csv", csv_prices(day=DAY, prices=[0]))}).json()["studyId"]
        options = dict(source="csv", services=["up", "down", "fcr"], calls=True, blockMinutes=240)
        cfg = dict(studyId=sid, battery=B.model_dump(), durations=[.5, 2], options=options)
        raw = (b"datetime,minutes,up_eur_mw_h,down_eur_mw_h,fcr_eur_mw_h,up_fraction,up_eur_mwh,down_fraction\n"
               b"2025-12-05T00:00+01:00,240,100,100,1,0.1,50,0")
        def submit(body, upload=True):
            return c.post("/api/sizing/reserves", data={"config": json.dumps(body)},
                          files={"files": ("reserve.csv", raw)} if upload else None)

        assert submit(dict(cfg, battery={"maxPowerMW": .5})).status_code == 422
        path, result = job(submit(cfg))
        assert result["joint"]["coverage"] == {"up": 1, "down": 1, "fcr": 1}
        small, large = result["scenarios"]
        assert small["totalRevenue"] == pytest.approx(0)
        assert large["totalRevenue"] == pytest.approx(820)
        assert large["delta"] == pytest.approx(820)
        assert large["daily"][0]["activationEUR"] == pytest.approx(20)
        detail = c.get(path+"/detail/1").json()
        rows = detail["daily"][0]["schedule"]
        assert rows[0]["socStartMWh"] == rows[-1]["socEndMWh"] == 1
        assert sum(r["revenue"] for r in rows) == pytest.approx(820)
        assert rows[0]["reserve"]["upMW"] == 1
        costs = dict(energy=1, power=0, connection=0, life=10, discount=0, fixed=0, realisation=80)
        economics = c.post(path+"/economics", json=costs).json()["base"]["rows"]
        assert economics[1]["operating"] == pytest.approx(656)
        assert economics[1]["net"] == pytest.approx(656-200/365)
        saved = c.post(path+"/save", json={"name":"joint"}).json()["id"]
        reopened = c.post("/api/library/"+saved+"/open").json()["run"]
        assert reopened["result"] == result
        _, replay = job(submit(dict(cfg, reuseRun=reopened["runId"]), False))
        assert replay["scenarios"] == result["scenarios"]
        _, stress = job(c.post("/api/sizing/"+reopened["runId"]+"/stress",
                               json={"tests":[{"kind":"floor","value":0}]}))
        assert stress["tests"][0]["scenarios"][1]["wearAdjustedMargin"] == pytest.approx(820)
        with ZipFile(BytesIO(c.post(path+"/workbook", json=costs).content)) as book:
            assert b"upMW" in book.read("xl/worksheets/sheet8.xml")


def test_level_returns_only_for_annual_coverage():
    from backend.economics import Costs, screen
    costs = Costs(energy=0, power=0, connection=1000, fixed=10, life=2, discount=0)
    # 1000 today and two payments of 576.19 imply 10% IRR.
    scenario = dict(index=0, battery=B.model_dump(), totalRevenue=10+1000*1.21/2.1, wearCost=0,
                    daily=[dict(date=(START+timedelta(days=i)).date().isoformat()) for i in range(365)])
    row = screen([scenario], costs)["rows"][0]
    assert row["irrPercent"] == pytest.approx(10)
    assert row["paybackYears"] == pytest.approx(2.1/1.21)
    scenario["daily"] = scenario["daily"][:31]
    row = screen([scenario], costs)["rows"][0]
    assert row["irrPercent"] is row["paybackYears"] is None


def test_joint_public_inputs_shared_and_missing_services_rejected(monkeypatch):
    from backend.joint import prepare, settings
    from backend.reserve_api import ReserveOptions

    history = Study("s", "Europe/Prague", {DAY: {"daa": FLAT}}, {"markets": ["daa"], "desk": {"zone":"CZ"}})
    options = ReserveOptions(source="cz", services=["fcr"], calls=False)
    requests = []

    def public(grid, start, end, services, calls, progress, cancel):
        requests.append(list(services))
        grid.put("fcr_eur_mw_h", grid.first, 240, 15)
        grid.put("fcr_mw", grid.first, 240, 1)

    monkeypatch.setattr("backend.reserve_api.czech", public)
    cfg = settings(history, B, options)
    frozen = prepare(history, cfg, [], lambda _: None, Event())
    assert frozen["info"]["coverage"] == {"fcr": 1}
    assert frozen["info"]["blocks"] == 6
    assert requests == [["fcr"]]
    cfg.services.append("up")
    with pytest.raises(ValueError, match="aFRR"):
        prepare(history, cfg, [], lambda _: None, Event())
    history.preview["markets"].append("ida")
    with pytest.raises(ValueError, match="intraday"):
        settings(history, B, options)
