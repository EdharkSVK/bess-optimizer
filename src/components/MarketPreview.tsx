import { useMemo, useState } from 'react';
import { Brush, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { StudyPreview } from '../types';
import ValidationReport from './ValidationReport';

const grains = ['Monthly', 'Daily', 'Hourly', 'Native'] as const;
const average = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
const fmt = (v: number) => v.toLocaleString('en-GB', { maximumFractionDigits: 2 });
const pad = (n: number) => String(n).padStart(2, '0');

function aggregate(prices: StudyPreview['prices'], dates: string[], grain: typeof grains[number]) {
  const values: number[] = [];
  const spreads: number[] = [];
  const data: { label: string; price: number | null }[] = [];
  const months = new Map<string, number[]>();
  for (const date of dates) {
    const row = prices[date];
    const month = date.slice(0, 7);
    if (!months.has(month)) months.set(month, []);
    if (!row) {
      if (grain !== 'Monthly') data.push({ label: date, price: null });
      continue;
    }
    const quarters = row.length === 24 ? row.flatMap(p => [p,p,p,p]) : row;
    values.push(...quarters);
    spreads.push(Math.max(...row) - Math.min(...row));
    months.get(month)!.push(average(row));
    if (grain === 'Daily') data.push({ label: date, price: average(row) });
    if (grain === 'Hourly' || grain === 'Native') {
      const step = grain === 'Hourly' || row.length === 24 ? 4 : 1;
      for (let i = 0; i < 96; i += step) {
        data.push({ label: date + ' ' + pad(Math.floor(i/4)) + ':' + pad(i%4*15), price: average(quarters.slice(i,i+step)) });
      }
    }
  }
  if (grain === 'Monthly') months.forEach((v,label) => data.push({label, price: v.length ? average(v) : null}));
  const sorted = [...values].sort((a,b) => a-b);
  const pct = (p: number) => fmt(sorted[Math.floor((sorted.length - 1)*p)]);
  const metrics = values.length ? [
    ['Baseload', fmt(average(values))], ['Mean daily range', fmt(average(spreads))],
    ['Negative hours', fmt(values.filter(p => p < 0).length/4)],
    ['P10 / P90', pct(.1) + ' / ' + pct(.9)], ['Min / max', pct(0) + ' / ' + pct(1)]
  ] : [];
  return { data, metrics };
}

function Prices({ study }: { study: StudyPreview }) {
  const dates = useMemo(() => [...study.preview.includedDates, ...study.preview.excludedDates.map(d => d.date)].sort(), [study]);
  const [grain, setGrain] = useState<typeof grains[number]>(dates.length === 1 ? 'Native' : 'Daily');
  const [start, setStart] = useState(dates[0]);
  const [end, setEnd] = useState(dates[dates.length - 1]);
  const { data, metrics } = useMemo(() => aggregate(study.prices, dates.filter(d => d >= start && d <= end), grain),
    [study, dates, grain, start, end]);
  const zoom = Math.min(data.length-1, grain === 'Native' ? 671 : grain === 'Hourly' ? 335 : 729);
  return <section className="space-y-4">
    <div className="flex flex-wrap gap-3 justify-between items-center">
      <h3 className="text-sm font-medium">Day-ahead prices · EUR/MWh</h3>
      <div className="flex flex-wrap gap-1">{grains.map(g => <button key={g} aria-pressed={g === grain} onClick={() => setGrain(g)} className="size-chip">{g}</button>)}</div>
    </div>
    <div className="flex flex-wrap gap-2 text-xs items-center text-slate-400">
      Chart dates
      <input aria-label="Chart start" type="date" className="size-date" min={dates[0]} max={end} value={start} onChange={e => setStart(e.target.value)}/>
      <input aria-label="Chart end" type="date" className="size-date" min={start} max={dates.at(-1)} value={end} onChange={e => setEnd(e.target.value)}/>
      <button className="text-sky-300" onClick={() => { setStart(dates[0]); setEnd(dates[dates.length-1]); }}>Full period</button>
    </div>
    {metrics.length ? <>
      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-3">{metrics.map(([label, value]) => <div key={label}>
        <p className="text-xs text-slate-400">{label}</p><p className="font-medium tabular-nums mt-1">{value}</p>
      </div>)}</div>
      <ResponsiveContainer width="100%" height={256}>
        <LineChart key={grain + start + end} data={data} margin={{ right: 12, top: 8 }}>
          <CartesianGrid vertical={false} stroke="#e0e7ef"/>
          <XAxis dataKey="label" minTickGap={30} tick={{ fontSize: 11, fill: '#536b82' }}/>
          <YAxis width={53} tick={{ fontSize: 11, fill: '#536b82' }}/>
          <ReferenceLine y={0} stroke="#61758e"/>
          <Tooltip contentStyle={{background:'#fff',borderColor:'#334155'}} formatter={v => [fmt(Number(v)) + ' €/MWh', 'Day-ahead']}/>
          <Line dataKey="price" type="linear" stroke="#155cb4" strokeWidth={2} dot={data.length < 32} isAnimationActive={false}/>
          {data.length > 10 && <Brush dataKey="label" endIndex={zoom} height={22} stroke="#155cb4" fill="#f3f8fd" travellerWidth={8}/>}
        </LineChart>
      </ResponsiveContainer>
      <p className="text-xs text-slate-400">Eligible days only · time-weighted prices · daily range is high minus low. Drag the handles to zoom. Chart dates affect these statistics only.</p>
    </> : <p className="text-sm text-amber-200">No eligible prices in the chart window.</p>}
  </section>;
}

export default function MarketPreview({ study, compact }: { study: StudyPreview; compact: boolean }) {
  const p = study.preview;
  const total = p.modelledDays + p.excludedDays;
  const desk = p.desk;
  return <section className="size-panel space-y-4">
    <div className="flex flex-wrap gap-3 items-center justify-between">
      <div><h2 className="font-semibold">{desk ? desk.zone + ' · Market Desk' : 'Uploaded prices'} <span className="text-slate-400 text-sm font-normal"> / {p.markets.join(' + ').toUpperCase()}</span></h2>
        <p className="text-sm text-slate-400 mt-1">{desk && desk.start + ' – ' + desk.end + ' · '}{p.timezone} · {p.files.map(f => f.intervalsMinutes.join('/')).filter(Boolean).join(' · ') || '—'} min</p></div>
      <div className="text-right"><p className={p.excludedDays || !p.canRun ? 'text-amber-200' : 'text-sky-300'}>{p.modelledDays} / {total} days eligible</p>
        {desk && <p className="text-xs text-slate-400">{desk.completePriceDays} complete price days · revision {desk.revision}</p>}</div>
    </div>
    <details open={!!p.issueCount && !compact}><summary className="cursor-pointer text-sm text-sky-300">Coverage report · {p.excludedDays} excluded · {p.issueCount} issues</summary>
      <div className="mt-3"><ValidationReport coverage={p}/></div>
    </details>
    {Object.keys(study.prices).length > 0 && <details open={!compact} className="border-t border-white/10 pt-3">
      <summary className="text-sm text-sky-300 cursor-pointer">Explore price history</summary>
      <div className="mt-4"><Prices study={study}/></div>
    </details>}
  </section>;
}
