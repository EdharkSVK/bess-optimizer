"""Calendar, scenario, snapshot and recommendation regression tests."""
import hashlib

import numpy as np
import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.economics import recommendation
from backend.presets import PRESETS, VERSION, local_grid, measured_indices, published_indices
from backend.profiles import ProfileCatalog, replay_load, year_hours
from backend.solar_inputs import StudyProfiles
from test_release16 import job

# Exact blobs from codex/pv-btm-sizing-and-charts at 56491aa.
PACKS = {
    "manufacturing-1": "7a94dba3e2fb93c61509584c38751b17db3d2696",
    "manufacturing-2": "b72fdaabdae0e067e6669c334f6cb46299b3869d",
    "manufacturing-3": "6b0984c2566e46ac4a5bb3f2b0895fa3bef32334",
    "office": "a3169a3a2b194fa0b3dc953882b48cd44aa1e321",
    "retail": "1bafb23da3871bd02a9ea26b310e77522083cbea",
    "residential": "4fc47338bc35eda9ad091f7da7671b8632ea0544",
}


@pytest.mark.parametrize("key", PACKS)
def test_presets(key):
    catalog = ProfileCatalog()
    raw = (catalog.path / f"preset-{key}.json").read_bytes()
    assert hashlib.sha1(f"blob {len(raw)}\0".encode()+raw).hexdigest() == PACKS[key]
    values, meta = catalog.load_input(key)
    assert meta["version"] == VERSION and meta["source"]["sourceSha256"]
    for year in range(2016,2026):
        result = catalog.load_for(key,year,1000)
        assert len(result) == year_hours(year)
        assert result.sum() == pytest.approx(1000, abs=1e-8)
        assert np.isfinite(result).all() and min(result)>=0
        if key.startswith("manufacturing") and year==2016:
            np.testing.assert_allclose(result, np.roll(values,-1)*1000/values.sum())


def test_calendars_preserve_weekdays_and_both_clock_transitions():
    for year in (2016,2020,2024,2025):
        dest = local_grid(year)
        ix = measured_indices(year,"2015-12-31T23:00:00+00:00")
        src = local_grid(2016)
        pub = published_indices(year,2018,8736)
        for t,i,j in zip(dest,ix,pub,strict=True):
            if t.year == year or year != 2016:
                original = src[(i-1)%len(src)]
                if i:
                    assert (t.weekday(),t.hour)==(original.weekday(),original.hour)
            assert t.weekday()==j//24%7 and t.hour==j%24
        fold = next(i for i,t in enumerate(dest) if t.fold)
        assert pub[fold]==pub[fold-1]
        if year==2016:
            assert ix[fold]==ix[fold-1]+1
        assert sum(t.hour==2 and t.month==3 for t in dest)==30


def test_wrapped_2017_catalog_restores_local_new_year_weekday():
    catalog = ProfileCatalog()
    raw, source = catalog.load_input("LG 01")
    template = np.arange(1, len(raw)+1, dtype=float)
    np.testing.assert_array_equal(replay_load(template, 2017, template.sum(), source), template)
    # Jan 1, 2023 and Jan 1, 2017 were Sundays. Their midnight labels must
    # refer to the first local hour, not to the start of the next Monday.
    from backend.presets import map_hours
    assert map_hours(template, source, 2022)[-1] == template[-1]


def test_uploaded_year_and_old_snapshot():
    raw = np.arange(8760,dtype=float)+1
    source = {"version":VERSION,"method":"nearest-weekday","source":{"sourceYear":2025}}
    frozen = StudyProfiles({},{"site":raw},{},{"site":source})
    doc = frozen.pack()
    again = StudyProfiles.unpack(doc)
    np.testing.assert_array_equal(again.load_for("site",2025,raw.sum()),raw)
    assert len(again.load_for("site",2024,1000))==8784
    del doc["sources"]
    old = StudyProfiles.unpack(doc)
    np.testing.assert_array_equal(old.load_for("site",2024,1000), replay_load(raw,2024,1000))
    assert not np.array_equal(old.load_for("site",2024,1000),again.load_for("site",2024,1000))


def test_preview_matches_dispatch_and_reopened_snapshot(tmp_path,monkeypatch):
    monkeypatch.setenv("FLEX_LIBRARY",str(tmp_path/"library.sqlite"))
    with TestClient(create_app()) as c:
        presets = c.get("/api/profiles").json()["presets"]
        assert {p["id"] for p in presets if p["available"]}==set(PRESETS)
        preview = c.get("/api/profiles/load/office?year=2024&annual=731").json()
        body = dict(technology="industrial",annualLoadMWh=731,importTariff=175,exportTariff=45,
                    sites=["office"],years=[2024],sizes=[dict(pvMWp=.5)])
        run,result=job(c,c.post("/api/btm/runs",json=body))
        assert result["loadSources"]["office"]==preview["source"]
        key=c.post(f"/api/solar/{run}/save",json={"name":"Test office"}).json()["id"]
    with TestClient(create_app()) as c:
        opened = c.post(f"/api/library/{key}/open").json()
        assert not opened["legacyReplay"]
        rid = opened["run"]["runId"]
        _,detail=job(c,c.post(f"/api/btm/runs/{rid}/detail",json=dict(year=2024,site="office",candidate=1)))
        np.testing.assert_array_equal([r["loadMW"] for r in detail["rows"]],preview["hourly"])


def test_decision_ties_and_no_build():
    rows=[dict(id=i,net=n,capex=c,eligible=i!=4,tested=True,mw=1,mwh=2,hours=2)
          for i,(n,c) in enumerate([(0,0),(95,20),(96,20),(100,40),(120,5)])]
    result=recommendation(rows,"Net","PV",maximum=1,repriced=True,proven=True)
    assert (result["peakId"],result["efficientId"])==(3,2)
    assert result["boundaries"]==["maximum power"] and result["peakMethod"]=="tested"
    assert recommendation(rows[:1],"Net","PV")["efficientId"] is None


def test_household_holidays_and_monthly_means():
    from backend.presets import calendar_replay, day_type
    source = local_grid(2026)
    template = np.array([t.month*1000 + day_type(t)*100 + t.hour for t in source])
    mapped = dict(zip((t.isoformat() for t in local_grid(2024)),
                      calendar_replay(template, 2026, 2024), strict=True))
    assert mapped["2024-03-29T10:00:00+01:00"] == 3210  # Good Friday
    assert mapped["2024-03-30T10:00:00+01:00"] == 3110
    assert mapped["2024-04-01T10:00:00+02:00"] == 4210  # Easter Monday
    assert mapped["2024-04-02T10:00:00+02:00"] == 4010


def test_manual_comparison_uses_project_capital_and_grid_baseline():
    from backend.btm import BtmRequest, run_btm
    study = BtmRequest(technology="industrial", annualLoadMWh=1000, importTariff=175, exportTariff=45,
                       mode="sizing", sizes=[{"pvMWp": .7}, {"pvMWp": .6}, {"pvMWp": 1.2}],
                       costs=dict(pvCapexPerMWp=650000, pvOpexPerMWpYear=12000, pvLifeYears=25,
                                  batteryCapexPerMW=120000, batteryCapexPerMWh=100000,
                                  batteryOpexPerMWhYear=2000, batteryLifeYears=15, discountRate=.08))
    def compare():
        result = run_btm(study, ProfileCatalog(), [2025], ["manufacturing-1"], lambda _: None)
        decision = result["recommendation"]
        assert result["ranking"][0] == (decision["peakId"] or 0)
        return decision["peakId"], decision["efficientId"]
    assert compare() == (1, 2)
    study.costs.pvCapexPerMWp = 10_000_000
    assert compare() == (None, None)
