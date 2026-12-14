"""Day-ahead and reserve sizing on one frozen set of effective inputs."""
from datetime import datetime
from hashlib import sha256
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


def prepare(study, cfg, files, progress, cancel):
    days, sources = {}, []
    coverage = dict.fromkeys(cfg.services, 0)
    dates = sorted(study.days)
    for day, _, data, counts in reserve_days(study, cfg, dates, files, progress, cancel, sources):
        days[day] = data
        for key, count in counts.items():
            coverage[key] += count
    if cancel.is_set():
        return None
    missing = [k for k, count in coverage.items() if not count]
    if missing:
        labels = {"up": "aFRR+", "down": "aFRR−", "fcr": "FCR"}
        raise ValueError("No complete reserve blocks for " + ", ".join(labels[k] for k in missing)
                         + ". Check dates, prices and activation data or choose capacity only.")
    return dict(days=days, info=dict(config=cfg.model_dump(exclude={"index", "start", "end"}),
                                     coverage=coverage, blocks=len(dates)*1440//cfg.blockMinutes, sources=sources))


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


def optimize_joint(study, battery, frozen, progress):
    daily = []
    zone = ZoneInfo(study.timezone)
    cfg = frozen["info"]["config"]
    for i, (day, products) in enumerate(study.days.items()):
        progress(dict(currentDate=day, completedDays=i))
        market = products["daa"]
        midnight = datetime.fromisoformat(day).replace(tzinfo=zone)
        totals, rows = reserve.backtest_day(battery, market, frozen["days"][day], cfg["blockMinutes"],
                                            midnight, comparison=False)
        daily.append(dict(date=day, marketRevenue=dict(daa=totals["dayAheadEUR"], ida=None, idc=None),
                          **{k: totals[k] for k in CONTRIBUTIONS},
                          totalRevenue=totals["marginEUR"]+totals["wearEUR"], wearCost=totals["wearEUR"],
                          wearAdjustedMargin=totals["marginEUR"], cycles=totals["cycles"],
                          internalDischargedMWh=totals["cycles"]*battery.capacityMWh,
                          averageCyclesPerDay=totals["cycles"], dayAheadProductMinutes=market.product_minutes,
                          schedule=[delivery(r, battery) for r in rows], stages={}))
        progress(dict(currentDate=day, completedDays=i+1))
    summary = {k: fsum(d[k] for d in daily) for k in
               ("totalRevenue", "wearCost", "wearAdjustedMargin", "cycles", "internalDischargedMWh")}
    digest = sha256(Path(reserve.__file__).read_bytes()).hexdigest()
    metadata = dict(source="reserve.py", sha256=digest, wrapperVersion="joint-1",
                    solver=dict(name="SciPy HiGHS", version=scipy.__version__, sourceSha256=digest),
                    battery=battery.model_dump(), timezone=study.timezone, reserveOptions=cfg,
                    assumptions=["Day-ahead and reserves co-optimised with perfect foresight.",
                                 "50% stored energy at both daily boundaries. Whole MW reserve bids.",
                                 "30 min aFRR and 20 min FCR headroom. Missing blocks disable that service.",
                                 "Gross includes day-ahead settlement, capacity fees and signed activation.",
                                 "Wear applies once to internal discharge after activation."],
                    adaptations=dict(physicalExclusivity=True, sameStageTradeExclusivity=True,
                                     efficiency=battery.roundtripEfficiency < 1,
                                     quarterHourlyDayAhead=any(d["dayAheadProductMinutes"] == 15 for d in daily)))
    return dict(**summary, daily=daily, coverage=study.preview, metadata=metadata,
                averageCyclesPerDay=summary["cycles"]/len(daily),
                marketRevenue=dict(daa=fsum(d["marketRevenue"]["daa"] for d in daily), ida=None, idc=None))
