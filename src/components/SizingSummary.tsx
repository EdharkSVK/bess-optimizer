import type { BtmResult } from '../lib/solar';
import { money, number, panel } from '../lib/solarUi';

export default function SizingSummary({result}: {result: BtmResult}) {
  const search = result.search;
  if (!search) return null;
  const costs = result.setup.costs;
  const recommendation = result.candidates[result.ranking[0]];
  const dimensions = {pvMWp: 'PV capacity', batteryMW: 'Battery power', batteryMWh: 'Usable battery energy'};
  const units = {pvMWp: 'MWp', batteryMW: 'MW', batteryMWh: 'MWh'};
  return <section className={`${panel} space-y-5`} aria-label="Automatic sizing results">
    <h2 className="text-2xl font-bold">Best tested project sizes</h2>
    <p className="max-w-[75ch] text-sm text-muted-foreground">Highest median net annual savings after wear, annualized investment and operating costs, using the same {result.scenarioCount} weather scenarios for each design.</p>
    <div className="grid gap-6 border-y border-border py-6 md:grid-cols-2">
      {([['PV only', search.pvOnlyCandidate], ['PV + BESS', search.pvBessCandidate]] as const).map(([label, index]) => {
        const item = result.candidates[index];
        const fixed = item.summary.annualizedCapex.mean + item.summary.fixedOpex.mean;
        return <div key={label} className="min-w-0 space-y-2"><h3 className="text-lg font-bold">{label}</h3>
          <p className="text-2xl font-bold tabular-nums">{money(item.summary.netSavings.median)} / year</p>
          {item.size ? <p className="text-sm">{number(item.size.pvMWp, 5)} MWp PV{item.size.batteryMW > 0 && ` / ${number(item.size.batteryMW, 5)} MW / ${number(item.size.batteryMWh, 5)} MWh usable storage`}</p>
            : <p className="text-sm">This earlier search returned the grid reference. Run again to compare a positive PV design.</p>}
          {item.size && <dl className="space-y-1 text-sm"><div className="flex flex-wrap justify-between gap-x-4"><dt className="text-muted-foreground">Operating savings after wear</dt><dd className="tabular-nums">{money(item.summary.netSavings.median + fixed)} / year</dd></div><div className="flex flex-wrap justify-between gap-x-4"><dt className="text-muted-foreground">Annualized investment + O&amp;M</dt><dd className="tabular-nums">{money(fixed)} / year</dd></div></dl>}
          <p className="text-xs text-muted-foreground">Historical range {money(item.summary.netSavings.min)} to {money(item.summary.netSavings.max)} / year.</p>
          {item.size && item.summary.netSavings.median <= 0 && <p className="text-sm font-bold">This design does not beat grid only.</p>}
        </div>;
      })}
    </div>
    <p className="text-sm font-bold">{search.noBuildRecommended ? 'Grid only has the best tested net result. At this resolution, neither project improves on doing nothing.' : `Recommended from this search: ${recommendation.label}.`}</p>
    <p className="max-w-[75ch] text-sm text-muted-foreground">Grid only is the reference, with {money(result.candidates[0].summary.baselineBill.mean)} / year of electricity purchases. Its €0 savings means no change to that bill. The project cards show actual positive equipment sizes, including any loss after project costs.</p>
    <p className="text-sm text-muted-foreground">PV + BESS versus the separately sized PV-only project: {money(search.independentBenefit.median)} / year median paired difference. This includes changes in PV capacity; the battery-only comparison below uses the same PV capacity.</p>
    {search.boundaryWarnings.length > 0 && <div className="rounded-lg bg-muted p-4 text-sm"><p className="font-bold">A best-tested design reaches a search limit</p><ul className="mt-2 list-inside list-disc space-y-1">{search.boundaryWarnings.map(w => <li key={`${w.candidate}-${w.dimension}`}>{result.candidates[w.candidate].label}: {dimensions[w.dimension]} reaches {number(w.maximum, 5)} {units[w.dimension]}.</li>)}</ul><p className="mt-2">{search.boundsSource === 'automatic' ? 'This is an automatically chosen screening limit. Set a larger physical limit in Advanced settings if feasible; the best size may be beyond the current range.' : 'If your site allows more capacity, widen that limit and run again.'}</p></div>}
    <details className="text-sm"><summary className="font-medium">Search precision and assumptions used</summary>
      <div className="mt-3 space-y-3 text-muted-foreground"><p>{search.testedDesignCount} tested designs, including grid only. Full-range and demand-scale trials, with two refinements for PV only and storage. Final PV-only refinement spacing: {number(search.pvOnlyStepMWp, 6)} MWp. Final storage-search offsets: {number(search.localSteps.pvMWp, 6)} MWp / {number(search.localSteps.batteryMW, 6)} MW / {number(search.localSteps.batteryMWh, 6)} MWh.</p>
        {search.rangeAssumption && <p>{search.rangeAssumption}</p>}
        <p>Limits: {number(search.bounds.maxPvMWp, 5)} MWp PV / {number(search.bounds.maxBatteryMW, 5)} MW battery / {number(search.bounds.maxBatteryMWh, 5)} MWh usable energy.</p>
        <p>{search.limitation} Small systems are tested independently of wide limits. All tested sizes and scenario scores are included in the evidence download.</p>
        {costs && <><p>PV investment {money(Number(costs.pvCapexPerMWp))}/MWp; PV O&amp;M {money(Number(costs.pvOpexPerMWpYear))}/MWp/year. BESS investment {money(Number(costs.batteryCapexPerMWh))}/MWh plus {money(Number(costs.batteryCapexPerMW))}/MW.</p>
          <p>BESS OPEX: {costs.batteryOpexPercentCapex != null ? `${number(costs.batteryOpexPercentCapex)}% of total BESS CAPEX per year` : `${money(Number(costs.batteryOpexPerMWhYear))}/MWh/year`}. PV life {costs.pvLifeYears} years; battery life {costs.batteryLifeYears} years; discount rate {number(Number(costs.discountRate) * 100)}%. Wear is an additional economic allowance.</p></>}
      </div>
    </details>
  </section>;
}
