"""Regression cases for matched strategy comparisons, coverage and overnight dispatch."""
from datetime import date, timedelta
from io import BytesIO
import json
from time import sleep
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.domain import Battery, MarketDay, Study
from backend.economics import Costs, evaluate
from backend.joint import optimize_joint
from backend.reserve import Operation
from backend.reserve_data import SERVICES

DAY = "2025-12-05"
BATTERY = Battery(capacityMWh=2, roundtripEfficiency=1, wearCostPerMWh=0)
FLAT = MarketDay((0.,)*96, 60)


def run(days, operation, *, fee=None, battery=BATTERY):
    study = Study("s", "Europe/Prague", days, {"markets": ["daa"]})
    signals = {k: ([(fee, 0., None, None)] if k=="fcr" else [None])*96 for k in SERVICES}
    frozen = dict(info=dict(config=dict(services=["fcr"], blockMinutes=240)),
                  days={d: signals for d in days}) if fee is not None else None
    return optimize_joint(study, battery, frozen, lambda _: None, operation)


@pytest.mark.parametrize("target", [0, 20, 50, 90])
def test_matched_even_if_changing_boundary_changes_arbitrage(target):
    market = MarketDay((0.,)*48+(100.,)*48, 60)
    operation = Operation(target=target)
    plain = run({DAY: {"daa":market}}, operation)
    joint = run({DAY: {"daa":market}}, operation, fee=1.)
    comparison = joint["daily"][0]["comparison"]
    assert plain["wearAdjustedMargin"] == pytest.approx((100-target)*2)
    assert comparison["baseEUR"] == pytest.approx(plain["wearAdjustedMargin"])
    assert comparison["upliftEUR"] == pytest.approx(joint["wearAdjustedMargin"]-comparison["baseEUR"])
    assert comparison["upliftEUR"] >= -1e-5


def test_carry_contiguous_only_and_per_day_cycle_limits():
    days = {DAY: {"daa":FLAT}, "2025-12-06":{"daa":MarketDay((100.,)*96,15)},
            "2025-12-08":{"daa":FLAT}}
    op = Operation(minimum=20, target=50, maximum=80, carry=True)
    b = BATTERY.model_copy(update={"maxCyclesPerDay":.2})
    plain = run(days, op, battery=b)
    joint = run(days, op, fee=1., battery=b)
    assert plain["wearAdjustedMargin"] == pytest.approx(40)
    assert sum(d["comparison"]["baseEUR"] for d in joint["daily"]) == pytest.approx(40)
    for result in (plain, joint):
        first, second, third = [d["schedule"] for d in result["daily"]]
        assert first[-1]["socEndMWh"] == pytest.approx(second[0]["socStartMWh"])
        assert second[-1]["socEndMWh"] == pytest.approx(1)
        assert third[0]["socStartMWh"] == pytest.approx(1)
        assert third[-1]["socEndMWh"] == pytest.approx(1)
        for day in result["daily"]:
            assert day["cycles"] <= .200001
            for point in day["schedule"]:
                assert .4-1e-6 <= point["socEndMWh"] <= 1.6+1e-6
    assert plain["daily"][0]["schedule"][-1]["socEndMWh"] == pytest.approx(1.4)


def test_reserve_headroom_counts_against_usable_range():
    summary = run({DAY:{"daa":FLAT}},Operation(minimum=40,maximum=60),fee=100.)
    assert summary["daily"][0]["fcrFee"] == 0
    with pytest.raises(ValueError):
        Operation(minimum=50,maximum=50)
    with pytest.raises(ValueError):
        Operation(minimum=30,target=10)


def test_annual_metrics_check_every_service_and_stress_cases():
    costs = Costs(energy=0, power=0, connection=1000, fixed=10, life=2, discount=0)
    dates = [(date(2025,1,1)+timedelta(days=i)).isoformat() for i in range(365) if i not in (88,297)]
    s = dict(index=0, battery=BATTERY.model_dump(), totalRevenue=610, wearCost=0,
             daily=[dict(date=d) for d in dates])
    cfg = dict(blockMinutes=240, services=["up","down"])
    joint = dict(config=cfg, coverage={"up":2178,"down":1}, blocks=2178)
    result = dict(joint=joint, scenarios=[s], tests=[dict(scenarios=[s])])
    for count, valid in ((1,False),(2156,False),(2157,True),(2178,True)):
        joint["coverage"]["down"] = count
        assessment = evaluate(result, costs)
        assert assessment["reserveCoverage"]["adequate"] == valid
        for case in [assessment["base"],*assessment["tests"]]:
            row = case["rows"][0]
            assert (row["irrPercent"] is not None) == valid
            assert (row["paybackYears"] is not None) == valid
            assert row["operating"] == 610


def test_preview_to_sizing_replay_and_fee_stress(csv_prices, tmp_path, monkeypatch):
    monkeypatch.setenv("FLEX_LIBRARY", str(tmp_path/"study.db"))
    def job(response):
        assert response.status_code == 202, response.text
        key = response.json()["runId"]
        for _ in range(300):
            row = c.get("/api/runs/"+key).json()
            assert row["status"] != "failed", row["error"]
            if row["status"] == "completed":
                return key, row["result"]
            sleep(.03)
        pytest.fail("timeout")

    with TestClient(create_app()) as c:
        sid = c.post("/api/studies", files={"daa":("da.csv",csv_prices(day=DAY,prices=[0]))}).json()["studyId"]
        operation = dict(minimum=10, maximum=90, target=50, carry=False)
        cfg = dict(studyId=sid, durations=[2], battery=BATTERY.model_dump(), operation=operation)
        options = dict(source="csv", calls=False, services=["up","down","fcr"], blockMinutes=240)
        raw = b"datetime,minutes,up_eur_mw_h,down_eur_mw_h,fcr_eur_mw_h\n2025-12-05T00:00+01:00,240,2,3,7"
        url = "/api/sizing/reserves"
        def submit(preview_id, opts=options):
            return c.post(url,data={"config":json.dumps(dict(cfg, options=opts, reuseRun=preview_id))})
        key, preview = job(c.post(url+"?preview=true",data={"config":json.dumps(dict(cfg,options=options))},
                                  files={"files":("r.csv",raw)}))
        assert preview["joint"]["prices"][0]["fcr"] == [7,None,None,None,None,None]
        assert submit(key,dict(options,blockMinutes=15)).status_code == 422
        uid, result = job(submit(key))
        assert result["operation"] == operation
        assert result["joint"] == preview["joint"]
        day = result["scenarios"][0]["daily"][0]
        assert day["wearAdjustedMargin"] == pytest.approx(28.)
        metrics = day["comparison"]
        assert metrics["afrrEUR"] == pytest.approx(20.)
        assert metrics["fcrEUR"] == metrics["upliftEUR"] == pytest.approx(28.)
        assert metrics["fcrMWhReserved"] == metrics["fcrHours"] == 4
        path = "/api/sizing/"+uid
        _, stress = job(c.post(path+"/stress",json={"tests":[dict(kind="fcrFee",value=100)]}))
        assert stress["tests"][0]["scenarios"][0]["wearAdjustedMargin"] == pytest.approx(20.)
        assert c.get("/api/runs/"+uid).json()["result"]["joint"] == preview["joint"]
        with ZipFile(BytesIO(c.get(path+"/workbook").content)) as book:
            assert b"upliftEUR" in book.read("xl/worksheets/sheet13.xml")
        saved = c.post(path+"/save",json={"name":"round trip"}).json()["id"]
        reopened = c.post("/api/library/"+saved+"/open").json()["run"]
        assert reopened["result"]["operation"] == operation
        _, again = job(submit(reopened["runId"]))
        assert again["scenarios"] == result["scenarios"]
        assert again["cachedDays"] == 1
        cfg["operation"] = {**operation, "minimum":40, "maximum":60}
        _, narrow = job(submit(reopened["runId"]))
        assert narrow["cachedDays"] == 0
        assert narrow["scenarios"][0]["wearAdjustedMargin"] == pytest.approx(0.)
        assert evaluate(narrow, Costs())["value"][0]["gridMWh"] == pytest.approx(.4)


def test_rolling_calls_reconcile_with_held_awards():
    dates = [DAY,"2025-12-06","2025-12-07"]
    history = Study("s", "Europe/Prague", {d:{"daa":FLAT} for d in dates}, {"markets":["daa"]})
    signals = {k: [(100.,.1,50.,None) if k=="up" and i<16 else None for i in range(96)] for k in SERVICES}
    frozen = dict(info=dict(config=dict(services=["up"],blockMinutes=240,calls=True)),
                  days={d:signals for d in dates})
    out = optimize_joint(history, BATTERY, frozen, lambda _:None, Operation(carry=True))
    for day in out["daily"]:
        metrics = day["comparison"]
        assert metrics["callEffectEUR"] == pytest.approx(20)
        assert metrics["upliftEUR"] == pytest.approx(day["upFee"]-metrics["opportunityEUR"]+metrics["callEffectEUR"])
        assert all(point["reserve"]["noCallMW"] is not None for point in day["schedule"])


def test_filtered_coverage_distinguishes_missing_from_zero():
    from backend.economics import coverage_check
    joint = dict(config=dict(services=["fcr"], blockMinutes=240),
                 prices=[dict(date=DAY, fcr=[0.]*6), dict(date="2026-01-02", fcr=[None]*6)])
    assert coverage_check(joint, [dict(date=DAY)])["adequate"]
    assert not coverage_check(joint, [dict(date="2026-01-02")])["adequate"]
