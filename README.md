# FlexOptima: historical three-market BESS revenue

Use built-in day-ahead prices or upload market CSVs. Standalone day-ahead studies with or without reserves share a configurable state-of-charge policy and SciPy HiGHS dispatch model. Studies with intraday data use the sequential FlexPower model for the supplied markets.

This is a price-scenario revenue-potential benchmark with perfect knowledge within each selected market stage. It does not forecast prices or simulate orders, liquidity, spreads or execution. Gross margin includes sales less purchases and any selected reserve capacity and activation settlement. Wear-adjusted margin subtracts an economic wear allowance, before fees and other operating or investment costs. No excluded days are annualized.

## V1.12 · Solar workflows and consumption replay

- **Existing PV + BESS** compares PV-only charging (green) and PV plus grid charging (gray). Size each independently or compare identical equipment. Existing PV capital is excluded by default. Day-ahead prices are required. IDA and continuous intraday are independently optional.
- **BtM / New PV + BESS** asks whether the project needs new PV and storage, a battery for existing PV, or new PV alone. Load previews show an actual replay week, day types, months and a duration curve. Advanced controls expose extra sites, years, manual comparisons and technical settings.
- **Overview** compares the highest net value with the lowest upfront cost retaining 95% by default. A nonpositive outcome keeps the baseline. Select either design to inspect Sizing, Energy & Markets, Dispatch and Investment. Continuous results require a verified bound. Other results are best tested under the displayed assumptions.
- New studies preserve local weekdays in Prague time. Existing snapshots without a replay version keep their original calendar. **Recalculate with updated methodology** starts a fresh run and **Save copy** preserves the original study.

See the [calendar and sizing validation report](docs/consolidation-validation.md) for sources, assumptions, before-and-after values and repeatable checks.

## V1.10–1.11 · Sizing and shared data

- **Data library → My datasets** holds CSV copies in this browser on this app origin. Add a file there or upload it directly in a study. Use **Reuse CSV** on a matching input. Each study validates its selection independently. Czech day-ahead and intraday files work in standalone and hybrid studies, PV generation in hybrid and BtM, and consumption in BtM. BtM still uses import and export tariffs. With built-in prices configured you can also reuse the last validated CZ date range. Removing a library copy leaves existing selections and saved runs intact. Clearing site storage removes the local library.
- **BtM → Size PV + BESS → Joint search** optimises PV capacity, inverter power and usable energy together for one site-year. The PV step controls comparison points. Set the minimum share of maximum annual net savings (default 95%) for a second, minimum-CAPEX design. New builds use the whole project budget. Adaptive fixed-PV sizing uses the battery budget and incremental net savings over the same PV.
- The hourly linear program bounds achievable value, including annual capital recovery, operating costs, battery connection costs, wear, tariff, export, duration and cycle constraints. With variable PV it relaxes the direct-consumption priority. Grid-only and PV-only alternatives are priced separately. **Continuous optimum** requires hourly replay with the usual self-consumption priority to match the bound within €0.005. For **Minimum CAPEX**, the chosen design must also meet the savings target and match the capital bound within €0.01. When these checks cannot certify the result, the UI describes the best tested design. Multiple site-years use paired median comparisons across the same scenarios.
- Hybrid adaptive sizing probes connection limits, surplus PV and price windows before refining promising sizes. These are candidate generators. Every candidate uses the same chronological market stages as a manual run. Green and gray comparisons evaluate the same ratings. Neither adaptive merchant searches nor multi-site searches establish a global optimum.
- **Sizing** links the investment curve, heatmaps and comparison cards to the selected design. Values cover the study period or the annual site-year basis shown. Only tested, affordable designs appear on the curve. Blank cells have no eligible tested result. Boundary warnings respect the user’s limits. **Investment** can preview revised costs and run a fresh solar search to update sizes.
- **Commercial battery blocks** accepts independent kW and kWh increments in adaptive and project sizing. The search dispatches nearby feasible whole blocks at the same unit costs, subject to power, duration and budget limits. The alternatives cover nearby equipment configurations only. The continuous recommendation stays visible alongside them.
- Run `python -m pytest -q tests/test_release110.py` for budget and replay checks, PV breakpoints, equipment increments and small hybrid ratings.

## V1.9.2 · Solar studies

**PV + BESS** → **System** → **Charging source** → **Compare both**. Choose **Same battery** to isolate the effect of grid access for one rating, or **Optimise each** to test both permissions on a shared set of ratings. Green permits PV charging only. Gray permits PV and grid charging. These labels describe operating permissions and imply no certification of energy origin. Day-ahead runs first, followed by any supplied intraday auction and continuous data. The import fee is charged on final physical imports, including the effect of revisions. A blank fee is treated as unknown and excluded. Extra grid access CAPEX applies once to a gray battery. A paired gray design can be displayed over budget for comparison and is excluded from the recommendation.

**BtM** → **System** → **Size PV + BESS**. For a new installation, set the site limit, initial PV step and optional combined project budget. Choose **PV alone**, **PV first, then BESS** or **Joint search**. The first stage compares grid only with PV-only capacities. Joint search retains that experiment and also tests storage across PV sizes, with further refinement near the best combined result. New projects rank by median annual net savings against grid only. The battery figure measures the paired change against the same PV without storage. Use **Auto size BESS** to lock installed or proposed PV. Under **Investment**, choose **Existing PV** to exclude sunk PV capital.

- BtM starts with one example site and the latest available year. Change the selection under **Data** or upload profiles. For one site-year, the combined search optimises battery MW and usable MWh continuously within the selected duration bounds at each tested PV size. For multiple site-years, each proposed design is evaluated unchanged across all selected scenarios. The best tested project is conditional on the search range, profiles, flat tariffs and financial assumptions. For these multi-scenario runs, PV capacity is sampled and refined without a global optimality guarantee.
- **Sizing** changes the active configuration across results. **Investment** can reprice those tested designs. Run a fresh search to refresh proposals or change physical assumptions. **Dispatch** opens an actual day. Scrub or zoom the aligned charts, select a legend item to hide a series, and export interval values with original timestamps. New BtM studies display exact dispatch days in Prague time. Manual period averages and historical snapshots retain UTC. The hybrid view uses 15-minute Prague delivery time. Month and day selections change inspection scope while the recommendation continues to use the whole study.
- **Save copy** preserves the selected design, scenario, result tab and pins. Older searches without daily or site-level summaries support on-demand dispatch replay with the current model. A rerun creates the new breakdowns.
- Run `python -m pytest -q tests/test_release19.py` for paired economics, physical import fees, project budgets, the fixed-PV hourly replay, multi-site catalogue checks and library restoration.

## V1.8.2 · Adaptive sizing

Select **Auto size** in standalone or **Auto size BESS** in PV + BESS or BtM. Choose **Find optimal size · adaptive** in Search method. Set the power limit, duration range, operating assumptions and investment costs. A single duration fixes the MW to MWh ratio. The full grid and manual modes remain available.

- The search tests the affordable starting grid, then adds up to twelve sizes over two rounds around two leading designs. Each design uses the complete eligible history. The search compares period net after wear, operating costs and capital recovery. Solar studies use the extra value over the same PV without storage. The chart shows the leading tested duration at each MW. The capital-efficient choice is the cheapest tested design retaining 95% of peak positive net, with an adjustable display threshold.
- One BtM site and one year also get continuous sizing under the original hourly constraints. The LP chooses power and energy together, accounts for fixed build costs and compares against PV alone. The result needs an optimal solver status and agreement with fixed-size replay to €0.005. Revised costs or budget invalidate this claim until re-optimisation. Other modes report the best tested design. These are historical simulations with perfect information within each stage.
- For a matched comparison use the same dates, price products, efficiency, wear, cycles and daily empty boundaries. Set standalone realisation and availability to 100% to match solar. Standalone DA defaults to 50% start and finish. The advanced charge settings include a shortcut to match sequential studies. On days with zero PV, grid charging and unrestricted import and export, PV + BESS reuses standalone sequential decisions including tied positions. With generation, the site also has to respect PV availability and the shared connection. BtM retains hourly solar-only charging and overnight energy carry.
- Standalone adaptive screening defers reserve comparisons and dispatch reports. The leading battery and the default lower-cost alternative receive full replay, and other dispatch is available on request. Standalone batches pause at 9,500 battery-days or between designs at an optional screening time limit. Continue with the same inputs while the backend is running. Completed scores use a bounded in-memory cache and expire on eviction or restart. Saved studies retain their scores and generated dispatch. Regeneration checks the model and input fingerprint.
- The [V1.8 validation notes](docs/sizing-validation.md) describe assumptions, controls, benchmark limits and reproducible tests.

## Wear-aware dispatch and physical cycles (wrapper 1.2.0)

The main economic input is **Wear cost (EUR / internal discharged MWh)**, default **20**. This is an illustrative screening assumption, not a verified supplier rate; compare 10/20/40 and calibrate to project degradation/replacement assumptions. Zero restores gross-revenue optimization. No daily cycle cap applies by default. An optional contractual daily limit remains available in advanced battery settings; capacity, power, SOC, efficiency and direction constraints always apply.

Every stage maximizes incremental gross trading margin minus the **change** in expected physical wear. Later closures can save wear and may rationally incur a cash loss smaller than the wear saved. A wear allowance is charged only to the final physical schedule, never to each intermediate plan or offsetting financial trade. One full equivalent cycle of a 4 MWh battery costs EUR 80 at EUR 20/MWh. The original upstream file and fingerprint remain unchanged.

Results separately display gross margin, estimated wear, wear-adjusted margin, internal discharged energy and cycles. Revenue is displayed above physical cycles. Shared controls separate the selected period (all dates or one day/week/month/year) from chart grouping (daily/weekly/monthly/yearly); hover tooltips are synchronized by date across revenue and cycles. The displayed run wear rate comes from that result's battery inputs. Day/week/month/year grouping shows total cycles and average cycles per modelled day. The selected scope also shows the average cycle total per represented grouping period; partial periods are not extrapolated. Zero-cycle modelled days count in averages; excluded dates do not. Filtered summary, daily and quarter-hour exports carry the same economics and physical-cycle totals. A wear allowance is not a cash expense: reconcile it with replacement/augmentation expenditure in a project financial model to avoid double counting.

## Run with Market Desk prices

From the FlexOptima folder on a local Docker host with the Energy Market Desk volume, run

```sh
docker compose -f compose.yaml -f compose.market.yaml up -d --build --wait
```

Open [FlexOptima](http://localhost:8082) and choose **New study → Standalone BESS**. The first preview uses Czechia and the last closed Prague month. Select CZ, DE-LU, AT, PL or SK, choose up to three years and click **Preview prices & coverage**. The optional intraday CSVs must represent that same zone. Only shared complete dates inside the requested window are used. The link respects the October 2018 split for DE-LU and AT. Native day-ahead products use automatic cadence. The day-ahead preview statistics cover eligible days only. Adjusting chart dates or zoom leaves the solver window unchanged.

The optional reader mounts the existing `energymarketstuff_market-data` volume read-only. Set `DESK_VOLUME` if the name differs. Only the local reader can access the Market Desk database. For Czech reserve requests only, the linked service can read ENTSOE_API_TOKEN from the Compose environment. The existing Market Desk worker is responsible for refreshing prices. Run `docker compose up -d worker` from the Market Desk folder to resume updates. Refresh the preview to use a newer snapshot. A running study stays pinned to its validated prices. If the reader is offline, use **Upload CSV**. For a host without the volume use the standalone command below. This integration is for a trusted local machine. It does not implement team access controls or authorize client redistribution.

### Set up a study · V1.4

Use **Markets → Battery → Investment → Calculate**. Preview the included datasets together, check coverage and select a battery or sizing method. Investment inputs are optional for manual sizing and required for Auto size. Once the inputs are valid you can run from any step. The progress bar estimates time remaining as the calculation advances.

The browser remembers unfinished settings and the last calculation's assumptions. Restoring a draft requires reattaching CSV files. Use **Save copy** for a completed study with its prices and results. **Study library → Duplicate** creates an independent copy. The results overview shows the selected battery, the period cash flows and, where available, CAPEX and net contribution.

### Co-optimise day-ahead and reserves

For Czech public data, include the existing Market Desk environment file at launch. Only the ENTSO-E token is passed from that file to the optimiser for reserve requests. Keep it outside source control. CSV mode works offline without a token.

```sh
docker compose --env-file ../config/.env -f compose.yaml -f compose.market.yaml up -d --build --wait
```

In **Markets → Ancillary services**, include the desired aFRR+, aFRR− and FCR datasets with **Use built-in Czech prices** when available, or upload a separate `datetime,price` CSV in each row. Uploading includes that service and removing the file excludes it. Leave all three out for energy only. Reserve prices use €/MW/h. Choose **Preview prices & coverage** to review them alongside day-ahead prices. Reserves require standalone day-ahead data, at least 1 MW and up to 366 days. The combined reserve CSV remains available under **CSV format and combined files**.

**Markets → Strategies** shows matched uplift and reserve utilisation for every size. Use **Battery settings** to adjust the 50% target, charge limits and optional overnight carry. Each duration gets its own joint dispatch. **Markets → Revenue by market** shows fees, signed activation, day-ahead settlement and wear by size. Investment and stress tests use the same combined results. **Investment → Parametric CAPEX** shows illustrative project IRR and simple payback for whole-year samples with at least 99% day coverage and 99% of eligible blocks per selected service, repeating average annual operating contribution less fixed costs over the project life without terminal value.

For a separate matched comparison, open a completed standalone day-ahead study, select **Markets → Reserves**, choose a size, dates and products and click **Run reserve backtest**. See [reserve inputs, assumptions and accounting](docs/reserves.md). Save a copy to retain the latest successful run. Full study Excel includes reserve results on sheets 24 to 26.

### Auto size · V1.5

Choose **Battery → Auto size**. Set the grid limit, MW step and durations, then enter the upfront budget and costs under **Investment**. The search tests multiples of the step plus the exact grid limit. Reserve studies require steps of at least 1 MW. Up to 24 power levels and 24 durations are supported within 9,500 affordable battery-days.

**Sizing → Sizing grid** ranks the affordable combinations by period net contribution after realisation, availability, wear, fixed costs and capital recovery. Ties favour lower CAPEX and then lower power and capacity. If all results are non-positive, compare against keeping the capital uninvested. Partial windows are exploratory. Each tested cell has its own optimisation.

Review the five highest-ranked designs, pin up to five tested sizes for comparison and inspect their dispatch. The budget frontier shows when additional capital improves net contribution over keeping the capital uninvested. Changes to parametric costs reprice completed dispatch across the full study. Recalculate to test previously skipped sizes that now fit the budget.

Duration comparisons and stress tests stay at the original winning power. Older saved searches retain dispatch at that power only. Recalculate to store dispatch for all tested designs. Excel preserves the original grid on sheet 27, the current ranking on sheet 28 and the frontier on sheet 29 when available.

**Markets → Price patterns** shows time-weighted percentiles and weekday/hour averages. See the [Czech validation results](docs/validation-v1.3.md) for the coverage and overnight checks.

### Compare battery durations

Generate a duration range or enter up to 24 comma-separated durations in hours at common grid power, efficiency, wear allowance and optional daily cycle limit. Choose **Compare sizes** or switch to **Single battery** to enter energy directly. The default 1, 2 and 4 hour sweep uses 1 MW, 85% round-trip efficiency and EUR 20 per internal discharged MWh. Review excluded dates before comparing totals. Marginal value divides the change in period margin by additional usable MWh relative to the preceding successful size. The duration curve compares the first size against no battery. Detailed totals leave the first adjacent increment blank. Cancel stops at the next solver checkpoint. Failed or unfinished sizes have no revenue assigned.

Select a duration under **Dispatch** to inspect linked charts. **Export → Full study** exports all successful scenarios for the full selected study, irrespective of individual chart filters. It includes the hourly or quarter-hourly model inputs, exclusions, daily and quarter-hour detail, assumptions, editable comparison charts and source hashes. This workbook contains internal price data. Use **Export** for the current view, daily cash flows or underlying interval CSVs. The schedule export follows the delivery period. Daily cash flows use the whole active date filter. Save or export before refreshing or leaving the page. A comparison is limited to 9,500 modelled days across all sizes for a single dispatch worksheet.

### Reviewing and saving a battery study

The standalone results open in **Overview** with the best tested size from Auto size or the longest successful duration from a manual comparison. Select a different pair to recalculate the displayed differences on the same eligible days. With one successful size the overview reports that battery's own margin. The top ten days are ranked by contribution to the active comparison. Shares use the sum over the actual study window, with no extrapolation across missing dates. A share is omitted when the denominator is non-positive or effectively zero.

- **Sizing → Duration curve** compares margin after wear, marginal value per added internal MWh and utilisation across successful durations. Click a chart point or table duration to see its indicators and inspect dispatch. The AC figure estimates full discharge at symmetric efficiency. Check supplier AC/DC and end-of-life definitions before matching quotes.
- **Sizing → Detailed totals** compares the successful sizes over the selected study period.
- **Sizing → Annual history** shows the study's annual results and rolling 12-month margins. **Markets → Market history** runs independent day-ahead benchmarks in CZ, DE-LU, AT, PL and SK from 2016 where Market Desk has observations. Start with one closed year and two markets. Common dates are the default. Independent coverage can give different samples. The annual and rolling charts require at least 99% calendar coverage. Tables retain partial years. Use the coverage panel for missing observations, including pre-split DE-LU and AT dates before October 2018. The 2021–22 exclusion applies to annual observations. A positive spread reduction runs a second optimisation around each daily mean. Batches retain summaries and source revisions. Save a copy to preserve each comparison. Large batches can take hours.
- **Markets → Revenue drivers** breaks down either one size or the difference between sizes. Trades include financial closures. Negative-price purchases may generate income. This is accounting attribution, not an estimate of the outcome if all negative prices disappeared. Select a month or a day to drill down. The study period applies across tabs, including project costs. Select a single size for detailed revenue and cycle charts.
- **Markets → Concentration** ranks days by after-wear margin. The top 5% rounds up to a whole day. Each curve ranks its own days. Negative contributions can take the cumulative sum above 100% before the final point.
- **Dispatch** shows price, physical operation, state of charge and trading cash flows. Selecting another size keeps the chosen delivery date. **Typical profile** averages local quarter-hours by calendar month and hour across the selected period. Stripes indicate missing observations.
- **Assumptions & data** contains the validated inputs and exclusions. Excel includes daily cash flows on **12_Revenue_drivers** and concentration by adjacent pair on **13_Incremental_value**.
- **New study → Opportunity screening → Standalone BESS** can reuse the current day-ahead-only Prague preview. It uses the same full solver at the selected duration and one extra hour with 85% efficiency, EUR 20 wear and no cycle limit. Previously saved simplified screening briefs retain their original assumptions.

**Edit inputs** starts a draft. Use **Back to results** to inspect the previous calculation or **Discard draft** to restore its inputs. Keep a saved copy before refreshing. **Save copy** creates a named local copy. **Study library** reopens, renames or removes saved runs. Copies include validated market inputs, validation diagnostics, solver metadata and compressed dispatch. Reopen a copy and edit battery assumptions to calculate again against frozen prices. Use Change price source for fresh data. A new calculation never overwrites the saved copy.

Saved data is in the local Docker volume named `flex-studies` in Compose. It survives container replacement but can be lost when deleting volumes. Anyone using this local app can access saved runs. Save only inputs cleared for local retention. Unsaved runs remain temporary. For development outside Docker, set `FLEX_LIBRARY` to choose a SQLite path, defaulting to `~/.flexoptima/studies.sqlite`.

### Economics and stress tests

Open a completed standalone comparison, then choose **Investment**. New studies default to **No CAPEX**. Sizing always uses physical dispatch and trading margin after wear. Saved studies retain their assumptions.

**Break-even CAPEX** uses discount and life to price the additional capacity between adjacent sizes at equal net contribution. Fixed annual OPEX is needed for the total project ceiling. Short samples are illustrative. The limits are historical screens and do not estimate project IRR.

**Supplier quotations** accepts manual entries or the downloadable Excel template and equivalent CSV. Use values only and a unique supplier and size per row. Enter turnkey totals including connection. Blank OPEX, availability and life use shared assumptions. Positive headroom means the quoted premium is below the equal-net limit for the same supplier. The warranty check repeats observed internal throughput for periods of at least 0.99 years. Different dispatch constraints or efficiency require a separate study.

**Parametric CAPEX** uses component pricing. **Load example** fills illustrative assumptions for exploration. **Reset** clears them. Enter energy in EUR/kWh, power in EUR/kW, connection and development as one upfront amount in EUR and annual fixed OPEX in EUR. The same fixed amount applies to every duration. Add annual OPEX per installed MWh for capacity-dependent costs. A supplier-specific annual OPEX replaces both shared components. Gross realisation and availability default to 100%. Change these financial assumptions without running the solver. Save a new copy to retain them.

The screen multiplies gross trading margin by realisation, subtracts wear once, then scales that contribution by availability. It applies the capital recovery factor for the chosen discount rate and life (one divided by life at zero discount). Annual charges are multiplied by eligible days divided by calendar days for each year. Partial history stays partial. The ranking identifies positive net contributions within the selected period. An exploratory period has fewer than 90 days. Annual and multi-year benchmarks need at least 99% of eligible calendar dates in one or several years respectively. These thresholds describe coverage, not confidence in future earnings. Break-even figures assume the historical operating conditions of this window. A negative capital ceiling signals a shortfall before additional investment. No financing, taxes, forward prices, equipment replacement or physical outages are modelled. The sensitivity grid changes only energy cost and gross realisation, holding dispatch fixed. Select a cell to preview it. Apply changes to the current run or save a separate full-study alternative. Return to base assumptions restores the starting inputs.

In **Investment → Stress tests** select up to nine independent changes in a batch, including individual capacity fee cuts for selected reserves. Keep up to twelve per run. The floor at zero, upper price cap and percentage reduction of deviations from the time-weighted daily mean apply separately to every selected energy market. Wear, efficiency and cycle limit replace the respective input. Each test uses all successful sizes, eligible dates and the original product cadence. Selecting a case shows the historical and stressed schedules ordered by absolute change in daily margin. Top-day exclusions are separate arithmetic diagnostics on total or incremental after-wear margin. Direct negative-price income covers all markets, while negative days are classified using day-ahead prices.

The full workbook adds sheets 14–18 with project inputs, economics, stress comparisons, concentration and the sensitivity grid. Sheets 19–23 add utilisation, active supplier comparisons, study and market history, rolling windows and market coverage when available. These are point-in-time outputs. Change assumptions in FlexOptima and export again to refresh the numbers. Per-interval stress schedules are available interactively in the app. The dispatch sheet contains the historical simulation.

Sequential market sizing and stress tests use up to three worker processes by default for independent days. Set FLEX_WORKERS from 1 to 4 to adjust. A 64 MiB in-memory cache of compressed stage results is keyed by solver identity, engine source, physical parameters, markets, product lengths and prices. Joint runs share this bounded cache and also key on delivery time, effective reserve data, opening inventory and charge limits. A restart clears the cache. Only one batch runs at a time. Reloading the same tab can reconnect to an active job while the server is running. Stop a batch to keep completed tests. An interrupted container cannot recover an in-flight job. Save completed studies before restarting Docker.

## Run standalone with Docker Desktop

Start Docker Desktop with Linux containers, then run from this project folder:

```powershell
docker compose up --build -d
```

Open <http://localhost:8082>. The same container serves the React interface and the Python API with GLPK. Host Python and Node installations are unnecessary. The first build downloads images and dependencies.

```powershell
docker compose ps
docker compose logs -f
docker compose down
```

The published port is bound to your computer only. Docker maps host port `8082` to the container's private port `8000`; another app can use host port `8080` independently. Change the left-hand `8082` in `compose.yaml` if it is occupied, then run `docker compose up -d` to apply the mapping. Rebuild after source changes with the original start command. Backend health is available at <http://localhost:8082/api/health>.

Files are parsed by the **local Python service**, not sent to an external service. Unsaved studies and results are held in memory for one hour and disappear on restart. Save or export before reloading. The browser does not automatically restore old sessions. At most one calculation runs at a time; every solver stage has a 30-second limit and must finish optimally. A failure identifies the date/market and never returns partial totals as complete results.

## PV + BESS and BtM · V1.7

Use the **Standalone BESS**, **Existing PV + BESS** and **BtM / New PV + BESS** header buttons to switch workspaces without losing work. **New study** starts a fresh setup. Both solar workspaces follow **Data → System → Investment → Calculate**. A local draft keeps your settings. Reattach uploaded CSVs after a reload or explicitly return to built-in profiles. **Save copy** stores completed studies, including effective prices and profiles, on the host. Anyone with access to the app can view these studies. Use **Study library** to filter by type, reopen, duplicate, rename or delete a copy. Existing standalone studies remain compatible.

### Auto size BESS

In **System**, choose **Auto size BESS** to hold PV capacity fixed. Set battery power steps in MW or as a percentage of MWp, then select durations. Each cell represents grid-side MW multiplied by duration to get usable MWh. The last power level includes the exact maximum. The optional budget covers battery CAPEX only. The full grid tests every affordable size. **Coarse then refine** samples alternating steps and both endpoints, then the neighbours of the leading tested battery. It can miss a better result. Untested cells remain unranked.

- **Investment** uses the same component pricing as standalone storage. Energy in €/kWh and power in €/kW are multiplied by 1,000 per MWh and MW. Add one incremental installation and connection amount. Annual battery OPEX combines fixed € and €/MWh installed. Wear remains a separate dispatch cost. PV has its own life and costs per kWp. **Existing PV** excludes sunk PV capital and keeps ongoing PV OPEX. Earlier snapshots retain their original MW-based stored values.
- **Ranking** compares the operating margin after wear with independently dispatched, equal-capacity PV alone. Subtract battery OPEX and the battery capital recovery charge once. A nonpositive result favours PV alone. For BtM the project value is net savings against grid only. The battery ranking uses the median of paired differences across site-years. For historical utility studies the values cover all modelled dates. Weather sensitivity uses median paired differences across weather years on common dates. Differences of medians can differ from paired medians.
- Costs are prorated by modelled calendar days. IRR and simple payback repeat mean annual incremental operating cash after OPEX over the battery life. They require whole years with at least 99% coverage. Payback beyond battery life is hidden. Partial samples are exploratory.
- Click any tested cell to review the next power or duration step, inspect dispatch or pin up to five designs. **Use in single system** carries a size into the detailed workflow. **Cost sensitivity and budget** recalculates tested options without dispatch. Apply the preview before saving. Rerun to test newly affordable sizes. The sizing CSV includes the baseline, inputs, tested status and economics. Pause and resume work between evaluations while the page stays open. A paused job holds the local calculation slot and expires after an hour without polling. A cancelled search leaves the previous study available.

### Profile inputs

Both solar workspaces start with the bundled profiles. Override PV and consumption independently using the upload buttons. Removing an override restores the built-in selection. Download the example beside each row for a full illustrative year.

- PV uses `datetime,capacity_factor` with output in MW per installed MWp. Consumption uses `datetime,load_mw` with nonnegative average MW per interval.
- Use consecutive interval starts every 15 or 60 minutes in ISO format. Explicit offsets are converted to UTC. Timestamps without an offset are interpreted as UTC. The upload limit is 16 MiB per file.
- Historical PV + BESS accepts partial coverage and uses only complete matching delivery days. Weather sensitivity and BtM require complete UTC PV years. For BtM provide one complete UTC year of consumption. Its annual MWh total is retained unless you choose to rescale it. Quarter-hours are averaged to hourly power for BtM. Hybrid dispatch uses native quarter-hours and holds hourly PV constant within the hour.
- Use **Dispatch** to inspect typical profiles or choose an exact day. Select a configuration, year or site in the results toolbar to inspect a different scenario. CSV exports retain the original dispatch timestamps.
- Investment applies separate PV and battery capital recovery and fixed annual costs. Hybrid costs are prorated to modelled days. Simple payback divides initial investment by annual contribution after wear and OPEX, before capital recovery. It requires positive investment, positive cash flow and at least 99% calendar coverage.

### Built-in profiles and calculation assumptions

Open **Data library** for the Czech hourly catalog, full-load hours and annual CSVs. The data is Copernicus C3S/ECMWF and ENTSO-E [PECD v4.2 FV1 historical ERA5 reanalysis](https://doi.org/10.24381/cds.f323c5ec) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The app retains only the Czech NUTS 0 column and keeps the source capacity factors on their original UTC hourly grid. The bundled catalog covers 2016–2025. The app offers the latest ten complete years common to all four technologies in the local catalog.

In **BtM**, enter site annual electricity use, flat import and export tariffs, PV MWp, and optionally battery MW and usable MWh. The manual run compares grid-only, PV-only, and PV + BESS for the same pairings. The battery charges from surplus PV, discharges to site demand and can carry energy overnight. It starts and ends each weather year empty. **Size comparison** ranks up to 12 entered configurations and the grid-only baseline by median annual savings after wear, annualized CAPEX and fixed OPEX. The earnings chart shows median net savings and the minimum-to-maximum scenario range, by cumulative day or by weather year. Earnings and dispatch charts export their displayed data as CSV. Tariffs and project costs are user inputs. Wear is an economic allowance per internal discharged MWh.

The main load selector contains the six [documented presets](docs/consolidation-validation.md). The advanced load library also includes Fritz Braeuer (2020), [Load profile data of 50 industrial plants in Germany for one year](https://doi.org/10.5281/zenodo.3899018), CC BY 4.0, specifically the 30 sites in the 2017 file. The importer treats the time labels as interval ends in Europe/Berlin, retains both autumn occurrences and excludes the four timestamps inside the nonexistent spring hour. The 100 blank year-end quarters are filled from the same time one week earlier. The first local hour wraps to the last UTC hour to keep a cyclic 2017 template. Four quarter-hours are summed as energy per hour. New studies match seasonal weekdays and local hours before scaling to the entered annual MWh. Older, unversioned snapshots retain their original positional replay. Each scenario has its own hourly schedule and annual results.

In **PV + BESS**, supply Czech day-ahead prices and optionally add intraday auction, intraday continuous, or both. Only included stages run, in that order. Select the connection limits and allowed charging sources. Historical backtest matches actual delivery dates. Weather sensitivity matches all available PV years by UTC month, day and hour to one selected price calendar. Each weather replay uses the same modelled market days. Prague clock-change dates follow the existing market-file rules. A delivery day touching UTC February 29 is excluded from the weather sweep so every weather year uses the same dates. The utility battery starts and ends each modelled day empty. The app reports market cash flow after each sequential stage and physical PV and grid flows at delivery.

### Refresh the local profile catalog

The app reads prepared profiles from `backend/profile_data`, which the existing Docker build copies. To refresh them, run the following from the checkout using the project's Python environment. Use `--start` and `--end` to set a different complete-year window if the latest annual release is pending. If you are downloading this CDS dataset for the first time, accept its terms on the [dataset download page](https://cds.climate.copernicus.eu/datasets/sis-energy-pecd?tab=download) while signed in.

```sh
python -m pip install 'cdsapi>=0.7.7'
python -m scripts.fetch_pv
python -m scripts.import_profiles --pv-archives .tools/profile-source
```

The downloader reads `CDSAPI_URL` and `CDSAPI_KEY` from the ignored `.api-credentials.local` file. To refresh the German profiles too, download the original `LoadProfile_30IPs_2017.csv` from Zenodo and run `python -m scripts.import_profiles --german-csv /path/to/LoadProfile_30IPs_2017.csv`. The importer checks its published checksum.

## Inputs and workflow

1. Set usable energy capacity, grid-side power, round-trip efficiency and wear cost. Set the optional daily cycle limit only if required by the project.
2. Upload any market combination. Download the three working templates from the app or use `public/examples/daa.csv`, `ida.csv` and `idc.csv` together. These contain the original notebook's example prices, assigned an illustrative delivery date; they are not observed historical market data.
3. Choose the study timezone (default `Europe/Prague`) and, if needed, the day-ahead delivery product override.
4. Validate and inspect the shared-day coverage and validation report. Filter issues by file, CSV line, date or problem, expand exact missing delivery starts, or download all issues as CSV. Run optimization on the remaining common complete days.
5. Filter the results by year and/or month; all four revenue cards, the revenue overview and exports use those dates. Group revenue by day, Monday-start week, month or year. Revenue bars stack the DAA, IDA and ID (continuous/ID1) market contributions, using their existing colors; negative contributions stack below zero. The linked revenue/cycle tooltip shows each market and the gross/wear-adjusted totals. Exact totals remain in the expandable table. Missing/excluded dates are not replaced by zero or extrapolated.
6. In delivery detail, independently choose Day, Week, Month or Year and the corresponding period. Day retains exact quarter-hour MW dispatch and all 97 SOC boundaries. Week shows hourly summaries; Month and Year show daily summaries. Wider views show mean prices, summed grid energy in MWh and observed SOC minimum/maximum ranges, with gaps for missing dates. These are display aggregations only; the underlying optimizer is unchanged.
7. Use Export for the selected grouping's revenue summary, daily results, quarter-hour results or metadata. The detailed revenue menu follows the shared period. The main Export menu also supports delivery intervals for the displayed schedule. An omitted market remains "Not supplied"; an empty selected period displays an explicit no-data state.

The fourth delivery chart shows trading revenue/purchase costs, synchronized with prices, dispatch and SOC. It colors cash flows by DAA/IDA/ID, with solid bars for new positions and hatched bars for financial position closures. Receipts stack above zero and payments below; a dashed line shows net trading cash flow before wear. Hover shows buys/sells, MWh, receipts/payments and the separate wear allowance. New positions can subsequently be closed and do not necessarily represent final physical dispatch. Wider views sum cash flows at the actual quarter-hour prices, preserving separate receipts/payments even at negative prices. Missing dates remain gaps.

Every file uses UTF-8 (optional BOM), comma separators and decimal points:

```csv
datetime,price
2025-01-01T00:00:00+01:00,50.25
```

`datetime` is the delivery interval's **start**, not when a trade occurred. `price` is EUR/MWh. Negative and zero prices are valid. Header names are trimmed/case-insensitive; extra named columns are allowed. Offset-aware timestamps are converted to the selected timezone. Naive timestamps use the selected timezone, never the computer's implicit timezone.

Validation collects all recoverable issues across every uploaded file. Blank/missing, invalid or non-finite prices, duplicate delivery instants, off-grid times, extra row values and inconsistent hourly-product prices exclude their affected **day**, consistently with absent delivery rows. They do not block unrelated complete days. Each issue records the market, filename, physical CSV line (including the header), delivery date when known, supplied datetime/price, explanation and action. Multiline records include their start/end lines; duplicates identify the first occurrence. Missing intervals list exact expected delivery starts; gaps with no rows identify the missing date and market. Price rows with a valid datetime but invalid price still preserve the date, including at coverage boundaries.

Rows without a usable datetime are reported and skipped; their dates are never guessed. Remaining dates must still pass complete-grid validation. A wholly unreadable market file (encoding, headers, ambiguous CSV quoting or no readable dates) blocks the run and is reported alongside issues in the other files. Correct or remove that file explicitly; the tool never silently drops an uploaded market or resumes parsing after unsafe CSV record boundaries. Completely blank records are ignored. Upload size and request-configuration limits remain request errors. A combined date span above 50 years is reported as blocking rather than generating an unbounded calendar.

- **DAA:** 24 hourly prices or 96 quarter-hour prices per standard day. Auto mode uses each day's source cadence, allowing mixed historical products. Hourly prices expand to four quarters and retain hourly trade blocks. Use the explicit hourly override when a provider exports hourly prices as four repeated quarters; all four prices must match. Quarter-hour source rows in auto mode represent quarter-hour products even when some prices happen to match.
- **IDA and IDC:** 96 quarter-hour delivery prices per standard day. Hourly intraday prices are not expanded or fabricated. IDC expects an index such as ID1 for each delivery quarter, not a transaction/order-book file.
- **Coverage:** only complete, valid dates shared by all uploaded markets are modelled. Clock-change days (23/25 hours) are explicitly excluded in the selected study timezone to preserve the original fixed-96 indexing. Other incomplete/missing days have separate reasons. Nothing is interpolated or silently filled. A study without common complete days can be inspected but cannot run. The full validation report is retained in result coverage and the metadata export. Missing dates outside the files' observed endpoints cannot be inferred; excluded dates are not zero-revenue days or inputs to cycle averages.

## Model fidelity and adaptations

The following description covers the sequential market engine. For the matched day-ahead and reserve engine, see [reserve sizing and strategy comparisons](docs/reserves.md). API clients that omit the optional `operation` object from the existing JSON sizing endpoint retain its legacy empty-boundary behaviour.

The root `optimizer.py`, notebook, mathematical formulation and GPL licence come from [FlexPwr/bess-optimizer](https://github.com/FlexPwr/bess-optimizer). The Python source is **unchanged**. `backend/provenance.json` records the reviewed source SHA-256; the service refuses calculations if it changes unexpectedly. The frontend's previous independent JavaScript solver has been removed.

`backend/engine.py` subclasses the upstream class and wraps its GLPK solve boundary. Every enabled stage still calls its original Python method, objective and financial closing/new-position logic. Existing positions pass forward at full precision. Later prices never enter earlier stages. Days start/end empty and have no energy carry between days.

The adapter makes only these documented mathematical changes:

- For 15-minute day-ahead products, deactivate the six hourly-block equality components.
- Below 100% efficiency, apply `eta = sqrt(roundtripEfficiency)` to **combined physical** charging/discharging after position closures. SOC evolves by `0.25 * (eta * chargeMW - dischargeMW / eta)`.
- At every efficiency, including 100%, enforce a binary physical direction: combined physical charging and discharging cannot overlap. If `maxCyclesPerDay` is supplied, internal charged/discharged energy must each stay below `capacityMWh * maxCyclesPerDay`; otherwise the inherited throughput constraints are deactivated. At 100%, the upstream lossless SOC equations remain.
- Each stage subtracts the change in expected physical wear from its gross cash-flow objective. Wear uses internal discharged energy; the final allowance is counted once.
- Prevent offsetting buys and sells within a single market stage and delivery quarter. Opposite trades across different stages can still legitimately close earlier positions. Reversing a full charging position into full discharge can require financial sales of `2 * maxPowerMW`, while physical discharge stays within `maxPowerMW`.

Inherited market-position power constraints are intentionally retained. All results now use an **adapted model**, including lossless hourly runs, because physical/trading safeguards take precedence over reproducing degenerate upstream flows. The untouched upstream source remains available for reference comparisons. The original notebook's lossless example objectives still match in the regression test; identical schedules or downstream totals are not promised for arbitrary inputs.

Each stage maximizes its own incremental revenue using the positions it receives. Equally optimal schedules can leave different positions for the next stage, changing later revenue without changing the earlier stage's objective. There is no joint three-market optimization or tie-breaking based on future markets. The daily empty-SOC boundary also excludes overnight arbitrage. See [the algorithm audit](docs/algorithm-audit.md) for confirmed fixes and remaining modelling limits.

The wrapper checks optimal status before loading a solution, validates every active constraint and variable bound, independently rejects simultaneous physical flow or same-stage trade churn, reconciles SOC/power/throughput/closing trades and cash flows, and captures all **97 SOC boundaries**. Normalized power tolerances do not grow with energy capacity. Published dispatch contains the validated physical legs rather than a net that could conceal simultaneous flows. Financial closing trades are included in stage revenue but do not independently incur battery losses or count as cycles. Final physical cycles are internal discharged energy divided by capacity.

## Development and tests

Use Python **3.11** and GLPK (`glpsol` on PATH, or set `GLPSOL_PATH` to its full executable path). On Debian/Ubuntu, install GLPK with `apt-get install glpk-utils`. The Docker runtime uses GLPK 5.0. The scientific dependencies remain NumPy 1.24.3 and Pyomo 6.6.2, matching upstream.

```powershell
python -m venv .venv
.\.venv\Scripts\python -m pip install -r backend\requirements-test.txt
.\.venv\Scripts\python -m uvicorn backend.app:app --host 127.0.0.1 --port 8000
```

In another terminal, with Node 22 or later:

```powershell
npm.cmd ci
npm.cmd run dev
```

Vite proxies `/api` to port 8000. `npm.cmd run build` builds production assets; `npm.cmd run lint` checks TypeScript/React source. Restart the Python service after rebuilding if it was started before `dist` existed. Production uses one Uvicorn process because state and the calculation worker are in memory.

`npm.cmd run test:views` runs the result-view calculation tests using Node's built-in runner. They cover filtered revenue reconciliation, all aggregation periods, cross-year weeks, leap years/timezone independence, missing-vs-zero observations, MW-to-MWh conversion and SOC ranges.

```powershell
.\.venv\Scripts\python -m pytest tests -q
.\.venv\Scripts\python scripts\annual_smoke.py --url http://127.0.0.1:8000
```

The annual smoke script requires the running service and defaults to Docker at `http://localhost:8082`; use `--url http://127.0.0.1:8000` for the direct development backend. It uses deterministic **synthetic** 2025 market prices to exercise all three stages over 363 standard days, excluding the two clock-change days. It reconstructs physical positions after every stage for all 34,848 quarter-hour rows, checks direction, power, energy, closures, cycles and cash flows, and writes a compact ignored report under `.tools`. This is an integration/performance test, not a historical revenue estimate. The unit/API suite covers upstream notebook parity, all seven combinations, hand-calculated arbitrage, negative prices, efficiency, cycle limits, financial closures, adversarial forced-overlap/reversal tests, timestamp/CSV errors, coverage, expiry and solver failures. Solver tests require GLPK and do not silently skip it.

See [the implementation validation record](docs/validation.md) for measured results and Docker verification details.

## API

- `POST /api/studies`: multipart optional `daa`, `ida`, `idc` files, `timezone`, `dayAheadProduct` (`auto`, `60`, `15`); returns study ID and coverage preview, including `issues`, `issueCount`, `blockingFiles` and per-file parsing summaries. File/data problems return an inspectable preview even when no run is possible; request/configuration errors return HTTP 422.
- `POST /api/runs`: JSON `{ "studyId": "...", "battery": { "capacityMWh": 4, "maxPowerMW": 1, "roundtripEfficiency": 0.85, "wearCostPerMWh": 20, "maxCyclesPerDay": null } }`; returns a run ID with HTTP 202.
- `GET /api/runs/{id}`: queued/running/completed/failed status, day/market progress; result is present only on completion.
- `GET /api/health`: readiness, source fingerprint and GLPK version; unavailable solver returns HTTP 503.

Each upload is limited to 32 MiB. Run metadata includes input file hashes, battery inputs, timezone/products, excluded dates, source/wrapper versions, solver and modelling assumptions. API docs are available at `/docs`.
