"""Single-process, local-only API and static React host."""
from __future__ import annotations

from datetime import date
import os
import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal
from uuid import uuid4

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict

from .desk import DeskUnavailable, desk_study, study_preview, load_window
from .sizing import register_sizing
from .domain import Battery, InputError, make_study
from .engine import CalculationError, optimize, solver_info

TTL = 3600
LOGGER = logging.getLogger(__name__)


class RunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    studyId: str
    battery: Battery


def create_app(dist: Path | None = None, profile_path: Path | None = None):
    lock = threading.RLock()
    studies, runs = {}, {}

    @asynccontextmanager
    async def lifespan(app):
        from .day_cache import DailyCache
        app.state.cache = DailyCache()
        app.state.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="bess")
        yield
        with lock:
            for row in runs.values():
                if row.get("paused"):
                    row["_cancel"].set()
        app.state.pool.shutdown(wait=True, cancel_futures=True)
        app.state.cache.close()

    app = FastAPI(title="FlexOptima three-market wrapper", lifespan=lifespan)
    # Exposed only for deterministic lifecycle/expiry tests; there is no persistence.
    app.state.studies, app.state.runs, app.state.lock = studies, runs, lock

    app.state.profile_uploads = {}

    def cleanup():
        now = time.monotonic()
        for key, record in list(app.state.profile_uploads.items()):
            if now - record["touched"] > TTL:
                del app.state.profile_uploads[key]
        for key, record in list(studies.items()):
            if now - record["touched"] > TTL:
                del studies[key]
        for key, record in list(runs.items()):
            if record["status"] in ("completed", "failed") and now - record["touched"] > TTL:
                del runs[key]

    def ensure_idle():
        if any(r["status"] in ("queued", "running") for r in runs.values()):
            raise HTTPException(409, detail="Another calculation is running. Wait for it to finish.")

    def enqueue_job(kind, total, work, context=None, cancel=None):
        def execute_job():
            def progress(update):
                with lock:
                    row = runs[run_id]
                    row.update(update, touched=time.monotonic())
                # Pause only between completed evaluations. Keep the local search
                # state and release the API lock for polling, resume and cancel.
                if cancel and "completed" in update:
                    while True:
                        with lock:
                            if not row.get("paused"):
                                break
                            if time.monotonic() - row["touched"] > TTL:
                                cancel.set()
                        if cancel.wait(.2):
                            raise CalculationError("Search cancelled while paused.")

            progress({"status": "running"})
            try:
                result = work(progress)
            except Exception as exc:
                if not cancel or not cancel.is_set():
                    LOGGER.exception("Calculation failed for run %s", run_id)
                progress({"status": "failed", "error": str(exc)})
            else:
                with lock:
                    row = runs[run_id]
                    row.update(status="completed", completed=row["total"], result=result, touched=time.monotonic())

        with lock:
            cleanup()
            ensure_idle()
            run_id = str(uuid4())
            runs[run_id] = {"runId": run_id, "kind": kind, "status": "queued", "total": total,
                           "completed": 0, "error": None, "touched": time.monotonic(), "_context": context, "_cancel": cancel}
            app.state.pool.submit(execute_job)
        return {"runId": run_id}

    @app.get("/api/health")
    def health():
        try:
            return {"ready": True, "solver": solver_info()}
        except Exception as exc:
            return JSONResponse(status_code=503, content={"ready": False, "error": str(exc)})

    @app.get("/api/desk")
    def desk_status():
        configured = False
        if os.getenv("DESK_PRICE_URL"):
            try:
                today = date.today()
                load_window("CZ", today, today)
                configured = True
            except DeskUnavailable:
                pass
        return {"configured": configured, "reserves": bool(os.getenv("ENTSOE_API_TOKEN"))}

    @app.post("/api/studies")
    async def create_study(
        timezone: str = Form("Europe/Prague"),
        dayAheadProduct: Literal["auto", "60", "15"] = Form("auto"),
        zone: str | None = Form(None),
        start: date | None = Form(None),
        end: date | None = Form(None),
        daa: UploadFile | None = File(None),
        ida: UploadFile | None = File(None),
        idc: UploadFile | None = File(None),
    ):
        files = {}
        try:
            for market, upload in (("daa", daa), ("ida", ida), ("idc", idc)):
                if upload is not None:
                    data = await upload.read(32 * 1024 * 1024 + 1)
                    if len(data) > 32 * 1024 * 1024:
                        raise InputError(f"{market.upper()}: maximum file size is 32 MiB.")
                    files[market] = (upload.filename or f"{market}.csv", data)
            # Parsing/calendar work runs off the event loop, including annual files.
            from starlette.concurrency import run_in_threadpool
            if zone or start or end:
                if not zone or not start or not end or daa or timezone != "Europe/Prague" or dayAheadProduct != "auto":
                    raise InputError("Select one bidding zone and date range with automatic delivery products.")
                study = await run_in_threadpool(desk_study, zone, start, end, files)
            else:
                study = await run_in_threadpool(make_study, files, timezone, dayAheadProduct)
        except DeskUnavailable as exc:
            raise HTTPException(503, detail=str(exc)) from exc
        except InputError as exc:
            raise HTTPException(422, detail=str(exc)) from exc
        finally:
            for upload in (daa, ida, idc):
                if upload is not None:
                    await upload.close()
        with lock:
            cleanup()
            studies[study.id] = {"study": study, "touched": time.monotonic()}
        return study_preview(study)

    def execute(run_id, study, battery):
        with lock:
            runs[run_id].update(status="running", touched=time.monotonic())

        def progress(update):
            with lock:
                runs[run_id].update(update, touched=time.monotonic())
        try:
            result = optimize(study, battery, progress)
        except Exception as exc:
            LOGGER.exception("Calculation failed for run %s", run_id)
            with lock:
                runs[run_id].update(status="failed", error=str(exc), touched=time.monotonic())
        else:
            with lock:
                runs[run_id].update(status="completed", result=result, currentMarket=None,
                                    completedDays=len(study.days), touched=time.monotonic())

    @app.post("/api/runs", status_code=202)
    def start_run(body: RunRequest):
        try:
            solver_info()
        except CalculationError as exc:
            raise HTTPException(503, detail=str(exc)) from exc
        with lock:
            cleanup()
            record = studies.get(body.studyId)
            if not record:
                raise HTTPException(404, detail="Study expired or service restarted. Validate the files again.")
            study = record["study"]
            if not study.days:
                raise HTTPException(422, detail="No common complete days are available to calculate.")
            # One active run also bounds memory/queue use for this local application.
            ensure_idle()
            record["touched"] = time.monotonic()
            run_id = str(uuid4())
            runs[run_id] = {"runId": run_id, "status": "queued", "completedDays": 0,
                           "totalDays": len(study.days), "currentDate": None, "currentMarket": None,
                           "error": None, "touched": time.monotonic()}
            app.state.pool.submit(execute, run_id, study, body.battery)
        return {"runId": run_id}

    @app.get("/api/runs/{run_id}")
    def get_run(run_id: str):
        with lock:
            cleanup()
            record = runs.get(run_id)
            if not record:
                raise HTTPException(404, detail="Run expired or service restarted. Validate the files and run again.")
            if record.get("paused") and record["status"] in ("queued", "running"):
                record["touched"] = time.monotonic()
            return {key: value for key, value in record.items() if key not in ("touched", "_context", "_cancel")}

    register_sizing(app, lock, studies, runs, cleanup, enqueue_job)

    from .solar_api import register_solar_routes
    register_solar_routes(app, profile_path, lock, studies, runs, cleanup, enqueue_job)

    static_dir = dist if dist is not None else Path(__file__).resolve().parent.parent / "dist"
    if static_dir.is_dir():
        # Register /api routes first; unknown API paths must never return index.html.
        @app.api_route("/api/{path:path}", methods=["GET", "POST", "PUT", "DELETE"])
        def unknown_api(path: str):
            raise HTTPException(404, detail="Unknown API endpoint.")
        app.mount("/", StaticFiles(directory=static_dir, html=True), name="ui")
    return app


app = create_app()
