import { useId, useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import { Line, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Bar, ComposedChart, BarChart, ReferenceLine } from 'recharts';
import { download, exportDaily, exportSchedule, exportRevenue } from '../lib/exports';
import { allDates, detailPeriods, detailSeries, filterLabel, filterResult, grains, grainLabels, intervalLabels, periodKey, revenueBuckets, revenueTitles, tradeCashflowSeries } from '../lib/resultViews';
import TradeCashflowChart from './TradeCashflowChart';
import type { PeriodGrain, RevenueBucket } from '../lib/resultViews';
import { markets } from '../types';
import type { Market, OptimizationResult, Scenario } from '../types';

const labels: Record<Market, string> = { daa: 'Day-ahead auction', ida: 'Intraday auction', idc: 'Intraday continuous (ID1)' };
const colors: Record<Market, string> = { daa: '#155cb4', ida: '#147c77', idc: '#a16116' };
const revenueLabels: Record<Market, string> = { daa: 'DAA', ida: 'IDA', idc: 'ID' };
const reserveLines = [
  ['upFee','aFRR+ fees','#16896a'], ['downFee','aFRR− fees','#cb8520'],
  ['fcrFee','FCR fees','#8756ba'], ['activationEUR','Activation','#c55555']
] as const;
const panel = 'bg-white/5 border border-white/10 rounded-xl p-5';
const selectClass = 'min-w-0 rounded-md border border-white/15 bg-slate-950 px-2.5 py-2 text-sm text-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500';
const money = (value: number | null) => value === null ? 'Not supplied' : new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 2 }).format(value);
const number = (value: number) => new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 }).format(value);
const tooltipStyle = { backgroundColor: '#fff', border: '1px solid #ccdbea', borderRadius: 8, color: '#002c5f' };
const tickStyle = { fontSize: 11, fill: '#50657a' };
const nullableNumber = (value: number | null) => value === null ? '—' : number(value);

function OverviewTooltip({ active, label, rows }: { active?: boolean; label?: string | number; rows: RevenueBucket[] }) {
  const row = active ? rows.find(r => r.key === String(label)) : undefined;
  if (!row) return null;
  return <div className="rounded-lg border border-slate-600 bg-slate-950 p-3 text-xs shadow-lg">
    <p className="font-medium text-slate-100 mb-2">{row.label}</p>
    {row.modelledDays ? <>
      {markets.filter(m => row.marketRevenue[m] !== null).map(m => <p key={m} style={{ color: colors[m] }}>{revenueLabels[m]}: {money(row.marketRevenue[m])}</p>)}
      {reserveLines.map(([key,name,color])=>row[key]!=null&&<p key={key} style={{color}}>{name} · {money(row[key])}</p>)}
      <p>Gross margin: {money(row.totalRevenue)}</p><p className="text-amber-300">Wear: {money(row.wearCost)}</p>
      <p className="text-emerald-300">Wear-adjusted margin: {money(row.wearAdjustedMargin)}</p>
      <p className="text-violet-300 mt-1">Total cycles: {nullableNumber(row.cycles)}</p>
      <p className="text-sky-300">Average cycles / modelled day: {nullableNumber(row.averageCyclesPerDay)}</p>
    </> : <p>No modelled data</p>}
    <p className="text-slate-400 mt-2">{row.modelledDays} modelled / {row.calendarDays} calendar days{row.modelledDays < row.calendarDays ? ' · partial period' : ''}</p>
  </div>;
}

function GrainSelect({ value, onChange, label }: { value: PeriodGrain; onChange: (value: PeriodGrain) => void; label: string }) {
  return <select aria-label={label} className={selectClass} value={value} onChange={e => onChange(e.target.value as PeriodGrain)}>
    {grains.map(grain => <option key={grain} value={grain}>{grainLabels[grain]}</option>)}
  </select>;
}

function DayComparison({pair,day}: {pair:Scenario[];day:string}) {
  const values = pair.map(s=>s.daily.find(d=>d.date===day));
  const [a,b] = values;
  if (!a || !b) return null;
  const rows = [
    ['Buys below €0', a.negativeBuys,b.negativeBuys],
    ['Other purchases', a.purchases,b.purchases],
    ['Sales', a.sales+a.negativeSales, b.sales+b.negativeSales],
    ...(a.upFee==null?[]:reserveLines.map(([key,name])=>[name,a[key]??0,b[key]??0] as const)),
    ['Wear allowance', -a.wearCost,-b.wearCost],
    ['Margin', a.wearAdjustedMargin,b.wearAdjustedMargin],
  ] as const;
  const hours = pair.map(s=>number(s.battery.capacityMWh/s.battery.maxPowerMW)+' h');
  return <details className="day-bridge">
    <summary>{hours.join(' → ')} · Additional margin {money(b.wearAdjustedMargin-a.wearAdjustedMargin)} · See breakdown</summary>
    <div className="overflow-auto"><table className="w-full text-right tabular-nums whitespace-nowrap">
      <thead><tr><th className="text-left">Cash flow</th><th>{hours[0]}</th><th>{hours[1]}</th><th>Change</th></tr></thead>
      <tbody>{rows.map(([name,small,large])=><tr key={name}>
        <td className="text-left">{name}</td><td>{money(small)}</td><td>{money(large)}</td><td>{money(large-small)}</td>
      </tr>)}</tbody>
    </table></div>
  </details>;
}

export interface ViewPeriod {
  month:string; selectedPeriod:string; setSelectedPeriod:(v:string)=>void;
  detailGrain:PeriodGrain; setDetailGrain:(v:PeriodGrain)=>void;
}
export default function StudyResults({ result, month, dispatch, pair, selectedPeriod,setSelectedPeriod,detailGrain,setDetailGrain }: ViewPeriod & { result: OptimizationResult; dispatch: boolean; pair: Scenario[] }) {
  const [revenueGrain, setRevenueGrain] = useState<PeriodGrain>(month.length===7?'day':'month');
  const sequential=result.metadata.solver.name!=='SciPy HiGHS';
  const joint=!!result.daily[0]?.schedule[0]?.reserve;
  const syncId = useId();
  const filter=useMemo(()=>month?{year:month.slice(0,4),month:month.slice(5)||'all'}:allDates,[month]);
  const filtered = useMemo(() => filterResult(result, filter), [result, filter]);
  const revenues = useMemo(() => revenueBuckets(filtered, revenueGrain), [filtered, revenueGrain]);
  const periods = useMemo(() => detailPeriods(filtered.daily, detailGrain), [filtered.daily, detailGrain]);
  const period = periods.find(p => p.key === selectedPeriod) ?? periods[0];
  const detailDays = useMemo(() => filtered.daily.filter(day => periodKey(day.date, detailGrain) === period?.key), [filtered.daily, detailGrain, period?.key]);
  const detail = useMemo(() => detailSeries(detailDays, detailGrain), [detailDays, detailGrain]);
  const cashflows = useMemo(() => tradeCashflowSeries(detailDays, detailGrain), [detailDays, detailGrain]);
  const hasData = filtered.daily.length > 0;
  const scope = filterLabel(filter);
  const suffix = (result.coverage.desk?.zone??'CSV')+'-'+result.metadata.battery.capacityMWh+'MWh-'+(month||'full');
  const detailTotal = detailDays.reduce((sum, d) => sum+d.totalRevenue, 0);
  const detailCycles = detailDays.reduce((sum, d) => sum+d.cycles, 0);
  const detailMargin = detailDays.reduce((sum, d) => sum+d.wearAdjustedMargin, 0);
  const modelledPeriods = revenues.filter(row => row.modelledDays > 0).length;
  const averagePerPeriod = modelledPeriods ? filtered.cycles / modelledPeriods : null;

  function changeDetailGrain(grain: PeriodGrain) {
    setSelectedPeriod(detailDays[0] ? periodKey(detailDays[0].date, grain) : '');
    setDetailGrain(grain);
  }

  return <>
    {!dispatch && <>
    <section className="row-line"><h2>Revenue and cycles · {scope}</h2>
        <label className="text-xs text-slate-400">Group charts by
          <select aria-label="Overview chart interval" className={`${selectClass} block mt-1`} value={revenueGrain} onChange={e => setRevenueGrain(e.target.value as PeriodGrain)}>
            {grains.map(grain => <option key={grain} value={grain}>{intervalLabels[grain]}</option>)}
          </select>
        </label>
    </section>
    <section aria-label={`Revenue totals: ${scope}`} className="grid grid-cols-2 xl:grid-cols-4 gap-3">
      {(result.coverage.markets.length>1 ? result.coverage.markets : []).map(m => <div className={panel} key={m}><p className="text-xs text-slate-400 mb-2">{m === 'daa' ? 'Day-ahead revenue' : m === 'ida' ? 'Incremental ID auction' : 'Incremental ID continuous'}</p><p className="text-xl font-semibold" style={{ color: colors[m] }}>{result.marketRevenue[m] === null ? 'Not supplied' : hasData ? money(filtered.marketRevenue[m]) : '—'}</p></div>)}
      <div className={panel}><p className="text-xs text-slate-400 mb-2">Gross trading margin</p><p className="text-xl font-semibold text-emerald-300">{hasData ? money(filtered.totalRevenue) : '—'}</p></div>
    </section>
    <section aria-label="Wear-adjusted economics" className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div className={panel}><p className="text-xs text-slate-400 mb-2">Estimated physical wear cost</p><p className="text-xl font-semibold text-amber-300">{hasData ? money(filtered.wearCost) : '—'}</p><p className="text-xs text-slate-400 mt-2">Run wear rate: {money(result.metadata.battery.wearCostPerMWh)} / internal discharged MWh</p></div>
      <div className={panel}><p className="text-xs text-slate-400 mb-2">Wear-adjusted trading margin</p><p className="text-xl font-semibold text-emerald-300">{hasData ? money(filtered.wearAdjustedMargin) : '—'}</p><p className="text-xs text-slate-400 mt-2">Gross margin less wear allowance · before fees and other costs; not project cash flow</p></div>
    </section>
    <section className={panel} aria-label="Revenue overview">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div><h2 className="font-medium">{revenueTitles[revenueGrain]}</h2><p className="text-xs text-slate-400 mt-1">{scope} · {number(filtered.cycles)} physical cycles · no extrapolation</p></div>
        <div className="flex items-center gap-2">
          <details className="relative export-menu" onClick={event => { if ((event.target as HTMLElement).closest('button')) event.currentTarget.open = false; }}><summary className="export-button cursor-pointer list-none"><Download size={15} />Export</summary>
            <div className="absolute right-0 top-full z-10 mt-2 w-52 rounded-lg border border-white/15 bg-slate-900 p-1 shadow-xl">
              <button className="export-menu-item" disabled={!revenues.length} onClick={() => exportRevenue(revenues, revenueGrain, suffix)}>Revenue summary CSV</button>
              <button className="export-menu-item" disabled={!hasData && !filtered.coverage.excludedDays} onClick={() => exportDaily(filtered, suffix)}>Daily CSV</button>
              <button className="export-menu-item" disabled={!hasData} onClick={() => exportSchedule(filtered, suffix)}>Quarter-hour CSV</button>
              <button className="export-menu-item" onClick={() => download(`bess-run-metadata-${suffix}.json`, JSON.stringify({ ...result.metadata, view: { ...filter, revenueGrouping: revenueGrain }, coverage: filtered.coverage }, null, 2), 'application/json')}>Run metadata</button>
            </div>
          </details>
        </div>
      </div>
      {hasData ? <>
        <div aria-label="Revenue market legend" className="flex flex-wrap gap-4 text-xs mb-3">{markets.filter(m => result.coverage.markets.includes(m)).map(m => <span key={m} style={{ color: colors[m] }} title={labels[m]}>● {revenueLabels[m]}</span>)}
          {joint&&reserveLines.map(([key,name,color])=><span key={key} style={{color}}>● {name}</span>)}</div>
        <div className="h-56" data-testid="revenue-chart"><ResponsiveContainer><BarChart key={`${suffix}-${revenueGrain}`} stackOffset="sign" syncId={`${syncId}-overview`} syncMethod="value" data={revenues} margin={{ top: 5, right: 45, bottom: 5, left: 5 }}><CartesianGrid stroke="#dfE7ee" vertical={false} />
          <XAxis dataKey="key" interval="preserveStartEnd" minTickGap={45} tick={tickStyle} tickFormatter={key => revenues.find(r => r.key === key)?.tick ?? key} />
          <YAxis tick={tickStyle} width={50} tickFormatter={value => number(Number(value))} />
          <Tooltip cursor={{ fill: '#ffffff08' }} content={({ active, label }) => <OverviewTooltip active={active} label={label} rows={revenues} />} />
          <ReferenceLine y={0} stroke="#64748b" />
          {markets.filter(m => result.coverage.markets.includes(m)).map(m => <Bar key={m} dataKey={`marketRevenue.${m}`} name={`${revenueLabels[m]} (EUR)`} stackId="market-revenue" fill={colors[m]} isAnimationActive={false} />)}
          {joint&&reserveLines.map(([key,name,color])=><Bar key={key} dataKey={key} name={name} stackId="market-revenue" fill={color} isAnimationActive={false}/>)}
        </BarChart></ResponsiveContainer></div>
        <details className="mt-3 text-xs text-slate-400"><summary className="cursor-pointer hover:text-slate-200">View {revenueGrain === 'day' ? 'daily' : revenueGrain === 'week' ? 'weekly' : revenueGrain === 'month' ? 'monthly' : 'yearly'} revenue, wear & cycle totals</summary>
          <div className="overflow-x-auto max-h-72 mt-3 rounded-md border border-white/10"><table className="w-full whitespace-nowrap text-right"><thead className="sticky top-0 bg-slate-900 text-slate-300"><tr>{['Period', ...result.coverage.markets.map(m=>revenueLabels[m]+' (EUR)'), ...(joint?reserveLines.map(([,name])=>name+' (EUR)'):[]), 'Gross (EUR)', 'Wear (EUR)', 'Wear-adjusted (EUR)', 'Total cycles', 'Avg cycles / day', 'Modelled days'].map(label => <th key={label} className="px-3 py-2 font-medium first:text-left">{label}</th>)}</tr></thead><tbody>{revenues.map(row => <tr key={row.key} className="border-t border-white/5"><td className="px-3 py-2 text-left">{row.label}</td>{result.coverage.markets.map(m => <td key={m} className="px-3 py-2">{row.modelledDays ? money(row.marketRevenue[m]) : '—'}</td>)}{joint&&reserveLines.map(([key])=><td key={key} className="px-3 py-2">{money(row[key]??null)}</td>)}{[row.totalRevenue, row.wearCost, row.wearAdjustedMargin].map((value, i) => <td key={i} className="px-3 py-2">{value === null ? '—' : money(value)}</td>)}<td className="px-3 py-2 text-violet-300">{nullableNumber(row.cycles)}</td><td className="px-3 py-2 text-sky-300">{nullableNumber(row.averageCyclesPerDay)}</td><td className="px-3 py-2">{row.modelledDays} / {row.calendarDays}</td></tr>)}</tbody></table></div>
        </details>
      </> : <p className="py-12 text-center text-sm text-slate-400" role="status">No modelled days in this period. Choose another month/year or reset the filters.</p>}
    </section>
    <section className={panel} aria-label="Physical cycle statistics">
      <div><h2 className="font-medium">Physical cycles</h2><p className="text-xs text-slate-400 mt-1">{scope} · {intervalLabels[revenueGrain]} totals · same dates as the revenue chart</p></div>
      <div className={`grid grid-cols-1 ${revenueGrain === 'day' ? 'sm:grid-cols-2' : 'sm:grid-cols-3'} gap-4 mt-4`}>
        <div><p className="text-xs text-slate-400">Total cycles · {scope}</p><p className="text-2xl font-semibold text-violet-300 mt-1">{hasData ? number(filtered.cycles) : '—'}</p></div>
        <div><p className="text-xs text-slate-400">Average cycles / modelled day</p><p className="text-2xl font-semibold text-sky-300 mt-1">{nullableNumber(filtered.averageCyclesPerDay)}</p></div>
        {revenueGrain !== 'day' && <div><p className="text-xs text-slate-400">Average total / represented {revenueGrain}</p><p className="text-2xl font-semibold text-violet-300 mt-1">{nullableNumber(averagePerPeriod)}</p></div>}
      </div>
      <p className="text-xs text-slate-400 mt-3">Equivalent full cycles = internal discharged MWh / usable capacity. Averages include modelled zero-cycle days and exclude missing dates. Period averages use {modelledPeriods} represented {revenueGrain} periods; partial periods are not extrapolated.</p>
      {hasData ? <>
        <div className="flex flex-wrap gap-4 text-xs mt-4"><span className="text-violet-300">● Total cycles / {revenueGrain} · left axis</span><span className="text-sky-300">● Average cycles / modelled day · right axis</span></div>
        <div className="h-52 mt-2" data-testid="cycle-chart"><ResponsiveContainer><ComposedChart key={`${suffix}-${revenueGrain}`} syncId={`${syncId}-overview`} syncMethod="value" data={revenues}><CartesianGrid stroke="#dfE7ee" vertical={false} />
          <XAxis dataKey="key" interval="preserveStartEnd" minTickGap={45} tick={tickStyle} tickFormatter={key => revenues.find(r => r.key === key)?.tick ?? key} />
          <YAxis yAxisId="total" tick={tickStyle} width={50} /><YAxis yAxisId="average" orientation="right" tick={tickStyle} width={45} />
          <Tooltip cursor={{ stroke: '#50657a', strokeDasharray: '3 3' }} content={({ active, label }) => <OverviewTooltip active={active} label={label} rows={revenues} />} />
          <Bar yAxisId="total" dataKey="cycles" name={`Total cycles / ${revenueGrain}`} fill="#155cb4" isAnimationActive={false} />
          <Line yAxisId="average" dataKey="averageCyclesPerDay" name="Average cycles / modelled day" stroke="#187477" dot={{ r: 2 }} connectNulls={false} isAnimationActive={false} />
        </ComposedChart></ResponsiveContainer></div>
      </> : <p className="py-6 text-center text-sm text-slate-400">No modelled cycle data in this period.</p>}
    </section>
    </>}
    {dispatch && <section className={panel} aria-label="Delivery detail">
      <div className="flex flex-wrap justify-between items-start gap-3 mb-4">
        <div><h2 className="font-medium">Delivery detail</h2><p className="text-xs text-slate-400 mt-1">{period ? `${detailDays.length} modelled day${detailDays.length===1?'':'s'} · ${money(detailTotal)} gross · ${money(detailMargin)} wear-adjusted` : scope}</p>{period && <p className="text-xs text-violet-300 mt-1">{number(detailCycles)} total cycles · {number(detailCycles / detailDays.length)} average cycles / modelled day</p>}</div>
        <div className="flex max-w-full flex-wrap items-center gap-2">
          {detailGrain==='day' && period && <>
            <button className="size-chip" aria-label="Previous eligible day" disabled={period===periods[0]} onClick={()=>setSelectedPeriod(periods[periods.indexOf(period)-1].key)}>←</button>
            <button className="size-chip" aria-label="Next eligible day" disabled={period===periods.at(-1)} onClick={()=>setSelectedPeriod(periods[periods.indexOf(period)+1].key)}>→</button>
          </>}
          <GrainSelect value={detailGrain} onChange={changeDetailGrain} label="Delivery detail view" />
          {period && <select aria-label={`Delivery ${detailGrain}`} className={`${selectClass} max-w-full sm:max-w-72`} value={period.key} onChange={e => setSelectedPeriod(e.target.value)}>{periods.map(p => <option key={p.key} value={p.key}>{p.label}</option>)}</select>}
        </div>
      </div>
      {period ? <>
        {detailGrain==='day' && pair.length===2 && <DayComparison pair={pair} day={period.key}/>}
        <p className="text-xs text-slate-400 mb-5">{detail.resolution}. Gaps indicate dates without modelled data.</p>
        <p className="text-sm text-slate-400 mb-2">Market prices · EUR/MWh{detailGrain !== 'day' ? ' (interval averages)' : ''}</p>
        <div className="flex flex-wrap gap-x-4 gap-y-1 mb-3 text-xs">{result.coverage.markets.map(m => <span key={m} style={{ color: colors[m] }}>● {labels[m]}</span>)}</div>
        <div className="h-40"><ResponsiveContainer><ComposedChart syncId={`${syncId}-delivery`} syncMethod="value" data={detail.rows}><CartesianGrid stroke="#dfE7ee" vertical={false} /><XAxis dataKey="key" interval="preserveStartEnd" minTickGap={55} tick={tickStyle} tickFormatter={key => detail.rows.find(r => r.key === key)?.tick ?? key} /><YAxis tick={tickStyle} width={60} /><Tooltip contentStyle={tooltipStyle} labelFormatter={key => detail.rows.find(r => r.key === key)?.label ?? key} formatter={value => typeof value === 'number' ? number(value) : String(value)} />{result.coverage.markets.map(m => <Line key={m} dataKey={m} name={labels[m]} stroke={colors[m]} type={detailGrain === 'day' ? 'stepAfter' : 'linear'} dot={detailGrain === 'day' ? false : { r: 2, strokeWidth: 0 }} strokeWidth={2} connectNulls={false} isAnimationActive={false} />)}</ComposedChart></ResponsiveContainer></div>
        <p className="text-sm text-slate-400 mt-5 mb-2">{detailGrain === 'day' ? 'Final physical dispatch · MW' : 'Grid energy charged / discharged · MWh'} (charging below zero)</p>
        {detailGrain !== 'day' && <p className="text-xs text-slate-500 mb-2">Bars total separate quarter-hour operations within each {detailGrain === 'week' ? 'hour' : 'day'}; both directions do not imply simultaneous operation.</p>}
        <div className="h-36"><ResponsiveContainer><BarChart syncId={`${syncId}-delivery`} syncMethod="value" data={detail.rows} stackOffset="sign"><CartesianGrid stroke="#dfE7ee" vertical={false} /><XAxis dataKey="key" interval="preserveStartEnd" minTickGap={55} tick={tickStyle} tickFormatter={key => detail.rows.find(r => r.key === key)?.tick ?? key} /><YAxis tick={tickStyle} width={60} /><Tooltip contentStyle={tooltipStyle} labelFormatter={key => detail.rows.find(r => r.key === key)?.label ?? key} formatter={value => typeof value === 'number' ? number(value) : String(value)} /><Bar dataKey="charge" stackId="power" name={`Charge (${detail.powerUnit})`} fill="#3375bb" isAnimationActive={false} /><Bar dataKey="discharge" stackId="power" name={`Discharge (${detail.powerUnit})`} fill="#16867f" isAnimationActive={false} /></BarChart></ResponsiveContainer></div>
        <p className="text-sm text-slate-400 mt-5 mb-2">State of charge · MWh{detailGrain === 'day' ? ' (all 97 boundaries)' : ` (${detailGrain === 'week' ? 'hourly' : 'daily'} minimum–maximum)`}</p>
        <div className="h-36"><ResponsiveContainer><ComposedChart syncId={`${syncId}-delivery`} syncMethod="value" data={detail.socRows}><CartesianGrid stroke="#dfE7ee" vertical={false} /><XAxis dataKey="key" interval="preserveStartEnd" minTickGap={55} tick={tickStyle} tickFormatter={key => detail.socRows.find(r => r.key === key)?.tick ?? key} /><YAxis domain={[0, result.metadata.battery.capacityMWh]} tick={tickStyle} width={60} /><Tooltip contentStyle={tooltipStyle} labelFormatter={key => detail.socRows.find(r => r.key === key)?.label ?? key} formatter={value => Array.isArray(value) ? `${number(Number(value[0]))}–${number(Number(value[1]))}` : typeof value === 'number' ? number(value) : String(value)} /><Area dataKey={detailGrain === 'day' ? 'soc' : 'socRange'} name={detailGrain === 'day' ? 'SOC (MWh)' : 'SOC range (MWh)'} type="linear" fill="#57b3d940" stroke="#002c5f" strokeWidth={2} dot={detailGrain === 'day' ? false : { r: 2, strokeWidth: 0 }} connectNulls={false} isAnimationActive={false} /></ComposedChart></ResponsiveContainer></div>
        {joint&&detailGrain==='day'&&<div className="mt-4">
          <h3 className="text-sm">Reserve commitments · MW</h3>
          <div className="h-40"><ResponsiveContainer><ComposedChart data={detailDays[0]?.schedule}>
            <XAxis dataKey="datetime" tickFormatter={v=>String(v).slice(11,16)} minTickGap={55} tick={tickStyle}/>
            <YAxis width={60} tick={tickStyle}/><Tooltip contentStyle={tooltipStyle}/>
            {(['up','down','fcr'] as const).map((k,i)=><Line key={k} type="stepAfter" dataKey={'reserve.'+k+'MW'} stroke={reserveLines[i][2]} name={reserveLines[i][1].split(' ')[0]} dot={false} isAnimationActive={false}/>)}
          </ComposedChart></ResponsiveContainer></div>
        </div>}
        {joint&&<p className="sub">Trade cash flows cover day-ahead only. Physical dispatch includes activation.</p>}
        <TradeCashflowChart rows={cashflows} enabledMarkets={result.coverage.markets} syncId={`${syncId}-delivery`} colors={colors} labels={revenueLabels} />
      </> : <p className="py-10 text-center text-sm text-slate-400">No delivery detail available for this period.</p>}
    </section>}
    <details className={`${panel} text-xs text-slate-400`}><summary className="cursor-pointer text-slate-200">Model assumptions & provenance</summary><div className="mt-3 space-y-2"><p>Wrapper {result.metadata.wrapperVersion} · {result.metadata.solver.name} {result.metadata.solver.version}</p>{sequential&&<p>Adapted FlexPower model: physical direction enforced at every efficiency; no offsetting buys and sells within one market stage. {result.metadata.adaptations.efficiency && 'Physical losses and internal energy throughput. '}{result.metadata.adaptations.quarterHourlyDayAhead && '15-minute day-ahead products.'}</p>}<ul className="list-disc pl-4 space-y-1">{result.metadata.assumptions.map(a => <li key={a}>{a}</li>)}</ul>{sequential&&<p>Gross margin is sales minus purchases. Wear-adjusted margin deducts the economic wear allowance once, before fees and other costs. Reconcile this allowance with replacement and augmentation costs in the project financial model to avoid double counting. Later market prices do not enter earlier stages.</p>}<p className="break-all">Model SHA-256: {result.metadata.sha256}</p></div></details>
  </>;
}
