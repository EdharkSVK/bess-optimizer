"""Indicative opportunity screens using paired historical counterfactuals."""
from collections import defaultdict
from typing import Literal
from zoneinfo import ZoneInfo

from functools import lru_cache

import numpy as np
from pydantic import Field

from .domain import Battery, Study
from .engine import optimize
from .btm import BtmRequest, Inputs, Size, evaluate
from .hybrid import utc_hours
from .profiles import HOUR, year_start


class ScreenRequest(Inputs):
    kind: Literal['BtM', 'PV + BESS', 'Standalone BESS']
    studyId: str | None = None
    load: float = Field(default=1000, gt=0)
    pv: float = Field(default=1, gt=0)
    power: float = Field(gt=0)
    duration: int = Field(ge=1, le=12)
    limit: float = Field(default=1, ge=0)
    buy: float = Field(default=150, ge=0)
    sell: float = Field(default=40, ge=0)
    hurdle: float = Field(ge=0)


def point(label, amount):
    return dict(label=label, value=float(amount))


def btm_screen(q, catalog, progress):
    years = catalog.years()[-3:]
    presets = [k for k in ("manufacturing-1", "manufacturing-2", "manufacturing-3")
               if (catalog.path / f"preset-{k}.json").exists()]
    profiles = {} if len(presets)==3 else catalog.loads()
    # Select distinct proxies by evening consumption share in the source UTC calendar.
    ordered = sorted(profiles, key=lambda s: profiles[s].reshape(-1, 24)[:, 17:23].sum() / profiles[s].sum())
    sites = presets if len(presets)==3 else [ordered[0], ordered[len(ordered)//2], ordered[-1]]
    size = Size(pvMWp=q.pv, batteryMW=q.power, batteryMWh=q.power*q.duration)
    request = BtmRequest(technology='industrial', annualLoadMWh=q.load, importTariff=q.buy,
                         exportTariff=q.sell, exportLimitMW=q.limit, sizes=[size])
    rows, pv_only = [], []
    for year in years:
        factor = catalog.pv('industrial', year)
        for site in sites:
            load = catalog.load_for(site, year, q.load)
            baseline = evaluate(request, Size(pvMWp=q.pv), year, load, factor)['netSavings']
            combined = evaluate(request, size, year, load, factor)['netSavings']
            rows.append(point(f'{year} · {site}', combined-baseline))
            pv_only.append(baseline)
            progress(dict(completed=len(rows), current=f'{year} · {site}'))
    low = min(rows, key=lambda row: row['value'])
    high = max(rows, key=lambda row: row['value'])
    question = (f"Battery uplift ranges from €{low['value']:,.0f} ({low['label']}) to €{high['value']:,.0f} "
                f"({high['label']}). Check the site's evening meter readings against these load proxies.")
    return rows, [point('PV savings vs grid', np.median(pv_only)),
                  point('Battery uplift over PV', np.median([r['value'] for r in rows]))], question, None


@lru_cache(maxsize=24)
def transition_limits(power, hours, limit):
    capacity = power * hours
    states = np.linspace(0, capacity, hours * 8 + 1)
    change = states[None, :] - states[:, None]
    eta = np.sqrt(.85)
    charge = np.maximum(change, 0) / eta
    output = np.maximum(-change, 0) * eta
    physical = (charge <= power + 1e-10) & (output <= min(power, limit) + 1e-10)
    return charge, output, physical, np.maximum(-change, 0) * 20


def daily_margin(prices, pv, power, hours, limit, *, standalone=False, curtailed_only=False):
    """Hourly dispatch in steps of one eighth of a rated power-hour, empty at both day boundaries."""
    charge, output, physical, wear = transition_limits(power, hours, limit)
    stored = np.full(len(charge), -np.inf)
    stored[0] = 0
    for price, gen in zip(prices, pv, strict=True):
        direct = min(gen, limit) if price > 0 else 0
        if standalone:
            cash = (output - charge) * price
            allowed = physical
        else:
            available = gen - direct if curtailed_only else gen
            allowed = physical & (charge <= available + 1e-10)
            pv_export = np.minimum(np.maximum(0, gen-charge), np.maximum(0, limit-output))
            cash = (output - direct) * price + pv_export * max(0, price)
        stored = np.max(np.where(allowed, stored[:, None] + cash - wear, -np.inf), axis=0)
    return float(stored[0])


def market_screen(q, catalog, study, progress):
    standalone = q.kind == 'Standalone BESS'
    zone = ZoneInfo(study.timezone)
    years = set(catalog.years()) if not standalone else set()
    daily = defaultdict(list)
    variants = defaultdict(list)
    if standalone:
        # Use the same day-ahead optimization and native product constraints as sizing.
        selected = Study(study.id, study.timezone, {d: {"daa": m["daa"]} for d,m in study.days.items()},
                         {**study.preview, "markets": ["daa"]})
        def daily_values(hours, offset):
            def report(update):
                progress(dict(current=f"{hours} h · {update['currentDate']}",
                              completed=offset+update["completedDays"]))
            battery = Battery(maxPowerMW=q.power, capacityMWh=q.power*hours,
                              roundtripEfficiency=.85, wearCostPerMWh=20)
            return {d["date"]: d["wearAdjustedMargin"] for d in optimize(selected, battery, report)["daily"]}
        base = daily_values(q.duration, 0)
        longer = daily_values(q.duration+1, len(base))
    for i, (date, markets) in enumerate(sorted(study.days.items())):
        if standalone:
            value = base[date]
            variants[f'{q.duration} h battery margin'].append(value)
            variants['Uplift from one extra hour'].append(longer[date] - value)
        else:
            prices = np.asarray(markets['daa'].prices).reshape(24, 4).mean(axis=1)
            stamps = utc_hours(date, zone)
            if not all(t.year in years for t in stamps):
                progress(dict(completed=i+1, current=date))
                continue
            pv = [catalog.pv('fixed', t.year)[(t-year_start(t.year))//HOUR]*q.pv for t in stamps]
            value = daily_margin(prices, pv, q.power, q.duration, q.limit)
            recovered = daily_margin(prices, pv, q.power, q.duration, q.limit, curtailed_only=True)
            variants['Charging from otherwise curtailed PV'].append(recovered)
            variants['Additional value from shifting exportable PV'].append(value-recovered)
            for limit in sorted({q.limit/2, q.limit + q.power} - {q.limit}):
                variants[f'Uplift at {limit:g} MW export limit'].append(daily_margin(prices, pv, q.power, q.duration, limit))
            progress(dict(completed=i+1, current=date))
        daily[date[:4]].append(value)
    if not daily:
        raise ValueError('No complete price days overlap the bundled Czech PV profiles.')
    rows = [point(f'{year} · {len(values)} days', np.mean(values)) for year, values in sorted(daily.items())]
    drivers = [point(label, np.mean(values)) for label, values in variants.items()]
    values = np.concatenate(list(daily.values()))
    if standalone:
        share = np.sort(values)[-10:].sum()/values.sum() if values.sum() > 0 else 0
        next_fact = (f'The best ten days contributed {share:.0%} of modelled margin. Check repeatability against a longer price history.'
                     if len(values) > 10 and values.sum() > 0 else 'Supply a longer price history to assess reliance on exceptional days.')
        if len(values) > 10 and share < .5:
            next_fact += ' Check achievable trading margin and the supplier price for the extra hour.'
    else:
        next_fact = ('Confirm the connection export limit and actual curtailment records.' if drivers[0]['value'] >= drivers[1]['value']
                     else 'Confirm the offtake contract permits shifting solar exports to higher-price hours.')
    if not standalone:
        for label, series in variants.items():
            if label.startswith('Uplift at') and (np.mean(series) > q.hurdle) != (np.mean(values) > q.hurdle):
                next_fact = f'{label} changes whether average battery uplift clears your hurdle. Verify the connection offer.'
                break
    return rows, drivers, next_fact, min(map(len, daily.values()))


def screen(q, catalog, study, progress):
    if q.kind == 'BtM':
        rows, drivers, next_fact, min_days = btm_screen(q, catalog, progress)
    else:
        rows, drivers, next_fact, min_days = market_screen(q, catalog, study, progress)
    passing = sum(r['value'] > q.hurdle + 1e-8 for r in rows)
    strength = 'Does not clear hurdle' if not passing else 'Above hurdle' if passing == len(rows) else 'Scenario dependent'
    return dict(rows=rows, drivers=drivers, nextFact=next_fact, strength=strength, passing=passing,
                minDaysPerYear=min_days)
