"""Opt-in local snapshots. Persist typed JSON and compressed solver output, never pickle."""
import gzip
import json
import os
import sqlite3
import time
from contextlib import contextmanager, closing
from dataclasses import asdict
from datetime import datetime, timezone
from pathlib import Path
from threading import Event
from uuid import uuid4

from fastapi import HTTPException
from pydantic import BaseModel, Field

from .desk import study_preview
from .value import enrich
from .economics import Costs
from .domain import Battery, MarketDay, Study


class Name(BaseModel):
    name: str = Field(min_length=1, max_length=100, pattern=r"\S")


class Save(Name):
    costs: Costs | None = None


@contextmanager
def database():
    path = Path(os.getenv("FLEX_LIBRARY", str(Path.home() / ".flexoptima" / "studies.sqlite")))
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(path, timeout=10)) as db, db:
            db.execute("PRAGMA foreign_keys=ON")
            db.execute("""CREATE TABLE IF NOT EXISTS studies (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, saved TEXT NOT NULL,
                summary TEXT NOT NULL, snapshot BLOB NOT NULL)""")
            db.execute("""CREATE TABLE IF NOT EXISTS dispatch (
                study TEXT REFERENCES studies(id) ON DELETE CASCADE,
                scenario INTEGER, payload BLOB NOT NULL, PRIMARY KEY (study, scenario))""")
            db.execute("""CREATE TABLE IF NOT EXISTS stress_dispatch (
                study TEXT REFERENCES studies(id) ON DELETE CASCADE,
                test TEXT, scenario INTEGER, payload BLOB NOT NULL, PRIMARY KEY (study, test, scenario))""")
            db.execute("""CREATE TABLE IF NOT EXISTS candidate_dispatch (
                study TEXT REFERENCES studies(id) ON DELETE CASCADE,
                cell INTEGER, payload BLOB NOT NULL, PRIMARY KEY (study, cell))""")
            yield db
    except (OSError, sqlite3.Error) as exc:
        raise HTTPException(503, "Local study storage unavailable. Check disk space and permissions.") from exc


def restore_prices(doc):
    source = doc["study"]
    days = {day: {market: MarketDay(tuple(data["prices"]), data["product_minutes"])
                  for market, data in values.items()} for day, values in source["days"].items()}
    study = Study(source["id"], source["timezone"], days, source["preview"])
    return study


def register_library(app, lock, studies, runs, cleanup, lookup):
    @app.get("/api/library")
    def catalog():
        with database() as db:
            return [dict(id=key, name=name, saved=saved, **json.loads(info))
                    for key, name, saved, info in db.execute(
                        "SELECT id,title,saved,summary FROM studies ORDER BY saved DESC")]

    @app.post("/api/sizing/{run_id}/save", status_code=201)
    def save(run_id: str, body: Save):
        row = lookup(run_id)
        ctx = row["_context"]
        if not ctx["details"]:
            raise HTTPException(422, "No completed sizes to save.")
        study = ctx["study"]
        coverage = study.preview
        dates = sorted([*study.days, *(d["date"] for d in coverage["excludedDates"])])
        key = str(uuid4())
        costs = body.costs or ctx.get("costs") or Costs()
        with lock:
            result = row["result"]
            cases = dict(ctx.get("testDetails", {}))
        snapshot = dict(schema=1, joint=ctx.get("joint"), study=asdict(study), result=result, costs=costs.model_dump(),
                        batteries=[b.model_dump() for b in ctx["batteries"]],
                        originalRun=ctx.get("originalRun", run_id))
        markets = list(coverage["markets"])
        if result.get("joint"):
            labels = {"up":"aFRR+", "down":"aFRR−", "fcr":"FCR"}
            markets.extend(labels[k] for k in result["joint"]["config"]["services"])
        summary = dict(source=coverage.get("desk", {}).get("zone", "CSV"),
                       markets=markets, start=dates[0], end=dates[-1],
                       days=len(study.days), sizes=len(ctx["details"]),
                       power=ctx["batteries"][0].maxPowerMW, requested=len(ctx["batteries"]))
        packed = gzip.compress(json.dumps(snapshot, allow_nan=False).encode(), 1)
        with database() as db:
            db.execute("INSERT INTO studies VALUES (?,?,?,?,?)", (key, body.name.strip(),
                       datetime.now(timezone.utc).isoformat(), json.dumps(summary), packed))
            db.executemany("INSERT INTO dispatch VALUES (?,?,?)",
                           [(key, index, payload) for index, payload in ctx["details"].items()])
            db.executemany("INSERT INTO candidate_dispatch VALUES (?,?,?)",
                           ((key, i, data) for i, data in ctx.get("alternatives", {}).items()))
            db.executemany("INSERT INTO stress_dispatch VALUES (?,?,?,?)",
                           [(key, test, idx, data) for test, items in cases.items() for idx, data in items.items()])
        return {"id": key}

    @app.post("/api/library/{key}/open")
    def reopen(key: str):
        with database() as db:
            db.execute("BEGIN")
            row = db.execute("SELECT title,snapshot FROM studies WHERE id=?", (key,)).fetchone()
            if not row:
                raise HTTPException(404, "Study no longer available.")
            details = dict(db.execute("SELECT scenario,payload FROM dispatch WHERE study=?", (key,)))
            alternatives = dict(db.execute("SELECT cell,payload FROM candidate_dispatch WHERE study=?", (key,)))
            cases = {}
            for test, idx, data in db.execute("SELECT test,scenario,payload FROM stress_dispatch WHERE study=?", (key,)):
                cases.setdefault(test, {})[idx] = data
        doc = json.loads(gzip.decompress(row[1]))
        if doc["schema"] == 2:
            from .btm import BtmRequest
            from .hybrid import HybridRequest
            from .solar_inputs import StudyProfiles
            frozen = StudyProfiles.unpack(doc["profiles"])
            config, result, kind = doc["request"], doc["result"], doc["kind"]
            refs = {}
            legacyReplay = kind == "btm" and not frozen.sources
            run_id = str(uuid4())
            study = restore_prices(doc) if kind == "hybrid" else None
            with lock:
                cleanup()
                for label, meta in frozen.overrides.items():
                    token = str(uuid4())
                    data = frozen.solar if label == "pv" else frozen.consumption
                    app.state.profile_uploads[token] = dict(touched=time.monotonic(), meta=meta, values=data)
                    refs[label] = dict(id=token, **meta)
                    config[label+"ProfileId"] = token
                if study:
                    studies[study.id] = dict(study=study,touched=time.monotonic())
                    scenarios = {item["year"]:item["dates"] for item in result["years"]}
                    context = (HybridRequest.model_validate(config), study, scenarios, frozen)
                    total = sum(map(len,scenarios.values()))
                else:
                    context = (BtmRequest.model_validate(config), result["years"], result["sites"], frozen)
                    total = result["scenarioCount"]
                run = dict(runId=run_id, kind=kind, status="completed", result=result,
                           completed=total, total=total, error=None)
                runs[run_id] = dict(**run, _context=context, touched=time.monotonic())
            return dict(name=row[0], kind=kind, run=run, settings=config, profiles=refs, legacyReplay=legacyReplay, view=doc.get("view"),
                        study=study_preview(study) if study else None)
        if doc["schema"] != 1:
            raise HTTPException(409, "Unsupported study format.")
        # Upgrade legacy snapshots in memory only. Preserve the frozen dispatch.
        for s in doc["result"]["scenarios"]:
            if not s.get("error") and "peak" not in s["daily"][0]:
                enrich(s, json.loads(gzip.decompress(details[s["index"]])))
        study = restore_prices(doc)
        batteries = [Battery(**battery) for battery in doc["batteries"]]
        costs = Costs(**doc.get("costs", {}))
        context = dict(operation=doc["result"].get("operation"), joint=doc.get("joint"), study=study, details=details, alternatives=alternatives, costs=costs, testDetails=cases, batteries=batteries, cancel=Event(),
                       originalRun=doc["originalRun"])
        run_id = str(uuid4())
        total = len(study.days) * len(batteries)
        run = dict(runId=run_id, kind="sizing", status="completed", result=doc["result"],
                   completed=total, total=total, error=None)
        with lock:
            cleanup()
            studies[study.id] = dict(study=study, touched=time.monotonic())
            runs[run_id] = dict(**run, _context=context, touched=time.monotonic())
        return dict(name=row[0], costs=costs.model_dump(), run=run, batteries=doc["batteries"],
                    study=study_preview(study))

    @app.post("/api/library/{key}/duplicate", status_code=201)
    def duplicate(key: str, body: Name):
        target = str(uuid4())
        with database() as db:
            if not db.execute("INSERT INTO studies SELECT ?,?,?,summary,snapshot FROM studies WHERE id=?",
                              (target, body.name.strip(), datetime.now(timezone.utc).isoformat(), key)).rowcount:
                raise HTTPException(404, "Study no longer available.")
            for table, fields in (("dispatch","scenario,payload"), ("candidate_dispatch","cell,payload"),
                                  ("stress_dispatch","test,scenario,payload")):
                db.execute(f"INSERT INTO {table} SELECT ?,{fields} FROM {table} WHERE study=?", (target, key))
        return {"id":target}

    @app.patch("/api/library/{key}")
    def rename(key: str, body: Name):
        with database() as db:
            if not db.execute("UPDATE studies SET title=? WHERE id=?", (body.name.strip(), key)).rowcount:
                raise HTTPException(404, "Study no longer available.")
        return {"id": key}

    @app.delete("/api/library/{key}")
    def delete(key: str):
        with database() as db:
            db.execute("DELETE FROM studies WHERE id=?", (key,))
        return {"id": key}
