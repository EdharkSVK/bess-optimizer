# PV and BTM screening: methods and validation

## ELMAS office and retail update — 3 December 2026

Office (cluster 5) and non-food retail (cluster 2) are installed from the publisher's file supplied by the user. Source SHA-256: `30cb22c2707aac3ad4f315a61ea67a58f303f81e0f65f26e2c69b7f5997ae9f0`. The 52-week source and unconfirmed clock convention are explained below. No Enedis profiles were added.

Verification: 187 backend tests and 19 frontend calculation tests pass. TypeScript, ESLint, production Docker build and both browser profile calculations pass. Live API runs cover all ten weather years for both profiles; each detailed 2020 run has 8,784 hours, 8,686 distinct load values and exactly 1,000 MWh annual load within floating-point tolerance. Hourly PV and site-load balances reconcile. Evidence is retained locally in `.tools/profile-investigation/elmas-live-check.json`. Independent review confirmed exact source arrays and checksums; its competing-source CLI overwrite finding was reproduced and fixed with regression tests. The screening container is healthy on `127.0.0.1:8083`.

Automatic sizing is a separate proposed change, documented in `docs/superpowers/specs/2026-12-03-btm-automatic-sizing-design.md`. The bounded-search approach is approved; the concrete controls and reporting design awaits approval before implementation.

## Measured manufacturing update — 3 December 2026

Verification: 176 backend tests and 19 frontend calculation tests pass; TypeScript, ESLint and Docker production build pass. Live API checks ran all ten weather years for each selected preset and reconciled 1,000 MWh annual load. The 2016 dispatch contains 8,784 hourly observations with 981 / 2,703 / 1,034 distinct load values for LG 1 / LG 6 / LG 8 respectively. Browser calculation rendered without page errors or alerts. The service remains on 127.0.0.1:8083 and branch codex/pv-btm-screening. Synthetic manufacturing schedule overrides are removed from the UI and rejected by the API.

The active manufacturing presets now use the complete measured **2016 LG 1 (one shift), LG 6 (two shifts), and LG 8 (three shifts)** traces from Braeuer, replacing the earlier flat LG 30-derived schedules described in the historical record below. The 2016 source has a normal Saturday/Sunday low-load pattern; no inferred weekday correction is applied. These are pattern labels, not verified factory schedules.

The importer verifies source MD5 9552cb604242bb4aa778c76d574f93e8 and the full 35,136-quarter UTC delivery grid. It discards only four labels in the nonexistent spring hour, retains both autumn folds, and averages each four quarters into hourly MW for the existing hourly BTM model. No measured gap filling, smoothing, clipping, synthetic operating windows, holiday flattening or baseload construction is applied.

For source weather year 2016, replay is the actual measured hourly sequence on the UTC year, with its one boundary hour wrapped cyclically. For other years, select the closest seasonal measured source day with the same weekday and local hour. A missing source DST hour uses the nearest available same-weekday/hour observation; a repeated target hour uses the corresponding source fold where available. This calendar selection necessarily reuses/omits some source days but never averages their loads. Annual consumption is scaled once, after calendar mapping. Weather sensitivity is a replay of one measured demand year, not independent observed demand years.

Reproduce the installed profiles with: python -m scripts.import_measured_2016 /path/to/LoadProfile_20IPs_2016.csv. The bundled per-preset records retain the source checksum, plant ID, start instant and transformation. Source: https://doi.org/10.5281/zenodo.3899018 (CC BY 4.0).


## Delivery and isolation

Implemented on `codex/pv-btm-screening`, based on `9dfc0d46f3cbaf018c9b6576302ca952c473e628` from `codex/btm-earnings-and-dispatch`. The original `main` checkout and its uncommitted changes are preserved. Implementation changes remain uncommitted for review.

Run `docker compose -f compose.screening.yaml up --build -d` and open <http://localhost:8083>. Compose project `bess-screening` is separate from the existing 8082 application. The host bind is loopback only. No live API access is required for normal studies. No supplied credentials have been used for remote API calls or included in tracked files, Docker images or exports.

## Profiles and interpretation

| Preset | Installed source | Transformation / limit |
|---|---|---|
| One-shift manufacturing | Braeuer LG 1, 2016, CC BY 4.0 | Measured hourly fluctuations; same-weekday/hour seasonal replay |
| Two-shift manufacturing | Braeuer LG 6, 2016, CC BY 4.0 | Same |
| Three-shift manufacturing | Braeuer LG 8, 2016, CC BY 4.0 | Same; includes measured weekend demand |
| Retail | ELMAS 2018 cluster 2, CC BY 4.0 | Non-food trade; French sector aggregate, not a measured shopping centre |
| Office | ELMAS 2018 cluster 5, CC BY 4.0 | Office; French sector aggregate, not an individual building |
| Residential, no electric heating | OTE normalized TDD4 ČR, 2026 | Relative coefficients; household without electric heating; not measured consumption |

Manufacturing retains measured values as described above; synthetic schedule overrides are rejected. No claim is made that these three plants are statistical representatives of Czech manufacturing.

ELMAS installation uses the user-supplied original `Time_series_18_clusters.csv`, semicolon separated with decimal commas, columns 5 (Office) and 2 (Trades, non food). The supplied Description.pdf labels these as weighted hourly cluster consumption in kWh. Divide by 1000 to obtain mean MW, without de-standardization, clipping or smoothing; annual energy is normalized only after replay. The publisher describes the source as 52 weeks, consistent with the actual 8,736 uninterrupted labels, 2018-01-01 00:00 through 2018-12-30 23:00. All published values are retained in the source packs, with the original file SHA-256 and column identity.

ELMAS's timezone and interval convention are not established in the supplied documentation: its naive labels contain 24 hours on both DST dates. The screening assumption is French local hour starts (same clock as Prague). Replay chooses the closest source date with the same weekday/local hour, never averages. The nonexistent target spring hour is skipped; both target autumn folds reuse the same published 02:00 value. Dec 31 and leap dates use the same nearest-observation rule. French holidays remain as observed; no Czech holiday replacement is invented. These limitations are visible in the UI and exported source record. This national sector aggregation already suppresses individual-site variability; it cannot establish a particular site's peaks or sub-hourly demand charges.

For residential, custom uploads and legacy measured profiles, monthly local day-type/hour means are replayed onto each target Czech calendar. Saturday, Sunday/holiday and working days are distinguished. Internal timestamps are UTC and the local calendar is Europe/Prague. Leap years and both DST transitions retain complete UTC hourly years, with annual MWh normalized after mapping.

Custom CSV uploads require exactly `datetime,loadMW`, explicit UTC offsets, finite nonnegative load and a complete hourly calendar year. Their calendar templates are replayed in the same manner and scaled to entered annual consumption. The evidence records the supplied shape's hash; retain its original CSV for replay. Custom load replaces the preset; conflicting source inputs are rejected.

The OTE importer checks the workbook's TDD4 header, dates, quarter starts and complete-year/DST sequence before averaging four quarters per UTC hour. The first local source hour supplies the final missing UTC hour at the cyclic year boundary. Its source workbook checksum and transformation are bundled in `preset-residential.json`. OTE is attributed under its published-data terms; no CC BY license is asserted for OTE.

### Sources and refreshes

- Braeuer: <https://doi.org/10.5281/zenodo.3899018>.
- ELMAS: Bellinguer et al., publication 2023, underlying consumption year 2018: <https://doi.org/10.1038/s41597-023-02542-z>; dataset <https://doi.org/10.6084/m9.figshare.23889780>, CC BY 4.0.
- OTE: <https://www.ote-cr.cz/cs/statistika/typove-diagramy-dodavek-elektriny/normalizovane-tdd>; imported workbook <https://www.ote-cr.cz/pubweb/attachments/20/2026/Normalizovane_TDD_15MIN_2026_CZ.zip>.
- PV: existing Copernicus/ECMWF/ENTSO-E PECD v4.2 FV1, ERA5 Czech NUTS 0 reanalysis, <https://doi.org/10.24381/cds.f323c5ec>, CC BY 4.0.

The original corporate download was blocked; the user subsequently supplied the publisher's source files. Reproduce the installed ELMAS packs from that original file (retain the original archive for audit):

```sh
python -m scripts.import_screening_profiles --elmas-clusters-csv /approved/Time_series_18_clusters.csv
python -m scripts.import_screening_profiles --ote-xlsx /approved/Normalizovane_TDD_15MIN_2026_CZ.xlsx
```

Rebuild after importing. Extract checksums identify exactly what was imported; an extract must not be relabeled as another cluster. Copernicus refreshes retain the existing explicit `scripts.fetch_pv` workflow and ignored local credential configuration. No automatic market fetching was added. Utility prices remain user-supplied CSVs; ENTSO-E is not treated as a source of all three intraday/auction series.

### PV variability audit

Bundled profiles are validated as finite, nonnegative, complete UTC hourly years. They remain unscaled between years; each hour is repeated into four quarters for utility dispatch, preserving energy and explicitly assuming flat within-hour production. The source manifest identifies a generation capacity factor; the model interprets the selected capacity in the catalog's MW/MWp convention. This national technology proxy does not establish site-specific DC/AC ratio, tilt, clipping or local shading—calibrate site yield separately before investment use.

| PV technology, 2016–2025 | Full-load hours min–max | Annual coefficient of variation | Min–max spread / median |
|---|---:|---:|---:|
| Industrial rooftop | 894.7–955.3 | 1.85% | 6.58% |
| Residential rooftop | 978.5–1,054.5 | 2.25% | 7.44% |
| Utility fixed | 1,002.0–1,079.4 | 2.18% | 7.42% |
| Utility tracking | 1,077.0–1,166.7 | 2.36% | 7.99% |

Small annual generation variation does not imply identical demand overlap or battery savings. All available years run by default. Displayed ranges are historical min–max, not confidence intervals or P90 guarantees. Each reported median is identified; the combination of component medians need not equal a median total. Battery benefit is calculated within each paired scenario first, then summarized.

## Dispatch and economics

Automatic site sizing, added 4 December 2026, runs the same hourly model with editable cost rates and explicit PV/power/energy bounds. Its method, complete-request evidence and separate verification record are in [automatic sizing validation](automatic-sizing-validation.md).

BTM dispatch remains annual hourly perfect foresight, with PV-only charging, discharge to site demand, overnight carry and empty year boundaries. It accounts for efficiency, foregone export receipts, curtailment and an internal-discharged-MWh wear allowance. Flat tariffs must represent avoidable charges; fixed bills and demand charges are not claimed as savings. PV self-consumption is `(direct PV + PV charging) / PV generation`, including battery losses; self-sufficiency is energy delivered onsite divided by load.

Utility dispatch uses sequential DAA → IDA → IDC stages in each rolling 48-hour window. Each stage sees its own historical prices for that horizon and the preceding stage's positions, not later-stage prices. First-day trades alone settle; the second day is a provisional planning tail. The final physical first-day SOC is the next day's initial SOC. Each horizon ends empty as an explicit terminal approximation. Clock-change/missing days split independent continuous blocks, each empty at its boundaries; no energy is carried through excluded data. Mixed hourly/quarter-hour DAA products preserve their respective blocks. Cycle limits apply separately to each delivery day, including overlapping windows.

Both configurations use identical PV, price dates, weather and connection limits. PV-only has zero storage power/energy. Exports show both total margin and paired incremental battery benefit. Optional CAPEX/OPEX use separate lifetimes and capital recovery. Utility fixed annual costs are allocated by modelled-days/expected-days without annualizing partial-period revenue. Wear remains separate and must be reconciled with replacement/augmentation costs in a financial model.

Detail uses the recorded committed initial SOC and repeats only the selected 24/48-hour window. Charts include all 97 quarter-hour SOC boundaries; CSV rows contain both start and end SOC. Evidence exports include request settings, coverage, model-source fingerprints, solver version, PV/price-file hashes, load transformations and scenario results. Retain the source files with this record.

## Verification record

Validated locally on 2026-12-03 using Docker Python 3.11, GLPK 5.0, SciPy 1.15.3 and a headless Edge browser.

- Imported branch baseline: **161 backend tests passed**. An initial missing-example-file error was a test-container fixture omission; copying `public/` resolved it without source changes.
- Implemented branch: **175 backend tests passed**, including overnight energy/SOC, first-day-only settlement, PV-only baseline, separate day cycle caps, calendar/holiday replay, load CSV rejection, profile availability, paired differences and partial-period project costs. One upstream Starlette/AnyIO deprecation warning remains.
- **19 frontend result-view tests passed**; TypeScript build and ESLint passed. Production build passes, with the existing large-chunk advisory.
- Browser checks exercised BTM calculation, evidence JSON download, utility three-file validation, all-weather PV-only/PV+BESS comparison and dispatch drill-down. No page errors or alerts; 390-pixel viewport check found no document horizontal overflow. Browser automation used headless Edge because the built-in browser launcher hit the same Windows process-launch error as the restricted terminal.
- Full-year integration/performance results are recorded by `scripts.screening_smoke.py` under ignored `.tools/screening-smoke.json`. Its utility prices are deterministic synthetic inputs, not observed historical revenues. This check is run against the local service, not a mock.

Final full-year run: BTM all ten weather years completed in **1.59 seconds**, reconciling 1,000 MWh requested load to 999.9999999999444 MWh of hourly dispatch (floating-point roundoff). Utility completed **363 of 365 days in 137.16 seconds**, split into three continuous blocks by the two excluded clock-change days. PV-only dispatch had no battery discharge, both cases used identical dates, and the paired benefit reconciled. Cached-SOC detail completed in **0.62 seconds** and returned all 97 SOC boundaries. Timings describe this machine and test configuration, not service guarantees.

Reproduce the integration check with `python -m scripts.screening_smoke --url http://localhost:8083` in an environment containing the test requirements. Run `python -m pytest tests -q`, `npm run test:views`, `npm run lint`, and `npm run build` for regression checks. Tests require GLPK and do not silently skip solver cases.

ELMAS installation and source-specific retail/office verification are complete as recorded above; its source-clock convention remains an explicit screening assumption. No investment-grade forecast, P90 guarantee, dynamic tariff model, order execution or automatic three-market data retrieval is claimed.
