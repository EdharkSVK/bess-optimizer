"""Hourly behind-the-meter dispatch and annual scenario economics."""
from __future__ import annotations

from calendar import isleap
from datetime import timedelta
from functools import lru_cache
from math import ceil, sqrt
from typing import Literal
from zoneinfo import ZoneInfo

import numpy as np
from pydantic import BaseModel, ConfigDict, Field, model_validator
from scipy.optimize import linprog
from scipy.sparse import coo_matrix, diags, eye, hstack, vstack

from .domain import Battery
from .economics import annuity, battery_investment, battery_opex, recommendation
from .engine import CalculationError
from .profiles import HOUR, year_start


class Inputs(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Size(Inputs):
    pvMWp: float = Field(gt=0)
    batteryMW: float = Field(default=0, ge=0)
    batteryMWh: float = Field(default=0, ge=0)

    @model_validator(mode="after")
    def battery_dimensions(self):
        if (self.batteryMW == 0) != (self.batteryMWh == 0):
            raise ValueError("Set both battery dimensions to zero for PV only, or both positive.")
        return self


class SolarSearch(Inputs):
    targetPercent: float = Field(default=95, ge=1, le=100)
    unit: Literal["MW", "%"] = "%"
    limit: float = Field(gt=0, le=1e6)
    step: float = Field(ge=.000001, le=1e6)
    durations: list[float] = Field(min_length=1, max_length=24)
    budget: float | None = Field(default=None, ge=0, le=1e12)
    refine: bool = False
    adaptive: bool = False
    powerBlockKW: float | None = Field(default=None, ge=.001, le=1e9)
    energyBlockKWh: float | None = Field(default=None, ge=.001, le=1e9)

    @model_validator(mode="after")
    def check_grid(self):
        if bool(self.powerBlockKW) != bool(self.energyBlockKWh):
            raise ValueError("Provide both power and energy block sizes.")
        if self.refine and self.adaptive:
            raise ValueError("Choose one search method.")
        if self.step > self.limit or self.count > 24:
            raise ValueError("Choose a step within the maximum for up to 24 power levels.")
        if len(set(self.durations)) != len(self.durations) or not all(.01 <= h <= 168 for h in self.durations):
            raise ValueError("Choose distinct durations between 0.01 and 168 hours.")
        return self

    @property
    def count(self):
        return max(1, ceil(self.limit / self.step - 1e-10))


class Costs(Inputs):
    existingPV: bool = False
    connection: float = Field(default=0, ge=0)
    fixed: float = Field(default=0, ge=0)
    pvCapexPerMWp: float = Field(ge=0)
    batteryCapexPerMW: float = Field(ge=0)
    batteryCapexPerMWh: float = Field(ge=0)
    pvOpexPerMWpYear: float = Field(ge=0)
    batteryOpexPerMWhYear: float = Field(ge=0)
    pvLifeYears: int = Field(gt=0, le=100)
    batteryLifeYears: int = Field(gt=0, le=100)
    discountRate: float = Field(ge=0, le=1)


class PVPlan(Inputs):
    goal: Literal["solar", "staged", "joint"]
    limit: float = Field(gt=0, le=1e6)
    step: float = Field(gt=0, le=1e6)

    @model_validator(mode="after")
    def check_range(self):
        if self.step > self.limit or self.limit/self.step > 24 + 1e-10:
            raise ValueError("Choose up to 24 PV levels within the site limit.")
        return self


class BtmRequest(Inputs):
    pvPlan: PVPlan | None = None
    pvProfileId: str | None = None
    loadProfileId: str | None = None
    rescaleLoad: bool = False
    technology: Literal["residential", "industrial"]
    annualLoadMWh: float = Field(gt=0)
    importTariff: float = Field(ge=0)
    exportTariff: float = Field(ge=0)
    exportLimitMW: float | None = Field(default=None, ge=0)
    battery: Battery = Field(default_factory=Battery)
    search: SolarSearch | None = None
    mode: Literal["manual", "sizing"] = "manual"
    sizes: list[Size] = Field(min_length=1, max_length=12)
    costs: Costs | None = None
    years: list[int] | None = Field(default=None, min_length=1, max_length=10)
    sites: list[str] | None = Field(default=None, min_length=1, max_length=30)

    @model_validator(mode="after")
    def mode_inputs(self):
        if self.pvPlan and (not self.search or not self.costs or self.costs.existingPV):
            raise ValueError("PV sizing needs new PV costs and a search. Lock existing PV for battery sizing.")
        if self.mode == "manual" and len(self.sizes) != 1:
            raise ValueError("Manual mode requires exactly one size.")
        if self.search and self.mode != "manual":
            raise ValueError("Auto sizing requires one fixed PV capacity.")
        if (self.search or self.mode == "sizing") and self.costs is None:
            raise ValueError("Sizing requires project cost assumptions.")
        return self


def fixed_cost(size, costs):
    if costs is None:
        return 0.0, 0.0

    pv_capex = 0 if costs.existingPV else size.pvMWp * costs.pvCapexPerMWp
    power, energy = ((size.batteryMW, size.batteryMWh) if isinstance(size, Size)
                     else (size.battery.maxPowerMW, size.battery.capacityMWh))
    capital = battery_capital(power, energy, costs)
    opex = size.pvMWp * costs.pvOpexPerMWpYear + battery_opex(energy, costs.fixed, costs.batteryOpexPerMWhYear)
    return (pv_capex * annuity(costs.discountRate, costs.pvLifeYears)
            + capital * annuity(costs.discountRate, costs.batteryLifeYears)), opex


def battery_capital(mw, mwh, costs):
    return battery_investment(mw, mwh, costs.batteryCapexPerMW / 1000, costs.batteryCapexPerMWh / 1000,
                              costs.connection)


@lru_cache(maxsize=12)
def dispatch_matrices(year, hours, eta, daily_limit):
    identity = eye(hours, format="csr")
    soc = diags([np.ones(hours), -np.ones(hours)], [1, 0], shape=(hours, hours + 1), format="csr")
    balance = hstack([-eta * identity, identity / eta, 0 * identity, soc], format="csr")
    surplus_use = hstack([identity, 0 * identity, identity, 0 * soc], format="csr")
    if not daily_limit:
        return balance, surplus_use, None
    zone = ZoneInfo("Europe/Prague")
    days = np.array([(year_start(year) + i * HOUR).astimezone(zone).date().toordinal() for i in range(hours)])
    group = coo_matrix((np.ones(hours), (days - days[0], np.arange(hours))),
                       shape=(days[-1] - days[0] + 1, hours)).tocsr()
    zero = 0 * group
    caps = vstack([hstack([eta * group, zero, zero, hstack([zero, zero[:, :1]])]),
                   hstack([zero, group / eta, zero, hstack([zero, zero[:, :1]])])], format="csr")
    return balance, vstack([surplus_use, caps], format="csr"), group


def dispatch(year, load, pv, battery, import_tariff, export_tariff, export_limit=None):
    direct = np.minimum(load, pv)
    surplus, deficit = pv - direct, load - direct
    export_max = np.minimum(surplus, export_limit) if export_limit is not None else surplus
    hours = len(load)
    if battery is None or battery.maxCyclesPerDay == 0 or not surplus.any() or not deficit.any():
        return direct, np.zeros(hours), np.zeros(hours), export_max, np.zeros(hours + 1)
    eta = sqrt(battery.roundtripEfficiency)
    if import_tariff <= battery.wearCostPerMWh / eta:
        return direct, np.zeros(hours), np.zeros(hours), export_max, np.zeros(hours + 1)
    eq, ub, days = dispatch_matrices(year, hours, eta, battery.maxCyclesPerDay is not None)
    charge_limit = np.minimum(surplus, battery.maxPowerMW)
    discharge_limit = np.minimum(deficit, battery.maxPowerMW)
    soc_limit = np.full(hours + 1, battery.capacityMWh)
    soc_limit[[0, -1]] = 0
    cap = battery.capacityMWh * (battery.maxCyclesPerDay or 0)
    ub_rhs = np.r_[surplus, np.full(2 * days.shape[0], cap)] if days is not None else surplus
    objective = np.repeat([0, battery.wearCostPerMWh / eta - import_tariff, -export_tariff, 0],
                          [hours, hours, hours, hours + 1])
    result = linprog(objective, A_eq=eq, b_eq=np.zeros(hours), A_ub=ub, b_ub=ub_rhs,
                     bounds=np.column_stack((np.zeros(4 * hours + 1),
                                             np.r_[charge_limit, discharge_limit, export_max, soc_limit])),
                     method="highs", options={"time_limit": 60})
    if not result.success:
        raise CalculationError(f"Hourly BtM dispatch failed in {year}: {result.message}")
    charge, discharge, export, soc = np.split(result.x, [hours, 2 * hours, 3 * hours])
    # At a zero export tariff, sell all otherwise unused exportable PV.
    export = np.minimum(np.maximum(surplus - charge, 0), export_max)
    tol = 1e-6
    if (not np.isfinite(result.x).all() or min(result.x) < -tol
            or (charge > charge_limit + tol).any() or (discharge > discharge_limit + tol).any()
            or (soc > soc_limit + tol).any() or (abs(np.diff(soc) - eta * charge + discharge / eta) > tol).any()
            or (charge + export > surplus + tol).any() or (np.minimum(charge, discharge) > tol).any()
            or (days is not None and ((days @ (eta * charge) > cap + tol).any()
                                     or (days @ (discharge / eta) > cap + tol).any()))):
        raise CalculationError(f"Physical BtM dispatch did not reconcile in {year}.")
    final_cost = (battery.wearCostPerMWh / eta - import_tariff) * discharge.sum() - export_tariff * export.sum()
    if abs(final_cost - result.fun) > 1e-5 + 1e-7 * abs(result.fun):
        raise CalculationError(f"BtM cash flow did not reconcile in {year}.")
    return direct, charge, discharge, export, soc


def candidate_sizes(request):
    if request.mode == "manual":
        size = request.sizes[0]
        variants = [("PV only", Size(pvMWp=size.pvMWp))]
        if size.batteryMW:
            variants.append(("PV + BESS", size))
        return [("Grid only", None), *variants]
    return [("Grid only", None), *((f"Candidate {i + 1}", size) for i, size in enumerate(request.sizes))]


def evaluate(request, size, year, load, factor, detail=False, average_day=None, earnings_curves=None):
    pv = factor * size.pvMWp if size else np.zeros_like(load)
    battery = (request.battery.model_copy(update={"capacityMWh": size.batteryMWh, "maxPowerMW": size.batteryMW})
               if size and size.batteryMW else None)
    direct, charge, discharge, export, soc = dispatch(year, load, pv, battery, request.importTariff,
                                                      request.exportTariff, request.exportLimitMW)
    grid = np.maximum(load - direct - discharge, 0)
    curtail = np.maximum(pv - direct - charge - export, 0)
    eta = sqrt(battery.roundtripEfficiency) if battery else 1.0
    wear_rate = battery.wearCostPerMWh if battery else 0.0
    internal_discharge = discharge.sum() / eta
    wear = internal_discharge * wear_rate
    capex, opex = fixed_cost(size, request.costs) if size else (0.0, 0.0)
    baseline = request.annualLoadMWh * request.importTariff
    imported = grid.sum() if size else request.annualLoadMWh
    exported = export.sum()
    bill, receipts = imported * request.importTariff, exported * request.exportTariff
    # Value the energy serving the load directly so large grid bills cannot round away savings.
    avoided_import = direct + discharge
    import_savings = avoided_import.sum() * request.importTariff
    # Value storage against an equal-PV site, even when it is absent from the candidate list.
    benefit = 0.
    if battery:
        surplus = np.maximum(pv - direct, 0)
        pv_exports = surplus if request.exportLimitMW is None else np.minimum(surplus, request.exportLimitMW)
        pv_capital, pv_opex = fixed_cost(Size(pvMWp=size.pvMWp), request.costs)
        benefit = (discharge.sum() * request.importTariff + (exported - pv_exports.sum()) * request.exportTariff
                   - wear - (capex - pv_capital) - (opex - pv_opex))
    metrics = dict(batteryBenefit=benefit, directMWh=direct.sum(), batteryToLoadMWh=discharge.sum(), pvChargeMWh=charge.sum(),
                   baselineBill=baseline, importCost=bill, exportReceipts=receipts, wear=wear,
                   annualizedCapex=capex, fixedOpex=opex, netSavings=import_savings + receipts - wear - capex - opex,
                   peakImportMW=grid.max(), peakExportMW=export.max(), importedMWh=imported,
                   exportedMWh=exported, pvMWh=pv.sum(), curtailedMWh=curtail.sum(),
                   cycles=internal_discharge / battery.capacityMWh if battery else 0.0)
    metrics = {key: float(value) for key, value in metrics.items()}
    if average_day is not None:
        for key, values in (("loadMW", load), ("pvToLoadMW", direct), ("pvChargeMW", charge),
                            ("batteryToLoadMW", discharge), ("exportMW", export)):
            # Average each complete scenario by UTC hour, then weight scenarios equally.
            average_day[key] += values.reshape(-1, 24).mean(axis=0)
    if earnings_curves is not None:
        hourly_savings = avoided_import * request.importTariff + export * request.exportTariff - discharge * wear_rate / eta
        daily_savings = hourly_savings.reshape(-1, 24).sum(axis=1)
        cumulative = np.cumsum(daily_savings - (capex + opex) / len(daily_savings))
        # Keep the end of the cumulative series identical to the annual result.
        cumulative[-1] = metrics["netSavings"]
        earnings_curves.append(cumulative)
    if detail:
        start = year_start(year)
        return {"metrics": metrics, "rows": [
            dict(datetime=(start + hour * HOUR).isoformat(), loadMW=float(l), pvMW=float(p),
                 pvToLoadMW=float(a), pvChargeMW=float(c), batteryToLoadMW=float(d), importMW=float(g),
                 exportMW=float(e), curtailMW=float(k), socMWh=float(soc[hour + 1]))
            for hour, (l, p, a, c, d, g, e, k) in enumerate(zip(load, pv, direct, charge, discharge, grid, export, curtail))
        ]}
    return metrics


def stats(values):
    return {"mean": float(np.mean(values)), "median": float(np.median(values)),
            "min": float(np.min(values)), "max": float(np.max(values))}


def earnings_summary(curves, scenarios, years):
    anchor_year = next((year for year in years if isleap(year)), years[0])
    start = year_start(anchor_year)
    day_count = 365 + isleap(anchor_year)
    # Carry the last cumulative value through February 29 in non-leap scenarios.
    aligned = np.stack([curve if len(curve) == day_count else np.insert(curve, 59, curve[58]) for curve in curves])
    daily = [
        dict(date=(start + timedelta(days=index)).strftime("%m-%d"),
             min=float(low), median=float(middle), max=float(high))
        for index, (low, middle, high) in enumerate(zip(aligned.min(axis=0), np.median(aligned, axis=0),
                                                        aligned.max(axis=0), strict=True))
    ]
    yearly = []
    for year in years:
        values = [row["netSavings"] for row in scenarios if row["year"] == year]
        yearly.append(dict(year=year, min=min(values), median=float(np.median(values)), max=max(values)))
    return {"daily": daily, "yearly": yearly}


def run_btm(request, catalog, years, sites, progress):
    candidates = candidate_sizes(request)
    results = [dict(label=label, size=size.model_dump() if size else None, scenarios=[]) for label, size in candidates]
    profiles_by_candidate = [
        {key: np.zeros(24) for key in ("loadMW", "pvToLoadMW", "pvChargeMW", "batteryToLoadMW", "exportMW")}
        for _ in candidates
    ]
    earnings_by_candidate = [[] for _ in candidates]
    complete = 0
    for year in years:
        factor = catalog.pv(request.technology, year)
        for site in sites:
            load = catalog.load_for(site, year, request.annualLoadMWh)
            for index, (_, size) in enumerate(candidates):
                metrics = evaluate(request, size, year, load, factor, average_day=profiles_by_candidate[index],
                                   earnings_curves=earnings_by_candidate[index])
                results[index]["scenarios"].append(dict(year=year, site=site, **metrics))
            complete += 1
            progress({"completed": complete, "current": f"{year} · {site}"})
    for result, profile, curves in zip(results, profiles_by_candidate, earnings_by_candidate, strict=True):
        scenarios = result["scenarios"]
        result["summary"] = {metric: stats([row[metric] for row in scenarios])
                             for metric in scenarios[0] if metric not in ("year", "site")}
        result["averageDay"] = [
            {key: float(values[hour] / len(scenarios)) for key, values in profile.items()}
            for hour in range(24)
        ]
        result["earnings"] = earnings_summary(curves, scenarios, years)
    cells = []
    for i, (_, size) in enumerate(candidates):
        pv = size.pvMWp if size else 0
        power = size.batteryMW if size else 0
        energy = size.batteryMWh if size else 0
        capex = 0.
        if size and request.costs:
            capex = battery_capital(power, energy, request.costs)
            if not request.costs.existingPV:
                capex += pv * request.costs.pvCapexPerMWp
        cells.append(dict(id=i, tested=True, eligible=True, pv=pv, mw=power, mwh=energy,
                          projectCapex=capex, net=results[i]["summary"]["netSavings"]["median"]))
    ranking = [c["id"] for c in sorted(cells, key=lambda c: (-c["net"], c["projectCapex"],
                                                          c["pv"], c["mw"], c["mwh"], c["id"]))]
    decision = (recommendation(cells, "Median annual net savings", "Grid only", project=True)
                if request.costs and request.mode == "sizing" else None)
    return {"candidates": results, "ranking": ranking, "recommendation": decision,
            "scenarioCount": len(years) * len(sites),
            "years": list(years), "sites": list(sites), "costsIncluded": request.costs is not None,
            "setup": request.model_dump(exclude={"sizes", "years", "sites", "battery"}),
            "battery": request.battery.model_dump(exclude={"maxPowerMW", "capacityMWh"})}


def continuous_size(request, year, load, factor, max_power):
    """Single site-year only. Append MW and usable MWh to the hourly dispatch LP."""
    b, c, search = request.battery, request.costs, request.search
    if search.budget is not None and search.budget < c.connection:
        return 0., 0., 0.
    n = len(load)
    pv = factor * request.sizes[0].pvMWp
    surplus, deficit = np.maximum(0, pv-load), np.maximum(0, load-pv)
    exports = surplus if request.exportLimitMW is None else np.minimum(request.exportLimitMW, surplus)
    eta = sqrt(b.roundtripEfficiency)
    factor = annuity(c.discountRate, c.batteryLifeYears)
    eq, ub, days = dispatch_matrices(year, n, eta, b.maxCyclesPerDay is not None)
    # Same column order as dispatch. Replace each fixed design bound with a variable.
    extra = np.zeros((ub.shape[0], 2))
    if days is not None:
        extra[n:, 1] = -b.maxCyclesPerDay
    col = 4*n + 1
    rows = np.arange(3*n + 1)
    physical = np.r_[np.arange(2*n), np.arange(3*n, col)]
    design = np.r_[np.full(2*n, col), np.full(n+1, col+1)]
    links = coo_matrix((np.r_[np.ones(len(rows)), -np.ones(len(rows))],
                        (np.r_[rows, rows], np.r_[physical, design])), shape=(len(rows), col+2))
    limits = [[min(search.durations), -1], [-max(search.durations), 1]]
    rhs = [0., 0.]
    if search.budget is not None:
        limits.append([c.batteryCapexPerMW, c.batteryCapexPerMWh])
        rhs.append(search.budget - c.connection)
    a = vstack([hstack([ub, coo_matrix(extra)]), links,
                hstack([coo_matrix((len(rhs), col)), coo_matrix(limits)])], format="csr")
    obj = np.repeat([0, b.wearCostPerMWh/eta - request.importTariff, -request.exportTariff, 0],
                    [n, n, n, n+1])
    soc = np.full(n+1, np.inf)
    soc[[0, -1]] = 0
    bounds = np.r_[surplus, deficit, exports, soc, max_power, max_power * max(search.durations)]
    result = linprog(np.r_[obj, factor*c.batteryCapexPerMW,
                           factor*c.batteryCapexPerMWh+c.batteryOpexPerMWhYear],
                     A_eq=hstack([eq, coo_matrix((n, 2))]), b_eq=np.zeros(n), A_ub=a,
                     b_ub=np.r_[surplus, np.zeros(ub.shape[0]-n+len(rows)), rhs],
                     bounds=np.column_stack([np.zeros(col+2), bounds]),
                     options={"time_limit": 60}, method="highs")
    if not result.success:
        raise CalculationError(f"Continuous BtM sizing failed. {result.message}")
    # Subtract the equal-PV export baseline, then charge fixed build costs once.
    net = -result.fun - exports.sum()*request.exportTariff - c.connection*factor - c.fixed
    p, e = map(float, result.x[-2:])
    return p, e, max(0., float(net))
