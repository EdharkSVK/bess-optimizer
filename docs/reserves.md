# Historical reserve backtests

## Include reserves in sizing

In **Markets → Ancillary services**, choose **Use built-in Czech prices** when available and include individual services, or attach CSV files in the aFRR+, aFRR− and FCR rows. Uploading a file includes that service. Remove it to exclude the service. Leaving all three out runs the energy model alone. To include reserves, supply day-ahead prices without intraday files, use at least 1 MW and select up to 366 calendar days. All sizes use the same effective reserve data.

Capacity only is the default. Enable aFRR activation to include calls. Choose **Preview prices & coverage** to inspect energy prices and commitment averages on the same chart. Expand a service's coverage to see incomplete blocks. With aFRR activation enabled, call data is required for a complete block. Running after preview reuses those effective inputs. Changing the source, service selection, delivery window or files invalidates the preview. The run requires at least one complete block per service. Other missing blocks leave the service unavailable while day-ahead trading continues.

Each size maximises combined settlement after physical wear. Day-ahead buy and sell averages exclude activation. Markets → Revenue by market shows the breakdown, Dispatch includes awards, and workbook sheets 07 and 12 carry the interval and daily components. Fee cuts change one selected product at a time. Energy price tests leave reserve fees unchanged. Both tests retain call fractions and re-optimise awards and trades. Saved studies retain effective reserve inputs. You can exclude saved services and recalculate with the remaining ones. Choose **Replace files** or **Refresh reserve inputs** to load new data.

## Matched strategies and coverage

New standalone day-ahead sizing runs use the same SciPy HiGHS formulation with or without reserves. The default operating window is 0–100% with a 50% target. Change the minimum, target and maximum under **Battery settings**. Energy headroom for commitments is measured from these limits. Installed capacity still determines cost and equivalent cycles. Deliverable AC energy reflects the operating window and discharge efficiency.

By default, each day starts and ends at target. **Carry energy overnight** solves today and the next consecutive eligible day together, targets the end of the window and commits only today's dispatch. Each strategy carries its own inventory. Daily cycling limits apply separately. Each contiguous segment ends at target, including before missing or clock-change dates. Values may move across a month boundary. A rolling strategy can underperform another over a selected period.

**Markets → Strategies** compares the matched day-ahead schedule against all selected services. When both FCR and aFRR are selected, the app also solves FCR alone with day-ahead and the selected aFRR directions together with day-ahead. Monthly, daily and seasonal charts sum the selected dates after wear. Reserve utilisation divides booked MW-hours by whole battery MW times covered hours for that service. It is independent of the actual call fraction.

The no-call comparison replays committed awards with activation removed. If those awards cannot be delivered without calls, the split between forgone arbitrage and call effect is unavailable for that segment. The total matched uplift remains valid. Export Strategies for daily comparisons across sizes. The full workbook includes these values on sheet 12.

Annual project IRR and simple payback require a whole-year window with 99% day coverage and at least 99% of eligible commitment blocks for **every** selected reserve. The same check applies to stress cases. With partial inputs the app still reports period margins and pro-rated costs. Historical studies without comparison results need recalculation to populate Strategies.

## Separate matched backtest

Use a standalone day-ahead study of at least 1 MW. Choose one battery and up to 366 calendar days within the study. A good first check is a month, first with aFRR+ and aFRR− capacity only, then with calls, then optionally FCR. Use **Save copy** between runs. The latest successful result includes the effective quarter-hour inputs, assumptions, source hashes and dispatch. A failed or cancelled run leaves the previous result intact. The separate backtest leaves the main sizing and investment results unchanged.

## Czech public data

The live option uses a Prague calendar and the CZ bidding zone. For uploaded day-ahead prices, verify the zone yourself. The adapter starts on 4 September 2025, the first full delivery day used here after the [ALPACA transition](https://www.entsoe.eu/network_codes/eb/alpaca/). Other product eras need verified CSV inputs.

* [ENTSO-E contracted reserves](https://transparencyplatform.zendesk.com/hc/en-us/articles/12826309684756-Amount-and-Prices-Paid-of-Balancing-Reserves-Under-Contract-17-1-B-C) for the ČEPS control area, document A81, daily contract A01, business B95, category A06. A51 is directional aFRR, A52 is symmetric FCR. The adapter reads the hourly series, including variable-length steps. Bids are held for four local hours. The published procurement price is a proxy for an accepted offer. ČEPS's separate maximum-price series is unsuitable for this calculation.
* [ČEPS activation](https://www.ceps.cz/_layouts/CepsData.asmx?op=AktivaceSVRvCR) supplies system MW by direction. [Current balancing energy price](https://www.ceps.cz/_layouts/CepsData.asmx?op=AktualniCenaRE) supplies a common indicative aFRR price. Assign each minute a utilisation fraction equal to absolute system MW divided by the corresponding daily procurement MW, capped at 1. This is a scenario. It does not recreate bid priority, cross-border activation, longer tenders or an individual supplier's final invoice.
* Timestamps are treated as interval starts. For each direction take the quarter's time average of utilisation and the utilisation-weighted energy price. Their product preserves minute settlement per awarded MW. Net physical power over each quarter determines losses and wear. Within-quarter reversals and transient state-of-charge excursions are unresolved. Missing observations disable the affected product for its whole block. A known zero call needs no energy price. The study's excluded days, including clock changes, remain excluded.
* Czech product references are in the [ČEPS Grid Code, Part II](https://www.ceps.cz/cs/kodex-ps). The duration and energy screens below are engineering assumptions. They do not establish technical prequalification. No bid rejection, frequency mileage, penalties, imbalance costs or market impact are simulated.

## CSV alternative

Select **Upload CSV** and choose a commitment length of 15, 30, 60, 120 or 240 minutes aligned to local midnight. Use UTF-8 comma-delimited files up to 64 MiB combined.

### One file per service

Download the example in each row or supply interval starts and capacity prices in €/MW/h. Timestamps can use the study timezone, an explicit offset or Z.

    datetime,price
    2025-01-01T00:00:00+01:00,12.5
    2025-01-01T04:00:00+01:00,10

**Auto** picks the longest interval among 240, 120, 60, 30 and 15 minutes aligned with every local start. Choose the price interval explicitly for sparse files to keep missing deliveries empty. A `minutes` column overrides that choice per row and accepts 1–1440 minutes. The price interval and commitment length are independent.

Optionally add `procured_mw`. For aFRR activation, supply `fraction` or both `activated_mw` and `procured_mw`, plus `activation_price` in €/MWh whenever the call is nonzero.

### Combined files

Under **CSV format and combined files**, upload one or more files together. This replaces individual uploads. The app selects services from the named price columns. Deselect any unwanted service. Every file needs datetime with an explicit UTC offset or Z and minutes, the interval length from 1 to 1440. Combine different cadences across files. The example below covers the first two quarters of one award. To enable the full four hours, complete the activation file through 03:59 or select capacity only.

    datetime,minutes,up_eur_mw_h,down_eur_mw_h,fcr_eur_mw_h
    2025-12-05T00:00:00+01:00,240,12.5,6,8

    datetime,minutes,up_fraction,down_fraction,up_eur_mwh,down_eur_mwh
    2025-12-05T00:00:00+01:00,15,0.2,0,110,
    2025-12-05T00:15:00+01:00,15,0,0.15,,-10

Use €/MW/hour for all fees, including 15-minute observations. Divide a quoted four-hour total per MW by four. Use signed €/MWh energy prices. Positive downward prices cost the battery money. Fractions are absolute values from 0 to 1. As an alternative, supply up_activated_mw with up_procured_mw, and/or down_activated_mw with down_procured_mw, all positive magnitudes including explicit zeros for no activation. The ratio is capped at 1. Procurement also limits bids to the minimum whole MW available during the block. Blank data is missing. Duplicate observations for a column are rejected. Price-only energy observations cannot determine utilisation. Use capacity only if call quantities are unknown.

## What the optimiser measures

The mixed-integer solver maximises day-ahead and activation settlement plus availability fees less internal discharge wear. It keeps the original hourly or quarter-hourly day-ahead product. It knows all prices and activation fractions before choosing awards and the trading schedule. Calls are mandatory at the supplied fractions. A schedule can therefore pre-position against a known call. The result is a maximum conditional on this scenario. A different call profile can produce a higher or lower outcome.

Each product may sell from zero to battery power in whole MW. Scheduled export plus upward aFRR plus FCR cannot exceed discharge power. Scheduled import plus downward aFRR plus FCR cannot exceed charge power. FCR locks both directions and is paid once. Actual net export equals scheduled export plus upward calls less downward calls. Only actual net power changes stored energy, with symmetric square-root efficiency, no simultaneous physical charge and discharge, and the study's daily cycle limits. The separate backtest starts and ends each day at 50%. Each quarter starts and ends with energy and empty space for 30 minutes of the respective aFRR award plus 20 minutes of FCR, adjusted for efficiency.

The matched baseline uses the same dates, charge policy, efficiency, wear, cycles and day-ahead product. Sequential intraday studies retain empty daily boundaries. Use the matched baseline for incremental value.

1. A is the optimum day-ahead margin after wear with no reserve participation.
2. B is the optimum combined margin including reserve fees and calls.
3. C is the optimum day-ahead margin after wear while holding B's awards fixed with no calls and excluding fees. With no calls it equals B minus fees.

Forgone arbitrage is A minus C. The net call effect is B minus fees minus C. Uplift is B minus A, equal to fees plus the net call effect less forgone arbitrage. The latter is already included in B. A capacity-only rerun can choose different awards from C. The Excel dispatch sheet records all three schedules in MW and signed call MWh, prices, capacity rates and physical energy. Missing blocks have blank rates.
