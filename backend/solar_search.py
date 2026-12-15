"""Fixed-PV battery search. Keep paired operating results independent of financing."""
from collections import OrderedDict
from hashlib import sha256
from math import fsum
from statistics import median
from zoneinfo import ZoneInfo

from .refinement import EXTRA, ROUNDS, affordable_start, finalists, propose, packages, physical_seeds
from .reference import digest, model_hash
from .btm import continuous_size, BtmRequest, Size, battery_capital, evaluate
from .economics import recommendation, annuity, annual_periods, battery_opex, project_returns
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
        if i == 1 and search.adaptive:
            c = request.costs
            extra = request.gridConnection if getattr(request, "charging", None) == "pv_grid" else 0
            mw = affordable_start(mw, search.durations, search.budget, c.connection + extra,
                                  c.batteryCapexPerMW, c.batteryCapexPerMWh)
        for hours in sorted(search.durations):
            cells.append(dict(id=len(cells), mw=mw, mwh=mw * hours, hours=hours, tested=False))
    return dict(pv=pv, cells=cells)


def reprice(data, costs, budget):
    """Price frozen dispatch. Cell zero is grid-only for PV sizing and PV-only for fixed PV."""
    if data.get("pvPlan"):
        from .pv_search import price_projects
        return price_projects(data, costs, budget)
    pv_capex = 0 if costs.existingPV else data["pv"] * costs.pvCapexPerMWp
    share = data.get("period", 0)
    years = data.get("annualYears", 0)
    pv_cost = share * (pv_capex * annuity(costs.discountRate, costs.pvLifeYears)
                       + data["pv"] * costs.pvOpexPerMWpYear)
    factor = annuity(costs.discountRate, costs.batteryLifeYears)
    cells = []
    for row in data["cells"]:
        capex = battery_capital(row["mw"], row["mwh"], costs) + row.get("gridConnection", 0)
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
    ranked = sorted((r for r in eligible if r["tested"]), key=lambda r: (-r["net"], r["capex"], r["mw"], r["mwh"]))
    frontier = []
    best = 0.
    for r in sorted(ranked, key=lambda r: r["capex"]):
        if r["net"] > best:
            best = r["net"]
            frontier.append(r["id"])
    if "certificate" in data:
        data = dict(data, proven=data["certificate"] == digest([costs.model_dump(), budget]))
    if "terms" in data:
        data = dict(data, repriced=data["terms"] != digest([costs.model_dump(),budget]))
    decision = recommendation(cells, "Additional net battery value", "Same PV without storage",
                              data.get("targetPercent", 95), budget=budget, maximum=data.get("maximum"),
                              durations=data.get("durations", ()), proven=data.get("proven", False),
                              target_proven=data.get("targetVerified", False), annual=bool(years),
                              repriced=data.get("repriced", False))
    return dict(data, cells=cells, recommendation=decision, lean=decision["efficientId"] or 0,
                targetProven=decision["efficientMethod"] == "continuous",
                top=[r["id"] for r in ranked[:5]], frontier=frontier,
                winner=decision["peakId"] or 0, untested=len(eligible)-len(ranked))


def design(request, cell):
    if isinstance(request, BtmRequest):
        if cell.get("pv") == 0:
            return None
        return Size(pvMWp=cell.get("pv", request.sizes[0].pvMWp), batteryMW=cell["mw"], batteryMWh=cell["mwh"])
    # The public manual API requires a battery. Internally zero bounds disable all
    # storage flows while retaining exactly the same market stages and PV limits.
    battery = request.battery.model_copy(update={"maxPowerMW": cell["mw"], "capacityMWh": cell["mwh"]})
    return request.model_copy(update={"battery": battery, "charging": cell.get("policy", request.charging)})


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


def hybrid_metrics(row):
    return (row["margin"], row["wear"], row["dischargeMWh"], row["curtailMWh"],
            row.get("pvChargeMWh", 0.), row.get("gridChargeMWh", 0.), row.get("pvMWh", 0.),
            row.get("pvExportMWh", 0.), row.get("marketRevenue", {}), row.get("importFees", 0.))


def score_hybrid(size, markets, pv, label):
    row = hybrid_day(size, markets, pv, new_solver(), label)
    return hybrid_metrics(row)


def prepare_search(context, coverage, cache, cancel, workers=None):
    request, source, scenarios, profiles = context
    btm = isinstance(request, BtmRequest)
    search = request.search
    if btm and request.pvPlan:
        from .pv_search import prepare_projects
        return prepare_projects(context, cache, cancel)

    paired = not btm and request.charging == "compare"
    data = grid(request)
    data.update(terms=digest([request.costs.model_dump(),search.budget]),targetPercent=search.targetPercent)
    if not btm:
        data["paired"] = paired
        for cell in data["cells"]:
            cell["policy"] = "pv" if paired or not cell["mw"] else request.charging
            if cell["policy"] == "pv_grid":
                cell["gridConnection"] = request.gridConnection
    data = reprice(data, request.costs, search.budget)
    cells = data["cells"]
    width = len(search.durations)
    available = [r for r in cells[1:] if r["eligible"]]
    count = len(source)*len(scenarios) if btm else sum(map(len, scenarios.values()))

    def coarse(index, size):
        return index % 2 == 0 or index == size - 1

    def first_pass(cell):
        i, j = divmod(cell["id"] - 1, width)
        return paired or not search.refine or (coarse(i, search.count) and coarse(j, width))

    first = [r for r in available if first_pass(r)]
    planned = min(len(available), len(first) + (8 if search.refine and first else 0))
    max_power = search.limit if search.unit == "MW" else data["pv"] * search.limit/100
    data.update(maximum=max_power, durations=search.durations)
    continuous = search.adaptive and btm and count == 1
    if search.adaptive:
        planned += EXTRA + 3 + int(continuous)  # paired baseline, two finalists and optional LP proposal
    gray_edge = None
    if paired and search.adaptive and first and search.budget is not None:
        c = request.costs
        rate = c.batteryCapexPerMW + c.batteryCapexPerMWh*min(search.durations)
        remaining = search.budget - c.connection - request.gridConnection
        if rate and 0 < remaining/rate < first[0]["mw"]*(1-1e-12):
            gray_edge = remaining/rate
    if paired:
        # Evaluate both permissions on the union of each policy's proposed sizes.
        planned = 2 * len(available) + (4 * EXTRA + 6 + 2*int(gray_edge is not None) if search.adaptive else 0)
    # Reserve capacity for replay and whole-block alternatives first.
    if search.adaptive:
        planned += 1 + int(continuous)*2
        if search.powerBlockKW:
            planned += 8 if paired else 2
    probes = 0
    if search.adaptive and not btm:
        probes = max(0,min(16,(50000//count-1-planned)//(2 if paired else 1)))
        planned += probes*(2 if paired else 1)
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
                    load = profiles.load_for(site, year, request.annualLoadMWh) if getattr(profiles, "sources", None) else replay_load(loads[site], year, request.annualLoadMWh)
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
                    key = (common, request.importLimitMW, request.importFee,
                           sha256(pv.tobytes()).digest(), tuple(sorted(markets.items())))
                    units.append((key, year, day, (markets, pv)))
            dates = sorted({d for days in scenarios.values() for d in days})
            shares = [c["modelledDays"]/c["expectedDays"] for c in coverage]
            data.update(period=shares[0] if weather else fsum(shares),
                        annualYears=annual_periods([{"date": d} for d in dates]),
                        basis="weather" if weather else "historical")

        baseline = []
        traces = {}
        done = hits = 0

        parallel = search.adaptive and not btm and workers and workers.workers > 1 and count >= 8
        if search.adaptive or paired:
            inputs = sha256()
            for key, year, label, _ in units:
                inputs.update(repr((key, year, label)).encode())
            data.update(seedCount=len(cells)-1, reference=dict(version="1.12.3", model=model_hash(),
                        physicalInputs=inputs.hexdigest(), policy="hourly-annual" if btm else "sequential-empty-daily"))

        def test(cell, replay=False):
            nonlocal done, hits
            size = design(request, cell)
            operating, wear, discharge, curtailed = [], [], [], []
            series_rows = []
            policy = cell.get("policy")
            if policy == "pv_grid" and cell["mw"]:
                cell["gridConnection"] = request.gridConnection
            def jobs():
                for key, _, label, values in units:
                    signature = sha256(repr(("hybrid", key, policy, cell["mw"], cell["mwh"])).encode()).digest()
                    yield signature, (size, *values, label)

            stream = workers.independent(jobs(), score_hybrid) if parallel and not replay else None
            before = workers.hits if stream else 0
            for key, year, label, values in units:
                check()

                def solve():
                    if btm:
                        row = evaluate(request.model_copy(update={"costs": None}), size, year, *values)
                        return (row["netSavings"], row["wear"], row["batteryToLoadMWh"], row["curtailedMWh"],
                                row.get("pvChargeMWh", 0.), row.get("importedMWh", 0.), row.get("pvMWh", 0.),
                                row.get("exportedMWh", 0.), row.get("directMWh", 0.), row.get("peakImportMW", 0.))
                    row = hybrid_day(size, *values, solver, label)
                    return hybrid_metrics(row)

                if replay:
                    result, hit = solve(), False
                elif stream:
                    result, hit = next(stream), False
                else:
                    result, hit = cache.get((key, policy, cell["mw"], cell["mwh"]), solve)
                hits += hit
                series_rows.append(result)
                for series, value in zip((operating, wear, discharge, curtailed), result):
                    series.append(value)
                done += 1
                progress(dict(completed=done, current=f'{cell["mw"]:g} MW · {cell["hours"]:g} h · {year} · {label}'))
            if stream:
                hits += workers.hits - before
            if not cell["id"]:
                baseline[:] = operating

            def combine(values):
                if btm:
                    return median(values)
                if not weather:
                    return fsum(values)
                n = len(dates)
                return median(fsum(values[i:i+n]) for i in range(0, count, n))

            traces[cell["id"]] = series_rows
            if not btm:
                cell.update(gridCharge=combine([r[5] for r in series_rows]),
                            pvCharge=combine([r[4] for r in series_rows]))
            previous = cell.copy()
            cell.update(tested=True, operating=combine(operating), wear=combine(wear),
                        discharge=combine(discharge), curtail=combine(curtailed),
                        increment=combine([v-p for v, p in zip(operating, baseline)]))

            if replay and any(abs(cell[k]-previous[k]) > .001 for k in
                              ("operating", "wear", "discharge", "curtail", "increment")):
                raise CalculationError("Solar replay does not match the screening results.")

        test(cells[0])
        for cell in first:
            test(cell)
        def partner(cell):
            other = dict(id=len(cells), mw=cell["mw"], mwh=cell["mwh"], hours=cell["hours"],
                         policy="pv_grid", tested=False)
            cells.append(other)
            test(other)

        if paired:
            for cell in first:
                partner(cell)
        if first and len(first) < len(available):
            ranked = reprice(data, request.costs, search.budget)
            i, j = divmod(ranked["top"][0]-1, width)
            for cell in available:
                x, y = divmod(cell["id"]-1, width)
                if not cell["tested"] and abs(i-x) <= 1 and abs(j-y) <= 1:
                    test(cell)
        if search.adaptive:
            costs = request.costs

            def ceiling(hours, policy="pv"):
                unit = costs.batteryCapexPerMW + costs.batteryCapexPerMWh*hours
                if search.budget is None or not unit:
                    return max_power
                return min(max_power, (search.budget - costs.connection - (request.gridConnection if policy=="pv_grid" else 0))/unit)

            def add(p, h, package=False):
                if p<=0:
                    return
                matches = [r for r in cells if r.get("tested") and abs(r["mw"]-p)<1e-10
                           and abs(r["hours"]-h)<1e-10]
                if matches:
                    if package:
                        for r in matches:
                            r["package"]=True
                    return
                e = p*h
                capex = battery_capital(p, e, costs)
                if not btm and request.charging == "pv_grid":
                    capex += request.gridConnection
                if search.budget is not None and capex > search.budget*(1+1e-12):
                    return
                cell = dict(id=len(cells), mw=p, mwh=e, hours=h, eligible=True, capex=capex)
                if not btm:
                    cell["policy"] = "pv" if paired else request.charging
                cells.append(cell)
                test(cell)
                if paired:
                    partner(cell)
                if package:
                    cell["package"]=True
                    cells[-1]["package"]=True

            if gray_edge is not None:
                add(gray_edge, min(search.durations))
            if continuous:
                check()
                _, year, _, values = units[0]
                p, e, bound = continuous_size(request, year, *values, max_power)
                if p > 0 and e > 0:
                    h = min(max(search.durations), max(min(search.durations), e/p))
                    p = min(p, ceiling(h))
                    if p > 0 and not any(c["mw"] == p and c["hours"] == h for c in cells):
                        add(p,h)
            used = 0
            if probes:
                for p,h in physical_seeds(units,request,max_power):
                    if used >= min(10,probes):
                        break
                    start = len(cells)
                    add(p,h)
                    used += int(len(cells)>start)
            old_peak = None
            for turn in range(ROUNDS + (2 if probes else 0)):
                ranking = reprice(data, costs, search.budget)
                value = ranking["cells"][ranking["winner"]]["net"]
                if turn>=ROUNDS and (used>=probes or (value>0 and value-old_peak<=.001*value)):
                    break
                old_peak = value
                policies = ["pv", "pv_grid"] if paired else [None if btm else request.charging]
                additions = {}
                for policy in policies:
                    subset = [r for r in ranking["cells"] if r.get("policy") == policy]
                    for p,h in propose(subset, lambda duration: ceiling(duration, policy)):
                        additions[p,h] = None
                for p,h in additions:
                    if turn>=ROUNDS:
                        if used>=probes:
                            break
                        used += 1
                    add(p,h)
            ranking = reprice(data, costs, search.budget)
            if continuous and bound>0:
                from .continuous_project import solve_project
                target = bound*search.targetPercent/100
                # Fixed PV capital is outside the battery budget and objective.
                solution = solve_project(request,year,*values,data["pv"],
                                         baseline[0]+target,fixed_pv=data["pv"])
                if solution:
                    p,e = solution[1:3]
                    if p>0:
                        add(p,e/p)
                    ranking = reprice(data,costs,search.budget)
                    efficient = ranking["cells"][ranking["lean"]]
                    data["targetVerified"] = abs(efficient["capex"]-solution[3])<.01 and efficient["net"]>=target-1e-6
            if search.powerBlockKW:
                for policy in policies:
                    candidates = [r for r in ranking["cells"] if r.get("policy")==policy]
                    best = finalists(candidates)
                    if best:
                        for p,e in packages(best[0]["mw"],best[0]["mwh"],search,
                                            lambda h: ceiling(h,policy),search.durations):
                            add(p,e/p,True)
                ranking = reprice(data,costs,search.budget)
            verified = [0] + [c["id"] for c in finalists(ranking["cells"])]
            if paired:
                for policy in ("pv", "pv_grid"):
                    for c in finalists([r for r in ranking["cells"] if r.get("policy") == policy]):
                        if c["id"] not in verified:
                            verified.append(c["id"])
            if ranking["lean"] not in verified:
                verified.append(ranking["lean"])
            for index in verified:
                test(cells[index], replay=True)
            data["verified"] = verified
            if continuous:
                peak = ranking["cells"][ranking["winner"]]["net"]
                if abs(peak - bound) > .005:
                    raise CalculationError("Continuous sizing and full hourly replay disagree on net value.")
                data.update(certificate=digest([costs.model_dump(), search.budget]), bound=bound)
        check()
        progress({"total": done})
        output["traces"] = traces
        output["search"] = reprice(dict(data, cached=hits, evaluations=done), request.costs, search.budget)
        return output

    return total, work
