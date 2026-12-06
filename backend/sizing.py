"""Deterministic bounded sizing; scores use the unchanged hourly BtM model."""
from __future__ import annotations

from itertools import product
from math import isclose, isfinite
from time import monotonic

import numpy as np

from .btm import SearchBounds, Size
from .engine import CalculationError

ALGORITHM = 'bounded-multiscale-refine-2-v2'
MAX_DESIGNS = 192


def economic_rank(savings, fixed, size):
    # Sub-micro-euro solver noise must not select a larger free inverter.
    capacities = tuple(size[k] for k in ('pvMWp', 'batteryMW', 'batteryMWh')) if size else (0, 0, 0)
    return (-round(savings, 6), round(fixed, 6), *capacities)


def bounded_search(bounds, score, *, demand_bounds=None):
    """Search full bounds and demand scale, then refine both design categories.

    Keys are fractions of the outer bounds, rounded at 1e-12 to deduplicate
    arithmetic paths. Even at the largest allowed bounds, resolution is at
    most 1e-8 MWh; these keys do not round away supported small systems.
    """
    tested, cache = [], {}
    maxima = (bounds.maxPvMWp, bounds.maxBatteryMW, bounds.maxBatteryMWh)
    demand = demand_bounds or bounds
    scale = tuple(min(outer, inner) / outer for outer, inner in zip(maxima,
        (demand.maxPvMWp, demand.maxBatteryMW, demand.maxBatteryMWh)))

    def test(key, phase):
        p, w, e = (round(min(1., max(0., v)), 12) for v in key)
        key = (0, 0, 0) if not p else (p, 0, 0) if not w or not e else (p, w, e)
        if key not in cache:
            if key[1]:
                # This same-PV alternative must remain eligible for PV ranking.
                test((p, 0, 0), 'PV-only paired size')
            if len(tested) >= MAX_DESIGNS:
                raise CalculationError('Sizing search exceeded its design budget.')
            size = Size(**dict(zip(('pvMWp', 'batteryMW', 'batteryMWh'),
                                   (v * cap for v, cap in zip(key, maxima))))) if key[0] else None
            data = score(size, phase)
            if not all(isfinite(data[k]) for k in ('medianNetSavings', 'annualFixedCost')):
                raise CalculationError('Non-finite sizing economics; check consumption and cost assumptions.')
            cache[key] = len(tested)
            tested.append(dict(size=size.model_dump() if size else None, phase=phase, **data))
        return cache[key]

    def rank(index):
        row = tested[index]
        return economic_rank(row['medianNetSavings'], row['annualFixedCost'], row['size'])

    def best(storage, *, include_zero=False):
        return min((i for key, i in cache.items() if bool(key[1]) == storage
                    and (include_zero or key[0] > 0)), key=rank)

    for p in range(33):
        test((p / 32, 0, 0), 'PV-only full range')
    for p in range(1, 17):
        test((scale[0] * p / 16, 0, 0), 'PV-only demand range')
    for round_number in (1, 2):
        center = tested[best(False, include_zero=True)]['size']
        center_p = center['pvMWp'] / maxima[0] if center else 0.
        points = sorted(key[0] for key in cache if not key[1])
        lower = max((p for p in points if p < center_p - 1e-12), default=0.)
        upper = min((p for p in points if p > center_p + 1e-12), default=1.)
        pv_step = (upper - lower) / 8
        for i in range(9):
            test((lower + i * pv_step, 0, 0), f'PV-only refinement {round_number}/2')
    for key in product((.25, .5, 1.), repeat=3):
        test(key, 'PV + BESS coarse grid')
    for key in product((.0625, .25, 1.), repeat=3):
        test(tuple(v * cap for v, cap in zip(key, scale)), 'PV + BESS demand range')
    center = next(key for key, index in cache.items() if index == best(True))
    # A small winner gets small offsets, irrespective of oversized outer caps.
    within_demand_scale = all(c <= s for c, s in zip(center, scale))
    refinement_scale = scale if within_demand_scale else (1, 1, 1)
    steps = tuple(min(cap / 4, c / 2) for cap, c in zip(refinement_scale, center))
    for round_number in (1, 2):
        winner = best(True)
        center = next(key for key, index in cache.items() if index == winner)
        local_steps = tuple(step / 2 ** (round_number - 1) for step in steps)
        for delta in product(*[(-step, 0, step) for step in local_steps]):
            test(tuple(c + d for c, d in zip(center, delta)), f'Refinement {round_number}/2')
    return dict(tested=tested, pvOnly=best(False), pvBess=best(True),
                pvOnlyStepMWp=pv_step * maxima[0],
                localSteps=dict(zip(('pvMWp', 'batteryMW', 'batteryMWh'),
                                    (step * cap for step, cap in zip(local_steps, maxima)))))


def automatic_bounds(request, prepared):
    """Screening ranges from actual demand/yield, never physical feasibility."""
    yield_mwh = float(np.median([factor.sum() for _, factor in prepared.values()]))
    if not isfinite(yield_mwh) or yield_mwh <= 0:
        raise CalculationError('Automatic sizing needs a positive annual PV yield.')
    peak_load = max(float(load.max()) for load, _ in prepared.values())
    return SearchBounds(maxPvMWp=min(1000, max(.000001, 2 * request.annualLoadMWh / yield_mwh)),
        maxBatteryMW=min(1000, max(.000001, 2 * peak_load)),
        maxBatteryMWh=min(10000, max(.000001, 2 * request.annualLoadMWh / 365.25)))


def run_automatic(request, catalog, years, sites, progress):
    from .btm import evaluate, fixed_cost, load_for, run_btm, stats
    if len(sites) != 1:
        raise ValueError('Automatic sizing requires exactly one load profile.')
    started = monotonic()
    prepared = {(year, site): (load_for(request, catalog, site, year), catalog.pv(request.technology, year))
                for year in years for site in sites}
    demand_bounds = automatic_bounds(request, prepared)
    bounds = request.search or demand_bounds
    completed = 0
    progress(dict(total=(MAX_DESIGNS + 4) * len(prepared), current='Preparing automatic sizing'))

    def score(size, phase):
        nonlocal completed
        scenarios = []
        for (year, site), (load, factor) in prepared.items():
            metrics = evaluate(request, size, year, load, factor)
            if not isfinite(metrics['netSavings']):
                raise CalculationError(f'Non-finite sizing economics in {year}; check cost and consumption values.')
            scenarios.append(dict(year=year, site=site, netSavings=metrics['netSavings']))
            completed += 1
            progress(dict(completed=completed, current=f'{phase} · {year}'))
        capex, opex = fixed_cost(size, request.costs) if size else (0., 0.)
        return dict(medianNetSavings=stats([s['netSavings'] for s in scenarios])['median'],
                    annualFixedCost=capex + opex, scenarios=scenarios)

    search = bounded_search(bounds, score, demand_bounds=demand_bounds)
    tested = search['tested']
    finalists = [('Grid only', None)]

    def add(label, raw):
        for i, (_, other) in enumerate(finalists):
            if (other.model_dump() if other else None) == raw:
                return i
        finalists.append((label, Size(**raw)))
        return len(finalists) - 1

    pv_index = add('Best tested PV only', tested[search['pvOnly']]['size'])
    bess_index = add('Best tested PV + BESS', tested[search['pvBess']]['size'])
    bess_size = finalists[bess_index][1]
    add('PV only at the storage design’s PV size', Size(pvMWp=bess_size.pvMWp).model_dump())
    total = completed + len(finalists) * len(prepared)
    progress(dict(total=total, current='Final comparison and charts'))

    def finalist_progress(update):
        progress(dict(completed=completed + update['completed'] * len(finalists),
                      current=f'Final comparison · {update["current"]}'))

    result = run_btm(request, catalog, years, sites, finalist_progress, candidates=finalists, prepared=prepared)
    # Keep uploaded observations as well as their fingerprint for exact replay.
    result['request'] = request.model_dump()
    result['ranking'] = sorted(range(len(finalists)), key=lambda i: economic_rank(
        result['candidates'][i]['summary']['netSavings']['median'],
        sum(fixed_cost(finalists[i][1], request.costs)) if finalists[i][1] else 0.,
        finalists[i][1].model_dump() if finalists[i][1] else None))
    warnings = []
    for i in dict.fromkeys((pv_index, bess_index)):
        size = finalists[i][1]
        if size:
            for dimension, limit in zip(('pvMWp', 'batteryMW', 'batteryMWh'),
                (bounds.maxPvMWp, bounds.maxBatteryMW, bounds.maxBatteryMWh)):
                if isclose(getattr(size, dimension), limit, rel_tol=1e-10):
                    warnings.append(dict(candidate=i, dimension=dimension, maximum=limit))
    independent = [b['netSavings'] - a['netSavings'] for a, b in zip(
        result['candidates'][pv_index]['scenarios'], result['candidates'][bess_index]['scenarios'], strict=True)]
    result['search'] = dict(algorithm=ALGORITHM, bounds=bounds.model_dump(),
        boundsSource='physical-limits' if request.search else 'automatic',
        demandBounds=demand_bounds.model_dump(),
        rangeAssumption='Automatic screening range: PV annual generation up to twice annual load at median weather yield; battery power up to twice peak load and usable energy up to two average days of load. These are not verified physical site limits.',
        objective='Median annual net savings after wear, annualized CAPEX and fixed OPEX',
        tieBreak='Round annual savings and fixed cost to six decimals in EUR; prefer lower fixed cost, then smaller PV, power and energy.',
        limitation='Best tested within the specified limits; a bounded local search, not a proven global optimum.',
        testedDesignCount=len(tested), evaluationCount=total, tested=tested,
        pvOnlyStepMWp=search['pvOnlyStepMWp'], localSteps=search['localSteps'],
        pvOnlyCandidate=pv_index, pvBessCandidate=bess_index,
        independentBenefit=stats(independent), boundaryWarnings=warnings,
        noBuildRecommended=result['ranking'][0] == 0, elapsedSeconds=monotonic() - started)
    return result
