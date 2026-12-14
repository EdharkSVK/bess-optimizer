import { useMemo, useState } from 'react';
import { Brush, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {marketColors,marketLabels,type Market,type Service,type JointInfo,type StudyPreview} from '../types';
import ValidationReport from './ValidationReport';

const grains = ['Monthly', 'Daily', 'Hourly', 'Native'] as const;
const average = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
const fmt = (v: number) => v.toLocaleString('en-GB', { maximumFractionDigits: 2 });
const pad = (n: number) => String(n).padStart(2, '0');

type PriceKey=Market|Service;
type PricesByDay=Record<string,(number|null)[]>;
function aggregate(prices:PricesByDay, dates: string[], grain: typeof grains[number]) {
  const values: number[] = [];
  const spreads: number[] = [];
  const data: { label: string; price: number | null }[] = [];
  const months = new Map<string, number[]>();
  for (const date of dates) {
    const row = prices[date];
    const month = date.slice(0, 7);
    if (!months.has(month)) months.set(month, []);
    if (!row?.length) {
      if (grain !== 'Monthly') data.push({ label: date, price: null });
      continue;
    }
    const quarters = row.flatMap(p => Array<number|null>(96/row.length).fill(p));
    const valid = quarters.filter((x):x is number=>x!=null);
    values.push(...valid);
    months.get(month)!.push(...valid);
    if(valid.length)spreads.push(Math.max(...valid) - Math.min(...valid));
    if (grain === 'Daily') data.push({ label: date, price: valid.length?average(valid):null });
    if (grain === 'Hourly' || grain === 'Native') {
      const step = grain === 'Hourly'?4:96/row.length;
      for (let i = 0; i < 96; i += step) {
        const part=quarters.slice(i,i+step).filter((x):x is number=>x!=null);
        data.push({ label: date+' '+pad(Math.floor(i/4))+':'+pad(i%4*15), price:part.length?average(part):null });
      }
    }
  }
  if (grain === 'Monthly') months.forEach((v,label) => data.push({label, price: v.length ? average(v) : null}));
  const sorted = [...values].sort((a,b) => a-b);
  const pct = (p: number) => fmt(sorted[Math.floor((sorted.length - 1)*p)]);
  const metrics = values.length ? [
    ['Mean price', fmt(average(values))], ['Mean daily range', fmt(average(spreads))],
    ['Negative hours', fmt(values.filter(p => p < 0).length/4)],
    ['P10 / P90', pct(.1) + ' / ' + pct(.9)], ['Min / max', pct(0) + ' / ' + pct(1)]
  ] : [];
  return { data, metrics };
}

function Prices({ study,info }: { study: StudyPreview;info?:JointInfo }) {
  const [picked,pick]=useState<PriceKey>();
  const series=useMemo(()=>{
    const rows:Partial<Record<PriceKey,PricesByDay>>={...study.intraday};
    if(Object.keys(study.prices).length)rows.daa=study.prices;
    if(info?.prices)for(const k of info.config.services)rows[k]=Object.fromEntries(info.prices.map(d=>[d.date,d[k]??[]]));
    return rows;
  },[study,info]);
  const keys=(Object.keys(marketLabels) as PriceKey[]).filter(k=>series[k]);
  const key=picked&&series[picked]?picked:keys[0];
  const ancillary=!!info?.config.services.includes(key as Service);
  const unit=ancillary?'€/MW/h':'€/MWh';
  const color=marketColors[key];
  const dates = useMemo(() => [...study.preview.includedDates, ...study.preview.excludedDates.map(d => d.date)].sort(), [study]);
  const [grain, setGrain] = useState<typeof grains[number]>(dates.length === 1 ? 'Native' : 'Daily');
  const [start, setStart] = useState(dates[0]);
  const [end, setEnd] = useState(dates[dates.length - 1]);
  const { data, metrics } = useMemo(() => aggregate(series[key]??{}, dates.filter(d => d >= start && d <= end), grain),
    [series,key, dates, grain, start, end]);
  const zoom = Math.min(data.length-1, grain === 'Native' ? 671 : grain === 'Hourly' ? 335 : 729);
  return <section className="space-y-4">
    {keys.length>1&&<div className="flex flex-wrap gap-2">{keys.map(k=><button key={k} className="size-chip"
      aria-pressed={key===k} aria-label={'Chart '+marketLabels[k]} onClick={()=>pick(k)}><i className="market-dot" style={{background:marketColors[k]}}/>{marketLabels[k]}</button>)}</div>}
    <div className="flex flex-wrap gap-3 justify-between items-center">
      <h3 className="text-sm font-medium">{marketLabels[key]} · {unit}</h3>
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
          <Tooltip contentStyle={{background:'#fff',borderColor:'#334155'}} formatter={v => [fmt(Number(v))+' '+unit, marketLabels[key]]}/>
          <Line dataKey="price" type={grain==='Native'?'stepAfter':'linear'} stroke={color} strokeWidth={2} dot={data.length < 32} isAnimationActive={false}/>
          {data.length > 10 && <Brush dataKey="label" endIndex={zoom} height={22} stroke={color} fill="#f3f8fd" travellerWidth={8}/>}
        </LineChart>
      </ResponsiveContainer>
      <p className="text-xs text-slate-400">Time-weighted prices · Gaps are excluded. Chart dates only change this preview.</p>
    </> : <p className="text-sm text-amber-200">No eligible prices in the chart window.</p>}
  </section>;
}

export default function MarketPreview({ study, compact,info }: { study: StudyPreview; compact: boolean;info?:JointInfo }) {
  const p = study.preview;
  const total = p.modelledDays + p.excludedDays;
  const desk = p.desk;
  return <section className="size-panel space-y-4">
    <div className="flex flex-wrap gap-3 items-center justify-between">
      <div><h2 className="font-semibold">{desk ? desk.zone + ' · Built-in prices' : 'Uploaded prices'} <span className="text-slate-400 text-sm font-normal"> / {[...p.markets.map(k=>k.toUpperCase()),...(info?.config.services.map(k=>marketLabels[k])??[])].join(' + ')}</span></h2>
        <p className="text-sm text-slate-400 mt-1">{desk && desk.start + ' – ' + desk.end + ' · '}{p.timezone} · {p.files.map(f => f.intervalsMinutes.join('/')).filter(Boolean).join(' · ') || '—'} min</p></div>
      <div className="text-right"><p className={p.excludedDays || !p.canRun ? 'text-amber-200' : 'text-sky-300'}>{p.modelledDays} / {total} days eligible</p>
        {desk && <p className="text-xs text-slate-400">{desk.completePriceDays} complete price days · revision {desk.revision}</p>}</div>
    </div>
    <details open={!!p.issueCount && !compact}><summary className="cursor-pointer text-sm text-sky-300">Coverage report · {p.excludedDays} excluded · {p.issueCount} issues</summary>
      <div className="mt-3"><ValidationReport coverage={p}/></div>
    </details>
    {info&&<div className="space-y-2">
      {info.config.services.map(k=>{
        const count=info.coverage[k]??0;
        const gaps=info.prices?.flatMap(d=>(d[k]??[]).flatMap((v,i)=>v!=null?[]:[d.date+' '+new Date(i*info.config.blockMinutes*60000).toISOString().slice(11,16)]))??[];
        return <details key={k} className="coverage-line"><summary><i className="market-dot" style={{background:marketColors[k]}}/> {marketLabels[k]} · {count}/{info.blocks} blocks · {(100*count/info.blocks).toFixed(2)}%</summary>
          <p>{!gaps.length?'Complete coverage':gaps.length+' incomplete commitments · Local starts'}</p>
          {!!gaps.length&&<div className="gaps-list">{gaps.map(x=><span key={x}>{x}</span>)}</div>}
        </details>;
      })}
      {info.config.services.some(k=>(info.coverage[k]??0)<.99*info.blocks)&&<p className="notice">Partial coverage. Incomplete blocks disable that service. Annual returns require 99% coverage per service.</p>}
    </div>}
    {(Object.keys(study.prices).length>0||study.intraday) && <details open={!compact} className="border-t border-white/10 pt-3">
      <summary className="text-sm text-sky-300 cursor-pointer">Explore price history</summary>
      <div className="mt-4"><Prices study={study} info={info}/></div>
    </details>}
  </section>;
}
