"""Constrained power and duration search with a fixed set of dispatch inputs."""
from datetime import datetime, timezone
from math import ceil, isclose
from time import monotonic

from pydantic import BaseModel, ConfigDict, Field, model_validator

from .domain import Battery
from .refinement import affordable_start, packages
from .economics import Costs, coverage_check, installed_cost, screen


class Search(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    adaptive: bool = False
    powerBlockKW: float | None = Field(default=None, ge=.001, le=1e9)
    energyBlockKWh: float | None = Field(default=None, ge=.001, le=1e9)
    screenMinutes: float | None = Field(default=None, gt=0, le=1440)
    stepMW: float = Field(ge=.01)
    budget: float = Field(gt=0, le=1e12)
    costs: Costs

    @model_validator(mode="after")
    def check_costs(self):
        if bool(self.powerBlockKW) != bool(self.energyBlockKWh):
            raise ValueError("Provide both power and energy block sizes.")
        c = self.costs
        if c.mode != "parametric" or c.offers or None in (c.energy, c.power, c.connection,
                                                           c.fixed, c.discount, c.life):
            raise ValueError("Enter complete unit costs and financing assumptions.")
        return self


def candidates(base, durations, search, reserves):
    """Include the exact connection limit even when the last step is shorter."""
    limit = base.maxPowerMW
    ratio = limit / search.stepMW
    if ratio > 24 + 1e-10 or ratio < 1:
        raise ValueError("Choose a power step within the grid limit and up to 24 power levels.")
    if reserves and search.stepMW < 1:
        raise ValueError("Choose at least a 1 MW step for reserve bids.")
    levels = max(1, ceil(ratio - 1e-10))
    grid = []
    groups = []
    for i in range(1, levels + 1):
        mw = limit if i == levels else i * search.stepMW
        if i == 1 and search.adaptive:
            c = search.costs
            mw = affordable_start(mw, durations, search.budget, c.connection, c.power*1000, c.energy*1000,
                                  1 if reserves else .01)
        group = []
        for h in durations:
            b = Battery(**{**base.model_dump(), "maxPowerMW": mw, "capacityMWh": mw * h})
            capex = installed_cost(b.model_dump(), search.costs)
            eligible = capex <= search.budget or isclose(capex, search.budget, rel_tol=1e-12)
            cell = dict(mw=mw, mwh=b.capacityMWh, hours=h, capex=capex, eligible=eligible,
                        net=None, revenue=None, margin=None, cycles=None, irrPercent=None, paybackYears=None)
            grid.append(cell)
            if eligible:
                group.append((cell, b))
        if group:
            groups.append(group)
    if not groups:
        raise ValueError("No tested size fits the budget. Reduce the step or duration, or raise the budget.")
    return grid, groups


def search_sizes(study, context, progress, compare, search, grid, groups):
    """Retain each dispatch, leaving the duration tables at the original winning power."""
    if search.adaptive:
        return adaptive_search(study, context, progress, compare, search, grid, groups)
    dispatch = {}
    indices = {id(cell): i for i, cell in enumerate(grid)}
    winner = None
    rank = None
    offset = hits = 0
    adequate = None
    for group in groups:
        batteries = [b for _, b in group]
        local = dict(context, details={}, batteries=batteries)

        def report(update):
            progress({**update, "completed": offset * len(study.days) + update["completed"],
                      "scenario": offset + update["scenario"]})

        result = compare(study, batteries, local, report)
        if result["cancelled"]:
            return dict(cancelled=True, requested=len(context["batteries"]), scenarios=[],
                        finished=result["finished"], cachedDays=hits + result["cachedDays"])
        hits += result["cachedDays"]
        offset += len(group)
        scenarios = result["scenarios"]
        for s in scenarios:
            if "error" in s:
                raise ValueError(f'Search incomplete at {s["battery"]["maxPowerMW"]:g} MW, '
                                 f'{s["battery"]["capacityMWh"]:g} MWh. {s["error"]}')
        if adequate is None:
            check = coverage_check((context.get("joint") or {}).get("info"), scenarios[0]["daily"])
            adequate = not check or check["adequate"]
        summary = screen(scenarios, search.costs, adequate=adequate)
        for (cell, _), scenario, price in zip(group, scenarios, summary["rows"], strict=True):
            cell.update(revenue=scenario["totalRevenue"], margin=scenario["wearAdjustedMargin"],
                        cycles=scenario["cycles"], net=price["net"], irrPercent=price["irrPercent"],
                        paybackYears=price["paybackYears"])
            dispatch[indices[id(cell)]] = local["details"][scenario["index"]]
            score = (cell["net"], -cell["capex"], -cell["mw"], -cell["mwh"])
            if rank is None or score > rank:
                rank = score
                winner = (result, local["details"], batteries, scenario["index"])
    best, details, batteries, index = winner
    config = context["search"]
    # The original duration details are already stored in the normal dispatch table.
    for i, cell in enumerate(grid):
        if cell["mw"] == batteries[0].maxPowerMW:
            dispatch.pop(i, None)
    context.update(details=details, batteries=batteries, costs=search.costs, alternatives=dispatch)
    best.update(cachedDays=hits, finished=result["finished"],
                search=dict(**config, grid=grid, allDispatch=True, tested=offset, index=index,
                            annualYears=summary["annualYears"], positive=rank[0] > 0))
    return best


def verify(cell, scenario):
    if scenario.get("error"):
        raise ValueError(scenario["error"])
    for field, key in (("revenue", "totalRevenue"), ("margin", "wearAdjustedMargin"), ("cycles", "cycles")):
        if not isclose(cell[field], scenario[key], abs_tol=1e-6 if field == "cycles" else .001, rel_tol=1e-10):
            raise ValueError(f"Full replay disagrees with the search on {field}. No ranking published.")


def adaptive_search(study, context, progress, compare, search, grid, groups):
    """Use complete histories. Checkpoint only validated scores, never partial days."""
    from .refinement import ROUNDS, finalists, propose
    from .reference import manifest
    config = context["search"]
    base = groups[0][0][1]
    costs = search.costs
    reference = manifest(study, context)
    days = len(study.days)
    limit = 9500 // days
    cache = context["cache"]
    scores = cache.scores
    dates = [dict(date=d) for d in study.days]
    check = coverage_check((context.get("joint") or {}).get("info"), dates)
    adequate = not check or check["adequate"]
    count = cached = actual = 0
    deadline = monotonic() + 60*search.screenMinutes if search.screenMinutes else None

    class Pause(Exception):
        pass

    def ceiling(hours):
        unit = 1000*(costs.power + costs.energy*hours)
        return (search.budget-costs.connection)/unit if unit else config["limitMW"]

    def battery(cell):
        return base.model_copy(update=dict(maxPowerMW=cell["mw"], capacityMWh=cell["mwh"]))

    def solve(cell, scoring):
        nonlocal cached, actual, count
        b = battery(cell)
        key = (reference["digest"], b)
        if scoring and key in scores:
            scores.move_to_end(key)
            cached += days
            count += 1
            return dict(scores[key], daily=dates)
        if actual >= limit or (scoring and actual and deadline and monotonic() >= deadline):
            raise Pause
        local = dict(context, details={}, batteries=[b], score_only=scoring)

        def report(update):
            progress(dict(update, completed=count*days + update["completed"], scenario=count+1,
                          phase="Screening" if scoring else "Checking dispatch"))

        result = compare(study, [b], local, report)
        if result["cancelled"]:
            raise InterruptedError
        actual += 1
        count += 1
        cached += result["cachedDays"]
        scenario = result["scenarios"][0]
        if scenario.get("error"):
            raise ValueError(scenario["error"])
        if not scoring:
            verify(cell, scenario)
            return result, local["details"]
        scores[key] = {k:v for k,v in scenario.items() if k != "daily"}
        if len(scores) > 2048:
            scores.popitem(last=False)
        return scenario

    def score(cell):
        if context["cancel"].is_set():
            raise InterruptedError
        row = solve(cell, True)
        summary = screen([row], costs, adequate=adequate)
        price = summary["rows"][0]
        cell.update(revenue=row["totalRevenue"], margin=row["wearAdjustedMargin"], cycles=row["cycles"],
                    **{k:price[k] for k in ("net", "irrPercent", "paybackYears")})
        return summary["annualYears"]

    try:
        for group in groups:
            for cell, _ in group:
                years = score(cell)
        seeds = len(grid)
        for _ in range(ROUNDS):
            for mw, h in propose(grid, ceiling, 1 if context.get("joint") else 0):
                cell = dict(mw=mw, mwh=mw*h, hours=h, eligible=True)
                cell["capex"] = installed_cost(battery(cell).model_dump(), costs)
                if cell["capex"] <= search.budget*(1+1e-12):
                    score(cell)
                    grid.append(cell)
        choices = finalists(grid)
        if search.powerBlockKW:
            for p,e in packages(choices[0]["mw"],choices[0]["mwh"],search,
                                lambda h:min(config["limitMW"],ceiling(h)),config["durations"],
                                1 if context.get("joint") else .01):
                existing=next((r for r in grid if abs(r["mw"]-p)<1e-10 and abs(r["mwh"]-e)<1e-10),None)
                if existing:
                    existing["package"]=True
                    continue
                cell=dict(mw=p,mwh=e,hours=e/p,eligible=True,package=True)
                cell["capex"]=installed_cost(battery(cell).model_dump(),costs)
                score(cell)
                grid.append(cell)
            choices = finalists(grid)
        if actual + len(choices) > limit:
            raise Pause
        tested = count
        progress(dict(total=(count+len(choices))*days))
        alternatives = {}
        best, details = solve(choices[0], False)
        for other in choices[1:]:
            _, replay = solve(other, False)
            alternatives[grid.index(other)] = replay[0]
    except Pause:
        progress(dict(total=count*days))
        message = (f"Paused after {count} complete scores, including {cached:,} cached battery-days. "
                   "Continue with the same inputs in this session. The ranking needs full replay.")
        return dict(cancelled=True, paused=message, requested=len(grid), scenarios=[], cachedDays=cached,
                    finished=datetime.now(timezone.utc).isoformat())
    except InterruptedError:
        return dict(cancelled=True, requested=len(grid), scenarios=[], cachedDays=cached,
                    finished=datetime.now(timezone.utc).isoformat())

    context.update(details=details, batteries=[battery(choices[0])], costs=costs, alternatives=alternatives)
    best.update(cachedDays=cached, reference=reference,
                search=dict(**config, grid=grid, tested=tested, index=0, seedCount=seeds,
                            verified=[grid.index(c) for c in choices], allDispatch=True,
                            annualYears=years, positive=choices[0]["net"] > 0))
    return best
