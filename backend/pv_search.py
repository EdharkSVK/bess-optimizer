"""New-build BtM sizing. Keep the staged design in every combined search."""
from hashlib import sha256
from math import ceil
from statistics import median

from .btm import Size, battery_capital, continuous_size, evaluate
from .economics import recommendation, annuity, battery_opex, project_returns
from .engine import CalculationError
from .profiles import replay_load
from .reference import digest, model_hash
from .continuous_project import solar_sizes, solve_project
from .refinement import packages, EXTRA, ROUNDS, affordable_start, propose


def price_projects(data, costs, budget):
    if costs.existingPV:
        raise ValueError("New-build PV sizing requires costs for every installed kWp.")
    solar_factor = annuity(costs.discountRate, costs.pvLifeYears)
    bess_factor = annuity(costs.discountRate, costs.batteryLifeYears)
    cells = []
    for row in data["cells"]:
        p, e, pv = row["mw"], row["mwh"], row["pv"]
        solar = pv * costs.pvCapexPerMWp
        battery = battery_capital(p, e, costs)
        capex = solar + battery
        opex = battery_opex(e, costs.fixed, costs.batteryOpexPerMWhYear)
        pv_opex = pv * costs.pvOpexPerMWpYear
        capital = solar * solar_factor + battery * bess_factor
        net = row["operating"] - opex - pv_opex - capital
        irr, payback = project_returns(battery, row["increment"] - opex, costs.batteryLifeYears)
        cells.append(dict(row, projectCapex=capex, capex=battery, projectNet=net, net=net,
                          batteryNet=row["increment"] - opex - battery * bess_factor,
                          eligible=budget is None or capex <= budget*(1+1e-12), capitalCharge=capital,
                          opex=opex+pv_opex, irrPercent=irr, paybackYears=payback))

    def rank(row):
        return (-row["projectNet"], row["projectCapex"], row["pv"], row["mw"], row["mwh"])

    ordered = sorted((r for r in cells if r["eligible"]), key=rank)
    solar = next(r for r in ordered if not r["mw"])
    # Preserve the PV-first experiment. Later joint refinement may add PV
    # levels that were never available to that first decision.
    first_pass = data.get("solarCandidates")
    first = next(r for r in ordered if not r["mw"] and (not first_pass or r["id"] in first_pass))
    staged = next(r for r in ordered if r["pv"] == first["pv"])
    best = ordered[0]
    frontier = []
    value = 0.
    for r in sorted(ordered, key=lambda x:x["projectCapex"]):
        if r["net"] > value:
            frontier.append(r["id"])
            value = r["net"]
    same = data["terms"] == digest([costs.model_dump(), budget])
    decision = recommendation(cells, "Annual net savings", "Grid only", data.get("targetPercent", 95),
                              project=True, budget=budget, maximum=data.get("maximum"),
                              durations=data.get("durations", ()), roof=data.get("pv"),
                              relative=data.get("relative",False), proven=data.get("peakVerified",False),
                              target_proven=data.get("targetVerified",False), repriced=not same)
    return dict(data, cells=cells, recommendation=decision, lean=decision["efficientId"] or 0,
                proven=decision["peakMethod"]=="continuous",
                targetProven=decision["efficientMethod"]=="continuous", top=[r["id"] for r in ordered[:5]], winner=best["id"],
                solarBest=solar["id"], stagedBest=staged["id"], frontier=frontier, untested=0,
                repriced=not same)


def prepare_projects(context, cache, cancel):
    req, years, sites, profiles = context
    plan, q, costs, b = req.pvPlan, req.search, req.costs, req.battery
    count = len(years)*len(sites)
    levels = ceil(plan.limit/plan.step - 1e-10)
    roof = plan.limit
    if q.budget is not None and costs.pvCapexPerMWp:
        roof = min(roof, q.budget/costs.pvCapexPerMWp)
    seeds = sorted({min(i*plan.step, roof) for i in range(1,levels) if roof > 0} | ({roof} if roof else set()))
    # Two local passes on each side of the PV and combined peaks.
    solar_count = len(seeds) + 4 + (4 if plan.goal == "joint" else 0)
    active = {"solar":0, "staged":1, "joint":solar_count}[plan.goal]
    batteries = 1 if count == 1 else q.count*len(q.durations) + (EXTRA if q.adaptive else 0)
    total = (solar_count + active*batteries + 4)*count
    if count == 1:
        total += 9  # PV optimum, continuous proposals, target and checks
    if q.powerBlockKW:
        total += 4*count
    if total > 6000:
        raise ValueError(f"Up to {total:,} site-year evaluations. Choose fewer profiles, years or starting sizes (limit 6,000).")

    def work(progress):
        loads = profiles.loads()
        units = []
        params = (b.roundtripEfficiency, b.wearCostPerMWh, b.maxCyclesPerDay, req.importTariff,
                  req.exportTariff, req.exportLimitMW)
        for year in years:
            factor = profiles.pv(req.technology, year)
            for site in sites:
                load = profiles.load_for(site, year, req.annualLoadMWh) if getattr(profiles, "sources", None) else replay_load(loads[site], year, req.annualLoadMWh)
                key = (params, year, sha256(factor.tobytes()).digest(), sha256(load.tobytes()).digest())
                units.append((key, year, load, factor))
        zeros = [(0.,0.,0.,0.,0.,req.annualLoadMWh,0.,0.,0.,float(load.max())) for _,_,load,_ in units]
        traces = {0:zeros}
        cells = [dict(id=0,pv=0.,mw=0.,mwh=0.,hours=0.,tested=True,operating=0.,increment=0.,
                      wear=0.,discharge=0.,curtail=0.)]
        data = dict(maximum=q.limit, durations=q.durations, relative=q.unit=="%",
                    targetPercent=q.targetPercent,pv=plan.limit, pvPlan=plan.model_dump(), basis="site", period=1., annualYears=1,
                    terms=digest([costs.model_dump(), q.budget]), cells=cells,
                    reference=dict(version="1.12.3", model=model_hash(), policy="hourly-annual",
                                   physicalInputs=digest([repr(key) for key,*_ in units])))
        raw = req.model_copy(update={"costs":None})
        done = hits = 0
        base = {}
        visited = {}

        def check():
            if cancel.is_set():
                raise CalculationError("Search cancelled. No partial ranking was saved.")

        def price():
            return price_projects(data, costs, q.budget)

        def score(pv, p=0., e=0., replay=None):
            nonlocal done, hits
            size = Size(pvMWp=pv, batteryMW=p, batteryMWh=e)
            key_size = (pv,p,e)
            if replay is None and key_size in visited:
                return
            rows = []
            for key, year, load, factor in units:
                check()

                def solve():
                    r = evaluate(raw, size, year, load, factor)
                    return tuple(r[k] for k in ("netSavings","wear","batteryToLoadMWh","curtailedMWh",
                                                "pvChargeMWh","importedMWh","pvMWh","exportedMWh",
                                                "directMWh","peakImportMW"))

                if replay is None:
                    row, hit = cache.get(("project",key,key_size),solve)
                    hits += hit
                else:
                    row = solve()
                rows.append(row)
                done += 1
                progress(dict(completed=done,current=f"{pv:g} MWp · {p:.4g} MW · {year}"))
            if replay is not None:
                if any(abs(a-b) > .001 for x,y in zip(rows,traces[replay]) for a,b in zip(x,y)):
                    raise CalculationError("Full site-year replay disagrees with the project search.")
                return
            index = len(cells)
            visited[key_size] = index
            if not p:
                base[pv] = index
            traces[index] = rows
            cells.append(dict(id=index, pv=pv, mw=p, mwh=e, hours=e/p if p else 0., tested=True,
                              operating=median(r[0] for r in rows), wear=median(r[1] for r in rows),
                              discharge=median(r[2] for r in rows), curtail=median(r[3] for r in rows),
                              increment=median(r[0]-z[0] for r,z in zip(rows,traces[base[pv]]))))

        def refine_pv(key):
            best = price()
            peak = best["cells"][best[key]]["pv"]
            powers = sorted([0.,*base])
            j = powers.index(peak)
            for i in (j-1,j+1):
                if 0 <= i < len(powers):
                    candidate = (peak+powers[i])/2
                    if candidate > 0 and candidate not in base:
                        score(candidate)
                        if key == "winner":
                            storage(candidate)

        def storage(pv):
            check()
            if not pv:
                return
            remaining = None if q.budget is None else max(0.,q.budget - pv*costs.pvCapexPerMWp)
            if remaining is not None and remaining < costs.connection:
                return
            scale = 1 if q.unit == "MW" else pv/100
            maximum = q.limit*scale
            if count == 1:
                sub = req.model_copy(update={"sizes":[Size(pvMWp=pv)],
                                            "search":q.model_copy(update={"budget":remaining})})
                _, year, load, factor = units[0]
                p,e,bound = continuous_size(sub,year,load,factor,maximum)
                if p>0 and e>0 and bound>0:
                    h = min(max(q.durations),max(min(q.durations),e/p))
                    p = min(p,maximum)
                    unit = costs.batteryCapexPerMW + costs.batteryCapexPerMWh*h
                    if remaining is not None and unit:
                        p = min(p,(remaining-costs.connection)/unit)
                    if p>0:
                        score(pv,p,p*h)
                local = [r for r in price()["cells"] if r["pv"]==pv and r["eligible"]]
                if abs(max(r["batteryNet"] for r in local)-bound) > .005:
                    raise CalculationError("Battery LP and hourly replay disagree at the proposed PV size.")
                return

            def ceiling(hours):
                per_mw = costs.batteryCapexPerMW+costs.batteryCapexPerMWh*hours
                return maximum if remaining is None or not per_mw else min(maximum,(remaining-costs.connection)/per_mw)

            for i in range(1,q.count+1):
                p = maximum if i==q.count else i*q.step*scale
                if i==1:
                    p = affordable_start(p,q.durations,remaining,costs.connection,
                                         costs.batteryCapexPerMW,costs.batteryCapexPerMWh)
                for h in q.durations:
                    if p>0 and p <= ceiling(h)*(1+1e-12):
                        score(pv,p,p*h)
            if q.adaptive:
                for _ in range(ROUNDS):
                    local = [r for r in price()["cells"] if r["pv"]==pv]
                    for p,h in propose(local,ceiling):
                        score(pv,p,p*h)

        for pv in seeds:
            score(pv)
        single = count == 1
        if single:
            _, year, load, sun = units[0]
            solar_peak = solar_sizes(load,sun,req,roof)
            if solar_peak:
                score(solar_peak)
        else:
            for _ in range(2):
                refine_pv("solarBest")
        data["solarCandidates"] = [0, *base.values()]
        if plan.goal=="staged":
            storage(cells[price()["solarBest"]]["pv"])

        def candidate(solution):
            if solution is None:
                return
            pv,p,e,_ = solution
            if pv > 0:
                score(pv)
                if p > 0:
                    score(pv,p,e)

        data["peakVerified"] = single and plan.goal == "solar"
        if plan.goal=="joint":
            if single and roof:
                check()
                progress(dict(current="Solving PV, power and energy together"))
                solution = solve_project(req,year,load,sun,roof)
                candidate(solution)
                if solution:
                    ranked = price()
                    bound = max(solution[3],ranked["cells"][ranked["solarBest"]]["net"])
                    data["peakVerified"] = abs(ranked["cells"][ranked["winner"]]["net"]-bound)<.005
            # Retain PV-first and operating points for the response curve.
            for pv in list(base):
                if not any(r["pv"]==pv and r["mw"] for r in cells):
                    storage(pv)
            if not data["peakVerified"]:
                for _ in range(2):
                    refine_pv("winner")
        ranking = price()
        peak = ranking["cells"][ranking["winner"]]["net"]
        if single and peak>0:
            check()
            target = q.targetPercent*peak/100
            pv_only = solar_sizes(load,sun,req,roof,target)
            if pv_only:
                score(pv_only)
            lower = pv_only*costs.pvCapexPerMWp if pv_only else float("inf")
            if plan.goal=="joint":
                progress(dict(current=f"Minimising project CAPEX at {q.targetPercent:g}% savings"))
                solution = solve_project(req,year,load,sun,roof,target)
                candidate(solution)
                lower = min(lower,solution[3]) if solution else None
            ranking = price()
            lean = ranking["cells"][ranking["lean"]]
            data["targetVerified"] = (data["peakVerified"] and lower is not None
                                      and abs(lower-lean["projectCapex"]) < .01)
        if q.powerBlockKW:
            for index in {ranking["winner"], ranking["lean"]}:
                row = ranking["cells"][index]
                pv = row["pv"]
                maximum = q.limit*(1 if q.unit=="MW" else pv/100)
                for p,e in packages(row["mw"],row["mwh"],q,lambda _: maximum,q.durations):
                    investment = pv*costs.pvCapexPerMWp + battery_capital(p,e,costs)
                    if q.budget is None or investment <= q.budget*(1+1e-12):
                        score(pv,p,e)
                        cells[visited[pv,p,e]]["package"] = True
        ranking = price()
        lean = ranking["cells"][ranking["lean"]]
        verified = sorted({ranking["winner"], ranking["solarBest"], ranking["stagedBest"], lean["id"]})
        for i in verified:
            r = cells[i]
            if i:
                score(r["pv"], r["mw"], r["mwh"], replay=i)
        check()
        progress(dict(total=done))
        ranking.update(evaluations=done,cached=hits,verified=verified)
        return dict(search=ranking, traces=traces, years=years,sites=sites,scenarioCount=count,
                    gridBill=req.annualLoadMWh*req.importTariff)

    return total,work
