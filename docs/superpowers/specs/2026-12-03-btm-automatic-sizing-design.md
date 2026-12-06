# Behind-the-meter automatic sizing

**Follow-up, 4 December 2026:** The user subsequently requested savings-by-size charts, automatic comparisons and a repair for a grid-only result displayed as PV only. The v1 controls/algorithm below are retained as the initial design history. Current behavior is specified in `docs/superpowers/plans/2026-12-04-sizing-explanation.md` and documented in `docs/automatic-sizing-validation.md`: optional physical limits, demand-scale trials, positive built-design category winners and two savings charts. The hourly economic/dispatch objective remains unchanged.

## Intent and scope

Add an optional advanced sizing search to the existing site screening workflow. Given the selected load, annual consumption, tariffs, PV technology and editable costs, return separately the best tested PV-only design and the best tested PV + BESS design, including their dispatch. Keep manual sizing and the existing candidate comparison. Work stays on `codex/pv-btm-screening` and localhost port 8083.

This is screening, not an investment-grade engineering design. Keep the existing hourly dispatch, PV-only charging, overnight storage, empty annual SOC boundaries, wear treatment and annual perfect foresight. Historical weather years are scenarios, not a probability distribution. Do not introduce subsidies, tax, financing schedules, demand charges, degradation curves or grid charging.

## Approaches

The user selected a **bounded search with refinement using the existing model**. It preserves current dispatch assumptions, is inspectable and can use the current median annual net savings objective. A continuous sizing optimizer was considered; it would require a different joint sizing/dispatch formulation and a decision about its objective. It is outside this change.

## Costs

Costs remain off until enabled. A button, “Use base cost assumptions”, fills only cost rates:

| Assumption | Base value |
| --- | ---: |
| PV CAPEX | EUR 1,000,000/MWp |
| PV O&M | EUR 15,000/MWp/year |
| BESS energy CAPEX | EUR 250,000/MWh |
| Additional BESS power CAPEX | EUR 0/MW |
| Annual BESS OPEX | 3% of total BESS CAPEX |

All rates are editable. Percentage OPEX is recalculated from the actual power-plus-energy BESS CAPEX of every candidate, rather than frozen at EUR 7,500/MWh. Existing absolute BESS OPEX API requests remain supported; the UI selects one basis at a time to avoid double counting. Keep the current editable PV life 25 years, BESS life 15 years and discount rate 8%. Capital recovery annualizes CAPEX using those lives/rate. Wear remains an additional operating charge, disclosed with the cost assumptions.

## Search controls and objective

After costs are enabled, offer “Equipment sizes: Enter one design / Compare entered designs / Find sizes automatically”. Automatic sizing requires an explicit positive maximum PV MWp, maximum BESS MW and maximum usable BESS MWh. Suggested limits may be filled from the current equipment entries, but are labeled search limits, not verified roof/grid limits. Every limit is editable; the user must enter their real constraints. Search one curated or uploaded site profile at a time and all selected weather years. Legacy multiple-site automatic requests are rejected.

Maximize median annual net savings after import/export cash flows, wear, annualized CAPEX and fixed OPEX, against grid only. Break ties deterministically by lower annualized fixed cost and then smaller capacities. Always include grid only (zero savings). Do not recommend a loss-making build over doing nothing.

Builder choices for a bounded, reproducible first implementation:

- PV-only: test 33 evenly spaced sizes from zero to the PV limit; zero is the grid-only case.
- PV + BESS: coarse positive sizes at 25%, 50%, 100% of each maximum (27 combinations), followed by two local 3-by-3-by-3 refinements around the best tested battery design. Initial refinement offsets are one quarter of each maximum, then one eighth. Clip to limits; deduplicate. A zero battery dimension resolves to PV-only, and zero PV resolves to grid only; never evaluate physically inconsistent dimensions.
- Reuse preloaded annual PV/load arrays and cache each candidate score. Evaluate every tested size on the identical scenarios with the same dispatch function. No surrogate scores or sampling of weather years.
- Report final local step sizes (maximum/8), the PV-only spacing (maximum/32), counts and every tested size/score in downloadable evidence. This is a local bounded search, without a global-optimum guarantee; the coarse grid can miss an isolated optimum.
- At most 128 distinct tested designs plus final comparison baselines; bound request dimensions and scenario count. Progress counts evaluated candidate/scenario pairs; report search phase so a long run remains understandable. Never silently omit a failed scenario or return a partial search as complete.

The UI describes winners as “Best tested within your limits”, never as a proven global optimum. Flag every winner dimension at its upper limit and explain that widening that limit may change the result. Show the zero-build result when neither tested design beats grid only.

## Results and inspectability

Show grid only, best tested PV only, best tested PV + BESS, and (if its PV differs) a matching PV-only baseline for the battery winner. This separates the decision between independently sized projects from the incremental value of adding storage to identical PV. Retain the existing paired per-scenario battery comparison, charts, detailed hourly dispatch and exports for these finalist designs.

The sizing summary records limits, algorithm/version, search spacing and local steps, candidate count, tested sizes and scenario scores, winner indices and boundary warnings. Result provenance retains source checksums, model hashes, solver version, exact request and costs. Details must use the stored final candidate sizes rather than reconstructing the search or relying on current form state. Historic results must still describe the submitted mode if the form is edited.

## Validation and delivery

Test exact base cost values, percentage OPEX changing with CAPEX, legacy absolute OPEX, input/bounds rejection, deterministic search/deduplication, separate category winners, zero-build outcomes, boundary flags and same-PV battery comparisons. Run synthetic cases with known optima, then an actual profile through the API and browser. Verify hourly energy/SOC balance and that detailed finalist rows reproduce reported metrics. Run the existing backend/frontend checks, rebuild and serve only port 8083.

## Approval

The bounded-search approach was selected on 3 December 2026. On 4 December 2026 the user explicitly requested implementation of automatic PV-only/PV+BESS sizing and the discussed editable base costs. Proceed on the existing branch and port 8083.
