"""Static project screening on eligible dates, never extrapolate historical earnings."""
from calendar import isleap
from datetime import date
from math import expm1, log1p, fsum
from typing import Annotated, Literal
from .quotes import Offer, match
from .value import utilization
from .history import aggregate, priced

from pydantic import BaseModel, ConfigDict, Field

Amount = Annotated[float, Field(ge=0, le=1e12)]
Percent = Annotated[float, Field(ge=0, le=100)]


class Costs(BaseModel):
    model_config = ConfigDict(extra='forbid', allow_inf_nan=False)
    energy: Amount | None = None
    power: Amount | None = None
    connection: Amount | None = None
    fixed: Amount | None = None
    variable: Amount = 0  # EUR per installed MWh per year
    life: int | None = Field(default=None, gt=0, le=100)
    discount: Percent | None = None
    availability: Percent = 100
    realisation: Percent = 100
    illustrative: bool = False
    mode: Literal["off","ceiling","parametric","quotes"] = "parametric"
    offers: list[Offer] = Field(default_factory=list, max_length=120)


def recovery_factor(costs):
    if not costs.life or costs.discount is None or costs.mode=="off":
        return None
    rate = costs.discount/100
    return annuity(rate, costs.life)


def annuity(rate, life):
    return rate / -expm1(-life * log1p(rate)) if rate else 1 / life


def installed_cost(battery, costs):
    return battery_investment(battery["maxPowerMW"], battery["capacityMWh"],
                              costs.power, costs.energy, costs.connection)


def battery_investment(mw, mwh, per_kw, per_kwh, connection):
    return (mwh * 1000 * per_kwh + mw * 1000 * per_kw + connection) if mw or mwh else 0.


def battery_opex(mwh, fixed, variable):
    return fixed + mwh * variable if mwh else 0.


def project_returns(capex, cash, life):
    """Level year-end cash flows, no terminal value. Solve the annuity in log space."""
    if not capex or cash is None or cash <= 0 or not life:
        return None, None
    payback = capex / cash
    lo, hi = -40 / life, log1p(cash / capex)
    for _ in range(80):
        mid = (lo + hi) / 2
        factor = -expm1(-life * mid) / expm1(mid) if mid else life
        if factor > payback:
            lo = mid
        else:
            hi = mid
    return 100 * expm1(mid), payback if payback <= life else None


def coverage_check(joint, days):
    """Match the selected period, including legacy snapshots lacking per-day prices."""
    if not joint:
        return None
    dates = {d["date"] for d in days}
    blocks = len(dates) * (1440 // joint["config"]["blockMinutes"])
    if "prices" in joint:
        counts = {key: sum(v is not None for row in joint["prices"] if row["date"] in dates
                           for v in row[key]) for key in joint["config"]["services"]}
    elif joint["blocks"] == blocks:
        counts = joint["coverage"]
    else:
        counts = {k: None for k in joint["config"]["services"]}
    return dict(blocks=blocks, coverage=counts,
                adequate=bool(blocks and counts and all(v is not None and v >= .99*blocks for v in counts.values())))


def annual_periods(days):
    """Count complete anniversary years only. Do not extrapolate partial periods."""
    dates = sorted({date.fromisoformat(d["date"]) for d in days})
    first, last = dates[0], dates[-1]
    count = last.year - first.year + int((last.month, last.day) >= (first.month, first.day))
    if not count:
        return 0
    def anniversary(n):
        year = first.year + n
        if (first.month, first.day) == (2, 29) and not isleap(year):
            return date(year, 3, 1)
        return date(year, first.month, first.day)
    if (anniversary(count) - last).days != 1:
        return 0
    for i in range(count):
        start, end = anniversary(i), anniversary(i + 1)
        if sum(start <= d < end for d in dates) < .99 * (end - start).days:
            return 0
    return count


def screen(scenarios, costs, *, adequate=True):
    """Fixed costs pro rata by eligible calendar days. Gross realisation holds dispatch fixed."""
    good = [s for s in scenarios if not s.get('error')]
    years = fsum(1/(366 if isleap(int(d['date'][:4])) else 365) for d in good[0]['daily'])
    periods = annual_periods(good[0]["daily"]) if adequate else 0
    return price_scenarios(good, costs, years, periods)


def price_scenarios(good, costs, years, periods):
    """Price a group of ordered durations on a shared calendar basis."""
    if costs.mode == 'off':
        costs = Costs(mode="off")
    recovery = recovery_factor(costs)
    available = costs.availability / 100
    capture = costs.realisation / 100
    rows = []
    for s in good:
        b = s['battery']
        energy = b['capacityMWh'] * 1000
        power = b['maxPowerMW'] * 1000
        annual_opex = None
        capex = annual = fixed = net = max_capex = max_unit = required = change = None
        operating = (capture * s['totalRevenue'] - s['wearCost']) * available
        if costs.mode=="parametric" and None not in (costs.energy, costs.power, costs.connection):
            capex = installed_cost(b, costs)
            if recovery is not None:
                annual = capex * recovery
        if costs.fixed is not None:
            annual_opex = battery_opex(b["capacityMWh"], costs.fixed, costs.variable)
            fixed = years * annual_opex
            if recovery is not None:
                max_capex = (operating - fixed) / (years * recovery)
                if costs.mode=="parametric" and costs.power is not None and costs.connection is not None:
                    max_unit = (max_capex - power * costs.power - costs.connection) / energy
            if annual is not None:
                net = operating - fixed - annual * years
                if s['totalRevenue'] * available > 1e-8:
                    required = 100*(fixed + annual*years + available*s['wearCost']) / (s['totalRevenue'] * available)
                if rows:
                    change = net - rows[-1]['net']
        extra = None
        limit = max_capex
        if rows and recovery:
            added_kwh = energy - rows[-1]["kWh"]
            delta = operating - rows[-1]["operating"] - years * costs.variable * added_kwh / 1000
            limit = delta / (years * recovery)
            extra = limit / added_kwh if added_kwh else None
        cash = operating / periods - annual_opex if periods and annual_opex is not None else None
        irr, payback = project_returns(capex, cash, costs.life)
        rows.append(dict(irrPercent=irr, paybackYears=payback, maxAdded=limit, index=s['index'], kWh=energy, operating=operating, capex=capex, annual=annual,
                         fixed=fixed, capitalCharge=annual*years if annual is not None else None, net=net,
                         maxCapex=max_capex, maxUnit=max_unit, required=required, change=change, extra=extra))
    return dict(years=years, annualYears=periods, recovery=recovery, rows=rows)


def sensitivity(scenarios, costs, summary):
    """Change one EUR/kWh input and one gross realisation factor on fixed dispatch."""
    if summary['rows'][0]['net'] is None:
        return []
    good = [s for s in scenarios if not s.get("error")]
    step = max(1, round(costs.energy*.1, 2)) if costs.energy else 10
    energy = [max(costs.energy-2*step, 0) + step*i for i in range(5)]
    energy = sorted(set([costs.energy] + [round(v, 6) for v in energy
                                        if abs(v-costs.energy)>1e-6 and v<=1e12]))
    start = min(60, max(0, costs.realisation - 20))
    rates = sorted(set([costs.realisation] + [start+i*10 for i in range(5)]))
    rows = []
    for price in energy:
        cells = []
        for rate in rates:
            net = [r["net"] + s["totalRevenue"] * (rate-costs.realisation)/100 * costs.availability/100
                   - (price-costs.energy)*r["kWh"]*summary["recovery"]*summary["years"]
                   for r,s in zip(summary["rows"],good)]
            winner = max(range(len(net)), key=net.__getitem__)
            cells.append(dict(rate=rate, best=winner if net[winner]>0 else None, net=net))
        rows.append(dict(price=price, cells=cells))
    return rows


def period_cases(scenarios, month):
    if not month:
        return scenarios
    rows = []
    for s in scenarios:
        if s.get("error"):
            continue
        days = [d for d in s["daily"] if d["date"].startswith(month)]
        if not days:
            raise ValueError("No eligible days in this period.")
        rows.append(dict(s, daily=days, totalRevenue=fsum(d["totalRevenue"] for d in days),
                         wearCost=fsum(d["wearCost"] for d in days)))
    return rows


def quote_screen(scenarios, costs, *, adequate=True):
    if costs.mode!="quotes":
        return []
    by_key = match(costs.offers,scenarios)
    output = []
    for supplier in sorted({k for k,_ in by_key}):
        previous = None
        for s in scenarios:
            q = by_key.get((supplier,s["index"]))
            if not q:
                continue
            terms = costs.model_copy(update=dict(mode="parametric",power=0,energy=0,connection=q.price,
                fixed=costs.fixed if q.opex is None else q.opex,
                variable=costs.variable if q.opex is None else 0, life=q.life or costs.life,
                availability=costs.availability if q.availability is None else q.availability))
            summary = screen([s],terms,adequate=adequate)
            r = summary["rows"][0]
            cycles=fsum(d["cycles"] for d in s["daily"])
            burn=cycles*q.mwh*terms.availability/100
            implied = burn/summary["annualYears"]*terms.life if terms.life and summary["annualYears"] else None
            line = dict(**q.model_dump(), index=s["index"], effectiveOpex=(terms.fixed + terms.variable * s["battery"]["capacityMWh"] if terms.fixed is not None else None), effectiveLife=terms.life,
                        effectiveAvailability=terms.availability, net=r["net"], maxCapex=r["maxCapex"],
                        allIn=q.price/q.mwh/1000,throughput=burn, impliedLifetime=implied,
                        fromMWh=None,addedPrice=None,addedUnit=None,change=None,limit=None,headroom=None)
            if previous:
                added = q.price-previous["price"]
                line.update(fromMWh=previous["mwh"],addedPrice=added,addedUnit=added/1000/(q.mwh-previous["mwh"]))
                if r["net"] is not None and previous["net"] is not None:
                    change = r["net"]-previous["net"]
                    headroom = change/(summary["years"]*summary["recovery"])
                    line.update(change=change,limit=added+headroom,headroom=headroom)
            output.append(line)
            previous=line
    return output


def reprice_search(search, terms, days, joint):
    """Rank the full study without inferring results for untested cells."""
    from math import isclose
    current = (terms.mode == "parametric" and None not in
               (terms.energy, terms.power, terms.connection, terms.fixed, terms.life, terms.discount))
    costs = terms if current else Costs.model_validate(search["costs"])
    coverage = coverage_check(joint, days)
    years = fsum(1/(366 if isleap(int(d["date"][:4])) else 365) for d in days)
    periods = annual_periods(days) if not coverage or coverage["adequate"] else 0
    cells = []
    for index, cell in enumerate(search["grid"]):
        battery = dict(capacityMWh=cell["mwh"], maxPowerMW=cell["mw"])
        capex = installed_cost(battery, costs)
        within = capex <= search["budget"] or isclose(capex, search["budget"], rel_tol=1e-12)
        tested = cell["revenue"] is not None
        row = dict(cell, id=index, capex=capex, eligible=within, tested=tested,
                   net=None, irrPercent=None, paybackYears=None)
        if tested:
            scenario = dict(index=index, battery=battery, totalRevenue=cell["revenue"],
                            wearCost=cell["revenue"]-cell["margin"])
            priced = price_scenarios([scenario], costs, years, periods)["rows"][0]
            row.update({key:priced[key] for key in ("net", "irrPercent", "paybackYears")})
        cells.append(row)
    ranked = sorted((r for r in cells if r["eligible"] and r["tested"]),
                    key=lambda r:(-r["net"], r["capex"], r["mw"], r["mwh"]))
    # The least expensive way to reach each improvement, relative to no investment.
    frontier = []
    highest = 0.
    for row in sorted(ranked, key=lambda r:r["capex"]):
        if row["net"] > highest:
            frontier.append(row["id"])
            highest = row["net"]
    decision = recommendation(cells, "Net battery value", "No investment",
                              budget=search["budget"], maximum=search.get("limitMW"),
                              durations=search.get("durations", ()), annual=bool(periods),
                              repriced=costs != Costs.model_validate(search["costs"]))
    return dict(cells=cells, recommendation=decision, top=[r["id"] for r in ranked[:5]], frontier=frontier,
                untested=sum(r["eligible"] and not r["tested"] for r in cells),
                current=current, annualYears=periods)


def evaluate(result, costs, month="", zone="Study"):
    good = [s for s in period_cases(result["scenarios"], month) if not s.get("error")]
    check = coverage_check(result.get("joint"), good[0]["daily"]) if good else None
    adequate = not check or check["adequate"]
    base = screen(good, costs, adequate=adequate)
    cases = [period_cases(case["scenarios"], month) for case in result.get("tests", [])]
    out = dict(base=base, grid=sensitivity(good, costs, base), offers=quote_screen(good,costs,adequate=adequate),
               tests=[screen(case, costs, adequate=adequate) for case in cases])
    if "search" in result:
        full_days = next(s["daily"] for s in result["scenarios"] if not s.get("error"))
        out["ranking"] = reprice_search(result["search"], costs, full_days, result.get("joint"))
    if check:
        out["reserveCoverage"] = check
    if good and good[0]["daily"] and "cycles" in good[0]["daily"][0]:
        out["value"] = utilization(good, result.get("operation"))
        history = [aggregate(zone,s["battery"],s["daily"]) for s in good]
        if check:
            # Annual history may have different coverage from the full study.
            for year in history[0]["years"]:
                key = str(year["year"])
                days = [d for d in good[0]["daily"] if d["date"].startswith(key)]
                valid = coverage_check(result["joint"], days)["adequate"]
                for item in history:
                    for row in item["years"]:
                        if row["year"] == year["year"]:
                            row["reserveAdequate"] = valid
        out["history"] = priced(history,costs)
    if "benchmark" in result:
        out["markets"] = priced(result["benchmark"]["series"],costs)
    return out


def recommendation(cells, objective, baseline, target=95, *, project=False, budget=None,
                   maximum=None, durations=(), roof=None, relative=False, proven=False,
                   target_proven=False, repriced=False, annual=True):
    """Compare affordable designs on one basis. Zero incremental value keeps the baseline."""
    key = "projectCapex" if project else "capex"
    options = [c for c in cells if c.get("tested") and c["eligible"] and c.get("net") is not None
               and c["net"] > 0]

    def size(c):
        return c.get("pv", 0), c["mw"], c["mwh"], c["id"]

    best = min(options, key=lambda c: (-c["net"], c[key], *size(c)), default=None)
    lean = None
    limits = []
    if best:
        threshold = best["net"] * (target / 100)
        eligible = (c for c in options if c["net"] >= threshold - min(1e-6, threshold * 1e-9))
        lean = min(eligible, key=lambda c: (c[key], -c["net"], *size(c)))
        if roof and best.get("pv", 0) >= roof * .99999:
            limits.append("PV site limit")
        if budget is not None and best[key] >= budget * .99999:
            limits.append("budget")
        if best["mw"]:
            if maximum and best["mw"] >= maximum * (best["pv"]/100 if relative else 1) * .99999:
                limits.append("maximum power")
            if len(durations) > 1:
                if best["hours"] >= max(durations) * .99999:
                    limits.append("longest duration")
                if best["hours"] <= min(durations) * 1.00001:
                    limits.append("shortest duration")
    return dict(objective=objective, baseline=baseline, targetPercent=target,
                peakId=best["id"] if best else None, efficientId=lean["id"] if lean else None,
                peakMethod="continuous" if proven and not repriced else "tested",
                efficientMethod="continuous" if target_proven and proven and not repriced else "tested",
                boundaries=limits, repriced=repriced, limitedCoverage=not annual)
