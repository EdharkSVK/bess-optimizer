"""Daily or rolling, perfect-foresight DA and reserve co-optimisation, in grid MW and internal MWh."""
from datetime import timedelta
import math
import numpy as np
from scipy.optimize import Bounds, LinearConstraint, milp
from scipy.sparse import coo_matrix
from pydantic import BaseModel, ConfigDict, model_validator
from .reserve_data import SERVICES

DT = .25
N = 96
ZERO = (0.,0.,None,None)


class Operation(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, allow_inf_nan=False)
    minimum: float = 0
    maximum: float = 100
    target: float = 50
    carry: bool = False

    @model_validator(mode="after")
    def check_range(self):
        if not (0 <= self.minimum < self.maximum <= 100 and self.minimum <= self.target <= self.maximum):
            raise ValueError("Choose charge limits within 0–100% and a target inside them.")
        return self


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


def solve(b, market, data, step, mode="joint", fixed=None, *, operation=Operation(), start=None, following=None):
    """Fixed mode holds awards and removes cash and physical calls for the counterfactual."""
    power, energy = b.maxPowerMW,b.capacityMWh
    lower = energy * operation.minimum / 100
    upper = energy * operation.maximum / 100
    target = energy * operation.target / 100
    prices = market.prices + following.prices if following else market.prices
    n = len(prices)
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
        for i in range(0,n,step):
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

    soc = [var(lower,upper) for _ in range(n+1)]
    lo[soc[0]] = hi[soc[0]] = target if start is None else start
    lo[soc[-1]] = hi[soc[-1]] = target
    da,charge,discharge = [],[],[]
    for i,price in enumerate(prices):
        q = var(-power,power,price*DT)
        c = var(0,power)
        d = var(0,power,-b.wearCostPerMWh*DT/eta)
        u,v,f = (awards[k][i] for k in SERVICES)
        product = market if i < N else following
        if i % (product.product_minutes//15):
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
            rule([(s,-1),(u,.5/eta),(f,1/(3*eta))],upper=-lower)
            rule([(s,1),(v,.5*eta),(f,eta/3)],upper=upper)
    if b.maxCyclesPerDay is not None:
        for offset in range(0,n,N):
            rule([(c,DT*eta) for c in charge[offset:offset+N]],upper=energy*b.maxCyclesPerDay)
            rule([(d,DT/eta) for d in discharge[offset:offset+N]],upper=energy*b.maxCyclesPerDay)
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
        if res.status == 2 and mode == "held":
            # Actual calls may be essential to make the fixed awards feasible.
            return None
        if not res.success:
            raise ValueError(f"Reserve {mode} solve did not reach optimality. Check delivery constraints or reduce block count.")
        x = res.x
        if max(np.minimum(x[charge],x[discharge])) <= 1e-7:
            break
    ax = matrix@x
    if (not np.all(np.isfinite(x)) or max(np.max(ax-ub),np.max(lb-ax),np.max(x-hi),np.max(lo-x),
            max(np.minimum(x[charge],x[discharge])),max(abs(x-np.round(x))*integer)) > 2e-6):
        raise ValueError("Reserve solution failed feasibility checks.")
    first = float(-res.fun)
    if following:
        first = math.fsum((prices[i]*x[da[i]] - x[discharge[i]]*b.wearCostPerMWh/eta)*DT
                          for i in range(N))
        first -= math.fsum(objective[awards[k][i]]*x[awards[k][i]]
                           for k in SERVICES for i in range(0,N,step))
    return dict(value=first,mw={k:[round(x[j]) for j in indexes] for k,indexes in awards.items()},
                schedule=x[da].tolist(),soc=x[soc].tolist())


def backtest_day(b, market, data, block_minutes, midnight, *, comparison=True,
                 operation=Operation(), following=None, states=None, alternatives=False):
    """Commit only day one. Each strategy carries its own physical state."""
    step = block_minutes//15
    if states is None:
        states = {}

    def run(name, signals, mode="joint", fixed=None):
        plan = solve(b, market, signals, step, mode, fixed, operation=operation,
                     start=states.get(name), following=following)
        if plan is not None:
            states[name] = plan["soc"][N]
        return plan

    base = run("base",data,"base") if comparison else None
    joint = run("joint",data)
    mw = joint["mw"]
    called = comparison and any(mw[k][i] and (data[k][i] or ZERO)[1]
                                for i in range(N) for k in ("up","down"))
    # For rolling schedules, comparing against a fixed no-call path requires
    # a feasible multi-day replay. Keep the matched uplift even if unavailable.
    held = run("held",data,"held",mw) if called and not operation.carry else None
    variants = {}
    if alternatives:
        for label, keys in (("afrrEUR",("up","down")), ("fcrEUR",("fcr",))):
            subset = {k: v if k in keys else [None]*len(v) for k,v in data.items()}
            variants[label] = run(label,subset)["value"]
    rows = []
    eta = math.sqrt(b.roundtripEfficiency)
    for i,price in enumerate(market.prices):
        q = joint["schedule"][i]
        row = dict(datetime=(midnight+timedelta(minutes=15*i)).isoformat(),dayAheadPrice=price,
                   scheduledMW=q,
                   socStart=joint["soc"][i],socEnd=joint["soc"][i+1],dayAheadEUR=price*q*DT)
        if comparison:
            row.update(unrestrictedMW=base["schedule"][i],
                       noCallMW=held["schedule"][i] if held else (None if called else q))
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
    if not operation.carry and joint["value"]+1e-4 < base["value"]:
        raise ValueError("Reserve margin failed reconciliation.")
    totals.update(baseEUR=base["value"], upliftEUR=joint["value"]-base["value"], **variants)
    counter = held["value"] if held else joint["value"]-totals["capacityEUR"]
    if called and not held:
        totals.update(noCallEUR=None, opportunityEUR=None, callEffectEUR=None)
    else:
        if not operation.carry and counter > base["value"]+1e-4:
            raise ValueError("Reserve opportunity cost failed reconciliation.")
        totals.update(noCallEUR=counter, opportunityEUR=base["value"]-counter,
                      callEffectEUR=joint["value"]-totals["capacityEUR"]-counter)
    return totals,rows
