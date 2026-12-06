# FlexOptima

<!-- impeccable:product-schema 1 -->

## Platform

web

## Product purpose

Model PV and battery projects using saved Czech PV weather years, measured or documented load profiles, tariffs, and optional project costs. Compare grid only, PV only and PV with storage. The user wants simple setup with inspectable assumptions and defensible evidence.

## Operating context

Site self-consumption is the main workflow. Utility PV co-location and standalone BESS trading are separate study types. Results provide annual savings, historical ranges, energy flows, hourly or quarter-hour dispatch, and downloadable source records. Historical perfect foresight is disclosed; results are screening benchmarks.

## Capabilities and constraints

Existing React/TypeScript/Vite, Tailwind 3, Recharts and local Python backend. Preserve calculation inputs, validation, source profiles, financial definitions, downloads and study state. The EY-Parthenon restyle uses shadcn/ui and charts. Advanced site sizing compares independent positive-size PV-only and PV + BESS designs using editable costs and the existing hourly dispatch. Search ranges follow demand and PV yield; physical maximum overrides are optional. No candidate-list entry is needed. Report best tested sizes, precision and boundary warnings; retain grid only as a separate eligible reference. Savings-by-size charts, all-trial exports and explicit annual project costs explain the outcome. The bounded search does not prove a global optimum.

Work on codex/pv-btm-screening and serve localhost:8083. Existing services on other ports must remain untouched. Normal studies use saved local data; never expose supplied credentials.

## Brand commitments

Keep the FlexOptima name. The user supplied EY-Parthenon branding as a binding requirement. The local February 2026 identity guide provides the palette, typography, logo and data-visualization rules. Use its Arial system fallback when EY Interstate is unavailable. The user requested tweakcn, shadcn charts and the frontend-design/web-design-guidelines/Impeccable workflows.

## Evidence on hand

backend/profile_data contains the actual source packs. docs/screening-validation.md records methods and verified limits. Use actual calculation output for result screens; never fabricate savings or imply investment guarantees.

## Inferred usage scene

Inference from the modelling workflow: desk-based analysis in normal office lighting, with laptop and large-screen use; mobile must remain usable. Exact user roles and company identity are unspecified.
