import {useContext} from 'react';
import {Sources} from '../lib/sources';
import {useState} from 'react';
import {CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis} from 'recharts';
import {chartTick,compact,tip,euro} from '../lib/format';
import {money} from '../lib/screen';
import {annualStats} from '../lib/workspace';
import {Expand} from './StudyTools';
import type {Benchmark,HistorySeries,MarketQuery} from '../types';

const colors=['#002c5f','#126d90','#097563','#ab532f','#724ca0'];
const zones=['CZ','DE-LU','AT','PL','SK'];
const thisYear=Number(new Intl.DateTimeFormat('en-GB',{year:'numeric',timeZone:'Europe/Prague'}).format(new Date()));
const metrics={margin:'Margin · €',perMW:'€/MW',perMWh:'€/MWh installed',noTopTen:'Excluding top 10 days · €',compressed:'Reduced spreads · €',extra:'Incremental limit · €/kWh'};
const fmt=(n:number|null)=>n===null?'—':euro(n);
export default function MarketHistory({series,benchmark,start,running,count,external,zone}:{
  series?:HistorySeries[];benchmark?:Benchmark;start:(q:MarketQuery)=>void;running:boolean;count:number;external:boolean;zone:string
}){
  const available=useContext(Sources).configured;
  const [query,edit]=useState<MarketQuery>(benchmark?.config??{zones:[zone,'DE-LU'].filter((z,i,a)=>a.indexOf(z)===i),start:thisYear-1,end:thisYear-1,matched:true,compression:0});
  const [choice,select]=useState(0);
  const [measure,set]=useState<keyof typeof metrics>('margin');
  const metric=measure==='compressed'&&!benchmark?.config.compression?'margin':measure;
  const [omit,skip]=useState(false);
  const [rolling,roll]=useState(false);
  const durations=[...new Set(series?.map(s=>s.hours))];
  const duration=durations.includes(choice)?choice:durations.at(-1);
  const selected=series?.filter(s=>s.hours===duration)??[];
  const valid=(y:number)=>!omit||y<2021||y>2022;
  const stats=selected.map(s=>{
    const years=s.years.filter(y=>valid(y.year)&&y.days/y.calendar>=.99);
    return {zone:s.zone,stat:annualStats(years.flatMap(y=>y[metric]==null?[]:[y[metric]!]))};
  });
  const chart=new Map<string,Record<string,number|string|null>>();
  for(const s of selected){
    const points=rolling?s.rolling.map(r=>({key:r.period,value:r.margin})):s.years.map(r=>({key:String(r.year),value:valid(r.year)&&r.days/r.calendar>=.99?r[metric]:null}));
    for(const point of points){
      const row=chart.get(point.key)??{label:point.key};row[s.zone]=point.value;chart.set(point.key,row);
    }
  }
  // Preserve gaps rather than drawing a trend through missing calendar periods.
  const keys=Array.from(chart.keys()).sort();
  if(keys.length>1){
    const first=keys[0],last=keys[keys.length-1];
    let y=+first.slice(0,4), m=rolling?+first.slice(5,7):1;
    while(y<=+last.slice(0,4)){
      const key=rolling?y+'-'+String(m).padStart(2,'0'):String(y);
      if(key>last)break;
      if(!chart.has(key))chart.set(key,{label:key});
      if(!rolling||++m>12){m=1;y++;}
    }
  }
  const lines=Array.from(chart.values()).sort((a,b)=>String(a.label).localeCompare(String(b.label)));
  const batch=benchmark?.config;
  return <div className="space-y-4">
    {external&&available&&<section className="size-panel space-y-3">
      <div className="row-line"><h2>Compare day-ahead markets</h2><button className="text-action" onClick={()=>edit({...query,start:thisYear-10,end:thisYear-1})}>Last 10 closed years</button></div>
      <p className="sub">Independent of the study dates. Applies the completed battery settings to built-in day-ahead history, with no intraday stages. Uses annual batches and keeps summary results.</p>
      <form className="space-y-3" onSubmit={e=>{e.preventDefault();start(query);}}>
        <div className="flex flex-wrap gap-2">{zones.map(z=><button type="button" className="size-chip" key={z} aria-pressed={query.zones.includes(z)} onClick={()=>edit({...query,zones:query.zones.includes(z)?query.zones.filter(k=>k!==z):[...query.zones,z]})}>{z}</button>)}</div>
        <div className="offer-entry">{(['start','end'] as const).map(k=><label key={k}>{k==='start'?'First year':'Last year'}
          <input required type="number" min={2016} max={thisYear} value={query[k]||''} onChange={e=>edit({...query,[k]:+e.target.value})}/></label>)}
          <label>Coverage<select value={query.matched?'matched':'all'} onChange={e=>edit({...query,matched:e.target.value==='matched'})}><option value="matched">Common dates</option><option value="all">Each market’s dates</option></select></label>
          <label>Reduce spreads %<input type="number" step="any" min={0} max={100} required value={Number.isFinite(query.compression)?query.compression:''} onChange={e=>edit({...query,compression:e.target.valueAsNumber})}/></label>
          <button className="primary-action" disabled={running||!query.zones.length||query.start>query.end}>{running?'Calculation running…':'Run benchmark'}</button>
        </div>
        <p className="sub">{query.start<=query.end&&query.start>=2016&&<>Up to {((query.end-query.start+1)*366*count*query.zones.length*(query.compression?2:1)).toLocaleString()} battery-days · </>}A positive spread reduction adds a second optimisation around each daily mean. Large batches can take hours. A completed run replaces this comparison. Save a copy first to keep both.</p>
      </form>
      {batch&&<p><b>Completed</b> · {batch.zones.join(' / ')} · {batch.start}–{batch.end} · {batch.matched?'Common dates':'Independent coverage · compare with care'} · {batch.compression}% spread reduction</p>}
    </section>}
    {external&&benchmark&&<details className="size-panel" open={!series?.length}><summary>Price coverage and source revisions</summary>
      <div className="overflow-auto"><table className="case-table"><thead><tr>{['Market','Year','Eligible','Compared','Calendar','Revision','Boundary'].map(v=><th key={v}>{v}</th>)}</tr></thead>
        <tbody>{benchmark.coverage.map(c=><tr key={c.zone+c.year}><th>{c.zone}</th><td>{c.year}</td><td>{c.available}</td><td>{c.days}</td><td>{c.calendar}</td><td>{c.revision}</td><td>{c.split?'Pre-split dates excluded':'—'}</td></tr>)}</tbody></table></div></details>}
    {!selected.length?(!external||benchmark?<p role="status">{series?'No eligible dates for these markets. Check coverage or use independent dates.':'Reading observations…'}</p>:null):
    <>
      <section className="size-panel space-y-3">
        <div className="row-line"><h2>{rolling?'Rolling 12-month margin · €':'Historical range'}</h2>
          <div className="flex gap-2 flex-wrap">
            <select aria-label="Historical duration" value={duration} onChange={e=>select(+e.target.value)}>{durations.map(v=><option key={v} value={v}>{+v.toFixed(5)} h</option>)}</select>
            <select aria-label="Historical measure" value={rolling?'rolling':metric} onChange={e=>{roll(e.target.value==='rolling');if(e.target.value!=='rolling')set(e.target.value as typeof metric);}}>
              {Object.entries(metrics).filter(([k])=>k!=='compressed'||external&&batch?.compression).map(([v,label])=><option key={v} value={v}>{label}</option>)}
              <option value="rolling">Rolling 12 months</option>
            </select>
            {!rolling&&<button className="size-chip" aria-pressed={omit} onClick={()=>skip(!omit)}>Exclude 2021–22</button>}
          </div></div>
        <p className="sub">Only windows with ≥99% calendar coverage enter the chart and statistics. The table retains partial periods. No extrapolation. Negative-price exposure measures margin on days with any negative day-ahead price.</p>
        {!rolling&&metric==='extra'&&<p className="sub">Select a larger duration and enter life and discount in Investment. The ceiling assumes unchanged annual OPEX.</p>}
        {lines.some(l=>selected.some(s=>l[s.zone]!=null))?<Expand title="Historical comparison">
          <ResponsiveContainer width="100%" height={248}><LineChart data={lines} margin={{right:30,top:15}}>
            <XAxis dataKey="label" tick={chartTick} minTickGap={25}/><YAxis tickFormatter={compact} width={66} tick={chartTick}/>
            <CartesianGrid vertical={false} stroke="#dce6ef"/><Tooltip contentStyle={tip} formatter={v=>euro(Number(v))}/>
            {selected.map((s,i)=><Line key={s.zone} name={s.zone} dataKey={s.zone} stroke={colors[i]} strokeWidth={2.6} dot={{r:3}} isAnimationActive={false}/>)}
          </LineChart></ResponsiveContainer>
        </Expand>:<p className="notice">No qualifying complete windows for this measure. Partial observations are listed below.</p>}
        {rolling?<div className="keyline">{selected.map((s,i)=><span key={s.zone}><i style={{background:colors[i]}}/>{s.zone}</span>)}</div>:
        <div className="overflow-auto"><table className="case-table"><thead><tr>{['Market','Years','Minimum','Median','Maximum','Std. deviation'].map(k=><th key={k}>{k}</th>)}</tr></thead>
          <tbody>{stats.map(({zone,stat},i)=><tr key={zone}><th style={{color:colors[i]}}>● {zone}</th><td>{stat?.count??0}</td><td>{fmt(stat?.min??null)}</td><td>{fmt(stat?.median??null)}</td><td>{fmt(stat?.max??null)}</td><td>{fmt(stat?.deviation??null)}</td></tr>)}</tbody></table></div>}
      </section>
      <section className="size-panel"><h2>Annual evidence · {selected[0].mw} MW · {selected[0].mwh} MWh</h2>
        <div className="overflow-auto"><table className="case-table"><thead><tr>{['Zone','Year','Days','Margin €','€/MW','€/MWh','Cycles','Negative h','Negative days €','Excl. top 10 €','Reduced €','Limit €/kWh'].map(k=><th key={k}>{k}</th>)}</tr></thead>
        <tbody>{selected.flatMap(s=>s.years.filter(r=>rolling||valid(r.year)).map(r=><tr key={s.zone+r.year}><th>{s.zone}</th><td>{r.year}</td><td>{r.days}/{r.calendar}{r.days/r.calendar<.99?' · partial':''}</td>
          <td>{money(r.margin)}</td><td>{money(r.perMW)}</td><td>{money(r.perMWh)}</td><td>{r.cycles.toFixed(1)}</td><td>{r.negativeHours??'—'}</td>
          <td>{money(r.negativeDayMargin)}</td><td>{money(r.noTopTen)}</td><td>{money(r.compressed)}</td><td>{fmt(r.extra)}</td></tr>))}</tbody></table></div>
        <p className="sub">Margins include wear. Reduced € uses the selected spread stress when run. Limit is the maximum price for each kWh added above the previous tested size. A dash means unavailable.</p>
      </section>
    </>}
  </div>;
}
