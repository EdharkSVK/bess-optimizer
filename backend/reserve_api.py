"""Optional reserve run for one completed standalone battery study."""
from datetime import datetime, date, time, timedelta, timezone
from math import fsum
from threading import Event
from typing import Literal
from uuid import uuid4
from zoneinfo import ZoneInfo
from fastapi import File, Form, HTTPException, UploadFile
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from .reserve_data import Grid, czech
from .reserve import backtest_day, inputs


class ReserveOptions(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source: Literal["cz","csv"]
    services: list[Literal["up","down","fcr"]] = Field(min_length=1,max_length=3)
    calls: bool = True
    blockMinutes: Literal[15,30,60,120,240] = 240


class Request(ReserveOptions):
    index: int = Field(ge=0)
    start: date
    end: date


def validate(study, cfg):
    if not 0 <= (cfg.end-cfg.start).days < 366:
        raise ValueError("Select an ordered window up to 366 calendar days.")
    if len(set(cfg.services)) != len(cfg.services):
        raise ValueError("Select distinct products.")
    if cfg.source=="cz":
        if (study.preview.get("desk") or {}).get("zone","CZ")!="CZ" or study.timezone!="Europe/Prague":
            raise ValueError("ČEPS requires CZ prices on the Europe/Prague calendar.")
        if cfg.blockMinutes!=240 or cfg.start < date(2025,9,4):
            raise ValueError("Use CSV for other product eras. Czech live data uses 4-hour blocks from 4 Sep 2025.")
    dates = sorted(day for day,markets in study.days.items() if "daa" in markets
                   and cfg.start.isoformat()<=day<=cfg.end.isoformat())
    if not dates:
        raise ValueError("Choose a study window with complete day-ahead prices.")
    return dates


def read_uploads(cfg, files):
    if bool(files)!=(cfg.source=="csv"):
        raise HTTPException(422,"Attach reserve CSV files for CSV mode only.")
    remaining,uploads = 64*1024*1024,[]
    for f in files or []:
        raw = f.file.read(remaining+1)
        remaining -= len(raw)
        if remaining < 0:
            raise HTTPException(413,"Reserve CSV files exceed 64 MiB combined.")
        uploads.append(raw)
    return uploads


def reserve_days(study, cfg, dates, files, progress, cancel, sources):
    """Normalise each input once, shared across every duration."""
    zone = ZoneInfo(study.timezone)
    start = datetime.combine(cfg.start,time(),zone)
    end = datetime.combine(cfg.end+timedelta(days=1),time(),zone)
    while start < end:
        stop = min(end,start+timedelta(days=28)) if cfg.source=="cz" else end
        subset = [d for d in dates if start.date().isoformat() <= d < stop.date().isoformat()]
        if not subset:
            start = stop
            continue
        grid = Grid(start,stop)
        if cfg.source=="cz":
            czech(grid,start,stop,cfg.services,cfg.calls,progress,cancel)
        else:
            for raw in files:
                if isinstance(raw, tuple):
                    payload, service, interval = raw
                    grid.upload_prices(payload, service, zone, interval)
                else:
                    grid.upload(raw, cfg.services)
        sources.extend(f"{start.date()} to {stop.date()} (exclusive) · {s}" for s in grid.sources)
        for day in subset:
            if cancel.is_set():
                return None
            midnight = datetime.combine(date.fromisoformat(day),time(),zone)
            data,counts = inputs(grid,midnight,cfg)
            yield day, midnight, data, counts
        start = stop


def calculate(study,battery,cfg,dates,files,progress,cancel):
    daily,rows,sources = [],[],[]
    method = ["Perfect foresight. Day-ahead only vs day-ahead plus reserves. Separate from investment and intraday results.",
              "50% stored energy at both ends of each day. Physical flows netted every 15 min. Positive MW exports.",
              "1 MW bids. Headroom at both ends of each quarter for 30 min aFRR and 20 min symmetric FCR. FCR capacity only.",
              "Uplift = capacity fees + net call effect − forgone day-ahead margin. All margins include wear.",
              "No-call comparison fixes awards and reoptimises day-ahead. Missing inputs disable that product block.",
              "Fees in EUR/MW/h. Energy prices in EUR/MWh. Downward calls have negative signed MWh."]
    if cfg.source=="cz":
        method += ["ČEPS zone via ENTSO-E A81 daily A06 prices. Assume full acceptance up to reported quantity."]
        if cfg.calls and set(cfg.services)-{"fcr"}:
            method += ["ČEPS minute system activation / daily procured MW, capped at 100%. Indicative current price.",
                       "System proxy excludes longer tenders and individual bid priority. Not a settled asset revenue."]
    for day, midnight, data, counts in reserve_days(study,cfg,dates,files,progress,cancel,sources):
        progress(dict(currentDate=day, completed=len(daily)))
        totals,schedule = backtest_day(battery,study.days[day]["daa"],data,cfg.blockMinutes,midnight)
        if totals["noCallEUR"] is None:
            raise ValueError(f"{day} has no feasible fixed-award counterfactual. Try a capacity-only comparison.")
        daily.append(dict(date=day,**totals,**{k+"Blocks":v for k,v in counts.items()}))
        rows.extend(schedule)
    if cancel.is_set():
        return None
    coverage = {k:sum(day[k+"Blocks"] for day in daily) for k in cfg.services}
    if not any(coverage.values()):
        raise ValueError("No complete reserve blocks. Check dates, timezone, fractions and prices or choose capacity only.")
    return dict(id=str(uuid4()),created=datetime.now(timezone.utc).isoformat(),config=cfg.model_dump(mode="json"),
                battery=battery.model_dump(),sources=sources,method=method,coverage=coverage,
                blocks=len(dates)*1440//cfg.blockMinutes,excludedDays=(cfg.end-cfg.start).days+1-len(dates),
                daily=daily,rows=rows,totals={key:fsum(d[key] for d in daily) for key in totals})


def register_reserves(app,lock,lookup,enqueue):
    @app.post("/api/sizing/{run_id}/reserve",status_code=202)
    def reserve(run_id:str,config:str=Form(...),files:list[UploadFile]|None=File(None)):
        row = lookup(run_id)
        ctx = row["_context"]
        study = ctx["study"]
        try:
            cfg = Request.model_validate_json(config)
            dates = validate(study,cfg)
        except ValidationError:
            raise HTTPException(422,"Invalid reserve settings. Check dates, products and block length.") from None
        except ValueError as exc:
            raise HTTPException(422,str(exc)) from None
        if not any(s["index"]==cfg.index and not s.get("error") for s in row["result"]["scenarios"]):
            raise HTTPException(422,"Choose a calculated battery size.")
        battery = ctx["batteries"][cfg.index]
        if battery.maxPowerMW < 1:
            raise HTTPException(422,"The reserve model requires at least 1 MW.")
        uploads = read_uploads(cfg, files)
        cancel = Event()

        def run(progress):
            payload = calculate(study,battery,cfg,dates,uploads,progress,cancel)
            with lock:
                if cancel.is_set() or not payload:
                    return dict(cancelled=True)
                row["result"] = {**row["result"],"reserve":payload}
            return dict(cancelled=False,reserve=payload)
        return enqueue("reserve",len(dates),run,dict(cancel=cancel,parent=run_id))
