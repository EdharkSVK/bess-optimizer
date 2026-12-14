"""Fixed-PV battery search. Keep paired operating results independent of financing."""
from collections import OrderedDict
from hashlib import sha256
from math import fsum
from statistics import median
from zoneinfo import ZoneInfo

from .btm import BtmRequest, Size, battery_capital, evaluate
from .economics import annuity, annual_periods, battery_opex, project_returns
from .engine import CalculationError
from .hybrid import hybrid_day, new_solver, pv_quarters
from .profiles import replay_load


def grid(request):
    search = request.search
    pv = request.sizes[0].pvMWp if isinstance(request, BtmRequest) else request.pvMWp
    if not request.costs or pv <= 0:
        raise ValueError("Auto sizing requires project costs and a positive PV capacity.")
    cells = [dict(id=0, mw=0., mwh=0., hours=0., tested=False)]
    for i in range(1, search.count + 1):
        level = search.limit if i == search.count else i * search.step
        mw = level if search.unit == "MW" else pv * level / 100
        for hours in sorted(search.durations):
            cells.append(dict(id=len(cells), mw=mw, mwh=mw * hours, hours=hours, tested=False))
    return dict(pv=pv, cells=cells)


def reprice(data, costs, budget):
    """Pure financial pass over frozen dispatch. Cell zero is always the PV-only option."""
    pv_capex = 0 if costs.existingPV else data["pv"] * costs.pvCapexPerMWp
    share = data.get("period", 0)
    years = data.get("annualYears", 0)
    pv_cost = share * (pv_capex * annuity(costs.discountRate, costs.pvLifeYears)
                       + data["pv"] * costs.pvOpexPerMWpYear)
    factor = annuity(costs.discountRate, costs.batteryLifeYears)
    cells = []
    for row in data["cells"]:
        capex = battery_capital(row["mw"], row["mwh"], costs)
        opex = battery_opex(row["mwh"], costs.fixed, costs.batteryOpexPerMWhYear)
        eligible = budget is None or capex <= budget * (1 + 1e-12)
        cell = dict(row, capex=capex, eligible=eligible, projectCapex=pv_capex + capex,
                    opex=opex * share, capitalCharge=capex * factor * share)
        if row["tested"]:
            operating = row["increment"]
            cash = operating / years - opex if years else None
            irr, payback = project_returns(capex, cash, costs.batteryLifeYears)
            charge = cell["opex"] + cell["capitalCharge"]
            cell.update(net=operating - charge, projectNet=row["operating"] - pv_cost - charge,
                        irrPercent=irr, paybackYears=payback)
        cells.append(cell)
    eligible = [r for r in cells[1:] if r["eligible"]]
    ranked = sorted((r for r in eligible if r["tested"]), key=lambda r: (-r["net"], r["capex"], r["id"]))
    frontier = []
    best = 0.
    for r in sorted(ranked, key=lambda r: r["capex"]):
        if r["net"] > best + 1e-8:
            best = r["net"]
            frontier.append(r["id"])
    return dict(data, cells=cells, top=[r["id"] for r in ranked[:5]], frontier=frontier,
                winner=frontier[-1] if frontier else 0, untested=len(eligible)-len(ranked))


def design(request, cell):
    if isinstance(request, BtmRequest):
        return Size(pvMWp=request.sizes[0].pvMWp, batteryMW=cell["mw"], batteryMWh=cell["mwh"])
    # The public manual API requires a battery. Internally zero bounds disable all
    # storage flows while retaining exactly the same market stages and PV limits.
    battery = request.battery.model_copy(update={"maxPowerMW": cell["mw"], "capacityMWh": cell["mwh"]})
    return request.model_copy(update={"battery": battery})


class DispatchCache:
    """Bounded, process-local cache of scalar results. The service runs one job at a time."""
    def __init__(self):
        self.items = OrderedDict()

    def get(self, key, solve):
        if key in self.items:
            self.items.move_to_end(key)
            return self.items[key], True
        value = solve()
        self.items[key] = value
        if len(self.items) > 16000:
            self.items.popitem(last=False)
        return value, False


def prepare_search(context, coverage, cache, cancel):
    request, source, scenarios, profiles = context
    btm = isinstance(request, BtmRequest)
    search = request.search
    data = reprice(grid(request), request.costs, search.budget)
    cells = data["cells"]
    width = len(search.durations)
    available = [r for r in cells[1:] if r["eligible"]]
    count = len(source)*len(scenarios) if btm else sum(map(len, scenarios.values()))

    def coarse(index, size):
        return index % 2 == 0 or index == size - 1

    def first_pass(cell):
        i, j = divmod(cell["id"] - 1, width)
        return not search.refine or (coarse(i, search.count) and coarse(j, width))

    first = [r for r in available if first_pass(r)]
    planned = min(len(available), len(first) + (8 if search.refine and first else 0))
    total = count * (1 + planned)
    if total > (6000 if btm else 50000):
        raise ValueError("Search too large. Reduce the scenarios, durations or power levels, or use coarse search.")

    def work(progress):
        def check():
            if cancel.is_set():
                raise CalculationError("Search cancelled. No partial ranking was saved.")

        # Materialise each physical input only once, including actual profile values,
        # tariffs, product resolution and prices. Financial changes reuse dispatch.
        check()
        units = []
        params = request.battery
        common = (params.roundtripEfficiency, params.wearCostPerMWh, params.maxCyclesPerDay,
                  request.exportLimitMW, data["pv"])
        if btm:
            output = dict(years=source, sites=scenarios, scenarioCount=count,
                          gridBill=request.annualLoadMWh * request.importTariff)
            loads = profiles.loads()
            for year in source:
                check()
                pv = profiles.pv(request.technology, year)
                for site in scenarios:
                    load = replay_load(loads[site], year, request.annualLoadMWh)
                    key = (common, year, request.importTariff, request.exportTariff,
                           sha256(load.tobytes()).digest(), sha256(pv.tobytes()).digest())
                    units.append((key, year, site, (load, pv)))
            data.update(period=1., annualYears=1, basis="site")
        else:
            zone, solver = ZoneInfo(source.timezone), new_solver()
            weather = request.studyMode == "weather"
            output = dict(years=[dict(year=y, dates=days) for y, days in scenarios.items()], coverage=coverage)
            for year, days in scenarios.items():
                for day in days:
                    check()
                    pv = pv_quarters(profiles, request, year, day, zone)
                    markets = source.days[day]
                    key = (common, request.charging, request.importLimitMW,
                           sha256(pv.tobytes()).digest(), tuple(sorted(markets.items())))
                    units.append((key, year, day, (markets, pv)))
            dates = sorted({d for days in scenarios.values() for d in days})
            shares = [c["modelledDays"]/c["expectedDays"] for c in coverage]
            data.update(period=shares[0] if weather else fsum(shares),
                        annualYears=annual_periods([{"date": d} for d in dates]),
                        basis="weather" if weather else "historical")

        baseline = []
        done = hits = 0

        def test(cell):
            nonlocal done, hits
            size = design(request, cell)
            operating, wear, discharge, curtailed = [], [], [], []
            for key, year, label, values in units:
                check()

                def solve():
                    if btm:
                        row = evaluate(request.model_copy(update={"costs": None}), size, year, *values)
                        return row["netSavings"], row["wear"], row["batteryToLoadMWh"], row["curtailedMWh"]
                    row = hybrid_day(size, *values, solver, label)
                    return row["margin"], row["wear"], row["dischargeMWh"], row["curtailMWh"]

                result, hit = cache.get((key, cell["mw"], cell["mwh"]), solve)
                hits += hit
                for series, value in zip((operating, wear, discharge, curtailed), result):
                    series.append(value)
                done += 1
                progress(dict(completed=done, current=f'{cell["mw"]:g} MW · {cell["hours"]:g} h · {year} · {label}'))
            if not cell["id"]:
                baseline.extend(operating)

            def combine(values):
                if btm:
                    return median(values)
                if not weather:
                    return fsum(values)
                n = len(dates)
                return median(fsum(values[i:i+n]) for i in range(0, count, n))

            cell.update(tested=True, operating=combine(operating), wear=combine(wear),
                        discharge=combine(discharge), curtail=combine(curtailed),
                        increment=combine([v-p for v, p in zip(operating, baseline)]))

        test(cells[0])
        for cell in first:
            test(cell)
        if first and len(first) < len(available):
            ranked = reprice(data, request.costs, search.budget)
            i, j = divmod(ranked["top"][0]-1, width)
            for cell in available:
                x, y = divmod(cell["id"]-1, width)
                if not cell["tested"] and abs(i-x) <= 1 and abs(j-y) <= 1:
                    test(cell)
        check()
        progress({"total": done})
        output["search"] = reprice(dict(data, cached=hits, evaluations=done), request.costs, search.budget)
        return output

    return total, work
