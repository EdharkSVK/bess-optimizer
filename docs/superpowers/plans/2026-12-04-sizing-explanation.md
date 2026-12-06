# Automatic sizing explanation and range repair

User requests savings charts, automatic comparisons and an explanation/fix for a PV-only card showing grid only. Continue the approved existing dispatch/bounded-search workflow on codex/pv-btm-screening, port8083; implement inline and request one final independent review. Preserve unrelated work.

## Design and builder calls

The reported 10MWp ceiling implies a first positive PV trial of 0.3125MWp in v1. A smaller profitable system can be missed. Also v1 maps its PV category winner to grid only when all positive tested designs lose money, making the comparison misleading. Repair the tested range and separate built-design winners from the no-build reference.

Keep the existing model and median net savings objective. Add demand/yield-derived automatic limits and a second demand-scale grid even with wide physical limits. Refine both PV-only and storage winners, including smaller systems. Retain every tested score and explicit bounded-search limits. Physical maximum overrides are optional advanced constraints; no candidate entry is required in the site workflow. Enabling costs selects automatic sizing; retain an optional single-design mode and legacy API candidate comparison.

Show the best positive PV-only and positive PV+BESS designs even if loss-making; grid only stays eligible for the recommendation and is labeled a reference. Explain that its €0 means no change against the existing bill. Show operating savings versus annual investment/O&M and add cost columns to the annual table.

Add two shadcn/Recharts views from actual tested scores: PV capacity versus net savings (PV-only and best tested storage at each PV size), and battery energy versus net savings for all tested positive-storage combinations. Mark winners and zero baseline; tooltips include all capacities and cost basis. Default to an automatically chosen relevant capacity range; allow viewing the complete tested range, state any hidden count. No interpolated optima or untested heatmap cells. Include accessible table and CSV evidence. Preserve EY-Parthenon styling.

## Tasks

- [x] Reproduce wide-bound/zero-category bug with failing search tests; add optional automatic-limit/API and bounded small-system tests.
- [x] Implement versioned multiscale search, demand-derived ranges, positive category winners, correct caching/progress and finalist evidence; verify all API details/paired comparisons still reconcile.
- [x] Test chart-data transforms for same-PV envelope, all battery combinations, winner markings, automatic range and no-build handling. Implement charts and automatic form/result changes.
- [x] Full backend/frontend checks, independent review/repairs, rebuild8083 and actual broad-bound/automatic/no-build browser runs. Verify winners versus chart points, financial cost math, source/detail evidence, mobile/dark layout and accessibility.
- [x] Update methods and validation docs; keep branch and port, no merge/push.

## Review focus

Wide caps must not coarsen small-scale trials; defaults are screening bounds, not physical feasibility. No-build must not masquerade as PV. Every storage winner needs an evaluated same-PV baseline, which remains eligible for PV-only ranking. Plot projections must disclose varying PV/power. Chart zoom must not imply untested sizes were evaluated. Failed scenarios still abort the whole search.

## Ledger

Ruling: continue implementation within user's explicit action request and earlier approved bounded-search approach; no new model or design approval is required. Automatic limits and plotted projections are builder choices described in progress updates. No continuous/global-optimality claim.

Completed: observed RED for wide-caps skipping a profitable small PV optimum, grid masquerading as PV, required manual limits, and missing chart transforms. All pass after repair. Full211backend tests pass (37.89s), 7sizing+19result-view frontend tests pass, build/lint pass. v2 independent review found no actionable issue; 500synthetic cases stayed129–173trials below192.

Ruling: actual all-weather trial revealed 1.4e-11EUR differences selecting free oversized inverter power and steering local refinement. Added observed RED regression, then common6decimalEUR economic tie-break used in both search/finalranking; raw scores retained. Rereview found no concern. Final all-weather144designs/1480evaluations99.04s; wide10MWp controlledcase168designs11.89s. Current API/browser data .tools/sizing-charts/.

QA repairs: wider annual table keyboard scroll (observed axe finding -> tabindex/region ->zero violations), selected marker intercepted hover (observed browserfailure ->pointer-events-none), overlapping equivalent storage points (selected point last ->selected tooltip exactdimensions). Final browser completes allassertions using real completed serverjob, real high-cost no-build stress with75kEURbill, CSV/fullrange/table/detail,390/768/1440light/dark; pageerrors0 andconfiguredaxeviolations0. Captures visually inspected.

8083 utilityjob was running; preservedcompleted5600stepresult before backend deployment. Temporarypreview/test containers used while waiting. Finalfrontendhotcopied afterUI-only fixes; finalDockerimage rebuilt withsameassets/backend forfuturestarts. Branchcodex/pv-btm-screening retained; no staging/merge/push of prior dirty work.
