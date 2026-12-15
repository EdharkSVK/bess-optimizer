import {useState} from 'react';
import {CartesianGrid,Line,LineChart,ReferenceLine,ResponsiveContainer,Tooltip,XAxis,YAxis} from 'recharts';
import {chartTick,compact,euro,tip} from '../lib/format';
import {money} from '../lib/screen';

interface Point {
  id:number; mw:number; mwh:number; hours:number; tested:boolean; eligible:boolean;
  capex:number; net?:number|null; irrPercent?:number|null;
}
const fmt=(n:number)=>n.toLocaleString('en-GB',{maximumFractionDigits:4});
const size=(r:Point)=>fmt(r.mw)+' MW / '+fmt(r.mwh)+' MWh';

export function SizeCurve({cells,select,solar=false,verified=[],proven=false,target=95,seedCount}:{
  cells:Point[];select:(id:number)=>void;solar?:boolean;verified?:number[];proven?:boolean;target?:number;seedCount?:number;
}){
  const [share,setShare]=useState(target);
  const [returns,setReturns]=useState(false);
  const [duration,pick]=useState('all');
  const grid=cells.filter(c=>c.mw>0);
  const ranked=grid.filter(c=>c.eligible&&c.tested&&c.net!=null)
    .sort((a,b)=>b.net!-a.net!||a.capex-b.capex||a.mw-b.mw||a.mwh-b.mwh);
  const durations=[...new Set(ranked.map(c=>fmt(c.hours)))].sort((a,b)=>parseFloat(a)-parseFloat(b));
  const filter=solar&&durations.includes(duration);
  const shown=filter?ranked.filter(c=>fmt(c.hours)===duration):ranked;
  const best=shown[0];
  const byPower=new Map<number,Point>();
  for(const c of shown)if(!byPower.has(c.mw))byPower.set(c.mw,c);
  const rows=[...byPower.values()].sort((a,b)=>a.mw-b.mw);
  const annual=rows.some(c=>c.irrPercent!=null);
  const irr=annual&&returns;
  const efficient=(best?.net??0)>0?ranked.filter(c=>c.net!>=best.net!*(share/100)).sort((a,b)=>a.capex-b.capex)[0]:undefined;
  const edge=best&&(best.mw===Math.max(...grid.map(c=>c.mw))||best.hours===Math.max(...grid.map(c=>c.hours))||best.hours===Math.min(...grid.map(c=>c.hours)));
  if(!best)return null;
  return <section className="size-panel space-y-3">
    <div className="row-line"><h2>Value by battery power</h2>
      {annual&&<div className="mode-buttons">{['Net','IRR'].map((label,i)=><button key={label} className="size-chip"
        aria-pressed={irr===!!i} onClick={()=>setReturns(!!i)}>{label}</button>)}</div>}</div>
    {solar&&durations.length>1&&<label>Duration <select value={filter?duration:'all'} onChange={e=>pick(e.target.value)}>
      <option value="all">Best per power</option>{durations.map(h=><option key={h} value={h}>{h} h</option>)}</select></label>}
    <p className="sub">Each point uses the highest {solar?'additional net vs PV only':'period net'} tested at that MW.
      {' '}{irr?'IRR is shown for those same designs. ':''}Lines connect tested points only.</p>
    <ResponsiveContainer width="100%" height={205}>
      <LineChart data={rows} onClick={e=>{if(e.activeTooltipIndex!=null&&rows[+e.activeTooltipIndex])select(rows[+e.activeTooltipIndex].id);}} margin={{left:4,right:20,top:10,bottom:3}}>
        <CartesianGrid vertical={false} stroke="#dce5ec"/>
        <YAxis tick={chartTick} tickFormatter={v=>irr?compact(v)+'%':'€'+compact(v)} width={74}/>
        <XAxis type="number" domain={[0,'dataMax']} dataKey="mw" tick={chartTick} tickFormatter={v=>fmt(v)+' MW'} minTickGap={22}/>
        <ReferenceLine y={0} stroke="#536b82"/>
        {best.net!>0&&<ReferenceLine x={best.mw} stroke="#087568" strokeDasharray="4 4"/>}
        <Tooltip contentStyle={tip} labelFormatter={(v,items)=>items[0]?size(items[0].payload):fmt(Number(v))+' MW'}
          formatter={v=>irr?[fmt(Number(v))+'%','IRR']:[euro(Number(v)),'Net']}/>
        <Line dataKey={irr?'irrPercent':'net'} stroke="#155cb4" strokeWidth={2.5} dot={{r:4}} isAnimationActive={false}/>
      </LineChart>
    </ResponsiveContainer>
    {solar?<p className="sub">{filter?'Filtered to '+duration+' h. ':''}The recommendation uses all eligible durations.</p>:efficient?<><div className="row-line"><b>{proven?'Continuous optimum · hourly replay checked':'Best found'} · {money(best.net)}</b>
      <button className="text-action" onClick={()=>select(best.id)}>{size(best)}</button></div>
      <div className="row-line"><label>Keep at least {share}% of peak net
        <input className="block w-full" type="range" min={Math.min(80,target)} max="100" step="any" value={share} onChange={e=>setShare(Math.round(e.target.valueAsNumber*10)/10)}/></label>
        <div><p className="sub">Lowest tested CAPEX · {money(efficient.capex)}</p>
          <button className="text-action" onClick={()=>select(efficient.id)}>{size(efficient)} · {money(efficient.net)} net</button></div></div>
      <p className="sub">{efficient.id===best.id?'The same size meets both criteria.':
        money(best.capex-efficient.capex)+' less upfront for '+euro(best.net!-efficient.net!)+' less net.'}
        {edge&&' The leading design reaches a search boundary. Check the range.'}</p></>:
      <b>{solar?'PV only':'No investment'} · €0 additional net</b>}
    {seedCount!=null&&<><p className="sub">{proven?'One site-year within the specified limits.':
      'Adaptive search can miss an untested size.'} {verified.includes(best.id)&&'Full dispatch replay checked for the leading battery.'}</p>
      {grid.length>seedCount&&<details><summary>{grid.length-seedCount} additional sizes · select to inspect</summary>
        <div className="overflow-auto"><table className="case-table"><thead><tr><th>Design</th><th>Duration</th><th>CAPEX</th><th>Net</th></tr></thead>
          <tbody>{grid.slice(seedCount).map(c=><tr key={c.id}><td><button className="text-action" onClick={()=>select(c.id)}>
            {size(c)}</button></td><td>{fmt(c.hours)} h</td><td>{money(c.capex)}</td><td>{c.eligible?money(c.net):'Over budget'}</td></tr>)}</tbody>
        </table></div></details>}</>}
  </section>;
}
