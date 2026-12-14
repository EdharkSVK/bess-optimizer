import { Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ArrowRight, RotateCcw } from 'lucide-react';
import {useState} from 'react';
import type { Costs, Economics, Scenario, GridRow } from '../types';
import { blank, example, fields, hours, money, validCosts } from '../lib/screen';
import { chartTick, compact, euro, tip } from '../lib/format';

export interface FinancialProps {costs:Costs; change:(v:Costs)=>void}
const exact=(v:number|null)=>v==null?'—':euro(v);
export default function EconomicsPanel({good,costs,change,data,stress,grid,alternative,resetBase}:FinancialProps & {
  good:Scenario[];data?:Economics;grid?:GridRow[];stress:()=>void;alternative:(v:Costs)=>void;resetBase?:()=>void
}){
  const rows=data?.rows??[];
  const ranked=rows.filter(r=>r.net!==null).sort((a,b)=>b.net!-a.net!);
  const best=ranked[0];
  const leader=best&&good.find(s=>s.index===best.index)!;
  const full=!!best;
  const bars=rows.map((r,i)=>({name:hours(good[i]),value:r.net??r.operating}));
  const missing=fields.filter(([k])=>costs[k]===null);
  return <div className="case-layout">
    <section className="size-panel inputs-panel">
      <div className="row-line"><h2>Project assumptions</h2>
        <button className="text-action" onClick={()=>change(blank)}><RotateCcw size={14}/>Reset</button></div>
      <p className="sub">Connection and fixed OPEX apply once per design. Capacity OPEX scales with installed MWh. Enter 0 only for a known zero.</p>
      {resetBase&&<button className="text-action" onClick={resetBase}>Return to base assumptions</button>}
      <div className="case-fields">
        {fields.map(([key,label],i)=><label key={key}>{label}
          <input type="number" min={key==='life'?1:0} max={i>=5?100:1e12} step={key==='life'?1:'any'}
            placeholder="Required" value={costs[key]??(key==='variable'?0:'')}
            onChange={e=>change({...costs,[key]:e.target.value===''?(key==='variable'?0:null):e.target.valueAsNumber})}/>
        </label>)}
      </div>
      {!validCosts(costs)&&<p role="alert">Use non-negative costs, 1–100 whole years and percentages from 0 to 100.</p>}
      <div className="row-line">
        <button className="outline-action" onClick={()=>change(example)}>Load example</button>
        {costs.illustrative&&<span className="case-tag">Illustrative inputs</span>}
      </div>
      {costs.illustrative&&<p className="sub">Example values for exploring the model. Reset before entering supplier quotes.</p>}
      <details className="case-help"><summary>How the screen works</summary>
        <p>Realisation discounts gross trading margin. Availability scales both realised gross and wear. These are financial sensitivities with unchanged dispatch.</p>
        <p>Annual capital recovery uses the discount rate and life. At zero discount the annual charge is CAPEX divided by life. Charges apply to eligible days divided by calendar days in each year.</p>
        <p>Implied break-even energy costs hold power and connection fixed. The added capacity threshold includes OPEX per installed MWh. Negative headroom means other charges already exceed available margin.</p>
        <p>Wear is already deducted. Avoid counting the same degradation in replacement costs. Excludes tax, debt, fees, degradation forecasts and residual value.</p>
      </details>
    </section>
    <div className="min-w-0 space-y-4">
      <section className="size-panel">
        <div className="row-line"><h2>{full?'Contribution after capital and fixed costs':'Operating contribution before fixed costs'}</h2>
          <button className="text-action" onClick={stress}>Stress tests <ArrowRight size={14}/></button></div>
        {full && leader ? <div className="case-verdict">
          <div><span>{best.net!>0?'Highest contribution this period':'No positive contribution this period'}</span>
            <strong>{hours(leader)} · {euro(best.net!)}</strong></div>
          <div><span>Implied break-even energy cost</span><strong>{exact(best.maxUnit)}/kWh</strong></div>
          <div><span>Required gross realisation</span><strong>{best.required===null?'—':best.required.toFixed(1)+'%'}</strong></div>
        </div> : <p className="sub mt-2">{missing.length?'Complete all inputs to rank sizes after costs. Blank costs stay unknown.':validCosts(costs)?'Calculating the cost comparison…':'Check the highlighted inputs.'}</p>}
        {data&&<ResponsiveContainer width="100%" height={Math.max(185,good.length*34)}>
          <BarChart data={bars} layout="vertical" margin={{right:26,top:14}}>
            <CartesianGrid horizontal={false} stroke="#e1e9f1"/>
            <XAxis type="number" tickFormatter={compact} tick={chartTick} axisLine={false} tickLine={false}/>
            <YAxis type="category" dataKey="name" width={48} tick={chartTick} axisLine={false} tickLine={false}/>
            <ReferenceLine x={0} stroke="#7292af"/>
            <Tooltip formatter={v=>[euro(Number(v)),full?'Net contribution':'Operating contribution']} contentStyle={tip} cursor={{fill:'#f2f7fc'}}/>
            <Bar dataKey="value" maxBarSize={28} isAnimationActive={false}>{bars.map((r,i)=><Cell key={r.name} fill={r.value<0?'#b4542b':good[i]===leader?'#084a94':'#126d90'}/>)}</Bar>
          </BarChart>
        </ResponsiveContainer>}
        <p className="sub">EUR · {good[0].daily.length} eligible days · {data?.years.toFixed(3)??'—'} years of charges. Historical screening before tax and financing. Results apply only to these dates.</p>
      </section>
      {grid&&grid.length>0&&<Sensitivity key={JSON.stringify(costs)} grid={grid} costs={costs} good={good} apply={change} alternative={alternative}/>}
      <section className="size-panel">
        <div className="row-line"><h2>Cost comparison</h2><span className="sub">Capital recovery {data?.recovery==null?'—':(data.recovery*100).toFixed(2)+'% / yr'}</span></div>
        <div className="overflow-auto"><table className="case-table"><thead><tr><th>Selected period</th>{good.map(s=><th key={s.index}>{hours(s)}</th>)}</tr></thead>
          <tbody>{([
            ['Operating after wear','operating'],['Upfront capital','capex'],['Capital per year','annual'],
            ['Capital charge in period','capitalCharge'],['OPEX in period','fixed'],['Net contribution','net'],
            ['Net change vs prior size','change'],['Break-even CAPEX','maxCapex'],['Energy ceiling · €/kWh','maxUnit'],
            ['Added capacity ceiling · €/kWh','extra'],['Required gross realisation','required']
          ] as const).map(([label,key])=><tr key={key} className={key==='net'?'emphasis':''}><th>{label}</th>
            {rows.map(r=><td key={r.index} title={key==='required'?'':exact(r[key])}>{key==='required'?r.required==null?'—':r.required.toFixed(1)+'%':
              ['extra','maxUnit'].includes(key)?exact(r[key]):money(r[key])}</td>)}</tr>)}
          <tr><th>Project IRR</th>{rows.map(r=><td key={r.index}>{r.irrPercent==null?'—':r.irrPercent.toFixed(2)+'%'}</td>)}</tr>
          <tr><th>Simple payback · years</th>{rows.map(r=><td key={r.index}>{r.paybackYears?.toFixed(2)??'—'}</td>)}</tr>
          </tbody>
        </table></div>
        <p className="sub mt-2">IRR and payback require whole years with at least 99% day coverage and 99% block coverage per selected reserve. They repeat average annual operating contribution less fixed costs over the project life, with no terminal value. Payback beyond project life is blank.</p>
        <p className="sub mt-2">A required realisation above 100% exceeds the historical gross margin. A dash indicates missing inputs or an undefined comparison.</p>
      </section>
    </div>
  </div>;
}


function Sensitivity({grid,costs,good,apply,alternative}:{apply:(v:Costs)=>void;alternative:(v:Costs)=>void;grid:GridRow[];costs:Costs;good:Scenario[]}){
  const [picked,pick]=useState({row:grid.findIndex(d=>d.price===costs.energy),col:grid[0].cells.findIndex(c=>c.rate===costs.realisation)});
  const selected=grid[picked.row].cells[picked.col];
  const next={...costs,energy:grid[picked.row].price,realisation:selected.rate};
  const preview=next.energy!==costs.energy||next.realisation!==costs.realisation;
  return <section className="size-panel">
    <h2>Which duration covers its costs?</h2>
    <p className="sub">Rows vary energy cost. Columns vary gross realisation. Select a cell to compare net contribution at those assumptions.</p>
    <div className="overflow-auto"><table className="choice-grid">
      <thead><tr><th>€/kWh</th>{grid[0].cells.map(c=><th key={c.rate}>{c.rate}%</th>)}</tr></thead>
      <tbody>{grid.map((r,i)=><tr key={r.price}><th>{r.price.toLocaleString('en-GB',{maximumFractionDigits:4})}</th>
        {r.cells.map((c,j)=><td key={c.rate}>
          <button data-winner={c.best??'none'} aria-pressed={i===picked.row&&j===picked.col}
            aria-label={r.price+' €/kWh, '+c.rate+'%, '+(c.best===null?'no positive size':hours(good[c.best]))} onClick={()=>pick({row:i,col:j})}>
            {c.best===null?'≤ €0':hours(good[c.best])}</button>
        </td>)}</tr>)}</tbody>
    </table></div>
    <div className="keyline flex-wrap" aria-live="polite">
      <b>{preview?"Preview · ":"Applied · "}{euro(grid[picked.row].price)}/kWh · {selected.rate}%</b>
      {good.map((s,i)=><span key={i}>{hours(s)} · {euro(selected.net[i])}</span>)}
    </div>
    {preview&&<div className="row-line mt-3">
      <button className="primary-action" onClick={()=>apply(next)}>Apply to study</button>
      <button className="outline-action" onClick={()=>alternative(next)}>Save as alternative</button>
      <button className="text-action" onClick={()=>pick({row:grid.findIndex(d=>d.price===costs.energy),col:grid[0].cells.findIndex(c=>c.rate===costs.realisation)})}>Cancel preview</button>
    </div>}
    <p className="sub mt-2">Best positive net contribution this period. ≤ €0 means none of the tested sizes had positive net contribution.</p>
  </section>;
}
