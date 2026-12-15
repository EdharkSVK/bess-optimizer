import {CartesianGrid,Line,LineChart,ResponsiveContainer,Tooltip,XAxis,YAxis} from 'recharts';
import {useEffect,useState} from 'react';
import {blank,example,fields,money} from '../lib/screen';
import type {SearchInputs,SizeSearch,RankedCell,Costs,Ranking,OptimizationResult} from '../types';
import {request} from '../lib/api';
import {chartTick,compact,euro,tip} from '../lib/format';
import {Popover} from './StudyTools';
import type {PeriodGrain} from '../lib/resultViews';
import {DesignTools,BlockFields} from './DesignTools';
import {SizeCurve} from './SizeCurve';
import StudyResults from './StudyResults';

const fmt=(x:number)=>x.toLocaleString('en-GB',{maximumFractionDigits:4});
export function SearchSetup({value,change,automatic=true}:{automatic?:boolean;value:SearchInputs;change:(next:SearchInputs)=>void}){
  const {costs}=value;
  return <div className="space-y-3">
    {automatic&&<div className="case-fields">{([['stepMW','Power step · MW'],['budget','Budget · €']] as const).map(([k,label])=>
      k==='stepMW'&&value.adaptive?<details key={k}><summary>Starting grid · {fmt(value.stepMW)} MW step</summary>
        <label>{label}<input type="number" step="any" min=".01" value={Number.isFinite(value[k])?value[k]:''}
          onChange={e=>change({...value,stepMW:e.target.valueAsNumber})}/></label></details>:
      <label key={k}>{label}<input type="number" step="any" min=".01" placeholder="Required"
        value={Number.isFinite(value[k])?value[k]:''} onChange={e=>change({...value,[k]:e.target.valueAsNumber})}/></label>)}</div>}
    {automatic&&value.adaptive&&<BlockFields value={value} change={patch=>change({...value,...patch})}/>}
    {automatic&&value.adaptive&&<details><summary>Screening time · {value.screenMinutes?value.screenMinutes+' min':'no time limit'}</summary>
      <label>Pause after (minutes)<input type="number" step="any" min=".01" max="1440"
        value={value.screenMinutes??''} onChange={e=>change({...value,screenMinutes:e.target.value===''?null:e.target.valueAsNumber})}/></label>
      <p className="sub">Pauses between complete designs. Final dispatch checks may take longer.</p></details>}
    <div className="row-line"><h2>Investment costs</h2>
      <button className="text-action" onClick={()=>change({...value,budget:value.budget||1500000,costs:example})}>Load example</button></div>
    {costs.illustrative&&<div className="row-line"><span className="case-tag">Illustrative inputs</span>
      <button className="text-action" onClick={()=>change({...value,costs:{...blank,mode:'parametric'}})}>Clear costs</button></div>}
    <div className="case-fields">{fields.map(([k,label],i)=><label key={k}>{label}
      <input type="number" step={k==='life'?1:'any'} min={k==='life'?1:0} max={i>=5?100:1e12} placeholder="Required"
        value={costs[k]??(k==='variable'?0:'')} onChange={e=>change({...value,costs:{...costs,[k]:e.target.value===''?(k==='variable'?0:null):e.target.valueAsNumber}})}/>
    </label>)}</div>
    {(costs.realisation!==100||costs.availability!==100)&&<p className="notice">For comparison with PV + BESS, set realisation and availability to 100%. Solar studies use the full modelled margin.</p>}
    <p className="sub">{automatic?'Test each step and the grid limit. Rank affordable sizes by net contribution after wear, fixed costs and capital recovery.':'Fixed annual costs and capital recovery are prorated to modelled days.'}</p>
  </div>;
}

const size=(r:Pick<RankedCell,'mw'|'mwh'>)=>fmt(r.mw)+' MW / '+fmt(r.mwh)+' MWh';

function CandidateDispatch({url,lazy}:{url:string;lazy?:boolean}){
  const [detail,loaded]=useState<OptimizationResult>();
  const [error,warn]=useState('');
  const [period,select]=useState('');
  const [grain,group]=useState<PeriodGrain>('day');
  useEffect(()=>{
    const controller=new AbortController();
    async function load(){
      const signal=controller.signal;
      if(lazy){
        const {runId}=await request<{runId?:string}>(url,{method:'POST',signal});
        while(runId&&!signal.aborted){
          const state=await request<{status:string;error?:string}>('/api/runs/'+runId,{signal});
          if(state.status==='failed')throw new Error(state.error);
          if(state.status==='completed')break;
          await new Promise(resolve=>setTimeout(resolve,700));
        }
      }
      return request<OptimizationResult>(url,{signal});
    }
    load().then(d=>{if(!controller.signal.aborted)loaded(d);})
      .catch(e=>{if(!controller.signal.aborted)warn(e.message);});
    return ()=>controller.abort();
  },[url,lazy]);
  return detail?<StudyResults pair={[]} dispatch result={detail} month="" selectedPeriod={period} setSelectedPeriod={select}
    detailGrain={grain} setDetailGrain={group}/>:<p role="status">{error||(lazy?'Replaying full dispatch…':'Loading dispatch…')}</p>;
}

export function BudgetFrontier({data,budget,select,solar=false}:{data:{frontier:number[];cells:{mw:number;mwh:number;capex:number;net?:number|null;id:number}[]};budget:number;select:(id:number)=>void;solar?:boolean}){
  const [limit,setLimit]=useState(budget);
  const choices=data.frontier.map(i=>data.cells[i]);
  const chosen=choices.filter(c=>c.capex<=limit).at(-1);
  const rows=[{budget:0,net:0},...choices.map(c=>({budget:Math.min(budget,c.capex),net:c.net!}))];
  const last=rows.at(-1)!;
  if(last.budget<budget)rows.push({...last,budget});
  return <section className="size-panel space-y-3">
    <div className="row-line"><h2>Profitability frontier</h2><strong>{money(limit)} budget</strong></div>
    <p className="sub">Best {solar?'additional net versus PV alone':'period net'} within each budget. Based on calculated sizes only.</p>
    <ResponsiveContainer width="100%" height={194}>
      <LineChart data={rows} margin={{left:2,right:16,top:12,bottom:3}}>
        <CartesianGrid vertical={false} stroke="#e1e9f1"/>
        <YAxis tick={chartTick} tickFormatter={compact} width={54}/>
        <XAxis type="number" domain={[0,budget]} dataKey="budget" tick={chartTick} tickFormatter={v=>'€'+compact(v)} minTickGap={24}/>
        <Tooltip contentStyle={tip} labelFormatter={v=>'Budget '+money(Number(v))} formatter={v=>[euro(Number(v)),'Net']}/>
        <Line dataKey="net" type="stepAfter" stroke="#09816d" strokeWidth={2.5} dot={{r:3}} isAnimationActive={false}/>
      </LineChart>
    </ResponsiveContainer>
    <input type="range" min={0} step="any" max={budget} value={limit} aria-label="Explore budget" aria-valuetext={money(limit)}
      className="w-full" onChange={e=>setLimit(e.target.valueAsNumber)}/>
    <div className="row-line" aria-live="polite">
      {chosen?<><b>{size(chosen)} · {money(chosen.net)} net</b>
        <button className="text-action" onClick={()=>select(chosen.id)}>Show in grid</button></>:<b>{solar?'PV only · €0 additional net':'No investment · €0 net'}</b>}
    </div>
  </section>;
}

type GridProps={search:SizeSearch;data?:Ranking;costs:Costs;change:(c:Costs)=>void;url:string;power:number};

export function SearchGrid({search,data,costs,change,url,power}:GridProps){
  const [selected,select]=useState<number>();
  const [pinned,pin]=useState<number[]>([]);
  const {durations,budget}=search;
  const cells=data?.cells??[];
  const winner=data&&cells[data.top[0]];
  const picked=cells[selected??winner?.id??0];
  const decision=data?.recommendation;
  const efficient=decision?.efficientId!=null?cells[decision.efficientId]:undefined;
  const powers=[...new Set(cells.slice(0,search.seedCount).map(c=>c.mw))];
  const max=Math.max(1,...cells.filter(c=>c.eligible).map(c=>Math.abs(c.net??0)));
  const comparison=pinned.length?pinned:data?.top??[];
  const summary=winner?winner.net!>0?'Highest tested net':'No positive net contribution':'No affordable tested sizes';
  const edit=costs.mode==='parametric';
  const options=edit?costs:search.costs;
  function show(id:number){
    select(id);document.getElementById('size-matrix')?.scrollIntoView({block:'start'});
  }
  return <div className="space-y-4">
    <section className="size-panel space-y-3">
      <div className="row-line"><h2>Cost sensitivity</h2>
        <button className="text-action" onClick={()=>change({...search.costs,offers:costs.offers})}>Restore search costs</button>
      </div>
      <div className="live-costs">{fields.slice(0,5).map(([k,label])=><label key={k}>{label}
        <input type="number" min={0} max={1e12} step="any" value={options[k]??(k==='variable'?0:'')}
          onChange={e=>change({...options,offers:costs.offers,[k]:e.target.value===''?(k==='variable'?0:null):e.target.valueAsNumber})}/>
      </label>)}</div>
      <p className="sub">Full study · {money(budget)} budget · {options.illustrative?'Illustrative costs · ':''}Edits update Investment and re-rank calculated sizes with dispatch held fixed. {data&&!data.current&&'Showing original search costs until parametric inputs are complete.'}</p>
      {!!data?.untested&&<p className="notice">{data.untested} newly affordable {data.untested===1?'size needs':'sizes need'} dispatch. Use Edit inputs to calculate them.</p>}
    </section>
    {!data||!picked?<p role="status">Updating ranking…</p>:<>
      {decision&&<div className="row-line sub">
        <b>Best tested · Period net vs no investment</b>
        {winner&&efficient?<><button className="text-action" onClick={()=>show(winner.id)}>
          Maximum net · {size(winner)} · {money(winner.capex)} upfront · {euro(winner.net!)} net</button>
          <button className="text-action" onClick={()=>show(efficient.id)}>
            Lowest CAPEX retaining {decision.targetPercent}% · {size(efficient)} · {money(efficient.capex)} upfront · {euro(efficient.net!)} net</button></>:
          <span>No affordable tested design beats €0 net.</span>}
      </div>}
      <DesignTools cells={cells} row={picked} label={size} select={show} budget={budget} maximum={search.limitMW}
        winnerId={decision?.peakId??undefined} leanId={decision?.efficientId??undefined}
        durations={durations} blocks={!!search.powerBlockKW}/>
      <SizeCurve cells={cells} select={show} seedCount={search.seedCount} verified={search.verified}/>
      <section id="size-matrix" className="size-panel space-y-3">
        <div className="row-line"><div><h2>{summary}</h2>
          {winner&&<p className="grid-winner">{size(winner)} · {money(winner.net)}{winner.net!<=0?' vs €0 for no build':''}</p>}</div>
          <span className="case-tag">{search.tested} tested · {cells.filter(c=>!c.eligible).length} over budget</span>
        </div>
        <details><summary>Starting grid and budget exclusions</summary>
        <div className="overflow-auto"><table className="choice-grid power-grid" aria-label="Full study net contribution by power and duration">
          <thead><tr><th>MW / h</th>{durations.map(h=><th key={h}>{fmt(h)} h</th>)}</tr></thead>
          <tbody>{powers.map((mw,i)=><tr key={mw}><th>{fmt(mw)} MW</th>
            {cells.slice(i*durations.length,(i+1)*durations.length).map(c=>{
              const strength=Math.abs(c.net??0)/max;
              const priced=c.eligible&&c.tested;
              const label=!c.eligible?'Over budget':c.tested?money(c.net):'Run needed';
              return <td key={c.id}><button aria-pressed={picked===c} onClick={()=>select(c.id)}
                style={{background:!priced?'#eff3f7':`hsl(${c.net!<0?8:174} 55% ${96-64*strength}%)`,color:priced&&strength>.88?'white':'#092d43'}}
                aria-label={size(c)+', '+label}>{c===winner?'★ ':''}{label}</button></td>;
            })}</tr>)}</tbody>
        </table></div>
        <div className="keyline flex-wrap"><span>★ Highest net</span><span><i style={{background:'#c44a42'}}/>Loss</span>
          <span><i style={{background:'#09816d'}}/>Profit</span><span>Deeper colour means larger amounts.</span></div></details>
        <div className="row-line selected-size" aria-live="polite">
          <div><strong>{size(picked)} · {fmt(picked.hours)} h</strong>
            <p className="sub">CAPEX {money(picked.capex)} · {picked.eligible?(picked.tested?'Period net '+money(picked.net):'Calculation needed'):money(picked.capex-budget)+' over budget'}</p></div>
          {picked.tested&&<div className="flex flex-wrap gap-2">
            <button className="outline-action" aria-pressed={pinned.includes(picked.id)} disabled={pinned.length>=5&&!pinned.includes(picked.id)}
              onClick={()=>pin(old=>old.includes(picked.id)?old.filter(i=>i!==picked.id):[...old,picked.id])}>
              {pinned.includes(picked.id)?'Unpin':'Pin to compare'}</button>
            {search.allDispatch||(!search.adaptive&&picked.mw===power)?<Popover key={picked.id} title={size(picked)+' · Dispatch'} trigger="Inspect dispatch" primary>
              <CandidateDispatch lazy={search.adaptive&&!search.verified?.includes(picked.id)} url={url+'/candidate/'+picked.id}/></Popover>:<span className="sub">Rerun this older study for dispatch.</span>}
          </div>}
        </div>
        <p className="sub">Inspect any tested cell here. The other tabs retain the original {fmt(power)} MW comparison.</p>
      </section>
      <section className="size-panel space-y-3">
        <div className="row-line"><h2>{pinned.length?'Pinned sizes · '+pinned.length+'/5':'Top '+comparison.length+' affordable sizes'}</h2>
          {pinned.length>0?<button className="text-action" onClick={()=>pin([])}>Show top five</button>:<span className="sub">Pin up to five grid cells for a custom comparison.</span>}</div>
        {!comparison.length?<p>No calculated size fits this budget.</p>:<div className="overflow-auto"><table className="case-table shortlist">
          <thead><tr><th>Configuration</th>{comparison.map(id=><th key={id}><button className="text-action" onClick={()=>show(id)}>{size(cells[id])}</button></th>)}</tr></thead>
          <tbody>{(['hours','capex','revenue','margin','net','cycles','irrPercent','paybackYears'] as const).map((key,i)=>
            <tr key={key} className={key==='net'?'emphasis':''}><th>{['Duration · h','CAPEX','Revenue','After wear','Period net','Full cycles','Project IRR','Payback · yr'][i]}</th>
              {comparison.map(id=>{
                const v=cells[id][key];
                return <td key={id}>{v==null?'—':i>=1&&i<=4?money(v):fmt(v)+(key==='irrPercent'?'%':'')}</td>;
              })}</tr>)}
            <tr><th>Budget</th>{comparison.map(id=><td key={id}>{cells[id].eligible?'Within budget':'Over budget'}</td>)}</tr>
          </tbody></table></div>}
        {!data.annualYears&&<p className="sub">IRR and payback require whole years and at least 99% coverage of days and each reserve product.</p>}
      </section>
      <BudgetFrontier data={data} budget={budget} select={show}/>
    </>}
  </div>;
}
