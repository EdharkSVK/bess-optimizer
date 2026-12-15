"""Day-ahead and reserve sizing on one frozen set of effective inputs."""
from datetime import datetime, timedelta
from hashlib import sha256
import json
from math import fsum
from pathlib import Path
from zoneinfo import ZoneInfo

import scipy

from . import reserve
from .reserve_api import Request, reserve_days, validate

CONTRIBUTIONS = ("upFee", "downFee", "fcrFee", "activationEUR")


def settings(study, battery, options):
    if battery.maxPowerMW < 1:
        raise ValueError("Reserve bids require at least 1 MW.")
    if study.preview["markets"] != ["daa"]:
        raise ValueError("Reserve sizing requires day-ahead prices without intraday files.")
    dates = sorted(study.days)
    cfg = Request(index=0, start=dates[0], end=dates[-1], **options.model_dump())
    validate(study, cfg)
    return cfg


def price_summary(days, cfg):
    """Report only fully available commitments. Never impute a missing price as zero."""
    step = cfg.blockMinutes // 15
    output = []
    for day, data in days.items():
        row = dict(date=day)
        for key in cfg.services:
            rates = []
            for i in range(0, 96, step):
                block = data[key][i:i+step]
                rates.append(fsum(v[0] for v in block)/step if block[0] is not None else None)
            row[key] = rates
        output.append(row)
    return output


def prepare(study, cfg, files, progress, cancel, *, preview=False):
    days, sources = {}, []
    coverage = dict.fromkeys(cfg.services, 0)
    dates = sorted(study.days)
    for day, _, data, counts in reserve_days(study, cfg, dates, files, progress, cancel, sources):
        days[day] = data
        progress(dict(currentDate=day, completed=len(days) if preview else 0))
        for key, count in counts.items():
            coverage[key] += count
    if cancel.is_set():
        return None
    missing = [k for k, count in coverage.items() if not count]
    if missing and not preview:
        labels = {"up": "aFRR+", "down": "aFRR−", "fcr": "FCR"}
        raise ValueError("No complete reserve blocks for " + ", ".join(labels[k] for k in missing)
                         + ". Check dates, prices and activation data or choose capacity only.")
    return dict(days=days, info=dict(config=cfg.model_dump(exclude={"index", "start", "end"}),
                                     coverage=coverage, prices=price_summary(days, cfg), blocks=len(dates)*1440//cfg.blockMinutes, sources=sources))


def select_services(frozen, options):
    """Reuse a strict subset without exposing removed awards to the solver."""
    info = frozen["info"]
    original = info["config"]
    selected = options["services"]
    if not set(selected).issubset(original["services"]) or dict(original, services=selected) != options:
        raise ValueError("Saved reserve inputs do not match these settings.")
    if not all(info["coverage"].get(k) for k in selected):
        raise ValueError("Each selected reserve needs at least one complete block.")
    if original == options:
        return frozen
    days = {day: {k: row[k] if k in selected else [None]*96 for k in reserve.SERVICES}
            for day, row in frozen["days"].items()}
    subset = dict(info, config=options, coverage={k:info["coverage"][k] for k in selected})
    if "prices" in info:
        subset["prices"] = [{k:v for k,v in row.items() if k=="date" or k in selected}
                            for row in info["prices"]]
    return dict(days=days, info=subset)


def delivery(row, battery):
    # Keep financial energy trades separate from activation and net physical power.
    q = row["scheduledMW"]
    actual = row["actualMW"]
    trade = dict(price=row["dayAheadPrice"], buyMW=max(-q, 0.), sellMW=max(q, 0.),
                 buyToCloseMW=0., sellToCloseMW=0., revenue=row["dayAheadEUR"])
    return dict(datetime=row["datetime"], chargeMW=max(-actual, 0.), dischargeMW=max(actual, 0.),
                socStartMWh=row["socStart"], socEndMWh=row["socEnd"], trades={"daa": trade},
                internalDischargedMWh=row["cycles"]*battery.capacityMWh, cycles=row["cycles"],
                revenue=row["marginEUR"]+row["wearEUR"], wearCost=row["wearEUR"],
                wearAdjustedMargin=row["marginEUR"], reserve=row)


def replay_without_calls(study, battery, daily, operation, step, progress):
    """Replay committed awards, never provisional awards from the lookahead day."""
    # Do this after committing tomorrow for every day. Missing dates split
    # the replay into independent segments with a fresh terminal condition.
    start = 0
    while start < len(daily):
        end = start+1
        while end < len(daily) and (datetime.fromisoformat(daily[end]["date"]) -
                                    datetime.fromisoformat(daily[end-1]["date"])).days == 1:
            end += 1
        segment = daily[start:end]
        start = end
        if not any(d["comparison"]["callEffectEUR"] is None for d in segment):
            continue
        opening = None
        for i, day in enumerate(segment):
            progress(dict(currentDate=day["date"], completedDays=len(daily)-1))
            window = segment[i:i+2]
            fixed = {k: [r["reserve"][k+"MW"] for item in window for r in item["schedule"]]
                     for k in reserve.SERVICES}
            empty = {k: [None]*len(v) for k, v in fixed.items()}
            plan = reserve.solve(battery, study.days[day["date"]]["daa"], empty, step, "held", fixed,
                                 operation=operation, start=opening,
                                 following=study.days[window[1]["date"]]["daa"] if len(window)>1 else None)
            if plan is None:
                # A continuous counterfactual needs every commitment to be feasible.
                for item in segment:
                    item["comparison"].update(callEffectEUR=None, opportunityEUR=None)
                    for point in item["schedule"]:
                        point["reserve"]["noCallMW"] = None
                break
            opening = plan["soc"][reserve.N]
            for t, point in enumerate(day["schedule"]):
                point["reserve"]["noCallMW"] = plan["schedule"][t]
            fees = day["upFee"] + day["downFee"] + day["fcrFee"]
            metrics = day["comparison"]
            metrics.update(opportunityEUR=metrics["baseEUR"]-plan["value"],
                           callEffectEUR=day["wearAdjustedMargin"]-fees-plan["value"])


def score_day(battery, market, data, block, midnight, operation):
    totals, _ = reserve.backtest_day(battery, market, data, block, midnight, operation=operation,
                                     comparison=False)
    return totals


def optimize_joint(study, battery, frozen, progress, operation, *, compare=True, cache=None, score_only=False):
    """A plain DA run uses this same solver and boundaries with all awards disabled."""
    digest = sha256(Path(reserve.__file__).read_bytes()).hexdigest()
    daily = []
    zone = ZoneInfo(study.timezone)
    cfg = frozen["info"]["config"] if frozen else {"services": [], "blockMinutes": 240}
    services = cfg["services"]
    compare = compare and not score_only
    variants = compare and "fcr" in services and len(services) > 1
    empty = {k: [None]*96 for k in reserve.SERVICES}
    states = {}
    dates = sorted(study.days)

    def jobs():
        for date in dates:
            da = study.days[date]["daa"]
            signals = frozen["days"][date] if frozen else empty
            instant = datetime.fromisoformat(date).replace(tzinfo=zone)
            inputs = ["reset-score", digest, scipy.__version__, battery.model_dump(), cfg, operation.model_dump(),
                      da.product_minutes, da.prices, signals]
            key = sha256(json.dumps(inputs, sort_keys=True, allow_nan=False).encode()).digest()
            yield key, (battery, da, signals, cfg["blockMinutes"], instant, operation)

    parallel = score_only and not operation.carry and cache and cache.workers > 1 and len(dates) >= 8
    stream = cache.independent(jobs(), score_day) if parallel else None
    for i, day in enumerate(dates):
        progress(dict(currentDate=day, completedDays=i))
        if stream:
            totals = next(stream)
            daily.append(dict(date=day, totalRevenue=totals["marginEUR"]+totals["wearEUR"],
                              wearAdjustedMargin=totals["marginEUR"], wearCost=totals["wearEUR"],
                              cycles=totals["cycles"]))
            continue
        market = study.days[day]["daa"]
        midnight = datetime.fromisoformat(day).replace(tzinfo=zone)
        data = frozen["days"][day] if frozen else empty
        following = None
        if operation.carry and i+1 < len(dates) and dates[i+1] == (midnight+timedelta(days=1)).date().isoformat():
            following = study.days[dates[i+1]]["daa"]
            future = frozen["days"][dates[i+1]] if frozen else empty
            data = {k: data[k]+future[k] for k in reserve.SERVICES}
        saved = None
        if cache:
            # Cache only fully reconciled solves, including each strategy's opening inventory.
            inputs = [digest, scipy.__version__, battery.model_dump(), cfg, operation.model_dump(),
                      midnight.isoformat(), market.product_minutes, market.prices, data, states, compare,
                      [following.product_minutes, following.prices] if following else None]
            key = sha256(json.dumps(inputs, sort_keys=True, allow_nan=False).encode()).digest()
            saved = cache.recall(key)
        if saved is not None:
            totals, rows, states = saved
        else:
            totals, rows = reserve.backtest_day(
                battery, market, data, cfg["blockMinutes"], midnight, operation=operation,
                comparison=bool(frozen and compare), states=states, following=following, alternatives=variants)
            if cache:
                cache.remember(key, (totals, rows, states))
        if not following:
            states.clear()
        points = [] if score_only else [delivery(r, battery) for r in rows]
        extras = {}
        if frozen:
            extras = {k: totals[k] for k in CONTRIBUTIONS}
            if compare:
                metrics = {k: totals[k] for k in ("baseEUR","opportunityEUR","callEffectEUR",
                           "upliftEUR","upMWh","downMWh","afrrEUR","fcrEUR") if k in totals}
                for key in services:
                    metrics[key+"Hours"] = sum(r[key+"Rate"] is not None for r in rows)/4
                    metrics[key+"MWh"] = totals.get(key+"MWh",0.)
                    metrics[key+"MWhReserved"] = fsum(r[key+"MW"] for r in rows)/4
                extras["comparison"] = metrics
        else:
            for point in points:
                del point["reserve"]
        daily.append(dict(date=day, marketRevenue=dict(daa=totals["dayAheadEUR"], ida=None, idc=None),
                          **extras, totalRevenue=totals["marginEUR"]+totals["wearEUR"], wearCost=totals["wearEUR"],
                          wearAdjustedMargin=totals["marginEUR"], cycles=totals["cycles"],
                          internalDischargedMWh=totals["cycles"]*battery.capacityMWh,
                          averageCyclesPerDay=totals["cycles"], dayAheadProductMinutes=market.product_minutes,
                          schedule=points, stages={}))
    if operation.carry and frozen and compare:
        replay_without_calls(study, battery, daily, operation, cfg["blockMinutes"]//15, progress)
    progress(dict(currentDate=dates[-1], completedDays=len(dates)))
    if score_only:
        return dict(daily=daily, **{k: fsum(d[k] for d in daily) for k in
                    ("totalRevenue", "wearCost", "wearAdjustedMargin", "cycles")})
    summary = {k: fsum(d[k] for d in daily) for k in
               ("totalRevenue", "wearCost", "wearAdjustedMargin", "cycles", "internalDischargedMWh")}
    metadata = dict(source="reserve.py", sha256=digest, wrapperVersion="joint-2",
                    solver=dict(name="SciPy HiGHS", version=scipy.__version__, sourceSha256=digest),
                    battery=battery.model_dump(), timezone=study.timezone, reserveOptions=cfg, operation=operation.model_dump(),
                    assumptions=["Day-ahead and reserves co-optimised with perfect foresight.",
                                 f"Charge limits {operation.minimum:g}–{operation.maximum:g}%, target {operation.target:g}%.",
                                 ("48-hour rolling lookahead. Reset at gaps." if operation.carry
                                  else "Daily start and end at target charge."),
                                 "30 min aFRR and 20 min FCR headroom. Missing blocks disable that service.",
                                 "Gross includes day-ahead settlement, capacity fees and signed activation.",
                                 "Wear applies once to internal discharge after activation."],
                    adaptations=dict(physicalExclusivity=True, sameStageTradeExclusivity=True,
                                     efficiency=battery.roundtripEfficiency < 1,
                                     quarterHourlyDayAhead=any(d["dayAheadProductMinutes"] == 15 for d in daily)))
    return dict(**summary, daily=daily, coverage=study.preview, metadata=metadata,
                averageCyclesPerDay=summary["cycles"]/len(daily),
                marketRevenue=dict(daa=fsum(d["marketRevenue"]["daa"] for d in daily), ida=None, idc=None))
