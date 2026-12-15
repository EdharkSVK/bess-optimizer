# V1.12 · Solar sizing and calendar checks

**The calendar changes which hours line up with PV.** In the LG 6 replay below, matching weekdays moved 311 MWh of demand out of weekends and reduced the preferred PV capacity by 13.3 kWp. Total consumption stayed at 1,000 MWh. The sign of the savings change depends on the site.

## What changed in the data

The six JSON files in `backend/profile_data` match their original Git blobs at `56491aa` on `codex/pv-btm-sizing-and-charts`. Each includes the source checksum, transformation and attribution. The tests compare the file bytes to the recorded blob IDs. This verifies restoration of the earlier files. It does not independently validate the publishers' meters or the assumed operating schedules.

| Selection | Source | Treatment |
|---|---|---|
| One, two and three-shift manufacturing | [Braeuer, 2016 LG 1, 6 and 8](https://doi.org/10.5281/zenodo.3899018), CC BY 4.0 | Measured hourly variation. Shift labels describe representative patterns. They are not verified shift rosters. |
| Office and retail | [ELMAS 2018 clusters 5 and 2](https://doi.org/10.6084/m9.figshare.23889780), CC BY 4.0 | French sector averages over 52 weeks. The published timestamps do not establish the time zone or interval convention. The model assumes local hour starts, using the Paris and Prague clock alignment. |
| Residential | [OTE TDD4, 2026](https://www.ote-cr.cz/cs/statistika/typove-diagramy-dodavek-elektriny/normalizovane-tdd), OTE terms | Normalized Czech household profile without electric heating. Monthly averages by local hour and working day, Saturday or Sunday/holiday. |
| Additional examples | Braeuer, 30 sites from 2017, available under Advanced | Preserve the imported series and restore the wrapped first local hour before weekday matching. |
| Uploaded consumption | One complete UTC calendar year | Use measured hourly MW or average four consecutive quarter-hours. Retain the uploaded MWh unless rescaling is selected. |

PV stays on its UTC calendar. For the measured series, replay uses the source observations directly in the source year. In other years the nearest seasonal observation with the same Prague weekday and local hour is selected. February 29 uses February 28 as the seasonal reference for a non-leap source. The nearest matching weekday can be in March. Source holidays and outages are retained as observations. They are not relocated to target holidays. Only the OTE day types use the Czech holiday calendar.

The hourly grid has 8,760 or 8,784 intervals. Prague dates can have 23 or 25 hours. Where both measured occurrences are available on the matching day, the autumn offset distinguishes them. ELMAS publishes only one 02:00 label per day, so the two autumn intervals use that same observation. Annual demand is normalized once after mapping. Charts retain the partial local dates at the two ends of the UTC year and label them in exact-day dispatch. CSV timestamps stay unchanged.

Saved BtM studies freeze the input arrays, source information and replay version. Unversioned snapshots continue to use positional UTC replay, including the old leap-day treatment. Recalculation creates a separate run. Save a copy to retain both versions.

## Controlled comparison

The example uses 2025 Czech industrial rooftop generation, 1,000 MWh of demand, €175/MWh for imports and €45/MWh for exports. New PV costs €650/kWp and €12/kWp per year over 25 years with an 8% discount rate. The site limit is 1,200 kWp. PV-only sizing isolates the calendar effect from battery dispatch.

The first row gives the previous default as context. Only the paired 2016 rows isolate a change in replay method. For the positional comparison, the original 2016 local year is first shifted to UTC.

| Profile and replay | Weekend MWh | PV kWp | Annual net savings EUR |
|---|---:|---:|---:|
| LG 01 2017, previous default | 282.09 | 579.44 | 30,756.84 |
| LG 1 2016, positional | 370.84 | 698.81 | 23,687.86 |
| LG 1 2016, weekday | 118.48 | 697.23 | 24,007.14 |
| LG 6 2016, positional | 383.09 | 733.79 | 25,400.46 |
| LG 6 2016, weekday | 72.04 | 720.49 | 25,069.57 |
| LG 8 2016, positional | 342.02 | 538.21 | 24,020.01 |
| LG 8 2016, weekday | 144.23 | 524.03 | 23,885.17 |
| ELMAS retail | 214.11 | 659.67 | 34,077.49 |
| ELMAS office | 241.21 | 552.88 | 28,435.07 |
| OTE residential | 313.62 | 594.03 | 29,811.46 |

## What the sizing cards mean

The first design maximizes net value within the selected budget. The second minimizes upfront investment while retaining at least 95% of that same positive net value by default. Ties in value favour lower capital, and ties in capital favour higher net value. When no eligible design beats the baseline, the recommendation is to keep the baseline. The threshold is a savings share, not a confidence level.

| Workflow | Baseline | Investment and comparison |
|---|---|---|
| Standalone storage | No investment | Battery net value over the modelled period |
| Existing PV with market trading | The same PV without storage | Incremental net after wear, fees and battery costs. Compare green and gray at the same rating to isolate the permission to import. Independent sizing can also change equipment costs. |
| BtM battery for fixed PV | Same PV without storage | Median annual incremental storage value across selected site-years |
| BtM new PV or combined project | Grid only | Median annual savings after wear, PV and battery operating costs, and separate capital recovery. The budget includes both assets. |

Battery investment includes power and usable energy costs plus applicable connection charges. Existing PV capital is excluded by default. A verified continuous result applies to the modelled single-site, single-year problem and its stated limits. Adaptive market studies, manual comparisons and multiple site-years report the best designs tested. Changing costs can reorder tested designs. Run sizing again to restore any continuous certificate and test newly affordable designs. Commercial increments are evaluated alternatives. They do not constrain the continuous solution.

## Reproduce the checks

Run from the repository root with the project dependencies installed.

```sh
python -m scripts.validate_replay
python -m pytest -q
node --test scripts/result-views.test.mjs
```

The replay script also dispatches a fixed 700 kWp PV plant and 200 kW / 400 kWh battery across all six profiles and ten weather years. All 60 site-years passed. Demand, PV allocation, storage losses and annual imports reconcile within 0.000001 MWh. Bills, wear, operating expenses and capital recovery reconcile to annual net within half a cent. These checks cover model consistency. They do not establish that a proxy matches a particular customer's meter.

Browser checks used a separate temporary library and a production build. They covered switching from standalone prices to existing PV, comparing charging policies, new PV alone, joint sizing, saving and reopening a selection, legacy calendar handling, both Prague clock changes and widths of 320, 390, 820 and 1,360 pixels.
