import { useState, useEffect } from 'react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Play, X } from 'lucide-react';
import type { Assessment, Market, OptimizationResult, Scenario, Service, Shock, ShockKind, StressCase, StudyPreview } from '../types';
import { request } from '../lib/api';
import { chartTick, dateLabel, euro, percent, tip } from '../lib/format';
import { exposure, hours, money, shockLabel, shocks } from '../lib/screen';

export interface StressActions {
  running:boolean; start:(tests:Shock[])=>void; remove:(id:string)=>void;
}
const kinds=Object.keys(shocks) as ShockKind[];
const ratio=(x:number|null)=>x===null?'—':percent(x);

type TraceDate={stressDate:string;setStressDate:(v:string)=>void};
function Trace({url,scenario,variant,test,markets,stressDate,setStressDate}:TraceDate & {url:string;scenario:Scenario;variant:Scenario;test:StressCase;markets:Market[]}){
  const [market,setMarket]=useState(markets[0]);
  const [details,load]=useState<OptimizationResult[]>();
  const [error,warn]=useState('');
  useEffect(()=>{
    const controller=new AbortController();
    Promise.all([url+'/detail/',url+'/stress/'+test.id+'/'].map(prefix=>
      request<OptimizationResult>(prefix+scenario.index,{signal:controller.signal})))
      .then(data=>{if(!controller.signal.aborted)load(data);}).catch(e=>{if(!controller.signal.aborted)warn(e.message);});
    return ()=>controller.abort();
  },[url,scenario.index,test.id]);
  const ranked=scenario.daily.map((d,i)=>({i,date:d.date,delta:variant.daily[i].wearAdjustedMargin-d.wearAdjustedMargin}))
    .sort((a,b)=>Math.abs(b.delta)-Math.abs(a.delta));
  const day=Math.max(0,ranked.findIndex(d=>d.date===stressDate));
  const index=ranked[day].i;
  const [original,changed]=details?.map(d=>d.daily.find(v=>v.date===ranked[day].date))??[];
  const rate=test.shock.kind.endsWith('Fee')?test.shock.kind.replace('Fee','Rate'):null;
  const lines=original&&changed&&original.schedule.map((r,i)=>{
    const alt=changed.schedule[i];
    return {time:r.datetime.slice(11,16),price:rate?r.reserve?.[rate]:r.trades[market]!.price,stress:rate?alt.reserve?.[rate]:alt.trades[market]!.price,
      net:r.dischargeMW-r.chargeMW,stressNet:alt.dischargeMW-alt.chargeMW};
  });
  return <section className="size-panel">
    <div className="row-line"><h2>Dispatch comparison · {hours(scenario)} · {shockLabel(test.shock)}</h2>
      <div className="flex flex-wrap gap-2">
        {markets.length>1&&<select aria-label="Price market" value={market} onChange={e=>setMarket(e.target.value as Market)}>
          {markets.map(m=><option key={m} value={m}>{m.toUpperCase()}</option>)}</select>}
        <select aria-label="Inspect stress day" value={day} onChange={e=>setStressDate(ranked[+e.target.value].date)}>
          {ranked.map((d,i)=><option key={d.i} value={i}>{dateLabel(d.date)} · {euro(d.delta)}</option>)}</select>
      </div>
    </div>
    <p className="sub">Days ordered by absolute change in margin after wear. Positive MW discharges to grid. Negative MW charges the battery.</p>
    <div className="keyline"><span><i style={{background:'#002c5f'}}/>Historical · {euro(scenario.daily[index].wearAdjustedMargin)}</span>
      <span><i style={{background:'#008cb6'}}/>Stress · {euro(variant.daily[index].wearAdjustedMargin)}</span></div>
    {error?<p role="alert">{error}</p>:!lines?<p role="status">Loading both schedules…</p>:
      <div className="insight-grid mt-3">{([[rate?'Capacity · €/MW/h':'Price · €/MWh','price','stress'],['Net grid power · MW','net','stressNet']] as const).map(([title,a,b])=>
        <div key={a} className="min-w-0"><h3>{title}</h3>
          <ResponsiveContainer width="100%" height={194}><LineChart data={lines} syncId="stress-day" margin={{right:20,top:10}}>
            <CartesianGrid vertical={false} stroke="#e1e9f1"/><XAxis dataKey="time" tick={chartTick} minTickGap={23}/>
            <YAxis tick={chartTick} width={49}/><Tooltip contentStyle={tip} formatter={v=>Number(v).toFixed(2)}/>
            <Line dataKey={a} name="Historical" type="stepAfter" stroke="#002c5f" strokeWidth={2.5} dot={false} isAnimationActive={false}/>
            <Line dataKey={b} name="Stress" type="stepAfter" stroke="#008cb6" strokeDasharray="5 3" strokeWidth={2.5} dot={false} isAnimationActive={false}/>
          </LineChart></ResponsiveContainer>
        </div>)}</div>}
  </section>;
}

export default function StressTests({services=[],good,tests,url,study,financial,actions,illustrative,selected,active,focus,n,setN,increment,setIncrement,stressDate,setStressDate}:TraceDate & {
  services?:Service[];selected:number;active:string;focus:(v:string)=>void;n:number;setN:(v:number)=>void;increment:boolean;setIncrement:(v:boolean)=>void;
  good:Scenario[];tests:StressCase[];url:string;study:StudyPreview;financial?:Assessment;actions:StressActions;illustrative:boolean
}){
  const [checked,check]=useState<ShockKind[]>(['floor','compress']);
  const [values,set]=useState<Record<string,number>>(()=>Object.fromEntries(kinds.map(k=>[k,shocks[k][2]])));
  const [removeId,confirm]=useState('');
  const pending=checked.map(kind=>({kind,value:values[kind]})).filter(t=>!tests.some(s=>s.shock.kind===t.kind&&s.shock.value===t.value));
  const test=tests.find(t=>t.id===active)??tests.at(-1);
  const size=good[selected], small=good[selected-1];
  const risk=exposure(size,increment?small:undefined,study.prices,n);
  const max=Math.max(.01,...[good,...tests.map(t=>t.scenarios)].map(s=>Math.abs(s[selected].wearAdjustedMargin)));
  return <>
    <div className="case-layout">
      <section className="size-panel inputs-panel">
        <h2>Independent tests</h2>
        <p className="sub">Tests run on the full study for every size. Results below follow the selected period. Each test re-optimises the schedule independently.</p>
        <form className="shock-list" onSubmit={e=>{e.preventDefault();focus('');actions.start(pending);}}>
          {kinds.filter(k=>!k.endsWith('Fee')||services.some(v=>k===v+'Fee')).map(k=>{
            const [label,unit,,upper]=shocks[k];
            const done=tests.some(t=>t.shock.kind===k&&t.shock.value===values[k]);
            return <div key={k} className="shock-field">
              <label><input type="checkbox" checked={checked.includes(k)} onChange={e=>check(e.target.checked?[...checked,k]:checked.filter(v=>v!==k))}/>{label}</label>
              <input aria-label={label+' value'} disabled={k==='floor'} type="number" step="any" min={k==='efficiency'?0.001:0} max={upper}
                value={Number.isFinite(values[k])?values[k]:''} required={checked.includes(k)} onChange={e=>{
                  set({...values,[k]:e.target.valueAsNumber}); if(!checked.includes(k))check([...checked,k]);
                }}/>
              <span>{unit}{done?' ✓':''}</span>
            </div>;
          })}
          <button type="submit" className="primary-action w-full" disabled={actions.running||!pending.length||pending.length+tests.length>12}>
            <Play size={14}/>{actions.running?'Calculating…':pending.length?'Run '+pending.length+' new test'+(pending.length===1?'':'s'):'Select a new test'}</button>
        </form>
        <p className="sub">{tests.length} of 12 stored in this run. ✓ Already calculated. Save a study copy to keep new results.</p>
        <details className="case-help"><summary>What changes in each test?</summary>
          <p>Floor and cap clip prices. Spread reduction moves each price towards that delivery day's time-weighted mean by the selected percentage.</p>
          <p>Wear is charged on internal discharge. Efficiency sets round-trip efficiency. Cycle limit replaces any previous daily limit. All cases retain the same eligible dates and product cadence.</p>
        </details>
      </section>
      <div className="space-y-4 min-w-0">
        <section className="size-panel">
          <div className="row-line"><h2>Margin after wear · {hours(size)}</h2></div>
          <p className="sub mt-1">Select a case to compare dispatch below. Best size ranks all tested durations after project costs.{illustrative&&' Example costs apply.'}</p>
          <div className="overflow-auto"><table className="case-table risk-table">
            <thead><tr><th>Case</th><th>Margin</th><th>Change</th><th>Net</th><th>Best size</th><th aria-label="Remove"/></tr></thead>
            <tbody>{[undefined,...tests].map((t,i)=>{
              const s=t?t.scenarios[selected]:size;
              const delta=s.wearAdjustedMargin-size.wearAdjustedMargin;
              const fin=t?financial?.tests[i-1]:financial?.base;
              const leader=fin?.rows.reduce((best,row)=>row.net!==null&&row.net>(best.net??-Infinity)?row:best);
              const leading=leader?.net==null?'—':leader.net<=0?'All ≤ €0':hours(good.find(g=>g.index===leader.index)!);
              return <tr key={t?.id??'base'} className={t&&test===t?'emphasis':''}>
                <th>{t?<button className="text-action" aria-pressed={test===t} onClick={()=>{focus(t.id);setStressDate('');}}>{shockLabel(t.shock)}</button>:'Historical'}
                  <span className="risk-strip"><i style={{width:Math.abs(s.wearAdjustedMargin)/max*100+'%',background:t?'#2696c9':'#002c5f'}}/></span></th>
                <td title={euro(s.wearAdjustedMargin)}>{money(s.wearAdjustedMargin)}</td>
                <td className={delta<-.005?'loss':''} title={euro(delta)}>{t?money(delta):'—'}</td>
                <td>{money(fin?.rows[selected].net)}</td><td>{leading}</td>
                <td>{t&&<button disabled={actions.running} aria-label={'Remove '+shockLabel(t.shock)} onClick={()=>confirm(t.id)}><X size={15}/></button>}</td>
              </tr>;
            })}</tbody></table></div>
          {removeId&&<div className="row-line mt-2"><span>Remove this test from the current run?</span>
            <button className="outline-action" onClick={()=>confirm('')}>Keep</button><button className="outline-action" onClick={()=>{actions.remove(removeId);confirm('');}}>Remove</button></div>}
          {!test&&<p className="case-tip">Run a test to see how prices, cycles and dispatch change. The historical study stays intact.</p>}
          {test&&<p className="sub mt-2">{shockLabel(test.shock)} · {test.scenarios[selected].cycles.toFixed(1)} cycles vs {size.cycles.toFixed(1)} historical · {test.cachedDays} scenario-days reused</p>}
        </section>
        <section className="size-panel">
          <div className="row-line"><h2>Reliance on exceptional days</h2>
            {small&&<select aria-label="Concentration basis" value={increment?'extra':'full'} onChange={e=>setIncrement(e.target.value==='extra')}>
              <option value="extra">{hours(small)} → {hours(size)} added margin</option><option value="full">{hours(size)} total margin</option></select>}</div>
          <div className="row-line my-2"><span className="sub">Remove the highest contributions</span>
            <div className="flex gap-1">{[10,20,30].map(v=><button key={v} disabled={v>=size.daily.length} className="size-chip" aria-pressed={v===n} onClick={()=>setN(v)}>{v} days</button>)}</div></div>
          <div className="case-verdict">
            <div><span>Historical</span><strong>{money(risk.total)}</strong></div>
            <div><span>Excluding top {n}</span><strong>{money(risk.remaining)}</strong></div>
            <div><span>Remaining / MWh{small&&increment?' added':''}</span><strong>{risk.remaining===null?'—':money(risk.remaining/(small&&increment?size.addedMWh!:size.battery.capacityMWh))}</strong></div>
          </div>
          <p className="sub">{risk.remaining===null?'Select fewer days or a longer study. ':''}This removes contributions arithmetically. It does not change dispatch.</p>
          {risk.share!==null&&<p className="case-tip">{ratio(risk.share)} of this historical margin came from {risk.count} days with negative day-ahead prices. Purchases below zero across all selected markets contributed {ratio(risk.direct)} directly.</p>}
        </section>
      </div>
    </div>
    {test&&<Trace stressDate={stressDate} setStressDate={setStressDate} key={test.id+':'+selected+':'+size.daily[0].date+':'+size.daily.length} url={url} scenario={size} variant={test.scenarios[selected]} test={test} markets={study.preview.markets}/>}
  </>;
}
