import {useState} from 'react';
import {CartesianGrid,ResponsiveContainer,Scatter,ScatterChart,Tooltip,XAxis,YAxis} from 'recharts';
import {SolarPlot} from './SolarDispatch';
import {Expand} from './StudyTools';
import {chartColors,chartTick,compact,euro,tip} from '../lib/format';
import {money} from '../lib/screen';
import {number} from '../lib/solarUi';
import type {SolarCell,SolarRanking,SolarSearchResult} from '../lib/solar';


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
  const [duration,pick]=useState('all');
  const tested=data.cells.filter(r=>r.tested&&r.mw).sort(order);
  const durations=[...new Set(tested.filter(r=>r.eligible).map(r=>fmt(r.hours)))].sort((a,b)=>parseFloat(a)-parseFloat(b));
  const shown=duration==='all'||!durations.includes(duration)?tested:tested.filter(c=>fmt(c.hours)===duration);
  const green=tested.filter(r=>r.policy==='pv');
  const gray=tested.filter(r=>r.policy==='pv_grid');
  const g=green.find(r=>r.eligible),a=gray.find(r=>r.eligible);
  const pairs=green.map(c=>[c,gray.find(d=>c.mw===d.mw&&c.mwh===d.mwh)] as const).filter(pair=>pair[1]);
  const choices:[string,SolarCell][]=[['PV alone',data.cells[0]]];
  if(g)choices.push(['Leading green battery',g]);
  if(a)choices.push(['Leading gray battery',a]);
  const powers=new Set(tested.filter(r=>r.eligible).map(r=>r.mw));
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
    <Choices row={row} select={select} choices={choices}/>
    {(!g||!a)&&<p className="notice">At least one charging policy has no tested battery within budget.</p>}
    {sizing&&powers.size>1&&<>
      <h3>Additional net by battery power · MW</h3>
      <label>Duration <select value={durations.includes(duration)?duration:'all'} onChange={e=>pick(e.target.value)}>
        <option value="all">Best per power</option>{durations.map(h=><option key={h} value={h}>{h} h</option>)}</select></label>
      <ResponseChart cells={shown} select={select}/>
      <p className="sub">Best affordable duration at each tested MW for each policy. Select a point to inspect that battery.</p>
    </>}
    {left&&right&&<>
      {g&&a&&<div className="space-y-2"><h3>Independently sized batteries</h3>
        <p>Gray minus green · {euro(a.net!-g.net!)} net · {money(a.capex-g.capex)} difference in upfront cost</p>
        <div className="solar-summary">{([['CAPEX','capex'],['Operating margin after wear','increment'],['Additional net','net']] as const).map(([name,key])=>
          <div key={key}><h3>{name}</h3><SolarPlot height={142} unit="€" data={[{datetime:name,green:g[key]!,gray:a[key]!}]}
            series={[{key:'green',label:'Green',color:chartColors.teal,group:'green'},{key:'gray',label:'Gray',color:chartColors.blue,group:'gray'}]}/></div>)}</div>
      </div>}
      <h3>Isolate grid access at one rating</h3>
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

function ResponseChart({cells,select,project=false,storage=false}:{cells:SolarCell[];select:Options['select'];project?:boolean;storage?:boolean}){
  const groups=storage?['Battery vs same PV alone']:project?['PV alone','With storage']:['Green','Gray'];
  const colors=project?[chartColors.pv,chartColors.teal]:[chartColors.teal,chartColors.blue];
  const series=groups.map((name,i)=>{
    const seen=new Set<number>();
    return cells.filter(c=>c.eligible&&(storage||Number(project?!!c.mw:c.policy==='pv_grid')===i))
      .map(c=>({id:c.id,x:storage?c.mwh*1000:project?c.pv!*1000:c.mw,y:storage?c.batteryNet!:c.net!,name}))
      .filter(p=>{if(seen.has(p.x))return false;seen.add(p.x);return true;}).sort((a,b)=>a.x-b.x);
  });
  return <Expand title={storage?'Battery contribution by usable energy':project?'Savings by PV capacity':'Net by battery power'}>
    <div className="mode-buttons">{groups.map((g,i)=>series[i].length>0&&<b key={g} style={{color:colors[i]}}>{i?'◆':'●'} {g}</b>)}</div>
    <ResponsiveContainer width="100%" height={260} minWidth={0}>
      <ScatterChart margin={{left:2,right:25,top:15,bottom:8}}>
        <CartesianGrid stroke="#dce5ec" vertical={false}/>
        <XAxis type="number" dataKey="x" tick={chartTick} tickFormatter={v=>fmt(v)} minTickGap={20}/>
        <YAxis type="number" dataKey="y" tick={chartTick} tickFormatter={v=>'€'+compact(v)} width={70} domain={['auto','auto']}/>
        <Tooltip content={({payload})=>{
          const p=payload?.[0]?.payload;
          return p?<div style={{...tip,padding:10}}><b>{p.name} · {euro(p.y)}</b><p>{size(cells.find(c=>c.id===p.id)!)}</p></div>:null;
        }}/>
        {series.map((points,i)=><Scatter key={i} data={points} fill={colors[i]} isAnimationActive={false}
          shape={i?'diamond':'circle'} line={project&&!i} cursor="pointer" onClick={p=>select(p.payload.id)}/>)}
      </ScatterChart>
    </ResponsiveContainer>
  </Expand>;
}

export function Projects({data,row,select,overview=false}:Options&{overview?:boolean}){
  const eligible=data.cells.filter(r=>r.eligible).sort(order);
  const batteries=eligible.filter(c=>c.mw>0&&c.batteryNet!=null).sort((a,b)=>b.batteryNet!-a.batteryNet!||order(a,b));
  const best=data.cells[data.winner],solar=data.cells[data.solarBest!],staged=data.cells[data.stagedBest!];
  const plan=data.pvPlan!;
  const share=data.targetPercent??95;
  const lean=data.lean!=null?data.cells[data.lean]:eligible.filter(c=>c.net!>=best.net!*share/100-1e-6).sort((a,b)=>a.projectCapex-b.projectCapex)[0];
  const choices:[string,SolarCell][]=[['PV alone',solar]];
  if(plan.goal!=='solar')choices.push(['PV first, then BESS',staged]);
  if(plan.goal==='joint')choices.push([data.proven?'Maximum net':'Highest tested net',best]);
  if(best.net!>0)choices.push([(data.targetProven?'Minimum CAPEX':'Lowest tested CAPEX')+' · '+share+'%',lean]);
  return <section className="size-panel space-y-3">
    <h2>Annual net savings vs grid only</h2>
    <Choices choices={choices} row={row} select={select}/>
    {best.net!>0&&<p>Keeping at least {share}% of peak savings frees up <b>{money(best.projectCapex-lean.projectCapex)}</b> upfront for {euro(best.net!-lean.net!)} less per year.</p>}
    {plan.goal==='joint'&&best.id!==0&&<p>Allowing PV to change adds <b>{euro(best.net!-staged.net!)}/year</b> over PV-first sizing.
      Storage at the winning PV capacity adds <b>{euro(best.batteryNet!)}/year</b> vs the same PV alone.</p>}
    {!best.id&&<p className="notice">No affordable tested project improves on grid only.</p>}
    {best.pv===plan.limit&&<p className="notice">The leading design reaches the site limit.</p>}
    {!overview&&eligible.length>1&&<>
      <h3>PV capacity · kWp</h3>
      <ResponseChart cells={eligible} select={select} project/>
      <p className="sub">Select a point for the tested design at that PV size. Diamonds show the highest net with storage where evaluated.</p>
      {batteries.length>0&&<>
        <h3>Additional annual net by usable battery energy · kWh</h3>
        <ResponseChart cells={batteries} select={select} storage/>
        <p className="sub">Highest battery contribution at each tested energy rating. PV and battery power may vary. Each point compares storage with the same PV alone.</p>
      </>}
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
