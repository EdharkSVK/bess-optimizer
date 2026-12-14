import {useContext} from 'react';
import {Sources} from '../lib/sources';
import {marketColors} from '../types';
import {useState} from 'react';
import {Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis} from 'recharts';
import {chartTick,compact,dateLabel,euro,tip} from '../lib/format';
import type {useAnalysis} from '../lib/useAnalysis';
import type {Coverage,ReserveResult,Scenario,Service} from '../types';

const labels={up:'aFRR+',down:'aFRR−',fcr:'FCR'};
const products:Service[]=['up','down','fcr'];
const template='datetime,minutes,up_eur_mw_h,down_eur_mw_h,fcr_eur_mw_h,up_fraction,down_fraction,up_eur_mwh,down_eur_mwh,up_activated_mw,down_activated_mw,up_procured_mw,down_procured_mw\n';
type Props={sizes:Scenario[];initial:number;coverage:Coverage;analysis:ReturnType<typeof useAnalysis>;result?:ReserveResult};

export default function Reserves({sizes,initial,coverage,analysis,result}:Props){
  const cfg=result?.config;
  const dates=sizes[0].daily.map(d=>d.date);
  const last=dates[dates.length-1];
  const cz=useContext(Sources).reserves&&coverage.timezone==='Europe/Prague'&&(!coverage.desk||coverage.desk.zone==='CZ')&&last>='2025-09-04';
  const [source,setSource]=useState(cz?(cfg?.source??(coverage.desk?'cz':'csv')):'csv');
  const [index,pick]=useState(cfg?.index??initial);
  const [services,select]=useState<Service[]>(cfg?.services??['up','down']);
  const [minutes,block]=useState(cfg?.blockMinutes??240);
  const [start,from]=useState(cfg?.start??dates[Math.max(0,dates.length-7)]);
  const [end,to]=useState(cfg?.end??last);
  const [calls,activate]=useState(cfg?.calls??true);
  const [files,upload]=useState<File[]>([]);
  const publicData=source==='cz';
  const afrr=services.some(k=>k!=='fcr');
  const first=publicData&&dates[0]<'2025-09-04'?'2025-09-04':dates[0];
  const valid=start>=first&&start<=end&&end<=last&&Date.parse(end)-Date.parse(start)<366*86400000;
  const settings={index,start,end,services,calls:calls&&afrr,source,blockMinutes:publicData?240:minutes};
  function run(){
    const form=new FormData();
    form.append('config',JSON.stringify(settings));
    if(!publicData) files.forEach(f=>form.append('files',f));
    void analysis.reserve(form);
  }
  if(!coverage.markets.includes('daa')||sizes[0].battery.maxPowerMW<1)
    return <section className="size-panel">Reserves require a day-ahead price series and at least 1 MW. Edit inputs to calculate a compatible study.</section>;
  return <div className="space-y-4 reserve-study">
    <section className="size-panel space-y-3">
      <div className="row-line"><h2>Day-ahead + reserves</h2><span className="history-tag">Perfect foresight · 15 min dispatch</span></div>
      <div className="reserve-controls">
        <label>Reserve data<select value={source} onChange={e=>{const live=e.target.value==='cz';setSource(live?'cz':'csv');
          if(live&&start<'2025-09-04'){from('2025-09-04');to(last);}}}>
          {cz&&<option value="cz">CZ · ČEPS + ENTSO-E</option>}<option value="csv">Upload CSV</option></select></label>
        <label>Battery<select value={index} onChange={e=>pick(+e.target.value)}>{sizes.map(s=>
          <option value={s.index} key={s.index}>{s.battery.maxPowerMW} MW · {s.battery.capacityMWh} MWh</option>)}</select></label>
        <label>From<input type="date" min={first} max={last} value={start} onChange={e=>from(e.target.value)}/></label>
        <label>Through<input type="date" min={start} max={last} value={end} onChange={e=>to(e.target.value)}/></label>
        {!publicData&&<label>Commitment<select value={minutes} onChange={e=>block(+e.target.value)}>
          {[15,30,60,120,240].map(n=><option key={n} value={n}>{n} min</option>)}</select></label>}
      </div>
      <div className="flex items-center flex-wrap gap-2">
        {products.map(k=><button key={k} className="size-chip" aria-pressed={services.includes(k)}
          onClick={()=>select(services.includes(k)?services.filter(x=>x!==k):[...services,k])}>{labels[k]}</button>)}
        {afrr&&<select aria-label="aFRR activation" value={calls?'calls':'fees'} onChange={e=>activate(e.target.value==='calls')}>
          <option value="calls">{publicData?'With system activation proxy':'With supplied activation'}</option>
          <option value="fees">Capacity only · no calls</option></select>}
        <button className="primary-action ml-auto" onClick={run} disabled={!valid||!services.length||analysis.actions.running||(!publicData&&!files.length)}>Run reserve backtest</button>
      </div>
      {publicData?<p className="sub">Czech day-ahead prices only · 4-hour awards at published daily procurement prices.
        {afrr&&calls&&' ČEPS minute activation divided by daily contracted MW, capped at 100%. Indicative prices and system calls approximate a battery’s exposure.'}</p>:
        <div className="space-y-2">
          <div className="flex flex-wrap gap-3 items-center"><input type="file" aria-label="Reserve CSV files" multiple accept=".csv" onChange={e=>upload(Array.from(e.target.files??[]))}/>
            <a className="underline" href={'data:text/csv;charset=utf-8,'+encodeURIComponent(template)} download="reserve-inputs.csv">Download CSV header</a></div>
          <details><summary>File format and units</summary><p className="sub">Use one or more files. Include datetime (interval start, e.g. 2025-12-01T00:00:00+01:00), minutes (1–1440) and the relevant columns from the template.
            Supply capacity in €/MW/h. For calls, include the activated fraction of awarded MW (0–1) and the signed energy price in €/MWh for each direction. Instead of fractions, supply absolute activated MW and procured MW together. Their ratio is capped at 100%. Positive downward prices cost money. Blank cells mean unavailable. Overlapping values are rejected.</p></details>
        </div>}
      {!valid&&<p role="alert">Choose up to 366 calendar days between {first} and {last}.</p>}
      <p className="sub">1 MW bids · 50% start and end charge each day · {coverage.timezone}. FCR earns one symmetric fee with no activation energy. Save a copy before replacing a result.</p>
    </section>
    {result&&<Output key={result.id} r={result} analysis={analysis}/>}
  </div>;
}

function Output({r,analysis}:{r:ReserveResult;analysis:Props['analysis']}){
  const t=r.totals, c=r.config;
  const [day,change]=useState(r.daily[0].date);
  const [mode,show]=useState('dispatch');
  const points=r.rows.filter(p=>p.datetime.startsWith(day)).map(p=>({...p,time:p.datetime.slice(11,16)}));
  const peak=r.daily.reduce((best,d)=>d.callEffectEUR>best.callEffectEUR?d:best);
  const incomplete=c.services.some(k=>r.coverage[k]!==r.blocks);
  const metrics=[['Day-ahead alone',t.baseEUR],['With reserves',t.marginEUR],['Net uplift',t.upliftEUR],['Forgone arbitrage',t.opportunityEUR]] as const;
  const series=mode==='dispatch'?[['scheduledMW','Day-ahead','#74adce'],['actualMW','Physical','#002c5f']]:
    [['upMW','aFRR+',marketColors.up],['downMW','aFRR−',marketColors.down],['fcrMW','FCR',marketColors.fcr]];
  return <>
    <section className="size-panel space-y-3">
      <div className="row-line"><h2>Last result · {r.battery.maxPowerMW} MW / {r.battery.capacityMWh} MWh</h2>
        <button className="outline-action" disabled={analysis.exporting||!analysis.valid} onClick={analysis.download}>Full study Excel</button></div>
      <p>{dateLabel(c.start)} – {dateLabel(c.end)} · {r.daily.length} days · {c.source==='cz'?'CZ public data':'CSV'} · {c.calls?'With aFRR calls':'Capacity only'} · {c.blockMinutes} min blocks</p>
      <div className="metrics">{metrics.map(([label,value])=><div key={label}><span>{label}</span><strong>{euro(value)}</strong></div>)}</div>
      <p>Capacity fees <b>{euro(t.capacityEUR)}</b> + net call effect <b>{euro(t.callEffectEUR)}</b> − forgone arbitrage <b>{euro(t.opportunityEUR)}</b> = <b>{euro(t.upliftEUR)}</b></p>
      <p className="sub">Forgone arbitrage compares day-ahead margin after wear with the same battery holding the awarded MW without calls. The net call effect includes energy settlement ({euro(t.activationEUR)}), changes to trading and wear.</p>
      <div className="flex flex-wrap gap-4">{c.services.map(k=><span key={k}><b>{labels[k]} · {euro(k==='up'?t.upFee:k==='down'?t.downFee:t.fcrFee)}</b> · {r.coverage[k]}/{r.blocks} blocks available</span>)}</div>
      {(incomplete||r.excludedDays>0)&&<p role="alert">Partial coverage · {r.excludedDays} calendar days excluded. Blocks missing any required observation are unavailable for that product. Day-ahead trading continues on included days.</p>}
      {c.calls&&<div className="sub space-y-1">
        <p>With the same awards and no calls, margin would be <b>{euro(t.baseEUR-t.opportunityEUR+t.capacityEUR)}</b> after reoptimising day-ahead trades.</p>
        {r.daily.length>1&&peak.callEffectEUR>.01&&<p>Largest net call benefit · <button className="underline" onClick={()=>{change(peak.date);document.getElementById('reserve-detail')?.scrollIntoView({block:'center'});}}>{dateLabel(peak.date)}</button> · {euro(peak.callEffectEUR)}{t.callEffectEUR>.01?' ('+(100*peak.callEffectEUR/t.callEffectEUR).toFixed(1)+'% of net call effect)':''}</p>}
      </div>}
      <details><summary>Assumptions, settlement and data sources</summary>
        <p>Day-ahead {euro(t.dayAheadEUR)} · calls {euro(t.activationEUR)} · wear {euro(t.wearEUR)} · {compact(t.cycles)} cycles</p>
        {[...r.method,...r.sources].map((s,i)=><p key={i} className="sub break-all">{s}</p>)}</details>
    </section>
    <section className="size-panel space-y-3">
      <h2>Daily change in margin · €</h2>
      <ResponsiveContainer width="100%" height={225}>
        <BarChart data={r.daily.map(d=>({...d,cost:-d.opportunityEUR}))} stackOffset="sign" onClick={s=>{if(s.activeLabel)change(String(s.activeLabel));}}>
          <CartesianGrid vertical={false} stroke="#dde7ef"/><XAxis dataKey="date" tick={chartTick} minTickGap={32}/>
          <YAxis tick={chartTick} tickFormatter={compact}/><Tooltip contentStyle={tip} formatter={v=>euro(Number(v))}/><Legend/>
          <Bar dataKey="capacityEUR" name="Fees" fill="#155cb4" stackId="a" maxBarSize={40}/>
          <Bar dataKey="callEffectEUR" name="Net call effect" stackId="a" fill="#56afc7"/>
          <Bar dataKey="cost" name="Forgone arbitrage" stackId="a" fill="#cb8520"/>
        </BarChart>
      </ResponsiveContainer>
      <div className="row-line" id="reserve-detail"><h2>Quarter-hour detail</h2><div className="flex flex-wrap gap-2">
        <select aria-label="Reserve day" value={day} onChange={e=>change(e.target.value)}>{r.daily.map(d=><option key={d.date} value={d.date}>{dateLabel(d.date)}</option>)}</select>
        <select aria-label="Reserve detail" value={mode} onChange={e=>show(e.target.value)}><option value="dispatch">Dispatch</option><option value="bids">Awarded MW</option></select></div></div>
      <ResponsiveContainer width="100%" height={255}>
        <LineChart data={points}>
          <CartesianGrid vertical={false} stroke="#dde7ef"/><XAxis dataKey="time" tick={chartTick} minTickGap={28}/>
          <YAxis tick={chartTick} tickFormatter={compact} unit=" MW"/><YAxis yAxisId="soc" orientation="right" tick={chartTick} domain={[0,r.battery.capacityMWh]} unit=" MWh" width={76}/>
          <Tooltip contentStyle={tip} formatter={(v,n)=>Number(v).toFixed(3)+(n==='Stored energy'?' MWh':' MW')}/><Legend/>
          {series.map(([key,name,color],i)=><Line key={key} type="stepAfter" dataKey={key} name={name} stroke={color} strokeWidth={i?2:3} dot={false} isAnimationActive={false}/>)}
          <Line yAxisId="soc" dataKey="socEnd" name="Stored energy" stroke="#8865ad" strokeDasharray="4 3" dot={false} isAnimationActive={false}/>
        </LineChart>
      </ResponsiveContainer>
      <p className="sub">Positive MW means export. Stored energy is measured at the end of each interval. Select a daily bar to inspect its dispatch.</p>
    </section>
  </>;
}
