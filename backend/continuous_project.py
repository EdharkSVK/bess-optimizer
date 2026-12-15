"""Bounds for one hourly BtM site-year. Publish only after fixed-design replay."""
from math import sqrt

import numpy as np
from scipy.optimize import linprog
from scipy.sparse import csr_matrix, diags, eye, hstack, vstack

from .btm import dispatch_matrices
from .economics import annuity


def solar_sizes(load, sun, req, roof, target=None):
    """PV-only value is piecewise linear at demand and export saturation."""
    if roof <= 0:
        return 0.
    c = req.costs
    cost = c.pvOpexPerMWpYear + c.pvCapexPerMWp * annuity(c.discountRate, c.pvLifeYears)
    use = sun > 0
    slope = sun[use].sum()*req.importTariff - cost
    points = load[use]/sun[use]
    changes = sun[use]*(req.exportTariff-req.importTariff)
    if req.exportLimitMW is not None:
        points = np.r_[points, (load[use]+req.exportLimitMW)/sun[use]]
        changes = np.r_[changes, -sun[use]*req.exportTariff]
    order = np.argsort(points)
    x = np.r_[0., np.minimum(points[order], roof), roof]
    values = np.r_[0., np.cumsum(np.diff(x)*(slope+np.r_[0.,np.cumsum(changes[order])]))]
    if target is None:
        return float(x[np.argmax(values)])
    hits = np.flatnonzero(values >= target-1e-7)
    if not len(hits):
        return None
    i = hits[0]
    if not i:
        return 0.
    return float(np.interp(target,values[i-1:i+1],x[i-1:i+1]))


def solve_project(req, year, load, sun, roof, target=None, fixed_pv=None):
    """Optimistic LP bound conditional on building storage, in kEUR.

    Direct use is free to vary up to both supply and demand. This relaxes
    mandatory self-use and charge/discharge direction. If the normal hourly
    engine attains the bound, the design is optimal under the original rules.
    PV-only and grid-only are priced separately, without battery fixed costs.
    """
    q, b, c = req.search, req.battery, req.costs
    if roof <= 0 or b.maxCyclesPerDay == 0 or (q.budget is not None and q.budget < c.connection):
        return None
    n = len(load)
    # charge, discharge, direct PV, export, end-of-hour SoC, MWp, MW, MWh
    I = eye(n,format="csr")
    Z = csr_matrix((n,n))
    ones, zero = np.ones(n), np.zeros(n)
    eta = sqrt(b.roundtripEfficiency)
    factor = annuity(c.discountRate,c.batteryLifeYears)

    def block(a,d,u,x,s,pv=zero,p=zero,e=zero):
        return hstack([a,d,u,x,s,csr_matrix(np.column_stack((pv,p,e)))], format="csr")

    eq = block(-eta*I,I/eta,Z,Z,I-diags(np.ones(n-1),-1))
    rows = [block(I,Z,I,I,Z,-sun),block(Z,I,I,Z,Z),block(I,Z,Z,Z,Z,p=-ones),
            block(Z,I,Z,Z,Z,p=-ones),block(Z,Z,Z,Z,I,e=-ones)]
    rhs = [zero,load,zero,zero,zero]
    if b.maxCyclesPerDay is not None:
        _, _, days = dispatch_matrices(year,n,eta,True)
        m = days.shape[0]
        caps = csr_matrix(np.full((m,1),-b.maxCyclesPerDay))
        rows.extend([hstack([eta*days,csr_matrix((m,4*n+2)),caps]),
                     hstack([csr_matrix((m,n)),days/eta,csr_matrix((m,3*n+2)),caps])])
        rhs.extend([np.zeros(m),np.zeros(m)])
    limits = [[0,min(q.durations),-1],[0,-max(q.durations),1]]
    if q.unit == "%":
        limits.append([-q.limit/100,1,0])
    rows.append(hstack([csr_matrix((len(limits),5*n)),csr_matrix(limits)]))
    rhs.append(np.zeros(len(limits)))
    variable_pv = fixed_pv is None
    prices = np.array([c.pvCapexPerMWp if variable_pv else 0,c.batteryCapexPerMW,c.batteryCapexPerMWh])/1000
    annual = prices * [annuity(c.discountRate,c.pvLifeYears),factor,factor]
    annual += np.array([c.pvOpexPerMWpYear if variable_pv else 0,0,c.batteryOpexPerMWhYear])/1000
    fixed = (c.connection*factor+c.fixed)/1000
    op = np.r_[zero,ones*(b.wearCostPerMWh/eta-req.importTariff),-req.importTariff*ones,-req.exportTariff*ones,zero]/1000
    net_cost = np.r_[op,annual]
    capital = np.r_[np.zeros(5*n),prices]
    if q.budget is not None:
        rows.append(csr_matrix(capital[None,:]))
        rhs.append([(q.budget-c.connection)/1000])
    if target is not None:
        rows.append(csr_matrix(net_cost[None,:]))
        rhs.append([-target/1000-fixed])
    max_power = q.limit if q.unit=="MW" else q.limit*roof/100
    # With PV fixed the self-consumption rule is known exactly.
    direct = [(0,None)]*n
    if not variable_pv:
        direct = [(v,v) for v in np.minimum(load,sun*fixed_pv)]
    bounds = [(0,max_power)]*(2*n)+direct+[(0,req.exportLimitMW)]*n+[(0,None)]*(n-1)
    bounds.extend([(0,0),(fixed_pv or 0,roof),(0,max_power),(0,max_power*max(q.durations))])
    result = linprog(net_cost if target is None else capital, A_ub=vstack(rows,format="csr"),
                     b_ub=np.concatenate(rhs), A_eq=eq,b_eq=zero,bounds=bounds,
                     method="highs-ipm",options={"time_limit":40})
    if not result.success:
        return None
    pv,p,e = map(float,result.x[-3:])
    value = -result.fun*1000-fixed*1000 if target is None else result.fun*1000+c.connection
    if fixed_pv is not None:
        pv = fixed_pv
    if min(p,e,pv) <= 1e-9:
        return (pv,0.,0.,value)
    hours = min(max(e/p,min(q.durations)),max(q.durations))
    pv = min(pv,roof)
    p = min(p,q.limit if q.unit=="MW" else q.limit*pv/100)
    rate = c.batteryCapexPerMW+hours*c.batteryCapexPerMWh
    if q.budget is not None and rate:
        p = min(p,max(0.,q.budget-c.connection-(pv*c.pvCapexPerMWp if variable_pv else 0.))/rate)
    return pv,p,p*hours,value
