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
    return rate / -expm1(-costs.life * log1p(rate)) if rate else 1 / costs.life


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


def screen(scenarios, costs):
    """Fixed costs pro rata by eligible calendar days. Gross realisation holds dispatch fixed."""
    good = [s for s in scenarios if not s.get('error')]
    years = fsum(1/(366 if isleap(int(d['date'][:4])) else 365) for d in good[0]['daily'])
    dates = [d["date"] for d in good[0]["daily"]]
    span = (date.fromisoformat(max(dates)) - date.fromisoformat(min(dates))).days + 1
    periods = round(span / 365.25)
    annual_sample = periods and 365 * periods <= span <= 366 * periods and len(dates) >= .99 * span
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
        capex = annual = fixed = net = max_capex = max_unit = required = change = None
        operating = (capture * s['totalRevenue'] - s['wearCost']) * available
        if costs.mode=="parametric" and None not in (costs.energy, costs.power, costs.connection):
            capex = energy * costs.energy + power * costs.power + costs.connection
            if recovery is not None:
                annual = capex * recovery
        if costs.fixed is not None:
            fixed = years * costs.fixed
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
        if rows and recovery is not None:
            extra = (operating-rows[-1]['operating']) / (years*recovery*(energy-rows[-1]['kWh']))
        limit = ((operating-rows[-1]["operating"])/(years*recovery) if rows and recovery
                 else max_capex)
        cash = operating / periods - costs.fixed if annual_sample and fixed is not None else None
        irr, payback = project_returns(capex, cash, costs.life)
        rows.append(dict(irrPercent=irr, paybackYears=payback, maxAdded=limit, index=s['index'], kWh=energy, operating=operating, capex=capex, annual=annual,
                         fixed=fixed, capitalCharge=annual*years if annual is not None else None, net=net,
                         maxCapex=max_capex, maxUnit=max_unit, required=required, change=change, extra=extra))
    return dict(years=years, recovery=recovery, rows=rows)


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


def quote_screen(scenarios, costs):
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
                fixed=costs.fixed if q.opex is None else q.opex, life=q.life or costs.life,
                availability=costs.availability if q.availability is None else q.availability))
            summary = screen([s],terms)
            r = summary["rows"][0]
            cycles=fsum(d["cycles"] for d in s["daily"])
            burn=cycles*q.mwh*terms.availability/100
            implied = burn/summary["years"]*terms.life if terms.life and summary["years"]>=.99 else None
            line = dict(**q.model_dump(), index=s["index"], effectiveOpex=terms.fixed, effectiveLife=terms.life,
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


def evaluate(result, costs, month="", zone="Study"):
    good = [s for s in period_cases(result["scenarios"], month) if not s.get("error")]
    base = screen(good, costs)
    cases = [period_cases(case["scenarios"], month) for case in result.get("tests", [])]
    out = dict(base=base, grid=sensitivity(good, costs, base), offers=quote_screen(good,costs),
               tests=[screen(case, costs) for case in cases])
    if good and good[0]["daily"] and "cycles" in good[0]["daily"][0]:
        out["value"] = utilization(good)
        out["history"] = priced([aggregate(zone,s["battery"],s["daily"]) for s in good],costs)
    if "benchmark" in result:
        out["markets"] = priced(result["benchmark"]["series"],costs)
    return out
