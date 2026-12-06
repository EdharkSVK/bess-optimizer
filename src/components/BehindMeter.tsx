import { useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ChartNoAxesCombined, Play, Settings2 } from 'lucide-react';
import { btmMetrics } from '../lib/solar';
import type { BtmDetail, BtmEnergyFlows, BtmMetric, BtmResult, Catalog, Size } from '../lib/solar';
import { action, defaultBattery, field, money, number, panel, secondary, useSolarJob } from '../lib/solarUi';
import { BatteryFields, Dispatch, ErrorMessage, JobProgress, NumberField } from './SolarUi';
import BtmEnergyChart from './BtmEnergyChart';
import BtmEarningsChart from './BtmEarningsChart';

const projectFields = [
  ['pvCapexPerMWp', 'PV CAPEX (EUR/MWp)'], ['batteryCapexPerMW', 'Battery power CAPEX (EUR/MW)'],
  ['batteryCapexPerMWh', 'Battery energy CAPEX (EUR/MWh)'], ['pvOpexPerMWpYear', 'PV OPEX (EUR/MWp/year)'],
  ['batteryOpexPerMWhYear', 'Battery OPEX (EUR/MWh/year)'], ['pvLifeYears', 'PV life (years)'],
  ['batteryLifeYears', 'Battery life (years)'], ['discountRate', 'Discount rate (%)'],
] as const;
const flowSeries = [
  { key: 'loadMW', label: 'Site load', color: 'hsl(var(--foreground))' }, { key: 'pvMW', label: 'PV generation', color: 'hsl(var(--chart-1))' },
  { key: 'pvChargeMW', label: 'PV charging', color: 'hsl(var(--chart-5))' }, { key: 'batteryToLoadMW', label: 'Battery to load', color: 'hsl(var(--chart-2))' },
  { key: 'importMW', label: 'Grid import', color: 'hsl(var(--chart-3))' }, { key: 'exportMW', label: 'Grid export', color: 'hsl(var(--chart-4))' },
];
const energyViews = [
  ['average', 'All-scenario average'], ['range', 'Selected interval'], ['day', 'Exact day'],
] as const;
const calendarMonths = Array.from({ length: 12 }, (_, i) => ({
  value: String(i + 1).padStart(2, '0'),
  label: new Intl.DateTimeFormat('en-GB', { month: 'short', timeZone: 'UTC' })
    .format(new Date(Date.UTC(2000, i, 1))),
}));

function monthBounds(year: number, month: string) {
  const end = new Date(Date.UTC(year, Number(month), 0)).getUTCDate();
  return [`${year}-${month}-01`, `${year}-${month}-${end}`] as const;
}

function averageByHour(rows: BtmDetail['rows']): BtmEnergyFlows[] {
  if (!rows.length) return [];
  // The detail API supplies complete UTC days in chronological hourly order.
  const days = rows.length / 24;
  return Array.from({ length: 24 }, (_, hour) => {
    let loadMW = 0, pvToLoadMW = 0, pvChargeMW = 0, batteryToLoadMW = 0, exportMW = 0;
    for (let i = hour; i < rows.length; i += 24) {
      const row = rows[i];
      loadMW += row.loadMW;
      pvToLoadMW += row.pvToLoadMW;
      pvChargeMW += row.pvChargeMW;
      batteryToLoadMW += row.batteryToLoadMW;
      exportMW += row.exportMW;
    }
    return { loadMW: loadMW / days, pvToLoadMW: pvToLoadMW / days, pvChargeMW: pvChargeMW / days,
      batteryToLoadMW: batteryToLoadMW / days, exportMW: exportMW / days };
  });
}

function ProfileSelection({ label, options, values, onChange }: {
  label: string; options: string[]; values: string[] | undefined; onChange: (values: string[] | undefined) => void;
}) {
  return <div className="space-y-2">
    <label className="block text-sm text-foreground">{label}
      <select multiple className={`${field} h-28`} value={values ?? options}
        onChange={e => onChange(Array.from(e.target.selectedOptions, option => option.value))}>
        {options.map(option => <option key={option}>{option}</option>)}
      </select>
    </label>
    <button type="button" className="text-xs text-foreground underline" onClick={() => onChange(undefined)}>Select all</button>
  </div>;
}

export function BtmResults({ result, id, mode }: { result: BtmResult; id: string; mode: string }) {
  const [candidate, setCandidate] = useState(result.search?.pvOnlyCandidate ?? result.ranking[0]);
  const [year, setYear] = useState(result.years.at(-1)!);
  const [site, setSite] = useState(result.sites[0]);
  const [metric, setMetric] = useState<BtmMetric>('netSavings');
  const [view, setView] = useState<(typeof energyViews)[number][0]>('average');
  const [date, setDate] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const detail = useSolarJob<BtmDetail>();
  const [requestedScenario, setRequestedScenario] = useState('');
  const scenarioKey = `${candidate}/${year}/${site}`;
  const dispatch = requestedScenario === scenarioKey ? detail.result?.rows : undefined;
  const firstDate = `${year}-01-01`;
  const lastDate = `${year}-12-31`;
  const day = date >= firstDate && date <= lastDate ? date : `${year}-06-21`;
  const periodStart = view === 'day' ? day : from >= firstDate && from <= lastDate ? from : firstDate;
  const periodEnd = view === 'day' ? day : to >= firstDate && to <= lastDate ? to : lastDate;
  const validPeriod = periodStart <= periodEnd;
  const intervalMonth = periodStart.slice(5, 7);
  const [monthStart, monthEnd] = monthBounds(year, intervalMonth);
  const preset = periodStart === firstDate && periodEnd === lastDate ? 'full'
    : periodStart === monthStart && periodEnd === monthEnd ? intervalMonth : 'custom';
  const selectedFlows = useMemo(() => {
    if (view === 'average' || !dispatch || !validPeriod) return undefined;
    const rows = dispatch.filter(row => {
      const utcDay = row.datetime.slice(0, 10);
      return utcDay >= periodStart && utcDay <= periodEnd;
    });
    return view === 'day' ? rows : averageByHour(rows);
  }, [view, dispatch, validPeriod, periodStart, periodEnd]);
  const flows = view === 'average' ? result.candidates[candidate].averageDay : selectedFlows;
  const energyProfile = view === 'average'
    ? `All-scenario average · ${result.scenarioCount} ${result.scenarioCount === 1 ? 'scenario' : 'scenarios'} · full years`
    : view === 'day' ? `${site} · ${day} UTC` : `${site} · ${periodStart} to ${periodEnd} UTC · average by hour`;
  const energyFilename = view === 'average' ? 'btm-energy-all-scenarios.csv'
    : `btm-energy-${view === 'day' ? day : `${periodStart}-to-${periodEnd}`}.csv`;
  const recommendation = result.candidates[result.ranking[0]];
  const selectedScenario = result.candidates[candidate].scenarios.find(row => row.year === year && row.site === site)!;
  const format = (key: BtmMetric, value: number) => ['baselineBill', 'importCost', 'exportReceipts', 'wear',
    'annualizedCapex', 'fixedOpex', 'netSavings'].includes(key) ? money(value) : number(value);
  const annualMetrics: BtmMetric[] = ['baselineBill', 'importCost', 'exportReceipts', 'wear',
    ...(result.costsIncluded ? ['annualizedCapex', 'fixedOpex'] as const : []), 'netSavings', 'peakImportMW', 'peakExportMW'];

  function inspect() {
    setRequestedScenario(scenarioKey);
    void detail.start(`/api/btm/runs/${id}/detail`, { candidate, year, site });
  }

  function changePeriod(month: string) {
    const [start, end] = month === 'full' ? [firstDate, lastDate] : monthBounds(year, month);
    setFrom(start);
    setTo(end);
  }

  function stepDay(amount: number) {
    const next = new Date(`${day}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + amount);
    setDate(next.toISOString().slice(0, 10));
  }

  return <div className="space-y-5">
    {result.comparisons?.map(pair => <section key={pair.candidate} className={`${panel} space-y-2`}>
      <h2 className="text-xl font-bold">What does the battery add?</h2>
      <p className="text-2xl font-semibold text-foreground">{money(pair.benefit.median)} / year</p>
      <p className="text-sm text-muted-foreground">Median paired benefit over the same PV without storage · historical range {money(pair.benefit.min)} to {money(pair.benefit.max)}.
        {result.costsIncluded ? ' Includes annualized project costs.' : ' After wear, before project costs.'}</p>
    </section>)}
    <section className={`${panel} space-y-4`}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div><h2 className="text-xl font-bold">Study summary</h2>
          <p className="text-sm text-muted-foreground">{result.scenarioCount} independent scenarios · {result.years.length} weather {result.years.length === 1 ? 'year' : 'years'} × {result.sites.length} site shapes</p></div>
        {!result.costsIncluded && <span className="text-xs text-foreground">Operating savings before project costs</span>}
      </div>
      <nav aria-label="Study result sections" className="flex flex-wrap gap-2">
        <a className={secondary} href="#btm-earnings">Earnings</a>
        <a className={secondary} href="#btm-dispatch">Dispatch</a>
        <a className={secondary} href="#btm-annual-details">Annual details</a>
      </nav>
      <p className="text-sm text-muted-foreground">
        {result.setup.technology === 'industrial' ? 'Industrial rooftop' : 'Residential rooftop'} · {number(result.setup.annualLoadMWh)} MWh/year
        · {number(result.setup.importTariff)} EUR/MWh import · {number(result.setup.exportTariff)} EUR/MWh export
        {result.setup.exportLimitMW !== null && ` · ${number(result.setup.exportLimitMW)} MW export limit`}
      </p>
      {mode === 'sizing' && <p className="rounded-lg bg-muted p-3 text-sm text-foreground">
        Recommended size · {recommendation.label} · {recommendation.size ? `${recommendation.size.pvMWp} MWp PV / ${recommendation.size.batteryMW} MW / ${recommendation.size.batteryMWh} MWh` : 'Grid only'} · {money(recommendation.summary.netSavings.median)} median net annual savings
      </p>}
      {!result.search && <div className="grid gap-6 border-y border-border py-6 md:grid-cols-3">{result.candidates.map(item => <div key={item.label} className="min-w-0">
        <p className="text-sm text-muted-foreground">{item.label}</p><p className="mt-1 text-xl font-semibold">{money(item.summary.netSavings.median)} / year</p>
        <p className="mt-1 text-xs text-muted-foreground">{result.costsIncluded ? 'Net savings after annualized project costs' : 'Operating savings after wear, before project costs'}</p>
        <p className="mt-3 text-xs text-muted-foreground">Grid imports {number(item.summary.importedMWh.median)} MWh · exports {number(item.summary.exportedMWh.median)} MWh</p>
        {item.size && <p className="mt-1 text-xs text-muted-foreground">PV used onsite {number(item.summary.selfConsumptionPct.median)}% · curtailment {number(item.summary.curtailedMWh.median)} MWh · {number(item.summary.cycles.median)} cycles/year</p>}
      </div>)}</div>}
      <details className="space-y-3"><summary className="cursor-pointer text-sm text-muted-foreground">Inspect other configurations and metrics</summary>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm text-foreground">Inspect configuration<select className={field} value={candidate}
          onChange={e => setCandidate(Number(e.target.value))}>{result.candidates.map((item, index) => <option key={item.label} value={index}>{item.label}</option>)}</select></label>
        <label className="text-sm text-foreground">Inspect metric<select className={field} value={metric}
          onChange={e => setMetric(e.target.value as BtmMetric)}>{Object.entries(btmMetrics).map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select></label>
      </div>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {(['mean', 'median', 'min', 'max'] as const).map(key => <div key={key} className="rounded-lg border border-border p-3">
          <dt className="text-xs capitalize text-muted-foreground">{key}</dt><dd className="mt-1 font-semibold tabular-nums">{format(metric, result.candidates[candidate].summary[metric][key])}</dd>
        </div>)}
      </dl>
      </details>
    </section>
    <BtmEarningsChart earnings={result.candidates[candidate].earnings}
      annualMedian={result.candidates[candidate].summary.netSavings.median} label={result.candidates[candidate].label} />
    <section id="btm-dispatch" className={`${panel} scroll-mt-16 space-y-4 lg:scroll-mt-4`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold">Dispatch</h2>
          <p className="mt-1 text-sm text-muted-foreground">{result.candidates[candidate].label} · {energyProfile}</p>
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Energy chart view">
          {energyViews.map(([key, label]) => <button key={key} type="button" className={view === key ? action : secondary}
            aria-pressed={view === key} onClick={() => setView(key)}>{label}</button>)}
        </div>
      </div>
      {view !== 'average' && <>
        {view === 'range' && <label className="block max-w-xs text-sm text-foreground">Dispatch period
          <select className={field} value={preset} onChange={e => changePeriod(e.target.value)}>
            <option value="full">Full year</option>
            {calendarMonths.map(month => <option key={month.value} value={month.value}>{month.label}</option>)}
            <option value="custom" disabled>Custom dates</option>
          </select>
        </label>}
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-[repeat(4,minmax(0,1fr))_auto] sm:items-end">
          <label className="text-sm text-foreground">Weather year<select className={field} value={year} onChange={e => {
            setYear(Number(e.target.value)); setFrom(''); setTo(''); setDate('');
          }}>{result.years.map(y => <option key={y}>{y}</option>)}</select></label>
          <label className="text-sm text-foreground">Site profile<select className={field} value={site} onChange={e => setSite(e.target.value)}>{result.sites.map(s => <option key={s}>{s}</option>)}</select></label>
          {view === 'day' ? <label className="text-sm text-foreground">Date (UTC)<input className={field} type="date" min={firstDate} max={lastDate}
            value={day} onChange={e => setDate(e.target.value)} /></label> : <>
            <label className="text-sm text-foreground">From (UTC)<input className={field} type="date" min={firstDate} max={periodEnd}
              value={periodStart} onChange={e => setFrom(e.target.value)} /></label>
            <label className="text-sm text-foreground">Through (UTC)<input className={field} type="date" min={periodStart} max={lastDate}
              value={periodEnd} onChange={e => setTo(e.target.value)} /></label>
          </>}
          {!dispatch && <button type="button" className={secondary} onClick={inspect} disabled={detail.busy || !validPeriod}>Load dispatch</button>}
        </div>
        {view === 'day' && <div className="flex flex-wrap gap-2">
          <button type="button" className={secondary} disabled={day <= firstDate} onClick={() => stepDay(-1)}>Previous day</button>
          <button type="button" className={secondary} disabled={day >= lastDate} onClick={() => stepDay(1)}>Next day</button>
        </div>}
        {!validPeriod && <ErrorMessage error="The end date must be on or after the start date." />}
        <p className="text-sm text-muted-foreground">Selected year and site · {format(metric, selectedScenario[metric])} {btmMetrics[metric].toLowerCase()}</p>
        <JobProgress state={detail.state} busy={detail.busy} unit="scenarios" />
        <ErrorMessage error={requestedScenario === scenarioKey ? detail.error : ''} />
      </>}
      {flows && flows.length > 0 && <BtmEnergyChart flows={flows} filename={energyFilename}
        profile={`${result.candidates[candidate].label} · ${energyProfile}`} hourlyBars={view !== 'day'} />}
      {view !== 'average' && dispatch && <details className="border-t border-border pt-3">
        <summary className="cursor-pointer text-sm text-foreground">Full-year dispatch and CSV</summary>
        <div className="mt-3"><Dispatch key={detail.id} rows={dispatch} series={flowSeries} filename="btm-dispatch.csv" pageSize={168} /></div>
      </details>}
    </section>
    <section id="btm-annual-details" className={`${panel} scroll-mt-16 space-y-3 lg:scroll-mt-4`}>
      <h2 className="text-xl font-bold">Annual details</h2>
      <div className="overflow-auto" tabIndex={0} role="region" aria-label="Annual configuration comparison"><table className="w-full min-w-[500px] text-sm">
        <thead className="border-b border-border text-left text-muted-foreground"><tr><th className="py-2 pr-3">Configuration</th>
          {annualMetrics.map(key =>
            <th key={key} className="px-2 text-right font-normal">{key === 'netSavings' ? 'Median net annual savings' : btmMetrics[key]}</th>)}</tr></thead>
        <tbody>{result.ranking.map(index => { const item = result.candidates[index]; return <tr key={item.label} className="border-b border-border">
          <th scope="row" className="py-3 pr-3 text-left font-medium text-foreground">{item.size ? item.label : 'Grid only · reference'}{item.size &&
            <span className="mt-0.5 block whitespace-nowrap text-xs font-normal text-muted-foreground">{item.size.pvMWp} MWp / {item.size.batteryMW} MW / {item.size.batteryMWh} MWh</span>}</th>
          {annualMetrics.map(key =>
            <td key={key} className={`px-2 text-right tabular-nums ${key === 'netSavings' ? 'font-semibold text-foreground' : ''}`}>
              {format(key, item.summary[key][key === 'netSavings' ? 'median' : 'mean'])}</td>)}
        </tr>; })}</tbody>
      </table></div>
      <p className="text-xs text-muted-foreground">The median net annual savings is the sizing result. The other columns show scenario means.</p>
      {result.costsIncluded && <p className="text-xs text-muted-foreground">Net savings = baseline bill − import cost + export receipts − wear − annualized CAPEX − annual OPEX, calculated for each scenario before taking the median. Grid only is the reference: €0 additional savings does not mean a zero electricity bill.</p>}
    </section>
  </div>;
}

export default function BehindMeter({ catalog }: { catalog: Catalog }) {
  const [technology, setTechnology] = useState<'industrial' | 'residential'>('industrial');
  const [mode, setMode] = useState<'manual' | 'sizing'>('manual');
  const [runMode, setRunMode] = useState(mode);
  const [annualLoadMWh, setAnnualLoad] = useState('');
  const [importTariff, setImportTariff] = useState('');
  const [exportTariff, setExportTariff] = useState('');
  const [exportLimitMW, setExportLimit] = useState('');
  const [battery, setBattery] = useState(defaultBattery);
  const [includeCosts, setIncludeCosts] = useState(false);
  const [costs, setCosts] = useState<Record<string, string>>({ pvLifeYears: '25', batteryLifeYears: '15', discountRate: '8' });
  const [manual, setManual] = useState<Size>({ pvMWp: '1', batteryMW: '1', batteryMWh: '4' });
  const [sizing, setSizing] = useState<Size[]>([{ pvMWp: '1', batteryMW: '0', batteryMWh: '0' }, { pvMWp: '1', batteryMW: '1', batteryMWh: '4' }]);
  const [years, setYears] = useState<string[]>();
  const [sites, setSites] = useState<string[]>();
  const [mobileView, setMobileView] = useState<'setup' | 'results'>('setup');
  const setupHeading = useRef<HTMLHeadingElement>(null);
  const resultsHeading = useRef<HTMLHeadingElement>(null);
  const job = useSolarJob<BtmResult>();
  const sizes = mode === 'manual' ? [manual] : sizing;
  const haveData = catalog.years.length > 0 && catalog.loadSites.length > 0;
  const scenarioCount = (years?.length ?? catalog.years.length) * (sites?.length ?? catalog.loadSites.length);
  const showCosts = mode === 'sizing' || includeCosts;

  function showMobileView(view: 'setup' | 'results') {
    setMobileView(view);
    const heading = view === 'setup' ? setupHeading : resultsHeading;
    requestAnimationFrame(() => {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: 'start' });
    });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    setRunMode(mode);
    showMobileView('results');
    void job.start('/api/btm/runs', {
      technology, mode, annualLoadMWh: Number(annualLoadMWh), importTariff: Number(importTariff),
      exportTariff: Number(exportTariff), exportLimitMW: exportLimitMW === '' ? null : Number(exportLimitMW),
      battery, years: years?.map(Number), sites,
      sizes: sizes.map(size => Object.fromEntries(Object.entries(size).map(([key, value]) => [key, Number(value)]))),
      costs: showCosts ? Object.fromEntries(projectFields.map(([key]) => [key, Number(costs[key]) / (key === 'discountRate' ? 100 : 1)])) : null,
    });
  }

  function changeSize(index: number, key: keyof Size, value: string) {
    if (mode === 'manual') setManual({ ...manual, [key]: value });
    else setSizing(sizing.map((size, i) => i === index ? { ...size, [key]: value } : size));
  }

  return <div className="grid min-w-0 grid-cols-1 gap-5 lg:grid-cols-12 lg:gap-7">
    <div role="group" aria-label="BtM study workspace"
      className="sticky top-0 z-10 grid grid-cols-2 gap-1 rounded-lg border border-border bg-card p-1 lg:hidden">
      {([['setup', 'Parameters'], ['results', 'Results']] as const).map(([key, label]) =>
        <button type="button" key={key} aria-pressed={mobileView === key} onClick={() => showMobileView(key)}
          className={`rounded-md px-3 py-2 text-sm font-medium ${mobileView === key ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted'}`}>
          {label}
        </button>)}
    </div>
    <aside aria-label="BtM parameters" className={`min-w-0 lg:col-span-4 xl:col-span-3 ${mobileView === 'setup' ? '' : 'hidden lg:block'}`}>
      <form className="space-y-5" onSubmit={submit}>
        {!haveData && <p className={`${panel} text-sm text-foreground`}>The study needs the local Czech solar and German industrial load profiles.</p>}
        <fieldset className="min-w-0 space-y-4 disabled:opacity-60" disabled={job.busy || !haveData}>
          <section className={`${panel} space-y-4`}>
            <div>
              <h2 ref={setupHeading} tabIndex={-1} className="flex scroll-mt-16 items-center gap-2 font-semibold focus:outline-none"><Settings2 size={18} className="text-foreground" aria-hidden="true" />Study parameters</h2>
              <p className="mt-1 text-xs text-muted-foreground">Hourly PV self-consumption and solar-only battery charging.</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1">
              <label className="text-sm text-foreground">Study mode
                <select className={field} value={mode} onChange={e => setMode(e.target.value as typeof mode)}>
                  <option value="manual">Manual size</option>
                  <option value="sizing">Size comparison</option>
                </select>
              </label>
              <label className="text-sm text-foreground">PV technology
                <select className={field} value={technology} onChange={e => setTechnology(e.target.value as typeof technology)}>
                  <option value="industrial">Industrial rooftop</option>
                  <option value="residential">Residential rooftop</option>
                </select>
              </label>
              <NumberField label="Annual site consumption (MWh)" value={annualLoadMWh} min={.000001} onChange={setAnnualLoad} />
              <NumberField label="Import tariff (EUR/MWh)" value={importTariff} onChange={setImportTariff} />
              <NumberField label="Export tariff (EUR/MWh)" value={exportTariff} onChange={setExportTariff} />
              <NumberField label="Optional export limit (MW)" value={exportLimitMW} onChange={setExportLimit} required={false} />
            </div>
          </section>
          <section className={`${panel} space-y-3`}>
            <h3 className="font-medium">{mode === 'manual' ? 'System size' : 'Candidate sizes'}</h3>
            <p className="text-xs text-muted-foreground">For PV only, use zero for both battery dimensions.</p>
            {sizes.map((size, index) => <div key={index}
              className={`grid items-end gap-3 sm:grid-cols-3 lg:grid-cols-1 ${mode === 'sizing' ? 'rounded-lg border border-border p-3' : ''}`}>
              <NumberField label={mode === 'manual' ? 'PV capacity (MWp)' : `Candidate ${index + 1} PV (MWp)`}
                value={size.pvMWp} min={.000001} onChange={v => changeSize(index, 'pvMWp', v)} />
              <NumberField label="Battery power (MW)" value={size.batteryMW} onChange={v => changeSize(index, 'batteryMW', v)} />
              <NumberField label="Usable battery energy (MWh)" value={size.batteryMWh} onChange={v => changeSize(index, 'batteryMWh', v)} />
              {mode === 'sizing' && sizing.length > 1 && <button type="button" className={secondary}
                onClick={() => setSizing(sizing.filter((_, i) => i !== index))}>Remove</button>}
            </div>)}
            {mode === 'sizing' && <button type="button" className={secondary} disabled={sizing.length >= 12}
              onClick={() => setSizing([...sizing, { pvMWp: '1', batteryMW: '0', batteryMWh: '0' }])}>Add candidate</button>}
            {sizes.some(size => Number(size.batteryMW) > 0) && <details className="border-t border-border pt-3">
              <summary className="cursor-pointer text-sm font-medium">Battery efficiency, wear and daily throughput</summary>
              <div className="mt-3 grid gap-3 sm:grid-cols-3 lg:grid-cols-1">
                <BatteryFields value={battery} setValue={setBattery} dimensions={false} />
              </div>
            </details>}
          </section>
          <section className={`${panel} space-y-4`}>
            <h3 className="font-medium">Scenarios and costs</h3>
            {mode === 'manual' && <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={includeCosts} onChange={e => setIncludeCosts(e.target.checked)} /> Include project costs
            </label>}
            {showCosts && <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1">
              {projectFields.map(([key, text]) => <NumberField key={key} label={text} value={costs[key] ?? ''} min={key.endsWith('Years') ? 1 : 0}
                max={key === 'discountRate' || key.endsWith('Years') ? 100 : undefined} onChange={v => setCosts({ ...costs, [key]: v })} />)}
            </div>}
            <details className="border-t border-border pt-4">
              <summary className="cursor-pointer text-sm font-medium">Scenario selection · {scenarioCount} combinations</summary>
              <div className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-1">
                <ProfileSelection label="Czech weather years" options={catalog.years.map(String)} values={years} onChange={setYears} />
                <ProfileSelection label="German industrial load shapes" options={catalog.loadSites} values={sites} onChange={setSites} />
              </div>
              <p className="mt-3 text-xs text-muted-foreground">{catalog.loadSource.notes} <a className="text-foreground underline" href={catalog.loadSource.url}
                target="_blank" rel="noreferrer">{catalog.loadSource.name}</a> · {catalog.loadSource.license}.</p>
            </details>
          </section>
          <button className={`${action} flex w-full items-center justify-center gap-2`} type="submit" disabled={!scenarioCount}>
            <Play size={16} aria-hidden="true" />{job.busy ? 'Calculating…' : `Run ${mode === 'sizing' ? 'size comparison' : 'BtM study'}`}
          </button>
        </fieldset>
      </form>
    </aside>
    <section aria-labelledby="btm-study-results" className={`min-w-0 space-y-5 lg:col-span-8 xl:col-span-9 ${mobileView === 'results' ? '' : 'hidden lg:block'}`}>
      <h2 ref={resultsHeading} id="btm-study-results" tabIndex={-1}
        className="scroll-mt-16 text-xl font-semibold focus:outline-none lg:scroll-mt-4">Behind-the-meter results</h2>
      {job.busy && <div className={panel}><JobProgress state={job.state} busy={job.busy} unit="scenarios" /></div>}
      <ErrorMessage error={job.error} />
      {job.result ? <BtmResults key={job.id} result={job.result} mode={runMode} id={job.id} /> :
        !job.busy && !job.error && <div className={`${panel} flex min-h-64 items-center justify-center text-center`}>
          <div>
            <ChartNoAxesCombined size={36} className="mx-auto mb-3 text-foreground" aria-hidden="true" />
            <p className="text-lg font-medium text-foreground">Run a study to explore the results</p>
            <p className="mt-2 max-w-sm text-sm text-muted-foreground">Set your tariffs and system size, then compare earnings and hourly dispatch.</p>
            <button type="button" className={`${secondary} mt-4 lg:hidden`} onClick={() => showMobileView('setup')}>Set parameters</button>
          </div>
        </div>}
    </section>
  </div>;
}
