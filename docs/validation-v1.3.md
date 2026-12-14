# V1.3 Czech validation

**The cash flows and energy balances reconciled for 363 eligible days.** Both aFRR directions fell below the 99% coverage threshold, so this study reports period results and withholds project IRR and payback.

## Test setup

The period ran from 1 October 2025 through 30 September 2026 in Europe/Prague. ENTSO-E Czech day-ahead prices used 15-minute delivery. The reserve inputs used ENTSO-E A81 procurement and ČEPS system activation and indicative energy prices. See [reserve assumptions](reserves.md). Four-hour products included aFRR+, aFRR− and FCR. The system activation proxy and perfect foresight make these historical model outputs unsuitable as forecasts of realised asset revenue.

The test used 1 MW, 2 MWh, 85% round-trip efficiency, €20 per internal discharged MWh, a 0–100% charge range, a 50% target and no daily cycle cap. The two clock-change days, 26 October and 29 March, were excluded. Each aFRR direction covered 2,155 of 2,178 blocks (98.94%). FCR covered all 2,178. A missing block disabled only the affected service.

## Measured totals in EUR

| Charge policy | Day-ahead margin | Combined revenue | Combined margin | Reserve uplift |
| --- | ---: | ---: | ---: | ---: |
| Daily reset | 77,083 | 250,902 | 243,852 | 166,769 |
| Rolling 48-hour lookahead | 82,568 | 255,608 | 248,205 | 165,637 |

Margins include wear. Uplift is the difference between combined and independently optimised day-ahead margins under the same charge policy. Figures are rounded to the nearest euro.

Daily runs used 28-day input batches. Rolling runs covered the three contiguous segments of 25, 153 and 185 days. The checks covered 34,848 quarter-hours per policy, 360 linked nights, grid power and energy limits, terminal charge, wear, signed settlements and matched day-ahead results. The fixed-award no-call comparison reconciled on every eligible day.

To repeat in the app, select Czech day-ahead prices for the dates above and enable all three reserves with activation. Use a single battery with these settings. Run once with daily boundaries and once with overnight carry using the same frozen inputs. Source revisions can change the results. The application stores source hashes with the study. Raw downloads and credentials are excluded from this repository.
