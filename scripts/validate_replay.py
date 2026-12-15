"""Reproduce the calendar comparison and full-year BtM balance checks.

Run from the repository root with python -m scripts.validate_replay.
"""
import numpy as np

from backend.btm import BtmRequest, Costs, Size, evaluate
from backend.continuous_project import solar_sizes
from backend.presets import PRESETS, local_grid
from backend.profiles import ProfileCatalog, replay_load, year_hours


def main():
    catalog = ProfileCatalog()
    costs = Costs(pvCapexPerMWp=650000, pvOpexPerMWpYear=12000, pvLifeYears=25,
                  batteryCapexPerMW=120000, batteryCapexPerMWh=100000,
                  batteryOpexPerMWhYear=2000, batteryLifeYears=15, discountRate=.08)
    size = Size(pvMWp=.7, batteryMW=.2, batteryMWh=.4)
    req = BtmRequest(technology="industrial", annualLoadMWh=1000, importTariff=175,
                     exportTariff=45, costs=costs, sizes=[size])
    year = 2025
    sun = catalog.pv(req.technology, year)
    off = np.array([t.weekday() >= 5 for t in local_grid(year)])

    def describe(label, load):
        peak = solar_sizes(load, sun, req, 1.2)
        r = evaluate(req, Size(pvMWp=peak), year, load, sun)
        print(f"{label:29s} {load[off].sum():8.2f} {1000*peak:8.2f} {r['netSavings']:10.2f}")

    print("Source                         Weekend     kWp      EUR/y")
    describe("LG 01 2017 positional", replay_load(catalog.loads()["LG 01"], year, 1000))
    for key in PRESETS:
        if key.startswith("manufacturing"):
            raw, _ = catalog.load_input(key)
            # Convert the local-year pack to UTC before applying the old positional method.
            describe(key+" positional", replay_load(np.roll(raw, -1), year, 1000))
        describe(key+" mapped", catalog.load_for(key, year, 1000))

    count = 0
    for year in range(2016, 2026):
        sun = catalog.pv(req.technology, year)
        for key in PRESETS:
            load = catalog.load_for(key, year, req.annualLoadMWh)
            assert len(load) == year_hours(year)
            r = evaluate(req, size, year, load, sun)
            np.testing.assert_allclose(
                [load.sum(), r["importedMWh"]+r["directMWh"]+r["batteryToLoadMWh"],
                 r["exportedMWh"]+r["directMWh"]+r["curtailedMWh"]+r["pvChargeMWh"],
                 r["pvChargeMWh"]*req.battery.roundtripEfficiency],
                [1000, 1000, r["pvMWh"], r["batteryToLoadMWh"]], atol=1e-6, rtol=0)
            net = (req.annualLoadMWh*req.importTariff - r["importedMWh"]*req.importTariff
                   + r["exportedMWh"]*req.exportTariff - r["wear"]
                   - r["annualizedCapex"] - r["fixedOpex"])
            np.testing.assert_allclose(net, r["netSavings"], atol=.005, rtol=0)
            count += 1
    print(f"{count} site-years passed energy and cash checks.")


if __name__ == "__main__":
    main()
