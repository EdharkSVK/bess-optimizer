"""Duration sweeps use one immutable Study and the existing audited solver."""
import gzip
import json
import logging
import math
import time
from datetime import datetime, timezone
from threading import Event
from typing import Literal

from fastapi import HTTPException, Response, Form, File, UploadFile
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .domain import Battery
from .engine import optimize, solver_info, CalculationError
from .workbook import workbook
from .library import register_library
from .economics import Costs
from .auto_size import Search, candidates, search_sizes, verify
from .reference import manifest
from .refinement import EXTRA
from .stress import register_tests
from .value import enrich
from .joint import CONTRIBUTIONS, optimize_joint, prepare, select_services, settings
from .reserve_api import ReserveOptions, read_uploads
from .reserve import Operation


class Sweep(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    studyId: str
    battery: Battery
    operation: Operation | None = None
    search: Search | None = None
    durations: list[float] = Field(min_length=1, max_length=24)


class PriceFile(BaseModel):
    model_config = ConfigDict(extra="forbid")
    service: Literal["up", "down", "fcr"]
    minutes: Literal[15, 30, 60, 120, 240] | None = None


class JointSweep(Sweep):
    priceFiles: list[PriceFile] = Field(default_factory=list, max_length=3)
    options: ReserveOptions
    reuseRun: str | None = None


class Cancelled(Exception):
    pass


def compare(study, batteries, context, progress):
    scoring = context.get("score_only", False)
    cache = context.get("cache")
    initial = cache.hits if cache else 0
    scenarios = []
    previous = None
    for index, battery in enumerate(batteries):
        if context["cancel"].is_set():
            break
        def report(update):
            if context["cancel"].is_set():
                raise Cancelled()
            progress({**update, "completed": index * len(study.days) + update["completedDays"],
                      "scenario": index + 1})
        try:
            if context.get("operation") or context.get("joint"):
                operation = Operation.model_validate(context.get("operation") or {})
                result = optimize_joint(study, battery, context.get("joint"), report, operation,
                                        compare=not scoring and context.get("physical", True), cache=cache, score_only=scoring)
            elif scoring:
                result = optimize(study, battery, report, cache=cache, score_only=True)
            else:
                result = (cache.calculate if cache else optimize)(study, battery, report)
        except Cancelled:
            break
        except Exception as exc:
            logging.exception("Failed sizing scenario %s", index)
            scenarios.append(dict(index=index, battery=battery.model_dump(), error=str(exc)))
            continue
        if scoring:
            scenarios.append(dict(index=index, battery=battery.model_dump(), daily=result["daily"],
                                  **{k: result[k] for k in ("totalRevenue", "wearCost", "wearAdjustedMargin", "cycles")}))
            continue
        # Keep full dispatch out of polling responses and bound resident memory.
        context["details"][index] = gzip.compress(json.dumps(result, allow_nan=False).encode(), compresslevel=1)
        bought = sold = cost = receipts = 0.
        daily = []
        for day in result["daily"]:
            daily.append({k: day[k] for k in ("date", "totalRevenue", "wearCost", "wearAdjustedMargin", "cycles")})
            if "daa" in day.get("stages", {}) and len(day["stages"]) > 1:
                daily[-1]["matchedDayAhead"] = day["stages"]["daa"]["wearAdjustedGain"]
            if "comparison" in day:
                daily[-1]["comparison"] = day["comparison"]
            # All amounts are signed cash flows, including financial closures.
            flows = dict(sales=0., purchases=0., negativeBuys=0., negativeSales=0.)
            if context.get("joint"):
                flows.update({key: day[key] for key in CONTRIBUTIONS})
            for row in day["schedule"]:
                for trade in row["trades"].values():
                    buy = (trade["buyMW"] + trade["buyToCloseMW"]) / 4
                    sell = (trade["sellMW"] + trade["sellToCloseMW"]) / 4
                    price = trade["price"]
                    bought += buy
                    sold += sell
                    cost += buy * price
                    receipts += sell * price
                    flows["purchases" if price >= 0 else "negativeBuys"] -= buy * price
                    flows["sales" if price >= 0 else "negativeSales"] += sell * price
            if not math.isclose(sum(flows.values()), day["totalRevenue"], abs_tol=.001, rel_tol=1e-7):
                raise CalculationError(f"Cash flows do not reconcile on {day['date']}.")
            daily[-1].update(flows)
        margin = result["wearAdjustedMargin"]
        delta = margin - previous["wearAdjustedMargin"] if previous else None
        added = battery.capacityMWh - previous["battery"]["capacityMWh"] if previous else None
        summary = {k: result[k] for k in ("totalRevenue", "wearCost", "wearAdjustedMargin", "cycles")}
        summary.update(index=index, battery=battery.model_dump(), daily=daily,
                       buyPrice=cost / bought if bought > 1e-8 else None,
                       sellPrice=receipts / sold if sold > 1e-8 else None,
                       perMW=margin / battery.maxPowerMW, perMWh=margin / battery.capacityMWh,
                       delta=delta, addedMWh=added, incremental=delta / added if added else None)
        if context.get("physical", True):
            enrich(summary, result)
        scenarios.append(summary)
        previous = summary
        del result
    return dict(scenarios=scenarios, cachedDays=cache.hits-initial if cache else 0, cancelled=context["cancel"].is_set(), requested=len(batteries),
                finished=datetime.now(timezone.utc).isoformat())


def register_sizing(app, lock, studies, runs, cleanup, enqueue):
    @app.post("/api/sizing", status_code=202)
    def start(body: Sweep):
        if body.operation:
            return submit(body)
        try:
            solver_info()
        except CalculationError as exc:
            raise HTTPException(503, detail=str(exc)) from exc
        return submit(body)

    @app.post("/api/sizing/reserves", status_code=202)
    def joint_sizing(config: str = Form(...), files: list[UploadFile] | None = File(None), preview: bool = False):
        try:
            body = JointSweep.model_validate_json(config)
        except ValidationError:
            raise HTTPException(422, "Check reserve options, durations and battery settings.") from None
        if body.reuseRun and (files or preview):
            raise HTTPException(422, "Choose saved reserve inputs or new files.")
        uploads = [] if body.reuseRun else read_uploads(body.options, files)
        if body.priceFiles:
            services = [item.service for item in body.priceFiles]
            if (len(uploads) != len(services) or sorted(services) != sorted(body.options.services)
                    or len(set(services)) != len(services)):
                raise HTTPException(422, "Attach exactly one price file for each included reserve.")
            uploads = [(raw, item.service, item.minutes) for raw, item in zip(uploads, body.priceFiles)]
        return submit(body, uploads, preview)

    def submit(body, uploads=None, preview=False):
        durations = sorted(body.durations)
        if durations[0] <= 0 or any(b - a < 1e-6 for a, b in zip(durations, durations[1:])):
            raise HTTPException(422, detail="Choose distinct positive durations.")
        base = body.battery
        batteries = []
        for hours in durations:
            capacity = base.capacityMWh if hours == base.capacityMWh / base.maxPowerMW else hours * base.maxPowerMW
            if not math.isfinite(capacity) or capacity <= 0 or (batteries and capacity <= batteries[-1].capacityMWh):
                raise HTTPException(422, detail="Choose finite, distinct capacities.")
            batteries.append(Battery(**{**base.model_dump(), "capacityMWh": capacity}))
        if body.search and not preview:
            try:
                grid, groups = candidates(base, durations, body.search, isinstance(body, JointSweep))
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from None
            batteries = [b for group in groups for _, b in group]
        with lock:
            cleanup()
            record = studies.get(body.studyId)
            if not record or "study" not in record:
                raise HTTPException(404, detail="Study expired. Preview prices again.")
            study = record["study"]
            if not study.days:
                raise HTTPException(422, detail="No eligible days.")
            adaptive = body.search and body.search.adaptive and not preview
            if adaptive and len(study.days) * 2 > 9500:
                raise HTTPException(422, "Two full replays require at most 4,750 days.")
            if not adaptive and len(study.days) * len(batteries) > 9500:
                raise HTTPException(422, detail="Split this study into fewer than 9,501 scenario-days.")
            record["touched"] = time.monotonic()
            context = {"cache": app.state.cache, "study": study, "details": {}, "cancel": Event(), "batteries": batteries}
            if body.operation and study.preview["markets"] != ["daa"]:
                raise HTTPException(422, "Custom charge limits require day-ahead prices without intraday trades.")
            if body.operation or isinstance(body, JointSweep):
                context["operation"] = (body.operation or Operation()).model_dump()
            cfg = None
            if isinstance(body, JointSweep):
                try:
                    cfg = settings(study, base, body.options)
                except ValueError as exc:
                    raise HTTPException(422, str(exc)) from None
                context["options"] = body.options.model_dump()
                if body.reuseRun:
                    parent = lookup(body.reuseRun, False)
                    if parent["kind"] not in ("sizing", "reserve-preview") or parent["status"] != "completed":
                        raise HTTPException(422, "Choose a completed reserve preview or sizing run.")
                    prior = parent["_context"]
                    frozen = prior.get("joint")
                    if not frozen or prior["study"].id != study.id:
                        raise HTTPException(422, "Saved reserve inputs do not match these settings.")
                    try:
                        context["joint"] = select_services(frozen, context["options"])
                    except ValueError as exc:
                        raise HTTPException(422, str(exc)) from None

            if preview:
                def check(progress):
                    frozen = prepare(study, cfg, uploads, progress, context["cancel"], preview=True)
                    if not frozen:
                        return dict(cancelled=True)
                    context["joint"] = frozen
                    return dict(cancelled=False, joint=frozen["info"])
                return enqueue("reserve-preview", len(study.days), check, context)

            if body.search:
                context["search"] = dict(**body.search.model_dump(), limitMW=base.maxPowerMW, durations=durations)

            def work(progress):
                if cfg and not context.get("joint"):
                    context["joint"] = prepare(study, cfg, uploads, progress, context["cancel"])
                if body.search:
                    result = search_sizes(study, context, progress, compare, body.search, grid, groups)
                else:
                    result = compare(study, batteries, context, progress)
                if not result.get("cancelled") and "reference" not in result:
                    result["reference"] = manifest(study, context)
                if context.get("operation"):
                    result["operation"] = context["operation"]
                if context.get("joint"):
                    result["joint"] = context["joint"]["info"]
                return result

            count = len(batteries) + (EXTRA+2+2*int(bool(body.search.powerBlockKW)) if adaptive else 0)
            return enqueue("sizing", len(study.days) * count, work, context)

    def lookup(run_id, complete=True):
        with lock:
            cleanup()
            row = runs.get(run_id)
            if not row or row.get("kind") not in (("sizing",) if complete else ("sizing","stress","benchmark","reserve","reserve-preview")):
                raise HTTPException(404, detail="Comparison expired. Please rerun.")
            if complete and row["status"] != "completed":
                raise HTTPException(409, detail="Comparison is not ready.")
            row["touched"] = time.monotonic()
            return row

    register_library(app, lock, studies, runs, cleanup, lookup)
    register_tests(app, lock, lookup, enqueue, compare)
    from .quotes import register_quotes
    register_quotes(app, lookup)
    from .history import register_history
    register_history(app, lock, lookup, enqueue)
    from .reserve_api import register_reserves
    register_reserves(app, lock, lookup, enqueue)

    @app.get("/api/sizing/{run_id}/resume")
    def resume(run_id: str):
        from .desk import study_preview
        row = lookup(run_id, False)
        if row["kind"] != "sizing":
            raise HTTPException(404, "Sizing study required.")
        ctx = row["_context"]
        study = ctx["study"]
        with lock:
            studies[study.id] = dict(study=study, touched=time.monotonic())
        return dict(search=ctx.get("search"), options=ctx.get("options"), operation=ctx.get("operation"), study=study_preview(study),
                    batteries=[b.model_dump() for b in ctx["batteries"]],
                    run={k:v for k,v in row.items() if k not in ("_context","touched")})

    @app.post("/api/sizing/{run_id}/cancel")
    def cancel(run_id: str):
        lookup(run_id, False)["_context"]["cancel"].set()
        return {"requested": True}

    @app.post("/api/sizing/{run_id}/candidate/{index}", status_code=202)
    def replay(run_id: str, index: int):
        row = lookup(run_id)
        ctx = row["_context"]
        search = row["result"].get("search") or {}
        grid = search.get("grid", [])
        if not search.get("adaptive") or not 0 <= index < len(grid) or grid[index]["net"] is None:
            raise HTTPException(422, "Choose a tested adaptive size.")
        if index in ctx.get("alternatives", {}) or index in search["verified"]:
            return {"ready": True}
        cell = grid[index]
        b = ctx["batteries"][0].model_copy(update=dict(maxPowerMW=cell["mw"], capacityMWh=cell["mwh"]))
        local = dict(ctx, details={}, cancel=Event(), batteries=[b], cache=app.state.cache)

        def work(progress):
            if manifest(ctx["study"], ctx)["digest"] != row["result"]["reference"]["digest"]:
                raise ValueError("Inputs or model changed. Rerun sizing before regenerating dispatch.")
            result = compare(ctx["study"], [b], local, progress)
            verify(cell, result["scenarios"][0])
            with lock:
                ctx.setdefault("alternatives", {})[index] = local["details"][0]
                row["touched"] = time.monotonic()
            return {"ready": True}

        return enqueue("candidate", len(ctx["study"].days), work)

    @app.get("/api/sizing/{run_id}/candidate/{index}")
    def candidate(run_id: str, index: int):
        row = lookup(run_id)
        ctx = row["_context"]
        grid = row["result"].get("search", {}).get("grid", [])
        if not 0 <= index < len(grid) or grid[index]["revenue"] is None:
            raise HTTPException(404, "This size was not calculated.")
        cell = grid[index]
        data = ctx.get("alternatives", {}).get(index)
        if data is None:
            for i, b in enumerate(ctx["batteries"]):
                if b.maxPowerMW == cell["mw"] and b.capacityMWh == cell["mwh"]:
                    data = ctx["details"].get(i)
                    break
        if data is None:
            raise HTTPException(404, "This older study only saved dispatch at the original winning power. Rerun to inspect other sizes.")
        return Response(data, media_type="application/json", headers={"Content-Encoding": "gzip"})

    @app.get("/api/sizing/{run_id}/detail/{index}")
    def detail(run_id: str, index: int):
        data = lookup(run_id)["_context"]["details"].get(index)
        if not data:
            raise HTTPException(404, detail="No dispatch available for this scenario.")
        return Response(data, media_type="application/json", headers={"Content-Encoding": "gzip"})

    @app.get("/api/sizing/{run_id}/workbook")
    @app.post("/api/sizing/{run_id}/workbook")
    def export(run_id: str, costs: Costs | None = None):
        row = lookup(run_id)
        if not row["_context"]["details"]:
            raise HTTPException(422, detail="No successful scenarios to export.")
        content = workbook(run_id, row["_context"], row["result"], costs or row["_context"].get("costs") or Costs())
        return Response(content, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        headers={"Content-Disposition": f'attachment; filename="FlexOptima-{run_id[:8]}.xlsx"'})
