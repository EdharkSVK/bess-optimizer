import {useState} from 'react';
import {blank,example,fields,money} from '../lib/screen';
import type {SearchInputs, SizeSearch} from '../types';

const fmt=(x:number)=>x.toLocaleString('en-GB',{maximumFractionDigits:4});
export function SearchSetup({value,change}:{value:SearchInputs;change:(next:SearchInputs)=>void}){
  const {costs}=value;
  return <div className="space-y-3">
    <div className="case-fields">{([['stepMW','Power step · MW'],['budget','Budget · €']] as const).map(([k,label])=>
      <label key={k}>{label}<input type="number" step="any" min=".01" placeholder="Required"
        value={Number.isFinite(value[k])?value[k]:''} onChange={e=>change({...value,[k]:e.target.valueAsNumber})}/></label>)}</div>
    <div className="row-line"><h2>Investment costs</h2>
      <button className="text-action" onClick={()=>change({...value,budget:value.budget||1500000,costs:example})}>Load example</button></div>
    {costs.illustrative&&<div className="row-line"><span className="case-tag">Illustrative inputs</span>
      <button className="text-action" onClick={()=>change({...value,costs:{...blank,mode:'parametric'}})}>Clear costs</button></div>}
    <div className="case-fields">{fields.map(([k,label],i)=><label key={k}>{label}
      <input type="number" step={k==='life'?1:'any'} min={k==='life'?1:0} max={i>=4?100:1e12} placeholder="Required"
        value={costs[k]??''} onChange={e=>change({...value,costs:{...costs,[k]:e.target.value===''?null:e.target.valueAsNumber}})}/>
    </label>)}</div>
    <p className="sub">Test each step and the grid limit. Rank affordable sizes by net contribution after wear, fixed costs and capital recovery for the study period.</p>
  </div>;
}

export function SearchGrid({search,power,inspect}:{search:SizeSearch;power:number;inspect:(index:number)=>void}){
  const {grid,durations,costs}=search;
  const powers=[...new Set(grid.map(c=>c.mw))];
  const winner=grid.filter(c=>c.mw===power&&c.eligible)[search.index];
  const [picked,pick]=useState(winner);
  const max=Math.max(1,...grid.map(c=>Math.abs(c.net??0)));
  const selected=grid.filter(c=>c.mw===power&&c.eligible).indexOf(picked);
  return <section className="size-panel space-y-3">
    <div className="row-line"><h2>Net contribution by size</h2>
      <span className="case-tag">{search.tested} tested · {grid.length-search.tested} over budget</span></div>
    <p className="sub">Full study · {fmt(search.limitMW)} MW grid limit · {money(search.budget)} budget · {costs.illustrative?'Illustrative costs':'Original costs'}</p>
    <p><b>{search.positive?'Best tested size':'No positive net contribution'}</b> · {fmt(winner.mw)} MW / {fmt(winner.mwh)} MWh · {money(winner.net)}
      {!search.positive&&' · Keeping the capital uninvested returns €0 in this comparison.'}</p>
    <div className="overflow-auto"><table className="choice-grid" aria-label="Full study net contribution by power and duration">
      <thead><tr><th>Grid power</th>{durations.map(h=><th key={h}>{fmt(h)} h</th>)}</tr></thead>
      <tbody>{powers.map((mw,i)=><tr key={mw}><th>{fmt(mw)} MW</th>
        {grid.slice(i*durations.length,(i+1)*durations.length).map(c=>{
          const strength=Math.abs(c.net??0)/max;
          return <td key={c.hours}><button aria-pressed={picked===c} onClick={()=>pick(c)}
            style={{background:c.net==null?'#f0f3f6':`hsl(${c.net<0?8:174} 55% ${96-64*strength}%)`,color:strength>.63?'white':'#153451'}}
            aria-label={fmt(c.mw)+' MW, '+fmt(c.mwh)+' MWh, '+(c.eligible?money(c.net):'over budget')}>
            {c===winner?'★ ':''}{c.eligible?money(c.net):'Over budget'}</button></td>;
        })}</tr>)}</tbody>
    </table></div>
    <div className="row-line" aria-live="polite">
      <strong>{fmt(picked.mw)} MW / {fmt(picked.mwh)} MWh</strong>
      <span>CAPEX {money(picked.capex)}</span>
      {picked.eligible?<><span>Revenue {money(picked.revenue)}</span><span>After wear {money(picked.margin)}</span>
        <span>Net {money(picked.net)}</span><span>IRR {picked.irrPercent==null?'—':picked.irrPercent.toFixed(1)+'%'}</span></>:
        <span>{money(picked.capex-search.budget)} over budget</span>}
      {selected>=0&&<button className="outline-action" onClick={()=>inspect(selected)}>Inspect dispatch</button>}
    </div>
    <p className="sub">Dispatch and investment details cover the affordable durations at {fmt(power)} MW. Use Edit inputs to run another power.</p>
    <details><summary>Original cost assumptions</summary>
      <div className="keyline flex-wrap mt-2">{fields.map(([key,label])=><span key={key}>{label} · {fmt(costs[key]!)}</span>)}</div>
    </details>
  </section>;
}
