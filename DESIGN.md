# FlexOptima design system

## Direction

A working EY-Parthenon analysis workspace. The user's EY-Parthenon requirement supersedes the earlier green-theme proposal. Use tweakcn Modern Minimal as the component/token starting point, adapted to the supplied February 2026 identity guide. The interface serves energy modelling and inspectable comparisons, without promotional metrics or decorative charts.

## Identity and tokens

- White #FFFFFF and EY Off White #F6F6FA for light surfaces.
- EY Confident Black #1A1A24 for the rail and ink; EY Off Black #2E2E38 for controls and secondary type.
- EY Gray 01 #747480 and Gray 02 #C4C4CD for dividers and neutral chart detail.
- EY-Parthenon Blue #1A9AFA as a selective highlight. Never blue-tinted backgrounds or small blue body copy.
- Charts use the Advanced palette: Orange 05 #F76900, Green 05 #189D3E, Teal 05 #109090, Maroon 05 #5A0A42 and Purple 05 #240D75. Dark charts use corresponding lighter shade 02 values. Quantitative series do not use the EY-Parthenon Blue highlight.
- Type: locally available EY Interstate, otherwise Arial, the guide's system equivalent (p.30). Sentence case and left alignment. Bold headlines and actions; regular body type. Tabular numerals for money and measurements.
- Use the supplied preferred logo artwork with clear space. It was locally extracted from p.20; the private guide itself is never published or copied into the app.

## Layout

A compact charcoal desktop rail holds the three real study types; top navigation replaces it on narrow screens. A light main area separates site inputs from equipment/tariffs. Advanced controls remain disclosed on demand. Results read as comparison, earnings, dispatch and evidence. Dark appearance uses the same semantic system.

Navigation | Site self-consumption       EUR / appearance
           | Page title and task description
           | Site and annual load | Equipment and tariffs
           | Advanced settings    | Compare PV and storage
           | Comparison / earnings / dispatch / source evidence

## Components and states

Use official shadcn/ui primitives. All Recharts render through shadcn ChartContainer; energy flows use shadcn tooltip content and an external responsive legend. Shared semantic input/button/panel classes theme the incumbent utility and standalone tools. Navigation is linkable and preserves in-page study state. Focus, labels, loading/error states, responsive overflow and reduced motion are part of the system.

## Verification

Review desktop, tablet and mobile in both appearances, populated results and advanced fields. Check labels, keyboard navigation, contrast, overflow, actual calculations and exports. Audit using Vercel web-design-guidelines, then apply Impeccable polish and its local detector. Do not change solver equations or source profiles during this pass.

## Sources

Local EY-P_Brand_Identity_Guidelines_Final_Optimized.pdf (February 2026), pp.20,28,30,44,121–130. This is the controlling private brand source; retain it privately.

Theme starting point: https://github.com/jnsahaj/tweakcn/blob/main/utils/theme-presets.ts (Modern Minimal).
Components: https://github.com/shadcn-ui/ui (MIT), new-york-v4 source adapted for the current Tailwind 3/Recharts version.
Design: https://github.com/anthropics/skills/tree/main/skills/frontend-design.
Audit: https://github.com/vercel-labs/agent-skills/tree/main/skills/web-design-guidelines.
Polish: https://github.com/pbakaus/impeccable.
