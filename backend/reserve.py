"""One-day, perfect-foresight DA and reserve co-optimisation, in grid MW and internal MWh."""
from datetime import timedelta
import math
import numpy as np
from scipy.optimize import Bounds, LinearConstraint, milp
from scipy.sparse import coo_matrix
from .reserve_data import SERVICES

DT = .25
N = 96
ZERO = (0.,0.,None,None)


def inputs(grid, midnight, cfg):
    step = cfg.blockMinutes//15
    start = int(midnight.timestamp()//60)
    data, coverage = {}, {}
    for kind in SERVICES:
        rows = [grid.quarter(start+15*i,kind,cfg.calls,cfg.source=="cz")
                if kind in cfg.services else None for i in range(N)]
        for i in range(0,N,step):
            if None in rows[i:i+step]:
                rows[i:i+step] = [None]*step
        data[kind] = rows
        if kind in cfg.services:
            coverage[kind] = sum(x is not None for x in rows)//step
    return data,coverage


def solve(b, market, data, step, mode="joint", fixed=None):
    """Fixed mode holds awards and removes cash and physical calls for the counterfactual."""
    power, energy = b.maxPowerMW,b.capacityMWh
    eta = math.sqrt(b.roundtripEfficiency)
    lo,hi,objective,integer = [],[],[],[]
    ri,ci,values,lb,ub = [],[],[],[],[]

    def var(low, high, value=0., discrete=False):
        lo.append(low)
        hi.append(high)
        objective.append(-value)
        integer.append(int(discrete))
        return len(lo)-1

    def rule(terms, lower=-np.inf, upper=np.inf):
        for col,coef in terms:
            if coef:
                ri.append(len(lb))
                ci.append(col)
                values.append(coef)
        lb.append(lower)
        ub.append(upper)

    awards = {}
    for k in SERVICES:
        awards[k] = []
        for i in range(0,N,step):
            block = data[k][i:i+step]
            cap = 0 if mode=="base" or block[0] is None else math.floor(power)
            if cap and block[0][3] is not None:
                cap = min(cap,math.floor(min(x[3] for x in block)))
            fee = 0.
            if mode=="joint" and cap:
                fee = DT*sum(rate + (1 if k=="up" else -1)*frac*(price or 0.) for rate,frac,price,_ in block)
            low = 0
            if fixed is not None:
                low = cap = fixed[k][i]
            awards[k].extend([var(low,cap,fee,True)]*step)

    soc = [var(0,energy) for i in range(N+1)]
    for j in (soc[0],soc[-1]):
        lo[j] = hi[j] = energy/2
    da,charge,discharge = [],[],[]
    for i,price in enumerate(market.prices):
        q = var(-power,power,price*DT)
        c = var(0,power)
        d = var(0,power,-b.wearCostPerMWh*DT/eta)
        u,v,f = (awards[k][i] for k in SERVICES)
        if i % (market.product_minutes//15):
            rule([(q,1),(da[-1],-1)],0,0)
        da.append(q)
        charge.append(c)
        discharge.append(d)
        rule([(q,1),(u,1),(f,1)],upper=power)
        rule([(q,-1),(v,1),(f,1)],upper=power)
        up,down = [(data[k][i] or ZERO)[1] if mode=="joint" else 0 for k in ("up","down")]
        rule([(d,1),(c,-1),(q,-1),(u,-up),(v,down)],0,0)
        rule([(soc[i+1],1),(soc[i],-1),(c,-DT*eta),(d,DT/eta)],0,0)
        # Deliverability screen at BOTH ends of each interval. FCR locks both directions.
        for s in soc[i:i+2]:
            rule([(s,-1),(u,.5/eta),(f,1/(3*eta))],upper=0)
            rule([(s,1),(v,.5*eta),(f,eta/3)],upper=energy)
    if b.maxCyclesPerDay is not None:
        rule([(c,DT*eta) for c in charge],upper=energy*b.maxCyclesPerDay)
        rule([(d,DT/eta) for d in discharge],upper=energy*b.maxCyclesPerDay)
    # First solve the relaxation of charge/discharge exclusivity. If needed, enforce
    # every binary switch. An exclusive relaxed optimum is already globally optimal.
    for strict in (False,True):
        if strict:
            for c,d in zip(charge,discharge):
                switch = var(0,1,discrete=True)
                rule([(c,1),(switch,-power)],upper=0)
                rule([(d,1),(switch,power)],upper=power)
        matrix = coo_matrix((values,(ri,ci)),shape=(len(lb),len(lo))).tocsc()
        res = milp(objective,integrality=integer,bounds=Bounds(lo,hi),
                   constraints=LinearConstraint(matrix,lb,ub),options={"time_limit":45,"mip_rel_gap":1e-8})
        if not res.success:
            raise ValueError(f"Reserve {mode} solve did not reach optimality. Check delivery constraints or reduce block count.")
        x = res.x
        if max(np.minimum(x[charge],x[discharge])) <= 1e-7:
            break
    ax = matrix@x
    if (not np.all(np.isfinite(x)) or max(np.max(ax-ub),np.max(lb-ax),np.max(x-hi),np.max(lo-x),
            max(np.minimum(x[charge],x[discharge])),max(abs(x-np.round(x))*integer)) > 2e-6):
        raise ValueError("Reserve solution failed feasibility checks.")
    return dict(value=float(-res.fun),mw={k:[round(x[j]) for j in indexes] for k,indexes in awards.items()},
                schedule=x[da].tolist(),soc=x[soc].tolist())


def backtest_day(b, market, data, block_minutes, midnight, *, comparison=True):
    step = block_minutes//15
    base = solve(b,market,data,step,"base") if comparison else None
    joint = solve(b,market,data,step)
    mw = joint["mw"]
    called = comparison and any(mw[k][i] and (data[k][i] or ZERO)[1] for i in range(N) for k in SERVICES)
    held = solve(b,market,data,step,"held",mw) if called else joint
    rows = []
    eta = math.sqrt(b.roundtripEfficiency)
    for i,price in enumerate(market.prices):
        q = joint["schedule"][i]
        row = dict(datetime=(midnight+timedelta(minutes=15*i)).isoformat(),dayAheadPrice=price,
                   scheduledMW=q,
                   socStart=joint["soc"][i],socEnd=joint["soc"][i+1],dayAheadEUR=price*q*DT)
        if comparison:
            row.update(unrestrictedMW=base["schedule"][i], noCallMW=held["schedule"][i])
        actual = q
        fees = cash = 0.
        for k in SERVICES:
            entry = data[k][i]
            rate,frac,act_price,volume = entry or ZERO
            award = mw[k][i]
            row[k+"MW"] = award
            row[k+"Rate"] = rate if entry else None
            row[k+"ProcuredMW"] = volume
            row[k+"Fee"] = rate*award*DT
            fees += row[k+"Fee"]
            if k!="fcr":
                call = frac*award*(1 if k=="up" else -1)
                row[k+"Fraction"] = frac if entry else None
                row[k+"Price"] = act_price
                row[k+"MWh"] = call*DT
                actual += call
                cash += call*DT*(act_price or 0.)
        discharged = max(actual,0)*DT/eta
        wear = discharged*b.wearCostPerMWh
        if (abs(row["socEnd"]-row["socStart"]+discharged+min(actual,0)*DT*eta)>1e-5 or
                max(abs(actual),q+mw["up"][i]+mw["fcr"][i],-q+mw["down"][i]+mw["fcr"][i])>b.maxPowerMW+1e-5):
            raise ValueError("Physical reserve dispatch failed reconciliation.")
        row.update(actualMW=actual,capacityEUR=fees,activationEUR=cash,wearEUR=wear,
                   marginEUR=row["dayAheadEUR"]+fees+cash-wear,cycles=discharged/b.capacityMWh)
        rows.append(row)
    totals = {key:math.fsum(r[key] for r in rows) for key in
              ("capacityEUR","upFee","downFee","fcrFee","dayAheadEUR","activationEUR","wearEUR","marginEUR","cycles","upMWh","downMWh")}
    if abs(totals["marginEUR"]-joint["value"])>1e-4:
        raise ValueError("Joint margin failed reconciliation.")
    if not comparison:
        return totals, rows
    counter = held["value"] if called else joint["value"]-totals["capacityEUR"]
    if (joint["value"]+1e-4 < base["value"]
            or counter > base["value"]+1e-4):
        raise ValueError("Reserve margin failed reconciliation.")
    totals.update(baseEUR=base["value"],noCallEUR=counter,opportunityEUR=base["value"]-counter,
                  callEffectEUR=joint["value"]-totals["capacityEUR"]-counter,upliftEUR=joint["value"]-base["value"])
    return totals,rows
