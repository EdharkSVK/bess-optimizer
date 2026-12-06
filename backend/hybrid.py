"""Sequential utility co-location at a single point of interconnection."""
from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime, timedelta
from math import sqrt
from typing import Literal
from zoneinfo import ZoneInfo

import numpy as np
import pyomo.environ as pyo
from pydantic import Field
from pyomo.opt import SolverStatus, TerminationCondition

from .btm import Inputs, stats, Costs, fixed_cost
from .evidence import model_files
from .domain import Battery, MARKETS
from .engine import CalculationError, close, solver_info, solver_path
from .profiles import HOUR, UTC, year_start

QUARTER = timedelta(minutes=15)
DURATION = 0.25


class HybridRequest(Inputs):
    studyId: str
    technology: Literal["fixed", "tracking"]
    pvMWp: float = Field(ge=0)
    importLimitMW: float = Field(ge=0)
    exportLimitMW: float = Field(ge=0)
    charging: Literal["pv", "pv_grid"] = "pv"
    studyMode: Literal["historical", "weather"] = "historical"
    priceYear: int | None = None
    battery: Battery
    costs: Costs | None = None


def utc_hours(day, zone):
    midnight = datetime.fromisoformat(day).replace(tzinfo=zone).astimezone(UTC)
    return [midnight + i * HOUR for i in range(24)]


def prepare_hybrid(request, study, catalog):
    if study.timezone != "Europe/Prague" or tuple(study.preview["markets"]) != MARKETS:
        raise ValueError("Utility PV + BESS requires DAA, IDA and IDC files in the Europe/Prague timezone.")
    years = catalog.years()
    if not years:
        raise ValueError("The Czech PV catalog is unavailable.")
    zone = ZoneInfo(study.timezone)
    by_year = defaultdict(list)
    for key in study.days:
        by_year[date.fromisoformat(key).year].append(key)
    coverage = []
    scenarios = {}

    def remember(weather_year, days, expected, missing):
        if days:
            scenarios[weather_year] = tuple(days)
            coverage.append(dict(year=weather_year, modelledDays=len(days), expectedDays=expected,
                                 excludedMarketDays=expected - len(days) - missing, excludedPvDays=missing,
                                 firstDate=days[0], lastDate=days[-1]))

    if request.studyMode == "weather":
        price_year = request.priceYear if request.priceYear is not None else max(by_year, default=0)
        if price_year not in by_year:
            raise ValueError("Select a price year with common complete delivery days.")
        # If a Czech delivery day touches UTC February 29 it must be excluded as a whole.
        days = [key for key in by_year[price_year]
                if all((t.month, t.day) != (2, 29) for t in utc_hours(key, zone))]
        for year in years:
            remember(year, days, (date(price_year + 1, 1, 1) - date(price_year, 1, 1)).days,
                     len(by_year[price_year]) - len(days))
    else:
        for year, keys in sorted(by_year.items()):
            days = [key for key in keys if all(t.year in years for t in utc_hours(key, zone))]
            remember(year, days, (date(year + 1, 1, 1) - date(year, 1, 1)).days, len(keys) - len(days))
    if not scenarios:
        raise ValueError("No common complete delivery days have both PV and all three market prices.")
    return scenarios, coverage


def pv_quarters(catalog, request, year, key, zone):
    result = []
    for stamp in utc_hours(key, zone):
        if request.studyMode == "weather":
            stamp = stamp.replace(year=year)
        index = (stamp - year_start(stamp.year)) // HOUR
        result.append(catalog.pv(request.technology, stamp.year)[index] * request.pvMWp)
    return np.repeat(result, 4)


def solve_hybrid_stage(request, market, data, pv, previous, previous_wear, solver,
                       initial_soc=0., storage=True):
    battery = request.battery
    pmax, capacity = (battery.maxPowerMW, battery.capacityMWh) if storage else (0., 0.)
    eta = sqrt(battery.roundtripEfficiency)
    n = len(pv)
    grid_limit = min(request.importLimitMW, pmax) if request.charging == "pv_grid" else 0
    export_limit = request.exportLimitMW
    model = pyo.ConcreteModel()
    model.q = pyo.RangeSet(0, n - 1)
    model.s = pyo.RangeSet(0, n)
    model.pv_to_battery = pyo.Var(model.q, bounds=lambda _, q: (0, min(pmax, float(pv[q]))))
    model.pv_export = pyo.Var(model.q, bounds=lambda _, q: (0, min(export_limit, float(pv[q]))))
    model.grid_to_battery = pyo.Var(model.q, bounds=(0, grid_limit))
    model.discharge = pyo.Var(model.q, bounds=(0, min(pmax, export_limit)))
    model.soc = pyo.Var(model.s, bounds=(0, capacity))
    model.soc[0].fix(initial_soc)
    model.soc[n].fix(0)
    model.battery_direction = pyo.Var(model.q, domain=pyo.Binary)
    model.charge = pyo.Expression(model.q, rule=lambda m, q: m.pv_to_battery[q] + m.grid_to_battery[q])
    model.export = pyo.Expression(model.q, rule=lambda m, q: m.pv_export[q] + m.discharge[q])
    model.net = pyo.Expression(model.q, rule=lambda m, q: m.export[q] - m.grid_to_battery[q])
    model.pv_balance = pyo.Constraint(model.q, rule=lambda m, q: m.pv_to_battery[q] + m.pv_export[q] <= float(pv[q]))
    model.charge_power = pyo.Constraint(model.q, rule=lambda m, q: m.charge[q] <= pmax * m.battery_direction[q])
    model.discharge_power = pyo.Constraint(model.q, rule=lambda m, q: m.discharge[q] <= pmax * (1 - m.battery_direction[q]))
    if grid_limit:
        model.grid_direction = pyo.Var(model.q, domain=pyo.Binary)
        model.import_power = pyo.Constraint(model.q, rule=lambda m, q: m.grid_to_battery[q] <= grid_limit * m.grid_direction[q])
        model.export_power = pyo.Constraint(model.q, rule=lambda m, q: m.export[q] <= export_limit * (1 - m.grid_direction[q]))
    else:
        model.export_power = pyo.Constraint(model.q, rule=lambda m, q: m.export[q] <= export_limit)
    model.soc_step = pyo.Constraint(model.q, rule=lambda m, q: m.soc[q + 1] == m.soc[q] + DURATION * (
        eta * m.charge[q] - m.discharge[q] / eta))
    if battery.maxCyclesPerDay is not None:
        limit = capacity * battery.maxCyclesPerDay
        model.days = pyo.RangeSet(0, (n - 1) // 96)
        model.charged_limit = pyo.Constraint(model.days, rule=lambda m, d:
            DURATION * eta * sum(m.charge[q] for q in range(d * 96, min((d + 1) * 96, n))) <= limit)
        model.discharged_limit = pyo.Constraint(model.days, rule=lambda m, d:
            DURATION / eta * sum(m.discharge[q] for q in range(d * 96, min((d + 1) * 96, n))) <= limit)
    hourly_blocks = getattr(data, "hourly_blocks", tuple(range(0, n, 4)) if data.product_minutes == 60 else ())
    if market == "daa" and hourly_blocks:
        model.hourly_commitment = pyo.Constraint(model.q, rule=lambda m, q: m.net[q] == m.net[q - q % 4]
                                                 if q % 4 and q - q % 4 in hourly_blocks else pyo.Constraint.Skip)
    wear_rate = battery.wearCostPerMWh * DURATION / eta
    model.wear = pyo.Expression(expr=wear_rate * sum(model.discharge.values()))
    model.objective = pyo.Objective(expr=sum(DURATION * data.prices[q] * (model.net[q] - float(previous[q]))
                                              for q in model.q) - model.wear + previous_wear,
                                      sense=pyo.maximize)
    result = solver.solve(model, timelimit=30, load_solutions=False)
    if result.solver.status != SolverStatus.ok or result.solver.termination_condition != TerminationCondition.optimal:
        raise CalculationError(f"GLPK did not finish optimally: {result.solver.termination_condition}.")
    model.solutions.load_from(result)

    def values(component):
        return np.array([pyo.value(value) for value in component.values()])

    pv_charge, pv_export = values(model.pv_to_battery), values(model.pv_export)
    grid, discharge, soc = values(model.grid_to_battery), values(model.discharge), values(model.soc)
    charge, export = pv_charge + grid, pv_export + discharge
    net = export - grid
    tol = 1e-6
    if (not np.isfinite(np.r_[pv_charge, pv_export, grid, discharge, soc]).all()
            or (np.r_[pv_charge, pv_export, grid, discharge, soc] < -tol).any()
            or (pv_charge + pv_export > pv + tol).any() or (grid > grid_limit + tol).any()
            or (export > export_limit + tol).any() or (np.minimum(grid, export) > tol).any()
            or (charge > pmax + tol).any() or (discharge > pmax + tol).any()
            or (np.minimum(charge, discharge) > tol).any() or (soc > capacity + tol).any()
            or abs(soc[0] - initial_soc) > tol or abs(soc[-1]) > tol
            or (abs(np.diff(soc) - DURATION * (eta * charge - discharge / eta)) > tol).any()):
        raise CalculationError("Hybrid physical flows, limits or state of charge did not reconcile.")
    if battery.maxCyclesPerDay is not None and any(
            max(charge[i:i+96].sum() * eta, discharge[i:i+96].sum() / eta) * DURATION > limit + tol
            for i in range(0, n, 96)):
        raise CalculationError("Hybrid daily throughput did not reconcile.")
    if market == "daa" and any((abs(net[i:i+4] - net[i]) > tol).any() for i in hourly_blocks):
        raise CalculationError("Hybrid day-ahead hourly commitment did not reconcile.")
    delta = net - previous
    buy, sell = np.maximum(-delta, 0), np.maximum(delta, 0)
    buy_close, sell_close = np.minimum(buy, np.maximum(previous, 0)), np.minimum(sell, np.maximum(-previous, 0))
    revenue = DURATION * delta * np.asarray(data.prices)
    wear = float(wear_rate * discharge.sum())
    gross = float(revenue.sum())
    close(gross - wear + previous_wear, pyo.value(model.objective),
          1e-5 + 1e-7 * abs(gross), "hybrid stage cash flow")
    return dict(net=net, wear=wear, pvCharge=pv_charge, pvExport=pv_export, gridCharge=grid, discharge=discharge,
                export=export, soc=soc, curtail=np.maximum(pv - pv_charge - pv_export, 0), gross=gross,
                trade=dict(price=data.prices, buy=buy - buy_close, sell=sell - sell_close, buyToClose=buy_close,
                           sellToClose=sell_close, revenue=revenue))


def hybrid_day(request, markets, pv, solver, day, detail=False):
    previous, wear = np.zeros(len(pv)), 0.
    stages = {}
    for market in MARKETS:
        try:
            stage = solve_hybrid_stage(request, market, markets[market], pv, previous, wear, solver)
        except Exception as exc:
            raise CalculationError(f"{day} / {market.upper()}: {exc}") from exc
        previous, wear = stage["net"], stage["wear"]
        stages[market] = stage
    totals = {market: stage["gross"] for market, stage in stages.items()}
    final = stages[MARKETS[-1]]
    metrics = dict(marketRevenue=totals, gross=sum(totals.values()), wear=wear,
                   margin=sum(totals.values()) - wear, pvMWh=float(pv.sum() * DURATION))
    for flow in ("pvCharge", "pvExport", "gridCharge", "discharge", "export", "curtail"):
        metrics[flow + "MWh"] = float(final[flow].sum() * DURATION)
    if not detail:
        return metrics
    start = datetime.fromisoformat(day).replace(tzinfo=ZoneInfo("Europe/Prague")).astimezone(UTC)
    rows = []
    for i in range(len(pv)):
        row = dict(datetime=(start + i * QUARTER).isoformat(), pvMW=float(pv[i]), socMWh=float(final["soc"][i + 1]))
        row.update({flow + "MW": float(final[flow][i]) for flow in ("pvCharge", "pvExport", "gridCharge",
                                                                  "discharge", "export", "curtail")})
        for market, stage in stages.items():
            row.update({f"{market}_{field}": float(values[i]) for field, values in stage["trade"].items()})
        rows.append(row)
    return {"metrics": metrics, "rows": rows}


def new_solver():
    solver_info()
    return pyo.SolverFactory("glpk", executable=solver_path())


def consecutive_blocks(keys):
    blocks = []
    for key in sorted(keys):
        if not blocks or date.fromisoformat(key) - date.fromisoformat(blocks[-1][-1]) != timedelta(days=1):
            blocks.append([])
        blocks[-1].append(key)
    return blocks


def rolling_days(request, study, catalog, year, keys, solver, storage=True, initial_soc=0.):
    """Only first-day trades settle. The tail is provisional at every stage."""
    from types import SimpleNamespace
    zone = ZoneInfo(study.timezone)
    for block_index, block in enumerate(consecutive_blocks(keys)):
        if block_index:
            initial_soc = 0.
        for index, key in enumerate(block):
            window = block[index:index + 2]
            pv = np.concatenate([pv_quarters(catalog, request, year, day, zone) for day in window])
            previous, wear, stages = np.zeros(len(pv)), 0., {}
            for market in MARKETS:
                prices = tuple(p for day in window for p in study.days[day][market].prices)
                hourly = tuple(i * 96 + q for i, day in enumerate(window)
                               if study.days[day][market].product_minutes == 60 for q in range(0, 96, 4))
                data = SimpleNamespace(prices=prices, product_minutes=15, hourly_blocks=hourly)
                try:
                    stage = solve_hybrid_stage(request, market, data, pv, previous, wear, solver,
                                               initial_soc=initial_soc, storage=storage)
                except Exception as exc:
                    raise CalculationError(f"{key} / {market.upper()}: {exc}") from exc
                previous, wear = stage['net'], stage['wear']
                stages[market] = stage
            final = stages[MARKETS[-1]]
            committed_wear = float(final['discharge'][:96].sum() * DURATION /
                                   sqrt(request.battery.roundtripEfficiency) * request.battery.wearCostPerMWh)
            market_revenue = {m: float(stages[m]['trade']['revenue'][:96].sum()) for m in MARKETS}
            metrics = dict(marketRevenue=market_revenue, gross=sum(market_revenue.values()), wear=committed_wear,
                           margin=sum(market_revenue.values()) - committed_wear,
                           pvMWh=float(pv[:96].sum() * DURATION),
                           cycles=float(final['discharge'][:96].sum() * DURATION /
                                        sqrt(request.battery.roundtripEfficiency) / request.battery.capacityMWh))
            for flow in ('pvCharge', 'pvExport', 'gridCharge', 'discharge', 'export', 'curtail'):
                metrics[flow + 'MWh'] = float(final[flow][:96].sum() * DURATION)
            start = datetime.fromisoformat(key).replace(tzinfo=zone).astimezone(UTC)
            rows = []
            for i in range(96):
                row = dict(datetime=(start + i * QUARTER).isoformat(), pvMW=float(pv[i]),
                           socStartMWh=float(final['soc'][i]), socMWh=float(final['soc'][i+1]))
                row.update({flow + 'MW': float(final[flow][i]) for flow in
                            ('pvCharge', 'pvExport', 'gridCharge', 'discharge', 'export', 'curtail')})
                for market, stage in stages.items():
                    row.update({f'{market}_{field}': float(values[i]) for field, values in stage['trade'].items()})
                rows.append(row)
            initial_soc = float(final['soc'][96])
            yield key, metrics, rows


def run_hybrid_detail(request, study, catalog, year, keys, target, storage=True, initial_soc=None):
    block = next(b for b in consecutive_blocks(keys) if target in b)
    if initial_soc is not None:
        block = block[block.index(target):block.index(target) + 2]
    for key, metrics, rows in rolling_days(request, study, catalog, year, block, new_solver(), storage,
                                         initial_soc=initial_soc or 0.):
        if key == target:
            return dict(metrics=metrics, rows=rows,
                        socBoundaries=[rows[0]['socStartMWh']] + [r['socMWh'] for r in rows])


def run_hybrid(request, study, catalog, scenarios, coverage, progress):
    solver = new_solver()
    complete, cases = 0, []
    for storage, label in ((False, 'PV only'), (True, 'PV + BESS')):
        results = []
        for year, keys in scenarios.items():
            result = dict(year=year, dates=list(keys), marketRevenue=dict.fromkeys(MARKETS, 0.), initialSocByDate={})
            for key, daily, _rows in rolling_days(request, study, catalog, year, keys, solver, storage):
                result['initialSocByDate'][key] = _rows[0]['socStartMWh']
                for metric, value in daily.items():
                    if metric == 'marketRevenue':
                        for market, revenue in value.items():
                            result[metric][market] += revenue
                    else:
                        result[metric] = result.get(metric, 0.) + value
                complete += 1
                progress(dict(completed=complete, current=f'{label} · {year} · {key}'))
            from types import SimpleNamespace
            size = SimpleNamespace(pvMWp=request.pvMWp,
                batteryMW=request.battery.maxPowerMW if storage else 0.,
                batteryMWh=request.battery.capacityMWh if storage else 0.)
            capex, opex = fixed_cost(size, request.costs)
            expected = next(c['expectedDays'] for c in coverage if c['year'] == year)
            result.update(annualizedCapex=capex, fixedOpex=opex,
                allocatedProjectCost=(capex + opex) * len(keys) / expected,
                netMargin=result['margin'] - (capex + opex) * len(keys) / expected)
            results.append(result)
        cases.append(dict(label=label, years=results, margin=stats([r['margin'] for r in results]),
                          netMargin=stats([r['netMargin'] for r in results])))
    differences = [dict(year=b['year'], margin=b['margin'] - a['margin'])
                   for a, b in zip(cases[0]['years'], cases[1]['years'], strict=True)]
    net_differences = [b['netMargin'] - a['netMargin'] for a, b in zip(cases[0]['years'], cases[1]['years'], strict=True)]
    return dict(years=cases[1]['years'], margin=cases[1]['margin'], cases=cases, costsIncluded=request.costs is not None,
                incrementalBatteryNet=stats(net_differences),
                incrementalBattery=dict(years=differences, margin=stats([d['margin'] for d in differences])),
                coverage=coverage, mode=request.studyMode,
                setup=request.model_dump(exclude={'studyId', 'priceYear'}),
                priceYear=int(coverage[0]['firstDate'][:4]) if request.studyMode == 'weather' else None,
                assumptions=dict(modelVersion='screening-2.0', horizonHours=48, committedHours=24,
                    boundary='Empty at start/end of each continuous block; carry SOC between committed days.',
                    foresight='Each stage knows its own next 48 hours of historical prices. Tail trades are provisional.',
                    blocks={str(y): consecutive_blocks(k) for y, k in scenarios.items()},
                    currency='EUR', annualized=False),
                provenance=dict(modelFiles=model_files(), priceFiles=study.preview.get('files', []), pvSource=catalog.metadata()['pvSource'], solver=solver_info(),
                    pvFiles={str(y): __import__('hashlib').sha256(catalog.pv_path(request.technology, y).read_bytes()).hexdigest()
                             for y in catalog.years()}))
