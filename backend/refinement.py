"""Refine promising full-period results without interpolating their dispatch."""
from math import floor, ceil

ROUNDS = 2
PER_ROUND = 6
EXTRA = ROUNDS * PER_ROUND


def affordable_start(step, hours, budget, fixed, power_cost, energy_cost, minimum=0):
    """If the entire starting grid misses the budget, start at its affordable edge."""
    unit = power_cost + min(hours)*energy_cost
    if budget is not None and unit and budget > fixed:
        edge = (budget-fixed)/unit
        if minimum <= edge < step:
            return edge
    return step


def ranked(cells):
    return sorted((c for c in cells if c["mw"] and c["eligible"] and c.get("net") is not None),
                  key=lambda c: (-c["net"], c["capex"], c["mw"], c["mwh"]))


def finalists(cells):
    order = ranked(cells)
    if not order:
        return []
    best = order[0]
    if best["net"] <= 0:
        return [best]
    lean = min((c for c in order if c["net"] >= .95 * best["net"]), key=lambda c: c["capex"])
    return [best] if lean is best else [best, lean]


def propose(cells, ceiling, minimum=0):
    """Round-robin bisection on both axes at two distinct, profitable or least-loss sites."""
    grid = [c for c in cells if c["mw"]]
    powers = sorted({minimum, *(c["mw"] for c in grid)})
    hours = sorted({c["hours"] for c in grid})
    order = ranked(grid)
    if not order:
        return []
    first = order[0]
    second = next((c for c in order if c["mw"] != first["mw"]), None)
    if second is None and len(order) > 1:
        second = order[1]

    def neighbours(c):
        p, h = c["mw"], c["hours"]
        i, j = powers.index(p), hours.index(h)
        high = min(powers[-1], ceiling(h))
        if high < powers[-1]:
            yield high, h
        if minimum == 1:
            yield floor(p), h
            yield ceil(p), h
        if j:
            yield p, (h + hours[j-1])/2
        if j+1 < len(hours):
            yield p, (h + hours[j+1])/2
        if i:
            yield (p + powers[i-1])/2, h
        if i+1 < len(powers):
            yield min((p + powers[i+1])/2, high), h

    def key(p, h):
        return round(p, 10), round(h, 10)

    seen = {key(c["mw"], c["hours"]) for c in grid}
    queues = []
    for c in [first, second]:
        if c:
            queues.append([(p,h) for p,h in neighbours(c) if 0 < p <= powers[-1] and p >= minimum
                           and p <= ceiling(h)*(1+1e-12) and key(p,h) not in seen])
    extra = []
    while any(queues) and len(extra) < PER_ROUND:
        for q in queues:
            if q and len(extra) < PER_ROUND:
                p, h = q.pop(0)
                if key(p,h) not in seen:
                    extra.append((p,h))
                    seen.add(key(p,h))
    return extra
