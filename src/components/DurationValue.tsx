import {useState} from 'react';
import {Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis, ReferenceLine} from 'recharts';
import type {Assessment, Scenario, StressCase, Costs} from '../types';
import {hours, money, shockLabel} from '../lib/screen';
import {euro,chartTick,compact,tip} from '../lib/format';
import {Expand} from './StudyTools';
import {annualStats} from '../lib/workspace';

const number=(n?:number|null)=>n==null?'—':n.toLocaleString('en-GB',{maximumFractionDigits:2});
const currency=(n?:number|null)=>n==null?'—':euro(n);
const usageFields=[
  ['hours','Internal h'],['internalMWh','Usable MWh'],['gridMWh','AC MWh'],['gridHours','AC h'],
  ['soc25','≥25%'],['soc50','≥50%'],['soc75','≥75%'],['soc100','Full'],['flatDays','Zero gain'],
  ['chargeHours','Max charge h'],['dischargeHours','Max discharge h'],['throughput','Discharged MWh'],
  ['extraThroughput','Extra MWh'],['cycles','Cycles'],['buy','Buy €/MWh'],['sell','Sell €/MWh']
] as const;
const measures={cycles:'Full cycles',throughput:'Internal discharge · MWh',soc100:'Days full',flatDays:'Days with zero gain',buy:'Mean buy · €/MWh',sell:'Mean sell · €/MWh'};
export function DurationValue({data,good,inspect,invest,chosen,pick}:{chosen:number;pick:(i:number)=>void;data?:Assessment;good:Scenario[];inspect:(i:number)=>void;invest:()=>void}){
  const [metric,set]=useState<keyof typeof measures>('cycles');

  if(!data)return <p role="status">Reading completed sizes…</p>;
  const rows=data.value;
  const item=rows[chosen];
  const render=(key:'margin'|'marginal'|keyof typeof measures,title:string,bar=false)=>{
    const Chart=bar?BarChart:LineChart;
    return <section className="size-panel min-w-0">
      <div className="row-line"><h2>{title}</h2>
      {key!=='margin'&&key!=='marginal'&&<select aria-label="Utilisation metric" value={metric} onChange={e=>set(e.target.value as typeof metric)}>
        {Object.entries(measures).map(([v,label])=><option key={v} value={v}>{label}</option>)}</select>}</div>
      <Expand title={title}><ResponsiveContainer width="100%" height={236}>
        <Chart data={rows} syncId="duration" margin={{right:12,top:15}} onClick={s=>{
          const i=rows.findIndex(r=>r.hours===Number(s.activeLabel));if(i>=0)pick(i);
        }} style={{cursor:'pointer'}}>
          <CartesianGrid vertical={false} stroke="#dce6ef"/><XAxis dataKey="hours" tick={chartTick} tickFormatter={v=>number(v)+'h'}/>
          <YAxis tick={chartTick} tickFormatter={compact} width={62}/>
          <Tooltip contentStyle={tip} labelFormatter={v=>v+' h'} formatter={v=>[number(Number(v)),key==='margin'?'EUR':key==='marginal'?'EUR / added MWh':measures[metric]]}/>
          <ReferenceLine x={item.hours} stroke="#64829e" strokeDasharray="4 4"/>
          {bar?<Bar dataKey={key} fill="#126d90" maxBarSize={62} isAnimationActive={false}/>:
            <Line dataKey={key} strokeWidth={2.8} stroke="#07539c" dot={{r:3}} isAnimationActive={false}/>}
        </Chart>
      </ResponsiveContainer></Expand>
    </section>;
  };
  return <div className="space-y-4">
    <div className="row-line"><div className="flex items-center gap-3"><h2>Value by duration</h2>
      <select aria-label="Inspect duration" value={chosen} onChange={e=>pick(+e.target.value)}>
        {good.map((s,i)=><option key={i} value={i}>{hours(s)}</option>)}</select></div>
      <button className="text-action" onClick={()=>inspect(chosen)}>Inspect dispatch →</button></div>
    <div className="metrics">{[['Margin after wear',money(item.margin)],['Gain vs '+(chosen?hours(good[chosen-1]):'no battery'),money(item.addedMargin)],
      ['Per extra MWh',money(item.marginal)],['AC delivery within limits',number(item.gridMWh)+' MWh · '+number(item.gridHours)+' h']].map(([label,v])=>
        <div key={label}><span>{label}</span><strong>{v}</strong></div>)}</div>
    <div className="insight-grid">{render('margin','Total margin after wear · €')}{render('marginal','Marginal value · €/added MWh',true)}</div>
    <p className="sub">Select a point to inspect a size. Each step uses the previous successful size, starting from zero. Values are totals for {item.days} eligible days.</p>
    {render(metric,'Utilisation and trading prices')}
    <section className="size-panel"><div className="row-line"><h2>How much storage was used?</h2>
      <button className="text-action" onClick={invest}>Test investment ceilings →</button></div>
      <p className="sub my-2">SOC columns count days reaching each threshold. Zero gain counts days with less than half a cent of absolute change. Discharge and extra throughput use internal MWh.</p>
      <div className="overflow-auto"><table className="case-table"><thead><tr>{usageFields.map(([k,label])=><th key={k}>{label}</th>)}</tr></thead>
        <tbody>{rows.map((r,i)=><tr className={chosen===i?'emphasis':''} key={i}>{usageFields.map(([key],j)=>j?<td key={key}>{number(r[key])}</td>:
          <th key={key}><button className="text-action" onClick={()=>pick(i)}>{number(r.hours)} h</button></th>)}</tr>)}</tbody></table></div>
      <p className="sub mt-3">Internal usable energy ÷ grid power gives the model duration. Deliverable AC energy assumes symmetric losses between the selected maximum and minimum charge. Equivalent AC hours exclude auxiliary loads and time discretisation. Verify nominal DC, usable energy and end-of-life guarantees separately.</p>
    </section>
  </div>;
}

export function Thresholds({data,good,tests,costs}:{data:Assessment;good:Scenario[];tests:StressCase[];costs:Costs}){
  const [reference,set]=useState('');
  const [supplier,choose]=useState('');
  const names=[...new Set(data.offers.map(q=>q.supplier))];
  const active=names.includes(supplier)?supplier:names[0];
  const ref=reference!==''?Number(reference):costs.mode==='parametric'?costs.energy:null;
  const chart=data.base.rows.map((r,i)=>{
    const past=annualStats(data.history[i].years.flatMap(y=>y.extra===null?[]:[y.extra]));
    const values=[r.extra,...data.tests.map(t=>t.rows[i].extra)].filter((v):v is number=>v!=null);
    const bid=data.offers.find(q=>q.supplier===active&&q.index===r.index);
    return {duration:hours(good[i]),total:r.maxCapex,added:r.maxAdded,ceiling:r.extra,
      low:values.length?Math.min(...values):null,high:values.length?Math.max(...values):null,
      past,quote:bid&&bid.fromMWh===good[i-1]?.battery.capacityMWh?bid.addedUnit:null};
  });
  return <section className="size-panel space-y-3">
    <div className="row-line"><h2>What is the next step worth?</h2>
      <div className="flex flex-wrap items-center gap-2">
        {!!names.length&&<select aria-label="Supplier reference" value={active} onChange={e=>choose(e.target.value)}>{names.map(n=><option key={n}>{n}</option>)}</select>}
        <label className="sub">Reference €/added kWh <input type="number" step="any" min={0} style={{width:98}} value={reference} placeholder={ref==null?'Optional':String(ref)} onChange={e=>set(e.target.value)}/></label>
      </div></div>
    <p className="sub">Maximum incremental investment after capacity OPEX, assuming the same fixed OPEX, life and availability. Each ceiling repeats this period’s operating conditions. {data.base.years<.99?'Short-period illustration only. ':''}Negative limits indicate a shortfall.</p>
    {chart.length>1&&<Expand title="Incremental ceiling · €/kWh">
      <ResponsiveContainer width="100%" height={238}><LineChart data={chart.slice(1)} margin={{right:20,top:10}}>
        <CartesianGrid vertical={false} stroke="#dce6ef"/><XAxis dataKey="duration" tick={chartTick}/><YAxis tick={chartTick} tickFormatter={compact}/>
        <Tooltip contentStyle={tip} formatter={v=>currency(Number(v))}/>
        {ref!=null&&<ReferenceLine y={ref} ifOverflow="extendDomain" stroke="#ad5426" strokeDasharray="5 3" label={'€'+ref}/>}
        {tests.length>0&&['low','high'].map(k=><Line key={k} dataKey={k} name={'Tested '+k} stroke="#126d90" strokeDasharray="4 3" isAnimationActive={false}/>)}
        <Line dataKey="ceiling" name="Ceiling €/kWh" stroke="#002c5f" strokeWidth={3} isAnimationActive={false}/>
        {active&&<Line dataKey="quote" name={active} stroke="#13746d" strokeWidth={2} isAnimationActive={false}/>}
      </LineChart></ResponsiveContainer>
      <p className="sub">Navy · base ceiling {tests.length>0?' · Light blue · range including stress tests':''}{active?' · Teal · '+active+' adjacent quote premiums':''}{ref!=null?' · Orange · cost reference':''}</p>
    </Expand>}
    <div className="overflow-auto"><table className="case-table"><thead><tr><th>Step</th><th>Total limit €</th><th>Extra limit €</th><th>€/extra kWh</th><th>Annual min / median / max</th></tr></thead>
      <tbody>{chart.map((r,i)=><tr key={i}><th>{i?hours(good[i-1])+' → ':''}{r.duration}</th><td>{money(r.total)}</td><td>{i?money(r.added):'—'}</td>
        <td>{currency(r.ceiling)}</td><td>{r.past?[r.past.min,r.past.median,r.past.max].map(number).join(' / '):'—'}</td></tr>)}</tbody></table></div>
    {!!tests.length&&good.length>1&&<details><summary>Thresholds under each stress · €/added kWh</summary><div className="overflow-auto"><table className="case-table">
      <thead><tr><th>Case</th>{chart.slice(1).map(r=><th key={r.duration}>To {r.duration}</th>)}</tr></thead>
      <tbody>{tests.map((t,i)=><tr key={t.id}><th>{shockLabel(t.shock)}</th>{data.tests[i].rows.slice(1).map(r=><td key={r.index}>{currency(r.extra)}</td>)}</tr>)}</tbody></table></div></details>}
  </section>;
}
