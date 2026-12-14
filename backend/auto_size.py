"""Constrained power and duration search with a fixed set of dispatch inputs."""
from math import ceil, isclose

from pydantic import BaseModel, ConfigDict, Field, model_validator

from .domain import Battery
from .economics import Costs, coverage_check, installed_cost, screen


class Search(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    stepMW: float = Field(ge=.01)
    budget: float = Field(gt=0, le=1e12)
    costs: Costs

    @model_validator(mode="after")
    def check_costs(self):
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
