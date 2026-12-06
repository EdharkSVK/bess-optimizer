# UI restyling and audit — 3 December 2026

## Delivered design

EY-Parthenon's supplied February 2026 identity guide controls the result. The earlier green proposal was superseded by the user's brand requirement. The tweakcn **Modern Minimal** preset is the token/component starting point, adapted to the EY neutral palette, selective blue highlight, approved Arial system fallback and Advanced chart palette. See [DESIGN.md](../DESIGN.md) for precise values and source pages.

The preferred logo is used on desktop and the compact no-tagline variant on mobile. Both are local extracts of the supplied artwork, with clear space. The private guide, extracted text and page renders remain outside the application bundle and tracked source.

The app now has a desktop study rail, responsive mobile navigation, a light analysis area, optional dark appearance, clearer site/equipment work areas and consistent semantic controls. Study links support browser history and retain the current form/result state while navigating within the app.

Official shadcn/ui source components are installed under `src/components/ui`. The registry CLI could not validate the network's certificate, so the components were obtained from the official GitHub repository. Import paths, Tailwind 3 variable utilities and a Recharts type import were adapted. The MIT notice is retained in `THIRD_PARTY_NOTICES.md`.

Every Recharts plot now renders through shadcn `ChartContainer` via `ModelChart`. Energy flow hover details use shadcn tooltip content; its legend is placed outside the plot so it can wrap freely on mobile. Existing data, physical/financial calculations and exports remain the basis of results.

## Requested tools

Installed from their official repositories and read/applied during this pass:

- `frontend-design` — anthropics/skills, for visual direction and implementation.
- `web-design-guidelines` — vercel-labs/agent-skills, for the independent source/screenshot audit.
- `impeccable` — pbakaus/impeccable, for the final polish playbook and local changed-file detector. Project telemetry is disabled. The detector was run manually; no automatic edit hook was installed.

The skills are installed in the user's Codex skills directory for subsequent turns. Their project context is in `PRODUCT.md` and `DESIGN.md`.

## Findings and repairs

An independent audit identified four P2 findings. All were addressed:

| Finding | Repair | Evidence |
| --- | --- | --- |
| Mobile energy legend overlapped time ticks | Move its responsive legend outside the plotting area | Reviewed the corrected 390px dispatch capture |
| Utility selectors could describe a different scenario from the displayed dispatch | Match displayed detail to the requested configuration, year and date; label the configuration explicitly; show refresh guidance after selection changes | Browser regression reproduced the original bug, then passed after the repair; PV-only detail CSV has 96 rows and no battery operation |
| Small standalone market labels used low-contrast chart colours | Use foreground text with coloured swatches | Axe checks on populated standalone results in both appearances found no configured-rule violations |
| Earnings legend swatches differed from the chart's token colours | Bind the swatches to actual median/range colours | Source and visual verification |

Additional polish aligned numeric field heights, gave the mobile logo its appropriate variant, preserved visible focus, added skip navigation and used a reduced-motion alternative for the loading indicator.

## Verification

- TypeScript/production build, ESLint, all **19 frontend calculation tests** and all **187 backend tests** pass. Backend regressions ran against the final production image.
- Actual site self-consumption run: ten weather years, three configurations; evidence JSON and 24-hour energy CSV downloads work.
- Actual three-market utility run, refreshed PV-only detail and dispatch CSV pass. Selection-change regression was observed failing before the repair and passing after it.
- Actual three-market standalone run renders all seven shadcn-wrapped plots.
- No document horizontal overflow in site results at 390/768/1024/1440px, both appearances; utility results at 390/768/1440px; standalone results at 390/768/1440px, both appearances. Wide data tables scroll within their containers.
- Keyboard checks: skip link, main-content focus, form tab order, native required-field focus and appearance switching pass. Invalid measured-load CSVs expose recovery guidance through an alert.
- Automated axe WCAG A/AA tagged checks found no violations in the tested site form/results/error state and populated mobile standalone results in both appearances.
- Impeccable's local changed-file detector returned `[]` with exit 0. Visual review was performed separately; the detector result is not used as proof of design quality.
- No browser page errors in the exercised flows.
- Compatible build-tool dependency fixes clear the 17 reported advisories. The final clean production install reported zero vulnerabilities, and the build/lint/19-test checks passed afterwards. The emitted UI asset hashes are unchanged by those toolchain fixes.

Local verification evidence and captures are in ignored `.tools/ui-audit/`. The service stays on `127.0.0.1:8083`, branch `codex/pv-btm-screening`.

## Limits

Browser checks used headless Microsoft Edge with emulated viewport sizes, plus keyboard interaction. Physical touch devices, Safari, Firefox and a full screen-reader session were not tested. Automated accessibility results cover the configured rules and exercised states; they are not a certification.

The main chart/application chunk is approximately 711kB minified / 216kB gzip and still triggers Vite's 500kB advisory. Recharts remains the requested chart engine. Large delivery datasets continue to use the established period/week views; no solver or source-profile changes were made for styling.

Automatic economic sizing was subsequently implemented on 4 December 2026. Its separate controls, search evidence and browser checks are recorded in [automatic sizing validation](automatic-sizing-validation.md).
