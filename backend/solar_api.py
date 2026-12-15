"""Profile and solar-study API routes on the local optimizer service."""
from __future__ import annotations

import csv
from hashlib import sha256
import gzip
import json
from dataclasses import asdict
from uuid import uuid4
from datetime import timezone
import time
from datetime import datetime
from typing import Literal
from threading import Event
from zoneinfo import ZoneInfo

from fastapi import HTTPException, Query, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import Field

from .solar_search import DispatchCache, design, prepare_search, reprice
from .btm import BtmRequest, Costs, Inputs, candidate_sizes, evaluate, run_btm
from .engine import CalculationError, solver_info
from .hybrid import HybridRequest, hybrid_day, new_solver, prepare_hybrid, pv_quarters, run_hybrid
from .profiles import ProfileCatalog, replay_load
from .presets import VERSION, local_grid, method
from .library import database, Name
from .solar_inputs import parse_profile, summary, StudyProfiles
from .screening import ScreenRequest, screen


class Pricing(Inputs):
    costs: Costs
    budget: float | None = Field(default=None, ge=0, le=1e12)


class SolarView(Inputs):
    candidate: int | None = Field(default=None, ge=0)
    pins: list[int] = Field(default_factory=list, max_length=5)
    tab: str = Field(default="Overview", max_length=32)
    site: str | None = Field(default=None, max_length=100)
    year: int | None = None
    day: str | None = Field(default=None, max_length=10)
    month: str | None = Field(default=None, max_length=7)


class SolarSave(Name):
    view: SolarView | None = None
    pricing: Pricing | None = None


class BtmDetail(Inputs):
    candidate: int = Field(ge=0)
    year: int
    site: str


class HybridDetail(Inputs):
    candidate: int | None = Field(default=None, ge=0)
    year: int
    date: str


def register_solar_routes(app, profile_path, lock, studies, runs, cleanup, enqueue):
    catalog = ProfileCatalog() if profile_path is None else ProfileCatalog(profile_path)

    def get_pv(tech, year):
        try:
            return catalog.pv(tech, year)
        except KeyError as exc:
            raise HTTPException(404, detail=exc.args[0]) from exc
        except (OSError, ValueError) as exc:
            raise HTTPException(503, detail=f"Czech PV catalog error: {exc}") from exc

    def get_context(run_id, kind):
        with lock:
            cleanup()
            record = runs.get(run_id)
            if not record or record.get("kind") != kind or record["status"] != "completed":
                raise HTTPException(404, detail="Completed solar study unavailable. Run the study again.")
            record["touched"] = time.monotonic()
            return record["_context"]

    cache = DispatchCache()

    def start_search(kind, context, coverage=None, estimate=False):
        cancel = Event()
        try:
            total, work = prepare_search(context, coverage, cache, cancel, app.state.cache)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        if estimate:
            return dict(total=total,limit=6000 if kind=="btm" else 50000)
        def run(progress):
            result = work(progress)
            if kind == "btm" and "search" in result:
                result["loadSources"] = context[3].sources
            return result
        return enqueue(kind, total, run, context, cancel)

    @app.post("/api/solar/{run_id}/pause")
    def pause_search(run_id: str, paused: bool):
        with lock:
            row = runs.get(run_id)
            if (not row or row.get("kind") not in ("btm", "hybrid") or not row.get("_cancel")
                    or row["status"] not in ("queued", "running") or row["_cancel"].is_set()):
                raise HTTPException(404, "Active solar search unavailable.")
            row.update(paused=paused, touched=time.monotonic())
        return {"paused": paused}

    @app.post("/api/solar/{run_id}/cancel")
    def cancel_search(run_id: str):
        with lock:
            row = runs.get(run_id)
            if not row or row.get("kind") not in ("btm", "hybrid") or not row.get("_cancel") or row["status"] not in ("queued", "running"):
                raise HTTPException(404, "Active solar search unavailable.")
            row["_cancel"].set()
        return {"cancelled": True}

    def search_result(run_id):
        with lock:
            cleanup()
            row = runs.get(run_id)
            if (not row or row["status"] != "completed" or row["kind"] not in ("hybrid", "btm")
                    or "search" not in row["result"]):
                raise HTTPException(404, "Completed solar search unavailable.")
            row["touched"] = time.monotonic()
            return row["result"]["search"]

    def selected(run_id, request, index):
        cells = search_result(run_id)["cells"]
        if index is None or index >= len(cells) or not cells[index]["tested"]:
            raise HTTPException(422, "Select a tested design.")
        return design(request, cells[index])

    @app.post("/api/solar/{run_id}/price")
    def price(run_id: str, body: Pricing):
        try:
            return reprice(search_result(run_id), body.costs, body.budget)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc

    uploads = app.state.profile_uploads

    @app.post("/api/profiles/upload/{kind}")
    def upload(kind: Literal["pv","load"], file: UploadFile):
        raw = file.file.read(16 * 1024**2 + 1)
        if len(raw) > 16 * 1024**2:
            raise HTTPException(422, "Maximum profile size is 16 MiB.")
        try:
            meta, values = parse_profile(raw, kind, file.filename)
            meta["sha256"] = sha256(raw).hexdigest()
        except (ValueError, csv.Error) as exc:
            raise HTTPException(422, str(exc)) from exc
        with lock:
            cleanup()
            key = str(uuid4())
            uploads[key] = dict(touched=time.monotonic(), meta=meta, values=values)
        return dict(id=key, **meta)

    @app.get("/api/profiles/load/{site}")
    def load_profile(site: str, year: int | None = Query(None, ge=1900, le=2099),
                     annual: float | None = Query(None, gt=0, allow_inf_nan=False),
                     loadProfileId: str | None = None, pvProfileId: str | None = None,
                     technology: Literal["residential", "industrial"] | None = None):
        try:
            if loadProfileId:
                with lock:
                    cleanup()
                    item = uploads.get(loadProfileId)
                    if not item or item["meta"]["kind"] != "load":
                        raise HTTPException(404, "Consumption profile expired. Reattach the CSV.")
                    item["touched"] = time.monotonic()
                meta = item["meta"]
                values = next(iter(item["values"].values())).reshape(-1, 60 // meta["minutes"]).mean(axis=1)
                source = upload_source(meta)
            else:
                values, source = catalog.load_input(site)
            if year is None:
                return summary(values, 60)
            mapped = replay_load(values, year, annual or float(values.sum()), source)
            factor = None
            if pvProfileId:
                with lock:
                    item = uploads.get(pvProfileId)
                    if not item or item["meta"]["kind"] != "pv":
                        raise HTTPException(404, "PV profile expired. Reattach the CSV.")
                    item["touched"] = time.monotonic()
                if year not in item["meta"]["fullYears"]:
                    raise ValueError("Select a complete year.")
                factor = item["values"][year].reshape(len(mapped), -1).mean(axis=1)
            elif technology:
                factor = get_pv(technology, year)
            return dict(**summary(mapped, 60), year=year, source=source, hourly=mapped.tolist(),
                        pv=factor.tolist() if factor is not None else None,
                        local=[t.isoformat(timespec="hours") for t in local_grid(year)])
        except (KeyError, OSError, ValueError):
            raise HTTPException(404, "Consumption profile unavailable.") from None

    def upload_source(meta):
        return dict(id="Uploaded load", label=meta["filename"], kind="uploaded", version=VERSION,
                    method=method("uploaded"), source=dict(source=meta["filename"],
                    sourceYear=meta["years"][0], sourceSha256=meta.get("sha256")))

    def inputs(body):
        btm = isinstance(body, BtmRequest)
        overrides = {}
        with lock:
            cleanup()
            for kind, key in (("pv",body.pvProfileId), ("load",getattr(body,"loadProfileId",None))):
                if not key:
                    continue
                item = uploads.get(key)
                if not item or item["meta"]["kind"] != kind:
                    raise HTTPException(404, "Profile expired. Reattach the CSV.")
                item["touched"] = time.monotonic()
                overrides[kind] = item["meta"]
                if kind == "pv":
                    pv = item["values"]
                else:
                    loads = {"Uploaded load":next(iter(item["values"].values()))}
        if "pv" in overrides:
            if btm or body.studyMode == "weather":
                if overrides["pv"]["fullYears"] != sorted(pv):
                    raise ValueError("Use complete UTC PV years for BtM or weather sensitivity.")
        else:
            available = catalog.years()
            selected = body.years if btm and body.years else available
            pv = {y: catalog.pv(body.technology, y) for y in selected}
        sources = {}
        if not btm:
            loads = {}
        elif "load" in overrides:
            sources["Uploaded load"] = upload_source(overrides["load"])
        else:
            loads = {}
            for key in body.sites or catalog.loads():
                loads[key], sources[key] = catalog.load_input(key)
        return StudyProfiles(pv, loads, overrides, sources)

    @app.post("/api/solar/{run_id}/save", status_code=201)
    def save_solar(run_id: str, body: SolarSave):
        with lock:
            cleanup()
            row = runs.get(run_id)
            if not row or row["kind"] not in ("hybrid","btm") or row["status"] != "completed":
                raise HTTPException(404, "Completed solar study unavailable.")
            kind, result = row["kind"], row["result"]
            request, source, scenarios, frozen = row["_context"]
        if body.pricing:
            if not request.search:
                raise HTTPException(422, "Only automatic searches support repricing.")
            terms = body.pricing
            if getattr(request, "pvPlan", None) and terms.costs.existingPV:
                raise HTTPException(422, "Variable PV capacity requires new PV costs.")
            result = dict(result, search=reprice(result["search"], terms.costs, terms.budget))
            request = request.model_copy(update={"costs": terms.costs,
                "search": request.search.model_copy(update={"budget": terms.budget})})
        hybrid = kind == "hybrid"
        years = list(scenarios) if hybrid else source
        dates = sorted({d for days in scenarios.values() for d in days}) if hybrid else []
        info = dict(kind=kind, source="PV + BESS" if hybrid else "BtM",
                    markets=source.preview["markets"] if hybrid else [],
                    start=dates[0] if hybrid else str(min(years)), end=dates[-1] if hybrid else str(max(years)),
                    scenarios=len(years) if hybrid else result["scenarioCount"])
        doc = dict(schema=2, view=body.view.model_dump() if body.view else None, kind=kind, result=result, request=request.model_dump(),
                   study=asdict(source) if hybrid else None, profiles=frozen.pack())
        packed = gzip.compress(json.dumps(doc, allow_nan=False).encode(), 1)
        key = str(uuid4())
        with database() as db:
            db.execute("INSERT INTO studies VALUES (?,?,?,?,?)", (key, body.name.strip(),
                       datetime.now(timezone.utc).isoformat(), json.dumps(info), packed))
        return {"id":key}

    @app.get("/api/profiles")
    def profiles():
        try:
            return catalog.metadata()
        except (ValueError, OSError) as exc:
            raise HTTPException(503, detail=f"Profile catalog error: {exc}") from exc

    @app.get("/api/profiles/pv/{tech}/{year}")
    def pv_profile(tech: Literal["residential", "industrial", "fixed", "tracking"], year: int):
        values = get_pv(tech, year)
        return {"technology": tech, "year": year, "start": datetime(year, 1, 1).isoformat() + "Z",
                "fullLoadHours": float(values.sum()), "capacityFactors": values.tolist()}

    @app.get("/api/profiles/pv/{tech}/{year}/csv")
    def pv_csv(tech: Literal["residential", "industrial", "fixed", "tracking"], year: int):
        get_pv(tech, year)
        path = catalog.pv_path(tech, year)

        def csv_chunks():
            with gzip.open(path, "rb") as stream:
                while chunk := stream.read(64 * 1024):
                    yield chunk

        return StreamingResponse(csv_chunks(), media_type="text/csv",
                                 headers={"Content-Disposition": f'attachment; filename="cz-pv-{tech}-{year}.csv"'})

    @app.post("/api/screens", status_code=202)
    def start_screen(body: ScreenRequest):
        study = None
        if body.kind == "BtM":
            total = len(catalog.years()[-3:]) * 3
            if not total:
                raise HTTPException(503, detail="No local Czech PV profiles available.")
        else:
            with lock:
                cleanup()
                record = studies.get(body.studyId)
                if not record:
                    raise HTTPException(404, detail="Validate the day-ahead price file again.")
                study = record["study"]
            if not study.days or "daa" not in study.preview["markets"] or study.timezone != "Europe/Prague":
                raise HTTPException(422, detail="Use complete Prague day-ahead price days.")
            total = len(study.days) * (2 if body.kind == "Standalone BESS" else 1)
        return enqueue("screen", total, lambda progress: screen(body, catalog, study, progress))

    @app.post("/api/btm/runs", status_code=202)
    def start_btm(body: BtmRequest, estimate: bool = False):
        if estimate and not body.search:
            raise HTTPException(422, "Work estimates require sizing inputs.")
        try:
            frozen = inputs(body)
        except (ValueError, KeyError, OSError) as exc:
            raise HTTPException(422, str(exc)) from exc
        years = sorted(set(body.years or frozen.years()))
        sites = tuple(frozen.loads())
        if not years or not sites or not set(years) <= set(frozen.years()):
            raise HTTPException(422, "Select matching PV and consumption profiles.")
        if body.loadProfileId and not body.rescaleLoad:
            body = body.model_copy(update={"annualLoadMWh": frozen.overrides["load"]["total"]})
        if body.search:
            return start_search("btm", (body, years, sites, frozen), estimate=estimate)
        def run(progress):
            return dict(run_btm(body, frozen, years, sites, progress), loadSources=frozen.sources)
        return enqueue("btm", len(years) * len(sites), run, (body, years, sites, frozen))

    @app.post("/api/btm/runs/{run_id}/detail", status_code=202)
    def btm_detail(run_id: str, detail: BtmDetail):
        request, years, sites, frozen = get_context(run_id, "btm")
        candidates = candidate_sizes(request)
        if detail.year not in years or detail.site not in sites or (not request.search and detail.candidate >= len(candidates)):
            raise HTTPException(422, detail="The selected scenario was not included in this study.")

        size = selected(run_id, request, detail.candidate) if request.search else candidates[detail.candidate][1]

        def work(_progress):
            factor = frozen.pv(request.technology, detail.year)
            load = frozen.load_for(detail.site, detail.year, request.annualLoadMWh)
            return evaluate(request, size, detail.year, load, factor, detail=True)

        return enqueue("detail", 1, work)

    @app.post("/api/hybrid/runs", status_code=202)
    def start_hybrid(body: HybridRequest, estimate: bool = False):
        if estimate and not body.search:
            raise HTTPException(422, "Work estimates require sizing inputs.")
        with lock:
            cleanup()
            record = studies.get(body.studyId)
            if not record:
                raise HTTPException(404, detail="Study expired or service restarted. Validate the market files again.")
            record["touched"] = time.monotonic()
            study = record["study"]
        try:
            frozen = inputs(body)
            scenarios, coverage = prepare_hybrid(body, study, frozen)
            solver_info()
        except (KeyError, OSError, ValueError) as exc:
            raise HTTPException(422, detail=str(exc)) from exc
        except CalculationError as exc:
            raise HTTPException(503, detail=str(exc)) from exc
        if body.search:
            return start_search("hybrid", (body, study, scenarios, frozen), coverage, estimate)
        return enqueue("hybrid", sum(len(days) for days in scenarios.values()),
                       lambda progress: run_hybrid(body, study, frozen, scenarios, coverage, progress),
                       (body, study, scenarios, frozen))

    @app.post("/api/hybrid/runs/{run_id}/detail", status_code=202)
    def hybrid_detail(run_id: str, detail: HybridDetail):
        request, study, scenarios, frozen = get_context(run_id, "hybrid")
        if request.search:
            request = selected(run_id, request, detail.candidate)
        if detail.date not in scenarios.get(detail.year, ()):
            raise HTTPException(422, detail="The selected delivery date was not included in this scenario.")

        def work(_progress):
            pv = pv_quarters(frozen, request, detail.year, detail.date, ZoneInfo(study.timezone))
            return hybrid_day(request, study.days[detail.date], pv, new_solver(), detail.date, detail=True)

        return enqueue("detail", 1, work)
