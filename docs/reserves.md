# Historical reserve backtests

## Include reserves in sizing

Under **Market prices → Ancillary services**, select one or more services. Supply day-ahead prices without intraday files. All sizes use the same effective reserve data, spanning up to 366 calendar days. Capacity only is the default. Enable aFRR activation to include calls. The price preview covers energy markets. The run checks reserve coverage and rejects any selected service without a complete block. Other missing blocks leave the service unavailable while day-ahead trading continues.

Each size maximises combined settlement after physical wear. Day-ahead buy and sell averages exclude activation. Summary shows the breakdown, Dispatch includes awards, and workbook sheets 07 and 12 carry the interval and daily components. Stress tests hold fees and call inputs fixed while re-solving bids and trades. Saved studies retain effective reserve inputs for identical settings. Select Replace inputs to refresh them. Changing the reserve settings requires fresh data.

## Separate matched backtest

Use a standalone day-ahead study of at least 1 MW. Choose one battery and up to 366 calendar days within the study. A good first check is a month, first with aFRR+ and aFRR− capacity only, then with calls, then optionally FCR. Use **Save copy** between runs. The latest successful result includes the effective quarter-hour inputs, assumptions, source hashes and dispatch. A failed or cancelled run leaves the previous result intact. The separate backtest leaves the main sizing and investment results unchanged.

## Czech public data

The live option uses a Prague calendar and the CZ bidding zone. For uploaded day-ahead prices, verify the zone yourself. The adapter starts on 4 September 2025, the first full delivery day used here after the [ALPACA transition](https://www.entsoe.eu/network_codes/eb/alpaca/). Other product eras need verified CSV inputs.

* [ENTSO-E contracted reserves](https://transparencyplatform.zendesk.com/hc/en-us/articles/12826309684756-Amount-and-Prices-Paid-of-Balancing-Reserves-Under-Contract-17-1-B-C) for the ČEPS control area, document A81, daily contract A01, business B95, category A06. A51 is directional aFRR, A52 is symmetric FCR. The adapter reads the hourly series, including variable-length steps. Bids are held for four local hours. The published procurement price is a proxy for an accepted offer. ČEPS's separate maximum-price series is unsuitable for this calculation.
* [ČEPS activation](https://www.ceps.cz/_layouts/CepsData.asmx?op=AktivaceSVRvCR) supplies system MW by direction. [Current balancing energy price](https://www.ceps.cz/_layouts/CepsData.asmx?op=AktualniCenaRE) supplies a common indicative aFRR price. Assign each minute a utilisation fraction equal to absolute system MW divided by the corresponding daily procurement MW, capped at 1. This is a scenario. It does not recreate bid priority, cross-border activation, longer tenders or an individual supplier's final invoice.
* Timestamps are treated as interval starts. For each direction take the quarter's time average of utilisation and the utilisation-weighted energy price. Their product preserves minute settlement per awarded MW. Net physical power over each quarter determines losses and wear. Within-quarter reversals and transient state-of-charge excursions are unresolved. Missing observations disable the affected product for its whole block. A known zero call needs no energy price. The study's excluded days, including clock changes, remain excluded.
* Czech product references are in the [ČEPS Grid Code, Part II](https://www.ceps.cz/cs/kodex-ps). The duration and energy screens below are engineering assumptions. They do not establish technical prequalification. No bid rejection, frequency mileage, penalties, imbalance costs or market impact are simulated.

## CSV alternative

Select **Upload CSV** and a commitment length of 15, 30, 60, 120 or 240 minutes, aligned to local midnight. Choose one or more UTF-8 comma-delimited files, up to 64 MiB combined. Every file needs datetime with an explicit UTC offset or Z and minutes, the interval length from 1 to 1440. Combine different cadences across files. The example below covers the first two quarters of one award. To enable the full four hours, complete the activation file through 03:59 or select capacity only.

    datetime,minutes,up_eur_mw_h,down_eur_mw_h,fcr_eur_mw_h
    2025-12-05T00:00:00+01:00,240,12.5,6,8

    datetime,minutes,up_fraction,down_fraction,up_eur_mwh,down_eur_mwh
    2025-12-05T00:00:00+01:00,15,0.2,0,110,
    2025-12-05T00:15:00+01:00,15,0,0.15,,-10

Use €/MW/hour for all fees, including 15-minute observations. Divide a quoted four-hour total per MW by four. Use signed €/MWh energy prices. Positive downward prices cost the battery money. Fractions are absolute values from 0 to 1. As an alternative, supply up_activated_mw with up_procured_mw, and/or down_activated_mw with down_procured_mw, all positive magnitudes including explicit zeros for no activation. The ratio is capped at 1. Procurement also limits bids to the minimum whole MW available during the block. Blank data is missing. Duplicate observations for a column are rejected. Price-only energy observations cannot determine utilisation. Use capacity only if call quantities are unknown.

## What the optimiser measures

The mixed-integer solver maximises day-ahead and activation settlement plus availability fees less internal discharge wear. It keeps the original hourly or quarter-hourly day-ahead product. It knows all prices and activation fractions before choosing awards and the trading schedule. Calls are mandatory at the supplied fractions. A schedule can therefore pre-position against a known call. The result is a maximum conditional on this scenario. A different call profile can produce a higher or lower outcome.

Each product may sell from zero to battery power in whole MW. Scheduled export plus upward aFRR plus FCR cannot exceed discharge power. Scheduled import plus downward aFRR plus FCR cannot exceed charge power. FCR locks both directions and is paid once. Actual net export equals scheduled export plus upward calls less downward calls. Only actual net power changes stored energy, with symmetric square-root efficiency, no simultaneous physical charge and discharge, and the study's daily cycle limits. Each day's start and end are 50% full. Each quarter starts and ends with energy and empty space for 30 minutes of the respective aFRR award plus 20 minutes of FCR, adjusted for efficiency.

The matched baseline uses the same dates, 50% boundaries, efficiency, wear, cycles and day-ahead product. Energy-only sizing uses empty daily boundaries and may include intraday trades. Use the matched baseline for incremental value.

1. A is the optimum day-ahead margin after wear with no reserve participation.
2. B is the optimum combined margin including reserve fees and calls.
3. C is the optimum day-ahead margin after wear while holding B's awards fixed with no calls and excluding fees. With no calls it equals B minus fees.

Forgone arbitrage is A minus C. The net call effect is B minus fees minus C. Uplift is B minus A, equal to fees plus the net call effect less forgone arbitrage. The latter is already included in B. A capacity-only rerun can choose different awards from C. The Excel dispatch sheet records all three schedules in MW and signed call MWh, prices, capacity rates and physical energy. Missing blocks have blank rates.
