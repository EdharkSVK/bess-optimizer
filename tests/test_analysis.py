from io import BytesIO
from zipfile import ZipFile
from time import sleep
import pytest
from fastapi.testclient import TestClient
from backend.app import create_app
from backend.day_cache import DailyCache, key_for
from backend.domain import Battery, make_study, MarketDay
from backend.economics import Costs, screen
from backend.stress import Shock


def test_prorating_and_no_defaults():
    s = dict(index=0, totalRevenue=1200, wearCost=200, battery=Battery().model_dump(),
             daily=[{"date":"2024-01-01"},{"date":"2025-01-01"}])
    assert screen([s], Costs())['rows'][0]['net'] is None
    years = 1/366+1/365
    r = screen([s], Costs(energy=100, power=20, connection=1000, fixed=5000, discount=0, life=10,
                          availability=80, realisation=70))['rows'][0]
    assert r['capex']==421000
    assert r['operating']==pytest.approx(512)
    assert r['net']==pytest.approx(512-47100*years)
    assert r['required']==pytest.approx(100*(47100*years+160)/960)
    assert r['maxCapex']==pytest.approx((512/years-5000)*10)
    r = screen([s], Costs(energy=0,power=0,connection=0,fixed=0,life=10,discount=8,availability=0))['rows'][0]
    assert r['net']==0 and r['required'] is None


def test_keys_and_eviction(csv_prices):
    m = next(iter(make_study({'daa':('f',csv_prices())}).days.values()))
    k = key_for({}, Battery(), m)
    assert k!=key_for({'version':'other'}, Battery(),m)
    assert k!=key_for({}, Battery(maxCyclesPerDay=1),m)
    assert k!=key_for({}, Battery(),{'daa':MarketDay(m['daa'].prices,60)})
    assert k!=key_for({}, Battery(),{'daa':MarketDay((20.,)*96,15)})
    c=DailyCache(limit=1)
    c.remember(k,{'test':123})
    assert not c.data and c.used==0


def status(client, request):
    assert request.status_code==202, request.text
    key=request.json()['runId']
    for _ in range(600):
        r=client.get('/api/runs/'+key).json()
        assert r['status']!='failed', r
        if r['status']=='completed':
            return key,r['result']
        sleep(.05)
    pytest.fail('timeout')


def test_stress_and_storage(tmp_path,monkeypatch,csv_prices):
    monkeypatch.setenv('FLEX_LIBRARY', str(tmp_path/'lib.db'))
    costs=dict(life=10,discount=0,energy=100,power=0,connection=0,fixed=0)
    with TestClient(create_app()) as c:
        study=c.post('/api/studies',files={'daa':('base.csv',csv_prices(days=2,minutes=60,prices=[-40]*12+[100]*12))}).json()
        body=dict(studyId=study['studyId'],battery=dict(roundtripEfficiency=1),durations=[1,2])
        key,base=status(c,c.post('/api/sizing',json=body))
        assert base['cachedDays']==2  # identical price vectors, distinct delivery labels
        assert base['scenarios'][0]['daily'][1]['date']=='2025-01-02'
        _,repeat=status(c,c.post('/api/sizing',json=body))
        assert repeat['cachedDays']==4
        url='/api/sizing/'+key
        assert c.get(url+'/resume').json()['study']==study
        assert c.post(url+'/economics',json={'life':0}).status_code==422
        assert c.post(url+'/stress',json={'tests':[dict(kind='compress',value=110)]}).status_code==422
        tests=[dict(kind=k,value=v) for k,v in zip(['floor','cap','compress','efficiency','wear','cycles'],[0,60,50,80,40,0])]
        _,results=status(c,c.post(url+'/stress',json=dict(tests=tests)))
        t=results['tests']
        assert len(t)==6
        margins=[case['scenarios'][0]['wearAdjustedMargin'] for case in t]
        assert margins[:3]==pytest.approx([160,160,100])
        assert margins[3]<240 and margins[4:]==pytest.approx([200,0])
        assert c.get(url+'/detail/0').json()['daily'][0]['schedule'][0]['trades']['daa']['price']==-40
        assert c.get(url+'/stress/'+t[0]['id']+'/0').json()['daily'][0]['schedule'][0]['trades']['daa']['price']==0
        e=c.post(url+'/economics', json=costs).json()
        for scope in ('2025', '2025-01'):
            assert c.post(url+'/economics?month='+scope, json=costs).json() == e
        for scope in ('2025-00', '2025-01-01', '2025-02', 'bad'):
            assert c.post(url+'/economics?month='+scope, json=costs).status_code == 422
        assert e['base']['rows'][1]['change']==pytest.approx(240-10000*2/365)
        assert e['tests'][0]['rows'][0]['net']==pytest.approx(160-10000*2/365)
        sid=c.post(url+'/save',json=dict(name='Stress',costs=costs)).json()['id']
    with TestClient(create_app()) as c:
        copy=c.post('/api/library/'+sid+'/open').json()
        url='/api/sizing/'+copy['run']['runId']
        assert copy['costs']['energy']==100
        assert copy['run']['result']['tests']==t
        assert c.get(url+'/stress/'+t[2]['id']+'/0').json()['daily'][0]['schedule'][0]['trades']['daa']['price']==-5
        with ZipFile(BytesIO(c.post(url+'/workbook',json=costs).content)) as book:
            assert b'compress 50 %' in book.read('xl/worksheets/sheet17.xml')
            assert b'100000' in book.read('xl/worksheets/sheet16.xml')
        assert c.delete(url+'/stress/'+t[0]['id']).is_success
        assert c.get(url+'/stress/'+t[0]['id']+'/0').status_code==404


def test_sensitivity_cells_match_explicit_costs():
    from backend.economics import evaluate
    scenarios = [dict(index=i, totalRevenue=180000+i*27000, wearCost=3000,
                      battery=Battery(capacityMWh=i+1).model_dump(),
                      daily=[dict(date="2025-01-01")]*365) for i in range(2)]
    costs=Costs(power=115,energy=150,connection=15000,fixed=5000,discount=7.5,life=12,realisation=85,availability=95)
    result=evaluate(dict(scenarios=scenarios),costs)
    assert len(result["grid"])==5
    for row in result["grid"]:
        for cell in row["cells"]:
            override=costs.model_copy(update={"energy":row["price"],"realisation":cell["rate"]})
            expected=screen(scenarios,override)
            assert cell["net"]==pytest.approx([r["net"] for r in expected["rows"]])
            assert (cell["best"] is None)==(max(cell["net"])<=0)
    assert evaluate(dict(scenarios=scenarios),Costs())["grid"]==[]


def test_native_compression_and_partial_cache(csv_prices):
    from backend.engine import optimize
    study=make_study({'daa':('f',csv_prices(minutes=15,prices=[-30,10,20,80],days=2))})
    changed,batteries=Shock(kind='compress',value=50).inputs(study,[Battery()])
    product=next(iter(changed.days.values()))['daa']
    assert product.product_minutes==15
    assert product.prices[:4]==pytest.approx((-5,15,20,50))
    assert next(iter(study.days.values()))['daa'].prices[0]==-30
    cache=DailyCache(workers=1)
    first=cache.calculate(study,batteries[0],lambda u:None)
    assert first['daily'][1]['schedule'][0]['datetime'].startswith('2025-01-02')
    changed.days['2025-01-02']=study.days['2025-01-02']
    count=cache.hits
    second=cache.calculate(changed,batteries[0],lambda u:None)
    assert cache.hits-count==1
    assert second['wearAdjustedMargin']==pytest.approx(optimize(changed,batteries[0])['wearAdjustedMargin'])


def test_period_financials_reprice_stress_and_sensitivity_without_mutating_full_result():
    from backend.economics import evaluate
    def case(may):
        return dict(index=0, battery=Battery().model_dump(), totalRevenue=1000+may, wearCost=4,
                    daily=[dict(date="2025-04-30", totalRevenue=1000, wearCost=3),
                           dict(date="2025-05-01", totalRevenue=may, wearCost=1)])
    result = dict(scenarios=[case(45)], tests=[dict(scenarios=[case(30)])])
    costs = Costs(energy=0, power=0, connection=0, life=10, fixed=365, discount=0)
    may = evaluate(result, costs, "2025-05")
    assert may["base"]["years"] == pytest.approx(1/365)
    assert may["base"]["rows"][0]["net"] == pytest.approx(43)
    assert may["tests"][0]["rows"][0]["net"] == pytest.approx(28)
    assert may["grid"][0]["cells"][-1]["net"] == pytest.approx([43])
    assert evaluate(result, costs)["base"]["rows"][0]["net"] == pytest.approx(1039)
    with pytest.raises(ValueError):
        evaluate(result, costs, "2025-06")
