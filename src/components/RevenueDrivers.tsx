import {marketColors} from '../types';
import { ArrowRight } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { legs, statistics } from '../lib/insights';
import type { Driver } from '../lib/insights';
import { euro, compact, dateLabel, percent, chartTick, tip } from '../lib/format';

const labels = {sales:'Sales', purchases:'Purchases', negativeBuys:'Buys below €0', negativeSales:'Sales below €0', upFee:'aFRR+ fees', downFee:'aFRR− fees', fcrFee:'FCR fees', activationEUR:'Activation', wearCost:'Wear allowance'};

function Waterfall({ rows }: { rows: Driver[] }) {
  const colors:Partial<Record<typeof legs[number],string>>={upFee:marketColors.up,downFee:marketColors.down,fcrFee:marketColors.fcr,activationEUR:marketColors.activation};
  const visible=legs.filter(key=>!['upFee','downFee','fcrFee','activationEUR'].includes(key)||rows.some(d=>d[key]!==0));
  const amounts = visible.map(key => rows.reduce((a,d) => a+d[key],0));
  const subtotal = (n:number) => amounts.slice(0,n).reduce((a,v)=>a+v,0);
  const total = subtotal(visible.length);
  const data = visible.map((key,i) => {
    const value = amounts[i];
    const start = subtotal(i);
    const end = start+value;
    return {label: labels[key], value, range: [Math.min(start,end),Math.max(start,end)]};
  });
  data.push({label:'Margin', value:total, range:[Math.min(0,total),Math.max(0,total)]});
  return <section className="size-panel">
    <h2>Trading cash flows</h2>
    <p className="sub">Signed contributions to margin · EUR</p>
    <ResponsiveContainer width="100%" height={Math.max(253,data.length*34)}>
      <BarChart data={data} layout="vertical" margin={{right:12,top:15,bottom:3}}>
        <CartesianGrid horizontal={false} stroke="#e1e9f1"/>
        <YAxis dataKey="label" type="category" width={104} tick={chartTick} axisLine={false} tickLine={false}/>
        <XAxis type="number" tick={chartTick} tickFormatter={compact} axisLine={false} tickLine={false}/>
        <ReferenceLine x={0} stroke="#536b82"/>
        <Tooltip cursor={{fill:'#edf4fa'}} contentStyle={tip} formatter={(_,__,item) => [euro(item.payload.value),'Contribution']}/>
        <Bar dataKey="range" isAnimationActive={false} maxBarSize={24}>
          {data.map((d,i) => <Cell key={d.label} fill={i===visible.length?'#002c5f':colors[visible[i]]??(d.value<0?'#ab532f':'#1067af')}/>)}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
    <div className="flow-totals">{data.map(d => <div key={d.label}><span>{d.label}</span><b>{euro(d.value)}</b></div>)}</div>
    <p className="sub mt-3">Buy and sell totals include position closures. Buys below zero earn cash. Removing negative prices would require a new optimization.</p>
  </section>;
}

export default function RevenueDrivers({rows,inspect,sort,setSort}: {
  rows: Driver[]; sort:string; setSort:(v:string)=>void; inspect:(date:string)=>void;
}) {
  const stats = statistics(rows);
  const ranked = [...stats.ranked];
  if (sort === 'Lowest margin') ranked.reverse();
  if (sort === 'Date') ranked.sort((a,b) => a.date.localeCompare(b.date));
  if (sort === 'Negative-price income') ranked.sort((a,b) => b.negativeBuys-a.negativeBuys);
  return <>
    <div className="row-line">
      <span className="sub">{rows.length} eligible days · {euro(stats.total)} after wear</span>
    </div>
    <div className="insight-grid">
      <Waterfall rows={rows}/>
      <section className="size-panel">
        <h2>Daily contributions</h2>
        <p className="sub mb-3">Choose a date to inspect prices and dispatch.</p>
        <select aria-label="Order days" value={sort} onChange={e=>setSort(e.target.value)}>
          {['Highest margin','Lowest margin','Negative-price income','Date'].map(k=><option key={k}>{k}</option>)}
        </select>
        <div className="day-list mt-3">
          <div className="day-row"><span>Delivery day</span><span>Buys &lt; €0</span><span>Margin</span></div>
          {ranked.map(d => <button key={d.date} className="day-row" onClick={()=>inspect(d.date)}>
            <span>{dateLabel(d.date)}</span><span>{euro(d.negativeBuys)}</span><b>{euro(d.margin)}</b><ArrowRight size={14}/>
          </button>)}
        </div>
        <p className="sub mt-3">{stats.topTen!==null && 'Top ten days contributed '+percent(stats.topTen)+'. '}{stats.flat} days at zero margin · {stats.loss} below zero.</p>
      </section>
    </div>
  </>;
}
