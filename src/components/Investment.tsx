import {useState} from 'react';
import {request} from '../lib/api';
import {blank,fields, hours, money, validCosts} from '../lib/screen';
import {euro} from '../lib/format';
import {Thresholds} from './DurationValue';
import type {Assessment, Costs, Offer, Scenario, StressCase} from '../types';
import EconomicsPanel from './Economics';

const modes=[['off','No CAPEX'],['ceiling','Break-even CAPEX'],['parametric','Parametric CAPEX'],['quotes','Supplier quotations']] as const;

function Suppliers({good,url,costs,change,data}:{good:Scenario[];url:string;costs:Costs;change:(v:Costs)=>void;data?:Assessment}){
  const [error,warn]=useState('');
  const [loading,busy]=useState(false);
  const [incoming,stage]=useState<Offer[]>();
  const offers=costs.offers??[];
  async function upload(file:File){
    const form=new FormData();form.append('file',file);busy(true);warn('');stage(undefined);
    try{stage(await request<Offer[]>(url+'/offers',{method:'POST',body:form}));}
    catch(e){warn((e as Error).message);}finally{busy(false);}
  }
  function apply(next:Offer[]){
    change({...costs,offers:next});stage(undefined);warn('');
  }
  const ranked=data?.offers.filter(q=>q.net!==null).sort((a,b)=>b.net!-a.net!)??[];
  return <section className="size-panel space-y-3">
    <div className="row-line"><h2>Compare turnkey offers</h2>
      <a className="outline-action" href={url+'/offers'} download>Download Excel template</a></div>
    <p className="sub">Use total installed prices including the connection. Enter the same usable energy and technical basis as the completed study. For different efficiency or operating limits, run a separate physical study.</p>
    <div className="row-line"><label className="sub">Import values from the template · .xlsx or CSV
      <input className="block mt-1 max-w-full" type="file" accept=".xlsx,.csv" disabled={loading} onChange={e=>{
        const file=e.target.files?.[0];if(file)void upload(file);e.target.value='';
      }}/></label>
      {incoming&&<button className="primary-action" onClick={()=>apply(incoming)}>Use {incoming.length} offers · replace list</button>}</div>
    {incoming&&<p className="sub">{incoming.map(q=>q.supplier+' · '+q.mwh+' MWh · '+money(q.price)).join('  /  ')}</p>}
    <form className="offer-entry" onSubmit={e=>{
      e.preventDefault();const f=new FormData(e.currentTarget);
      const b=good[Number(f.get('size'))].battery;
      const supplier=String(f.get('supplier')).trim();
      if(!supplier)return warn('Enter the supplier name.');
      const optional=(key:string)=>f.get(key)?Number(f.get(key)):null;
      const q:Offer={supplier,mw:b.maxPowerMW,mwh:b.capacityMWh,price:Number(f.get('price')),opex:optional('opex'),availability:optional('availability'),life:optional('life'),warranty:optional('warranty'),notes:String(f.get('notes'))};
      const next=offers.filter(o=>!(o.supplier.toLowerCase()===supplier.toLowerCase()&&Math.abs(o.mwh-b.capacityMWh)<1e-8));
      if(next.length>=120)return warn('Up to 120 offers per study.');
      apply([...next,q]);
    }}>
      <label>Supplier<input name="supplier" required maxLength={80}/></label>
      <label>Duration<select name="size">{good.map((s,i)=><option key={i} value={i}>{hours(s)}</option>)}</select></label>
      <label>Turnkey €<input name="price" type="number" step="any" min=".01" max={1e12} required/></label>
      <label>OPEX €/year<input name="opex" type="number" min={0} step="any" max={1e12} placeholder="Study"/></label>
      <details><summary>Optional terms</summary><div className="offer-entry mt-2">
        <label>Availability %<input name="availability" type="number" min={0} max={100} step="any" placeholder="Study"/></label>
        <label>Life · years<input name="life" type="number" min={1} max={100} placeholder="Study"/></label>
        <label>Warranty · MWh<input name="warranty" type="number" min={0} max={1e12} step="any"/></label>
        <label>Source / terms<input name="notes" maxLength={300}/></label></div></details>
      <button className="outline-action" disabled={loading}>Add / update price</button>
    </form>
    {error&&<p role="alert">{error}</p>}
    {!!offers.length&&<>
      {ranked.length>0&&<div className="notice">Highest net contribution among {ranked.length} priced cases · {ranked[0].supplier} · {ranked[0].mwh} MWh · {money(ranked[0].net)}{ranked[0].net!<=0?' · None positive':''}</div>}
      {ranked.length<offers.length&&<p className="sub">Enter discount, life and annual OPEX to calculate all net results.</p>}
      <div className="overflow-auto"><table className="case-table"><thead><tr>{['Supplier','MWh','Total €','€/kWh','Net €','Extra cost €','€/extra kWh','Extra net €','Limit €','Headroom €','OPEX €/yr','Life','Avail.','Warranty MWh','Terms',''].map(k=><th key={k}>{k}</th>)}</tr></thead>
        <tbody>{data?.offers.map((q,i)=><tr key={i}><th>{q.supplier}</th><td>{q.mwh}</td><td>{money(q.price)}</td><td>{euro(q.allIn)}</td><td>{money(q.net)}</td>
          <td>{money(q.addedPrice)}</td><td>{q.addedUnit==null?'—':euro(q.addedUnit)}</td><td>{money(q.change)}</td><td>{money(q.limit)}</td>
          <td className={(q.headroom??0)<0?'loss':''}>{money(q.headroom)}</td><td>{money(q.effectiveOpex)}</td><td>{q.effectiveLife??'—'}</td><td>{q.effectiveAvailability}%</td>
          <td>{q.warranty??'—'}{q.warranty!=null&&q.impliedLifetime!=null&&q.impliedLifetime>q.warranty?' · Exceeded':''}</td><td>{q.notes}</td>
          <td><button className="text-action" onClick={()=>apply(offers.filter(o=>o.supplier!==q.supplier||o.mwh!==q.mwh))}>Remove</button></td></tr>)}</tbody></table></div>
      <p className="sub">Changes compare consecutive offers from the same supplier. Limit is the maximum premium at equal period net, including differences in OPEX, availability and capital recovery. Warranty flags repeat observed throughput over the assumed life for windows of at least 0.99 years. No physical degradation simulation.</p></>}
  </section>;
}

export default function Investment({good,costs,change,data,tests,url,alternative,resetBase,stress}:{
  good:Scenario[];costs:Costs;change:(c:Costs)=>void;data?:Assessment;tests:StressCase[];url:string;
  alternative:(c:Costs)=>void;resetBase?:()=>void;stress:()=>void
}){
  const mode=costs.mode??'parametric';
  const keep=(v:Costs)=>change({...v,mode:'parametric',offers:costs.offers});
  function switchMode(id:Costs['mode']){
    if(id===mode)return;
    const next={...costs,mode:id};
    // Drop only out-of-range entries when leaving an unfinished form.
    for(const [key] of fields){
      if(!validCosts({...blank,[key]:costs[key]}))Object.assign(next,{[key]:blank[key]});
    }
    change(next);
  }
  return <div className="space-y-4">
    <div className="row-line"><div className="flex flex-wrap gap-2">{modes.map(([id,label])=><button key={id} className="size-chip" aria-pressed={mode===id} onClick={()=>switchMode(id)}>{label}</button>)}</div>
    {resetBase&&<button className="text-action" onClick={resetBase}>Return to base assumptions</button>}</div>
    {mode==='off'?<section className="size-panel space-y-3"><h2>Market value only</h2>
      <p>Trading margin and sizing use dispatch and wear. No investment assumptions apply.</p>
      <p className="sub">Select Break-even CAPEX to find the maximum affordable premium. Use Parametric CAPEX for component costs or Supplier quotations to compare total installed prices.</p></section>:
    <>
      {mode!=='parametric'&&<section className="size-panel space-y-2">
        <div className="row-line"><h2>Shared financial assumptions</h2>{costs.illustrative&&<span className="case-tag">Illustrative inputs</span>}</div>
        <div className="offer-entry">{fields.slice(3).map(([k,label])=><label key={k}>{label}
          <input type="number" min={k==='life'?1:0} max={k==='fixed'||k==='variable'?1e12:100} step={k==='life'?1:'any'}
            placeholder={k==='fixed'?'For total limit':'Required'} value={costs[k]??(k==='variable'?0:'')}
            onChange={e=>change({...costs,[k]:e.target.value===''?(k==='variable'?0:null):e.target.valueAsNumber})}/></label>)}</div>
        <p className="sub">Life and discount determine incremental ceilings. Fixed costs also determine total ceilings. Gross realisation applies before wear, availability after wear. Financial inputs leave dispatch unchanged.</p>
        {!validCosts(costs)&&<p role="alert">Check percentages, positive whole years and non-negative OPEX.</p>}
      </section>}
      {mode==='quotes'&&<Suppliers {...{good,url,costs,change,data}}/>}
      {mode==='parametric'&&<EconomicsPanel good={good} costs={costs} change={keep} alternative={alternative}
        stress={stress} data={validCosts(costs)?data?.base:undefined} grid={data?.grid}/>}
      {data?.base.recovery!=null&&<Thresholds {...{data,good,tests,costs}}/>}
    </>}
  </div>;
}
