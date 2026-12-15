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


def packages(mw, mwh, search, ceiling, durations, minimum=0):
    """Nearby whole equipment blocks, filtered before full dispatch."""
    if not mw or not search.powerBlockKW or not search.energyBlockKWh:
        return []
    dp, de = search.powerBlockKW/1000, search.energyBlockKWh/1000
    candidates = []
    for i in {max(1,floor(mw/dp)), max(1,ceil(mw/dp))}:
        p = i*dp
        if p < minimum:
            continue
        lo = max(1,ceil(p*min(durations)/de-1e-10))
        hi = floor(p*max(durations)/de+1e-10)
        if hi < lo:
            continue
        for j in {min(hi,max(lo,floor(mwh/de))), min(hi,max(lo,ceil(mwh/de)))}:
            e = j*de
            if p <= ceiling(e/p)*(1+1e-12):
                candidates.append((p,e))
    return sorted(candidates,key=lambda x:(abs(x[0]-mw)/dp+abs(x[1]-mwh)/de,x))[:2]


def physical_seeds(units, request, maximum):
    """Probe connection bottlenecks and actual solar/spread windows before bisection."""
    import numpy as np
    hours = sorted(request.search.durations)
    overflow, available, windows = [], [], []
    eta = request.battery.roundtripEfficiency
    for _, _, _, (markets, pv) in units:
        output = np.asarray(pv)
        available.append(float(output.max()))
        overflow.append(float(np.maximum(output-request.exportLimitMW,0).max()))
        prices = np.asarray(markets["daa"].prices)
        future = np.maximum.accumulate(prices[::-1])[::-1]
        spread = future*eta-prices-request.battery.wearCostPerMWh*np.sqrt(eta)
        windows.append(.25*np.count_nonzero((spread>0) & (output>0)))
    anchors = [request.exportLimitMW]
    if request.charging != "pv":
        anchors.append(request.importLimitMW)
    anchors += [np.median(overflow),np.median(available),min(maximum,request.exportLimitMW)/4]
    power = sorted({float(p) for p in anchors if 0 < p <= maximum})
    window = max(hours[0], min(hours[-1],float(np.median(windows))))
    for h in dict.fromkeys([hours[0],window,hours[-1],*hours]):
        for p in dict.fromkeys(anchors):
            if p in power:
                yield float(p),h
