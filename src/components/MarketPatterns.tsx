import {useState} from 'react';
import {marketPatterns} from '../lib/patterns';
import type {JointInfo,StudyPreview} from '../types';

const weekdays=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
const fmt=(x:number|null)=>x==null?'—':x.toLocaleString('en-GB',{maximumFractionDigits:2});

export function MarketPatterns({prices,dates,joint}:{prices:StudyPreview['prices']; dates:string[]; joint?:JointInfo}){
  const rows=marketPatterns(prices,dates,joint);
  const [selected,select]=useState('');
  const active=rows.find(r=>r.market===selected)??rows[0];
  if(!active)return <p>No day-ahead or reserve prices in this study.</p>;
  const means=active.profile.flat().filter((v):v is number=>v!==null);
  const lo=Math.min(...means), hi=Math.max(...means);
  return <section className="size-panel space-y-4">
    <h2>Price distribution</h2>
    <div className="overflow-auto"><table className="case-table">
      <thead><tr>{['Market','Hours','Minimum','P10','Median','P90','Maximum'].map(k=><th key={k}>{k}</th>)}</tr></thead>
      <tbody>{rows.map(r=><tr key={r.market} className={r===active?'emphasis':''}>
        <th>{r.market} · {r.unit}</th>{[r.hours,r.min,r.p10,r.median,r.p90,r.max].map((x,i)=><td key={i}>{fmt(x)}</td>)}</tr>)}</tbody>
    </table></div>
    <div className="row-line"><h2>Average price by weekday and hour · {active.unit}</h2>
      <select aria-label="Price profile market" value={active.market} onChange={e=>select(e.target.value)}>
        {rows.map(r=><option key={r.market}>{r.market}</option>)}</select></div>
    <div className="overflow-auto"><table className="price-profile">
      <thead><tr><th>Hour</th>{active.profile[0].map((_,i)=><th key={i}>{String(i).padStart(2,'0')}</th>)}</tr></thead>
      <tbody>{active.profile.map((row,i)=><tr key={i}><th>{weekdays[i]}</th>{row.map((v,h)=>{
        const level=v==null?0:(v-lo)/(hi-lo||1);
        return <td key={h} title={weekdays[i]+' '+h+'h · '+fmt(v)+' '+active.unit}
          style={{background:v==null?'#f3f5f7':`hsl(208 67% ${96-67*level}%)`,color:level>.6?'white':'#153451'}}>
          {v==null?'—':Math.round(v)}</td>;
      })}</tr>)}</tbody>
    </table></div>
    <p className="sub">Local delivery time · Each quarter-hour has equal weight. Missing blocks are excluded. Darker cells indicate higher average prices.</p>
  </section>;
}
