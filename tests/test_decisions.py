from datetime import date, timedelta
from io import BytesIO
from time import sleep
from zipfile import ZipFile
from xml.etree import ElementTree as ET

import pytest
import xlsxwriter
from fastapi.testclient import TestClient

from backend import desk
from backend.app import create_app
from backend.desk_feed import midnight
from backend.domain import Battery
from backend.economics import Costs, evaluate
from backend.quotes import COLUMNS, Offer, parse
from backend.history import rolling


def job(c, response):
    assert response.status_code == 202, response.text
    key=response.json()["runId"]
    for _ in range(1200):
        state=c.get("/api/runs/"+key).json()
        if state["status"]=="completed":
            return "/api/sizing/"+key,state["result"]
        assert state["status"]!="failed",state["error"]
        sleep(.05)
    pytest.fail("No result")


def example():
    return dict(scenarios=[dict(index=i,battery=Battery(capacityMWh=n).model_dump(),
        totalRevenue=100*n,wearCost=10*n,daily=[dict(date="2025-01-01",cycles=1,
        totalRevenue=100*n,wearCost=10*n,wearAdjustedMargin=90*n)]) for i,n in enumerate([2,4])])


def test_threshold_and_quotes():
    costs = Costs(mode="ceiling",life=15,discount=8,realisation=85,availability=98,fixed=5000)
    result=example()
    data=evaluate(result,costs)
    a,b=data["base"]["rows"]
    assert a["net"] is None
    assert b["maxAdded"]==pytest.approx(b["extra"]*2000)
    assert b["maxAdded"]==pytest.approx(b["maxCapex"]-a["maxCapex"])
    offers=[Offer(supplier="Test",mw=1,mwh=2,price=350000),
            Offer(supplier="Test",mw=1,mwh=4,price=350000+b["maxAdded"])]
    costs=costs.model_copy(update=dict(mode="quotes",offers=offers))
    bids=evaluate(result,costs)["offers"]
    assert bids[1]["change"]==pytest.approx(0,abs=.00001)
    assert bids[1]["headroom"]==pytest.approx(0,abs=.00001)
    offers[1].opex=7000
    assert evaluate(result,costs)["offers"][1]["change"]==pytest.approx(-2000/365)
    offers[1].life=10
    offers[1].availability=80
    revised=evaluate(result,costs)["offers"][1]
    offers[1].price=offers[0].price+revised["limit"]
    assert evaluate(result,costs)["offers"][1]["change"]==pytest.approx(0,abs=.00001)
    assert evaluate(result,Costs(mode="off",energy=100,life=12,discount=5))["base"]["recovery"] is None
    with pytest.raises(ValueError,match="Duplicate"):
        evaluate(result,costs.model_copy(update=dict(offers=[offers[0],offers[0]])))


def test_rolling_gap_and_leap():
    months=[dict(period=f"2024-{m:02}",days=((date(2024+(m==12),m%12+1,1)-date(2024,m,1)).days),margin=10) for m in range(1,13)]
    assert rolling(months)==[dict(period="2024-12",days=366,margin=120)]
    months[1]["days"]-=4
    assert not rolling(months)
    assert not rolling(months[1:])


def test_workbook_input():
    def upload(price):
        buf=BytesIO()
        with xlsxwriter.Workbook(buf) as book:
            sheet=book.add_worksheet()
            sheet.write_row(0,0,COLUMNS)
            sheet.write_row(1,0,["Test",1,2,price,0,95,12,None,"Scope"])
        return parse(buf.getvalue())
    assert upload(340000)[0].opex==0
    with pytest.raises(ValueError,match="formulas"):
        upload("=1+2")


def test_sweep_benchmark_storage_and_excel(tmp_path,monkeypatch,csv_prices):
    monkeypatch.setenv("FLEX_LIBRARY", str(tmp_path/"library.sqlite"))
    def window(zone,start,end):
        rows=[]
        for i in range(0 if zone=="AT" else 1+(zone=="CZ")):
            t=midnight(date(start.year,1,1)+timedelta(days=i))
            step=3600 if start.year==2024 else 900
            rows.extend((t+j,step,10 if j<43200 else 100) for j in range(0,86400,step))
        return dict(zone=zone,start=str(start),end=str(end),unit="EUR/MWh",rows=rows,dataset="test",revision=1,changed=None)
    monkeypatch.setattr(desk,"load_window",window)
    with TestClient(create_app()) as c:
        sid=c.post("/api/studies",files={"daa":("input.csv",csv_prices(minutes=60))}).json()["studyId"]
        body=dict(studyId=sid,battery={},durations=[.5*i for i in range(1,17)])
        url,result=job(c,c.post("/api/sizing",json=body))
        assert len(result["scenarios"])==16
        data=c.post(url+"/economics",json=dict(mode="off")).json()
        rows=data["value"]
        assert all(r["addedMargin"]>=-1e-5 for r in rows)
        assert sum(r["addedMargin"] for r in rows)==pytest.approx(rows[-1]["margin"])
        assert rows[7]["gridMWh"]==pytest.approx(4*.85**.5)
        assert rows[7]["soc100"]==1 and rows[7]["buy"]==pytest.approx(10)
        assert rows[7]["sell"]==pytest.approx(100)
        assert c.post("/api/sizing",json=dict(body,durations=list(range(1,26)))).status_code==422
        url,_=job(c,c.post("/api/sizing",json=dict(body,durations=[1,2])))
        assert c.get(url+"/offers").content.startswith(b"PK")
        data=(','.join(COLUMNS)+'\nA,1,1,250000,4000,98,15,9000,base\nA,1,2,350000,5000,98,15,,extra').encode()
        q=c.post(url+"/offers",files={"file":("a.csv",data)})
        assert len(q.json())==2
        assert c.post(url+"/offers",files={"file":("b.csv",data.replace(b"A,1,2",b"A,1,5"))}).status_code==422
        costs=dict(mode="quotes",discount=8,offers=q.json())
        config=dict(zones=["CZ","SK"],start=2024,end=2025,compression=20)
        assert c.post(url+"/benchmark",json=dict(config,zones=["FR"])).status_code==422
        _,missing=job(c,c.post(url+"/benchmark",json=dict(config,zones=["CZ","AT"],end=2024)))
        assert missing["benchmark"]["series"]==[]
        assert [x["available"] for x in missing["benchmark"]["coverage"]]==[2,0]
        _,independent=job(c,c.post(url+"/benchmark",json=dict(config,zones=["CZ","AT"],end=2024,matched=False)))
        assert [x["days"] for x in independent["benchmark"]["coverage"]]==[2,0]
        _,out=job(c,c.post(url+"/benchmark",json=config))
        assert len(out["benchmark"]["coverage"])==4
        assessment=c.post(url+"/economics",json=costs).json()
        for series in assessment["markets"]:
            assert len(series["years"])==2
            for y in series["years"]:
                assert y["days"]==1
                assert y["compressed"]<y["margin"]
                assert y["extra"] is None
        assert assessment["markets"][0]["years"][0]["margin"]==pytest.approx(assessment["value"][0]["margin"])
        saved=c.post(url+"/save",json=dict(name="Offers",costs=costs)).json()["id"]
        reopened=c.post("/api/library/"+saved+"/open").json()
        assert reopened["run"]["result"]["benchmark"]==out["benchmark"]
        assert reopened["costs"]["offers"]==q.json()
        with ZipFile(BytesIO(c.post(url+"/workbook",json=costs).content)) as book:
            assert book.testzip() is None
            xml=book.read("xl/workbook.xml")
            for title in [b"19_Utilisation",b"20_Supplier_offers",b"22_Market_years",b"23_Market_coverage"]:
                assert title in xml
            sheet=ET.fromstring(book.read("xl/worksheets/sheet21.xml"))
            assert len(sheet.findall(".//{*}row"))==3


def test_full_year_threshold_and_partial_annual_history():
    result=example()
    for s in result["scenarios"]:
        daily=s["daily"][0]
        s["daily"]=[dict(daily,date=str(date(year,1,1)+timedelta(days=n)))
                    for year,count in [(2024,362),(2025,362)] for n in range(count)]
    terms=Costs(mode="ceiling",life=10,discount=0,fixed=0)
    full=evaluate(result,terms,"2025")
    years=evaluate(result,terms)["history"][1]["years"]
    assert years[0]["extra"] is None
    assert years[1]["extra"]==pytest.approx(full["base"]["rows"][1]["extra"])
    assert years[1]["extra"]==pytest.approx((4-2)*90*365*10/2000)
    assert years[1]["noTopTen"]==pytest.approx(352*4*90)
    assert years[1]["negativeHours"] is None
