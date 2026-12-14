"""Year-batched, day-ahead-only comparisons. Reuse the checked solver without retaining schedules."""
from calendar import isleap
from dataclasses import replace
from datetime import date
from math import fsum
from threading import Event
import time
from uuid import uuid4

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from .desk import desk_study
from .desk_feed import TZ, ZONES
from .engine import solver_info, solver_path


class Batch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    zones: list[str] = Field(min_length=1, max_length=5)
    start: int = Field(ge=2016)
    end: int
    matched: bool = True
    compression: float = Field(ge=0, le=100, default=0)


def aggregate(zone, battery, days, compressed=None):
    """Keep enough for annual, rolling and sensitivity screens, with no price interpolation."""
    mw, energy = battery["maxPowerMW"], battery["capacityMWh"]
    grouped = {}
    for d in days:
        grouped.setdefault(d['date'][:7], []).append(d)
    months = []
    for key, group in sorted(grouped.items()):
        months.append(dict(period=key, days=len(group), margin=fsum(d['wearAdjustedMargin'] for d in group)))
    years = []
    for y in sorted(set(int(d["date"][:4]) for d in days)):
        group = [d for d in days if int(d["date"][:4]) == y]
        values = sorted(d["wearAdjustedMargin"] for d in group)
        known = all(d.get('negativeHours') is not None for d in group)
        years.append(dict(year=y, days=len(group), calendar=365+int(isleap(y)),
                          gross=fsum(d["totalRevenue"] for d in group), wear=fsum(d["wearCost"] for d in group),
                          margin=fsum(values), cycles=fsum(d["cycles"] for d in group),
                          noTopTen=fsum(values[:-10]) if len(values)>10 else None,
                          negativeHours=fsum(d["negativeHours"] for d in group) if known else None,
                          negativeDayMargin=fsum(d["wearAdjustedMargin"] for d in group if d["negativeHours"]) if known else None,
                          compressed=compressed))
    return dict(zone=zone, hours=energy/mw, mw=mw, mwh=energy, years=years, months=months)


def rolling(months):
    from datetime import date
    out = []
    for i, last in enumerate(months[11:], 11):
        group = months[i-11:i+1]
        a, b = [date.fromisoformat(x["period"]+"-01") for x in (group[0],last)]
        if (b.year-a.year)*12+b.month-a.month != 11:
            continue
        days = sum(r['days'] for r in group)
        length = (date(b.year+(b.month==12), b.month%12+1, 1)-a).days
        if days/length >= .99:
            out.append(dict(period=last['period'],days=days,margin=fsum(r['margin'] for r in group)))
    return out


def priced(series, costs):
    from .economics import recovery_factor
    recovery = recovery_factor(costs)
    previous = {}
    output = []
    for item in series:
        rows = []
        for r in item['years']:
            operating = (r["gross"]*costs.realisation/100-r["wear"])*costs.availability/100
            key = item['zone'], r["year"]
            prior = previous.get(key)
            years = r['days']/r['calendar']
            extra = None
            if prior and recovery and years >= .99 and r.get("reserveAdequate", True):
                extra = (operating-prior[0])/(years*recovery*(item['mwh']-prior[1])*1000)
            previous[key] = operating,item['mwh']
            rows.append(dict(r,extra=extra,perMW=r["margin"]/item['mw'],perMWh=r['margin']/item['mwh']))
        output.append(dict(zone=item['zone'],hours=item['hours'],mw=item['mw'],mwh=item['mwh'],
                           years=rows,rolling=rolling(item['months'])))
    return output


def register_history(app, lock, lookup, enqueue):
    from datetime import datetime
    from .stress import Shock

    @app.post('/api/sizing/{run_id}/benchmark', status_code=202)
    def start(run_id: str, config: Batch):
        row = lookup(run_id)
        ctx = row['_context']
        if (config.end < config.start or config.end > datetime.now(TZ).year or
                len(set(config.zones)) != len(config.zones) or not set(config.zones) <= set(ZONES)):
            raise HTTPException(422, 'Select distinct supported zones and ordered years through this year.')
        batteries = [ctx["batteries"][s["index"]] for s in row['result']['scenarios'] if not s.get("error")]
        if not batteries:
            raise HTTPException(422, 'Calculate a size first.')
        cancel = Event()
        variants = 2 if config.compression else 1
        total = len(config.zones)*len(batteries)*variants*(
            date(config.end+1,1,1)-date(config.start,1,1)).days

        def run(progress):
            info,path = solver_info(),solver_path()
            series, coverage = {}, []
            completed = 0
            for year in range(config.start,config.end+1):
                studies = {}
                for zone in config.zones:
                    if cancel.is_set():
                        return dict(cancelled=True)
                    progress(dict(currentDate=f"Reading {zone} · {year}"))
                    studies[zone] = desk_study(zone,date(year,1,1),date(year,12,31),{})
                common = set.intersection(*(set(s.days) for s in studies.values()))
                for zone, study in studies.items():
                    dates = sorted(common if config.matched else study.days)
                    meta = study.preview["desk"]
                    calendar = 365+int(isleap(year))
                    coverage.append(dict(zone=zone, year=year, calendar=calendar, available=len(study.days),
                                         days=len(dates), revision=meta["revision"], hash=meta['snapshotHash'],
                                         split=zone in ("AT","DE-LU") and year<=2018))
                    completed += (calendar-len(dates))*len(batteries)*variants
                    if not dates:
                        continue
                    sample = replace(study,days={d:study.days[d] for d in dates})
                    cases = [sample]
                    if config.compression:
                        cases.append(Shock(kind='compress',value=config.compression).inputs(sample,batteries)[0])
                    for j, battery in enumerate(batteries):
                        days = []
                        compressed = None
                        for k, case in enumerate(cases):
                            gain = []
                            stream = app.state.cache.stream(case,battery,path,info)
                            for day, stages in zip(dates,stream,strict=True):
                                if cancel.is_set():
                                    return dict(cancelled=True)
                                result = stages["daa"]
                                margin = result["totalRevenue"]-result["wearCost"]
                                gain.append(margin)
                                if not k:
                                    days.append(dict(date=day,totalRevenue=result['totalRevenue'],
                                        wearCost=result['wearCost'], wearAdjustedMargin=margin,
                                        cycles=result["internalDischargedMWh"]/battery.capacityMWh,
                                        negativeHours=sum(p<0 for p in case.days[day]["daa"].prices)/4))
                                completed += 1
                                if completed%5==0 or day==dates[-1]:
                                    with lock:
                                        row["touched"]=time.monotonic()
                                    progress(dict(currentDate=f"{zone} · {day} · size {j+1}/{len(batteries)}",
                                                  completed=completed))
                            if k:
                                compressed = fsum(gain)
                        step = aggregate(zone,battery.model_dump(),days,compressed)
                        key = zone,j
                        if key in series:
                            for field in ('years','months'):
                                series[key][field].extend(step[field])
                        else:
                            series[key]=step
            if cancel.is_set():
                return dict(cancelled=True)
            benchmark = dict(id=str(uuid4()),config=config.model_dump(),series=list(series.values()),coverage=coverage)
            with lock:
                row["result"] = {**row["result"], "benchmark":benchmark}
            return dict(cancelled=False, benchmark=benchmark)
        return enqueue('benchmark',total,run,dict(cancel=cancel,parent=run_id))
