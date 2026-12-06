# Automatic sizing implementation plan

> Execute inline with superpowers:executing-plans, testing each behavior before implementation and requesting one independent review at the end. User has explicitly requested implementation; keep the existing branch and port.

**Goal:** Find separate best-tested PV-only and PV+BESS designs using editable costs and explicit bounds.
**Architecture:** Keep `btm.evaluate` as the economic/dispatch authority. Add an isolated bounded-search module, return normal finalist results plus search evidence, and resolve hourly detail using stored finalists.
**Stack:** Existing Python/Pydantic/SciPy and React/TypeScript/shadcn. No new dependencies.
**Spec:** `docs/superpowers/specs/2026-12-03-btm-automatic-sizing-design.md`.

## Constraints and review focus

- Branch codex/pv-btm-screening; local service 8083; preserve other checkouts/ports.
- Costs preset: PV 1000000 EUR/MWp, O&M 15000 EUR/MWp/year, BESS 250000 EUR/MWh plus 0 EUR/MW, OPEX 3% of total BESS CAPEX; all editable. Preserve 25/15-year lives and 8% discount default.
- Retain legacy absolute battery OPEX requests; reject simultaneous percent/absolute bases.
- Same scenarios and dispatch for every design; grid-only remains an eligible recommendation.
- Search 33 PV-only points including zero; 27 positive coarse combinations; two local refinements, offsets maxima/4 then maxima/8. Integer indices on a 32-unit grid deduplicate exactly. At most 128 searched designs; preserve paired PV-only baseline for storage winner.
- Expose local-search limitation, spacing, upper-limit flags, tested scores, exact costs, code hashes and final candidate sizes. No global optimum claim.
- Guard API inputs, expensive multi-site searches, failed scenarios and inaccurate progress.

## Task 1 — costs and request validation

- [x] Add failing tests in `tests/test_automatic_sizing.py`: percentage OPEX scales with both CAPEX terms; absolute legacy OPEX unchanged; ambiguous/missing basis rejected; automatic mode needs bounds, costs and one selected profile; finite positive bounded maxima required.
- [x] Run targeted tests and observe failures.
- [x] Extend Costs and BtmRequest/SearchBounds in `backend/btm.py`; use percentage/100 in fixed_cost. Existing callers remain compatible.
- [x] Targeted tests pass.

## Task 2 — bounded search and result integration

- [x] Add failing known-objective tests: distinct PV/battery winners; refinements find a known interior point; bounds, deduplication, deterministic ties, zero-build outcome and budget. Add real two-period physical case through existing evaluate.
- [x] Implement `backend/sizing.py`: `bounded_search(bounds, score)` returns tested records and category winner indices; `run_automatic(...)` preloads scenarios, scores/caches designs and invokes normal finalist evaluation.
- [x] Extend `run_btm` optional candidate/prepared arguments; keep manual behavior. Include sizing.py in evidence hashes.
- [x] Update `backend/solar_api.py` to serve detail using stored candidate sizes and guard automatic site counts. Update generic completion progress to honor its current total.
- [x] API tests verify paired baselines, stored detail, count reconciliation, failure handling and no-build ranking. Full backend suite passes.

## Task 3 — controls and results

- [x] Add `src/lib/sizing.ts` with base-cost constants and cost payload parsing; test exact values/empty input/one OPEX basis using Node's existing test pattern.
- [x] Add automatic/manual/entered-candidates selection within costs in ScreeningBtm, editable upper limits seeded from equipment values, and an explicit base-cost button. Automatic search ignores manual dimensions and requires bounds.
- [x] Add typed search metadata and a compact `SizingSummary` showing both winners, recommendation, no-build/boundary messages and search precision. Keep detailed finalist charts/exports.
- [x] Capture submitted mode from result metadata so editing the form does not relabel old results.
- [x] TypeScript, lint and frontend tests pass.

## Task 4 — review and delivery

- [x] Independent code review of model/search/API/UI with the spec, tests and progress ledger.
- [x] Fix important findings with regression tests.
- [x] Rebuild on port 8083; exercise actual measured-profile automatic search across all weather years, cost overrides, details, evidence export and responsive browser UI. Record elapsed time and tested candidate count.
- [x] Document methodology/limits and verification. Keep branch as requested; do not merge or push.

## Execution record

Progress and test evidence: `.tools/automatic-sizing-progress.md`. Existing uncommitted screening/UI work predates this plan and must be preserved; no broad staging or cleanup.
