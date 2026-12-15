import {useState} from 'react';
import {chartColors,euro} from '../lib/format';
import {money} from '../lib/screen';
import {number} from '../lib/solarUi';
import type {SolarCell,SolarRanking,SolarSearchResult} from '../lib/solar';
import {SolarPlot} from './SolarDispatch';

import {size} from '../lib/solarLabels';

const fmt=(n:number)=>number(n,5);
type Options={data:SolarRanking;row:SolarCell;select:(id:number)=>void};
const order=(a:SolarCell,b:SolarCell)=>b.net!-a.net!||a.projectCapex-b.projectCapex||a.mw-b.mw||a.mwh-b.mwh;

function Choices({choices,row,select}:{choices:[string,SolarCell][]}&Omit<Options,'data'>){
  return <div className="solar-choices">{choices.map(([label,c])=>
    <button key={label} aria-pressed={row.id===c.id} onClick={()=>select(c.id)}>
      <b>{label}</b><span>{size(c)}</span><strong>{euro(c.net!)}</strong>
      <small>{money(c.pv==null?c.capex:c.projectCapex)} CAPEX{!c.eligible&&' · Over budget'}</small>
    </button>)}</div>;
}

export function Permissions({data,result,row,select,sizing}:{result:SolarSearchResult;sizing:boolean}&Options){
  const [share,setShare]=useState(95);
  const tested=data.cells.filter(r=>r.tested&&r.mw).sort(order);
  const best=data.cells[data.winner];
  const lean=tested.filter(c=>c.eligible&&c.net!>=best.net!*share/100).sort((a,b)=>a.capex-b.capex)[0];
  const green=tested.filter(r=>r.policy==='pv');
  const gray=tested.filter(r=>r.policy==='pv_grid');
  const g=green.find(r=>r.eligible),a=gray.find(r=>r.eligible);
  const pairs=green.map(c=>[c,gray.find(d=>c.mw===d.mw&&c.mwh===d.mwh)] as const).filter(pair=>pair[1]);
  const powers=[...new Set(green.map(r=>r.mw))].sort((a,b)=>a-b).map(mw=>{
    const candidates=tested.filter(r=>r.eligible&&r.mw===mw);
    const green=candidates.find(r=>r.policy==='pv');
    const gray=candidates.find(r=>r.policy==='pv_grid');
    return {datetime:fmt(mw),...(green?{green:green.net!}:{}),...(gray?{gray:gray.net!}:{}),id:candidates[0]?.id};
  });
  const pair=pairs.find(pair=>pair.some(c=>c===row))??pairs[0];
  const left=pair?.[0],right=pair?.[1];
  function difference(){
    const x=result.traces?.[left.id],y=result.traces?.[right!.id];
    if(!x||!y)return right!.net!-left.net!;
    const daily=y.map((r,i)=>r[0]-x[i][0]);
    const total=(arr:number[])=>arr.reduce((s,v)=>s+v,0);
    const n=typeof result.years[0]==='number'?0:result.years[0].dates.length;
    const years=result.years.map((_,i)=>total(daily.slice(i*n,(i+1)*n))).sort((a,b)=>a-b);
    const mid=Math.floor(years.length/2);
    const operating=data.basis==='weather'?(years[mid]+years[years.length-1-mid])/2:total(daily);
    return operating-(right!.capitalCharge-left.capitalCharge)-(right!.opex-left.opex);
  }
  return <section className="size-panel space-y-3">
    <h2>Value of grid access</h2>
    <p className="sub">Green permits PV charging only. Gray permits PV and grid charging. Both use the same delivery days and sequential markets. Net is additional to PV alone.</p>
    <Choices row={row} select={select} choices={[
      ['PV alone',data.cells[0]],['Leading green battery',g??data.cells[0]],['Leading gray battery',a??data.cells[0]]
    ]}/>
    {(!g||!a)&&<p className="notice">At least one charging policy has no tested battery within budget.</p>}
    {sizing&&powers.length>1&&<>
      <h3>Additional net by battery power · MW</h3>
      <SolarPlot data={powers} unit="€" select={i=>select(powers[i].id)} series={[
        {key:'green',label:'PV only',color:chartColors.teal,group:'green'},
        {key:'gray',label:'PV + grid',color:chartColors.blue}]}/>
      <p className="sub">Best affordable duration at each tested MW for each policy. Select a power to compare the winning battery under both rules.</p>
      {best.net!>0&&lean&&<div className="row-line"><label>Keep at least {share}% of peak net
        <input type="range" min={80} max={100} value={share} onChange={e=>setShare(+e.target.value)}/></label>
        <button className="text-action" onClick={()=>select(lean.id)}>{size(lean)} · {money(best.capex-lean.capex)} less upfront for {euro(best.net!-lean.net!)} less net</button></div>}
    </>}
    {left&&right&&<>
      <label>Same battery <select value={left.id} onChange={e=>select(+e.target.value)}>
        {pairs.map(([c])=><option key={c.id} value={c.id}>{fmt(c.mw)} MW / {fmt(c.mwh)} MWh</option>)}</select></label>
      <p><b>{euro(difference())} net from grid access</b> · {money(right.capex-left.capex)} extra upfront
        {!right.eligible&&' · Gray option exceeds budget'}</p>
      <div className="overflow-auto"><table className="case-table"><thead><tr>
        <th>Charging permission</th><th>PV charge</th><th>Grid charge</th><th>Discharge</th><th>Curtailed</th><th>Additional net</th>
      </tr></thead><tbody>{[left,right].map(c=><tr key={c.id} data-selected={c===row}>
        <th><button className="text-action" onClick={()=>select(c.id)}>{c.policy==='pv'?'Green · PV only':'Gray · PV + grid'}</button></th>
        {[c.pvCharge,c.gridCharge,c.discharge,c.curtail].map((v,i)=><td key={i}>{number(v??0,3)} MWh</td>)}<td>{euro(c.net!)}</td>
      </tr>)}</tbody></table></div>
      {data.basis==='weather'&&<small>Grid access value uses the median of paired annual changes.</small>}
    </>}
  </section>;
}

export function Projects({data,row,select,overview=false}:Options&{overview?:boolean}){
  const [share,set]=useState(95);
  const eligible=data.cells.filter(r=>r.eligible).sort(order);
  const best=data.cells[data.winner],solar=data.cells[data.solarBest!],staged=data.cells[data.stagedBest!];
  const plan=data.pvPlan!;
  const lean=eligible.filter(c=>c.net!>=best.net!*share/100).sort((a,b)=>a.projectCapex-b.projectCapex)[0];
  const choices:[string,SolarCell][]=[['PV alone',solar]];
  if(plan.goal!=='solar')choices.push(['PV first, then BESS',staged]);
  if(plan.goal==='joint')choices.push(['Best combined search result',best]);
  const points=[...new Set(eligible.map(c=>c.pv!))].sort((a,b)=>a-b).map(p=>{
    const options=eligible.filter(c=>c.pv===p);
    const base=options.find(c=>!c.mw)!,battery=options.find(c=>c.mw);
    return {datetime:fmt(p*1000),pv:base.net!,...(battery?{storage:battery.net!}:{}),id:options[0].id};
  });
  return <section className="size-panel space-y-3">
    <h2>Annual net savings vs grid only</h2>
    <Choices choices={choices} row={row} select={select}/>
    {plan.goal==='joint'&&<p>Allowing PV to change adds <b>{euro(best.net!-staged.net!)}/year</b> over PV-first sizing.
      Storage at the winning PV capacity adds <b>{euro(best.batteryNet!)}/year</b> vs the same PV alone.</p>}
    {!best.id&&<p className="notice">No affordable tested project improves on grid only.</p>}
    {best.pv===plan.limit&&<p className="notice">The leading design reaches the site limit.</p>}
    {data.repriced&&<p className="notice">Repriced tested configurations. Rerun sizing to refresh PV and storage proposals.</p>}
    {!overview&&<>
      <h3>PV capacity · kWp</h3>
      <SolarPlot data={points} unit="€/year" select={i=>select(points[i].id)} series={[
        {key:'pv',label:'PV alone',color:chartColors.pv,group:'pv'},
        ...(plan.goal==='solar'?[]:[{key:'storage',label:'Best tested with storage',color:chartColors.teal}])]}/>
      <p className="sub">Select a column to open the highest net at that PV size. Missing bars have no eligible storage trial. PV levels include refined steps.</p>
      {best.net!>0&&<div className="row-line"><label>Keep at least {share}% of peak savings
        <input type="range" min={80} max={100} value={share} onChange={e=>set(+e.target.value)}/></label>
        <button className="text-action" onClick={()=>select(lean.id)}>{size(lean)} · {money(best.projectCapex-lean.projectCapex)} less upfront for {euro(best.net!-lean.net!)} less per year</button></div>}
    </>}
  </section>;
}

export function DesignTable({data,row,select}:Options){
  const [sort,orderBy]=useState('Net');
  const [local,filter]=useState(false);
  const sorted=data.cells.filter(r=>r.tested&&(!local||r.pv===row.pv)).sort((a,b)=>
    sort==='CAPEX'?a.projectCapex-b.projectCapex:sort==='Size'?(a.pv??0)-(b.pv??0)||a.mw-b.mw||a.mwh-b.mwh:order(a,b));
  return <section className="size-panel space-y-3">
    <div className="row-line"><h2>Tested designs · {sorted.length}</h2>
      {data.pvPlan&&<label><input type="checkbox" checked={local} onChange={e=>filter(e.target.checked)}/> Selected PV size only</label>}
      <label>Order by <select value={sort} onChange={e=>orderBy(e.target.value)}>{['Net','CAPEX','Size'].map(k=><option key={k}>{k}</option>)}</select></label></div>
    <div className="overflow-auto max-h-80"><table className="case-table"><thead><tr>
      <th>Design</th><th>Duration</th><th>Project CAPEX</th><th>Battery net</th><th>Project net</th><th>Checks</th>
    </tr></thead><tbody>{sorted.map(c=><tr key={c.id} data-selected={c===row}>
      <th><button className="text-action" onClick={()=>select(c.id)}>{c.id===data.winner?'★ ':''}{size(c)}</button></th>
      <td>{fmt(c.hours)} h</td><td>{money(c.projectCapex)}</td><td>{euro(c.batteryNet??c.net!)}</td><td>{euro(c.projectNet!)}</td>
      <td>{!c.eligible?'Over budget':data.verified?.includes(c.id)?'Replay checked':'Tested'}</td>
    </tr>)}</tbody></table></div>
  </section>;
}
