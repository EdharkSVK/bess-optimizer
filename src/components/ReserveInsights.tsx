import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { serviceLabels, type JointInfo, type Operation, type Scenario } from '../types';
import { chartTick, compact, dateLabel, euro, percent, tip } from '../lib/format';
import { hours } from '../lib/screen';

const colors={up:'#155cb4',down:'#b65b18',fcr:'#128076'};
const fmt=(n:number)=>n.toLocaleString('en-GB',{maximumFractionDigits:2});

export function ChargeLimits({value,change,disabled,valid}:{
  value:Operation;change:(v:Operation)=>void;disabled:boolean;valid:boolean
}){
  return <fieldset disabled={disabled} className="mt-4 space-y-3">
    <h3 className="font-semibold text-sm">State of charge</h3>
    <div className="grid grid-cols-3 gap-2">
      {(['minimum','target','maximum'] as const).map((key,i)=>
        <label key={key} className="text-sm">{['Min','Target','Max'][i]} %
          <input type="number" className="w-full mt-1" min={0} max={100} step="any"
            value={Number.isFinite(value[key])?value[key]:''} onChange={e=>change({...value,[key]:e.target.valueAsNumber})}/>
        </label>)}
    </div>
    {!valid&&<p role="alert" className="sub">Use 0–100%, minimum below maximum and target within limits.</p>}
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={value.carry}
      onChange={e=>change({...value,carry:e.target.checked})}/>Carry energy overnight</label>
    <p className="sub">{value.carry?'Look ahead up to 48 hours. Each continuous run begins and ends at target. Gaps reset the battery.':'Every strategy starts and ends each day at the same target.'} Limits apply to the entered capacity.</p>
  </fieldset>;
}

export function ReservePrices({info}:{info:JointInfo}){
  const [day,select]=useState('');
  const {services,blockMinutes}=info.config;
  const prices=info.prices??[];
  const daily=prices.length>1&&!day;
  const rows=prices.filter(r=>!day||r.date===day).flatMap(r=>
    Array.from({length:daily?1:1440/blockMinutes},(_,i)=>{
      const minutes=i*blockMinutes;
      const label=daily?dateLabel(r.date):new Date(minutes*60000).toISOString().slice(11,16);
      const values=services.map(k=>{
        const rates=(r[k]??[]).filter((v):v is number=>v!=null);
        const mean=rates.length?rates.reduce((a,b)=>a+b,0)/rates.length:null;
        return [k,daily?mean:r[k]?.[i]??null];
      });
      return {label,...Object.fromEntries(values)};
    }));
  const partial=services.some(k=>(info.coverage[k]??0)<.99*info.blocks);
  return <section className="size-panel space-y-3">
    <div className="row-line"><h2>Reserve prices · €/MW/h</h2>
      {prices.length>1&&<select aria-label="Reserve price day" value={day} onChange={e=>select(e.target.value)}>
        <option value="">Daily averages</option>
        {prices.map(r=><option key={r.date} value={r.date}>{dateLabel(r.date)}</option>)}
      </select>}
    </div>
    <div className="keyline">{services.map(k=><span key={k}><i style={{background:colors[k]}}/>
      <b>{serviceLabels[k]}</b> · {info.coverage[k]}/{info.blocks} blocks · {percent((info.coverage[k]??0)/info.blocks)}
    </span>)}</div>
    {rows.length>0&&<ResponsiveContainer width="100%" height={198}>
      <LineChart data={rows} margin={{top:8,right:28}}>
        <CartesianGrid vertical={false} stroke="#e1e9f1"/>
        <XAxis dataKey="label" tick={chartTick} minTickGap={30}/><YAxis tick={chartTick} width={52}/>
        <Tooltip contentStyle={tip} formatter={v=>fmt(Number(v))+' €/MW/h'}/>
        {services.map(k=><Line key={k} type={daily?'linear':'stepAfter'} dataKey={k} name={serviceLabels[k]}
          stroke={colors[k]} strokeWidth={2} dot={{r:2}} isAnimationActive={false}/>)}
      </LineChart>
    </ResponsiveContainer>}
    <p className="sub">Full study · {blockMinutes} min blocks · Only complete commitments count. {info.config.calls&&services.some(k=>k!=='fcr')&&'aFRR requires activation data. '}Missing prices are excluded from averages.</p>
    {partial&&<p className="notice" role="status">{services.some(k=>!info.coverage[k])?
      'Each selected service needs at least one complete block. Check dates, source and activation settings.':
      'Partial reserve coverage. You can compare margins. IRR and payback require at least 99% coverage per service.'}</p>}
  </section>;
}

function total(size:Scenario,key:string){
  return size.daily.reduce((sum,d)=>sum+(d.comparison?.[key]??0),0);
}

export function Strategies({info,good,size,carry}:{info:JointInfo;good:Scenario[];size:Scenario;carry:boolean}){
  const [group,select]=useState('month');
  const services=info.config.services;
  const mixed=services.includes('fcr')&&services.length>1;
  const directions=services.filter(k=>k!=='fcr');
  const afrr=directions.length===2?'aFRR ±':directions.length?serviceLabels[directions[0]]:'';
  const comparable=size.daily.every(d=>d.comparison?.opportunityEUR!=null);
  const fees=size.daily.reduce((sum,d)=>sum+(d.upFee??0)+(d.downFee??0)+(d.fcrFee??0),0);
  const booked=services.reduce((sum,k)=>sum+total(size,k+'MWhReserved'),0);
  const periods=new Map<string,{label:string;base:number;uplift:number;margin:number;days:number}>();
  for(const d of size.daily){
    const month=Number(d.date.slice(5,7));
    const key=group==='season'?['Winter','Spring','Summer','Autumn'][Math.floor(month%12/3)]:
      group==='day'?d.date:d.date.slice(0,7);
    const row=periods.get(key)??{label:group==='season'?key:dateLabel(key),base:0,uplift:0,margin:0,days:0};
    row.days++;row.base+=d.comparison?.baseEUR??0;row.uplift+=d.comparison?.upliftEUR??0;row.margin+=d.wearAdjustedMargin;
    periods.set(key,row);
  }
  return <div className="space-y-4">
    <section className="size-panel">
      <div className="row-line"><h2>Strategy comparison</h2><span className="sub">Margin after wear · {size.daily.length} {size.daily.length===1?'day':'days'} · EUR</span></div>
      <div className="overflow-auto"><table className="case-table">
        <thead><tr><th>Duration</th><th>Day-ahead</th>
          {mixed&&<><th>DA + {afrr}</th><th>DA + FCR</th></>}
          <th>DA + {mixed?'all selected':afrr||'FCR'}</th><th>Reserve uplift</th>
        </tr></thead>
        <tbody>{good.map(s=><tr key={s.index} className={s.index===size.index?'emphasis':''}>
          <th>{hours(s)}</th><td>{euro(total(s,'baseEUR'))}</td>
          {mixed&&<><td>{euro(total(s,'afrrEUR'))}</td><td>{euro(total(s,'fcrEUR'))}</td></>}
          <td>{euro(s.wearAdjustedMargin)}</td><td><strong>{euro(total(s,'upliftEUR'))}</strong></td>
        </tr>)}</tbody>
      </table></div>
      <p className="sub mt-2">Independent schedules with identical charge limits and dates. Uplift compares all selected services against day-ahead alone.
        {carry&&' Rolling windows can shift value between dates. Each strategy carries its own state of charge.'}</p>
    </section>
    <div className="insight-grid">
      <section className="size-panel space-y-3">
        <div className="row-line"><h2>What changed · {hours(size)}</h2>
          <select aria-label="Strategy grouping" value={group} onChange={e=>select(e.target.value)}>
            <option value="day">Daily</option><option value="month">Monthly</option><option value="season">Seasonal</option>
          </select>
        </div>
        <div className="keyline"><span><i style={{background:'#9cb6cf'}}/>Day-ahead only</span><span><i style={{background:'#155cb4'}}/>With reserves</span></div>
        <ResponsiveContainer width="100%" height={196}>
          <BarChart data={[...periods.values()]} margin={{right:12,top:8}}>
            <CartesianGrid vertical={false} stroke="#e1e9f1"/>
            <XAxis dataKey="label" tick={chartTick} minTickGap={20}/><YAxis width={53} tick={chartTick} tickFormatter={compact}/>
            <ReferenceLine y={0} stroke="#aabbcb"/>
            <Tooltip contentStyle={tip} formatter={v=>euro(Number(v))} labelFormatter={(v,items)=>v+' · '+items[0]?.payload.days+' days'}/>
            <Bar dataKey="base" name="Day-ahead" fill="#9cb6cf" maxBarSize={38} isAnimationActive={false}/>
            <Bar dataKey="margin" name="With reserves" fill="#155cb4" maxBarSize={38} isAnimationActive={false}/>
          </BarChart>
        </ResponsiveContainer>
        <div className="flow-totals">
          <div><span>Capacity fees</span><b>{euro(fees)}</b></div>
          {comparable?<><div><span>Net call effect</span><b>{euro(total(size,'callEffectEUR'))}</b></div>
            <div><span>Forgone arbitrage</span><b>{euro(-total(size,'opportunityEUR'))}</b></div></>:
            <div><span>Other changes</span><b>{euro(total(size,'upliftEUR')-fees)}</b></div>}
          <div><span>Uplift</span><b>{euro(total(size,'upliftEUR'))}</b></div>
        </div>
        {booked>0&&<p className="sub">Break-even capacity fee · {fmt((fees-total(size,'upliftEUR'))/booked)} €/MW/h across all awards. Actual average · {fmt(fees/booked)} €/MW/h. Holds dispatch and activation fixed.</p>}
        <p className="sub">{comparable?'The call effect includes energy settlement, rescheduling and wear at fixed awards.':'A fixed-award no-call comparison is unavailable. Other changes include activation, day-ahead trades and wear.'}{group==='season'&&' Seasons group Dec–Feb, Mar–May, Jun–Aug and Sep–Nov.'}</p>
      </section>
      <section className="size-panel space-y-4">
        <div className="row-line"><h2>Reserve utilisation · {hours(size)}</h2><span className="sub">Share of available MW-hours</span></div>
        {services.map(k=>{
          const available=total(size,k+'Hours');
          const booked=total(size,k+'MWhReserved');
          const ratio=available?booked/(Math.floor(size.battery.maxPowerMW)*available):0;
          return <div key={k} className="space-y-2">
            <div className="row-line"><b>{serviceLabels[k]}</b><b>{available?percent(ratio):'—'}</b></div>
            <div className="track"><i style={{background:colors[k],width:percent(ratio)}}/></div>
            <p className="sub">{fmt(available)} of {size.daily.length*24} h covered · {fmt(booked)} MW-hours reserved
              {k!=='fcr'&&info.config.calls&&' · '+fmt(total(size,k+'MWh'))+' MWh called'}</p>
          </div>;
        })}
        <p className="sub">Each service uses the battery’s whole-MW power over complete blocks. FCR locks both directions and is counted once. Percentages are independent.</p>
      </section>
    </div>
  </div>;
}
