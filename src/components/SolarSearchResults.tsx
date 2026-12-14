import {useEffect,useRef,useState} from 'react';
import Papa from 'papaparse';
import {marketColors,marketLabels} from '../types';
import {request} from '../lib/api';
import {download} from '../lib/exports';
import {euro} from '../lib/format';
import {money} from '../lib/screen';
import {btmFlows,hybridFlows,type Detail,type Pricing,type SolarCell,type SolarRanking,type SolarSearchResult,type SolarSnapshot} from '../lib/solar';
import {validProject} from '../lib/solarSizing';
import {number,useSolarJob} from '../lib/solarUi';
import {BudgetFrontier} from './AutoSizing';
import {DispatchPlots,Metrics} from './SolarResults';
import {BudgetField,ProjectFields} from './SolarSizingSetup';
import {Popover} from './StudyTools';

const fmt=(n:number)=>number(n,5);
const size=(r:SolarCell)=>r.mw?fmt(r.mw)+' MW / '+fmt(r.mwh)+' MWh':'PV only';
const ratios=(r:SolarCell,pv:number)=>number(r.mw/pv,4)+' MW/MWp · '+number(r.mwh/pv,4)+' MWh/MWp';
const amount=(n:number)=>Math.abs(n)<100?euro(n):money(n);

function Dispatch({snapshot,result,cell}:{snapshot:SolarSnapshot;result:SolarSearchResult;cell:SolarCell}){
  const btm=snapshot.kind==='btm';
  const years=result.years.map(y=>typeof y==='number'?y:y.year);
  const [year,choose]=useState(years.at(-1)!);
  const [site,pick]=useState(result.sites?.[0]);
  const scenario=result.years[years.indexOf(year)];
  const dates=typeof scenario==='number'?[]:scenario.dates;
  const [day,changeDay]=useState('');
  const date=day||dates[0];
  const job=useSolarJob<Detail>();
  const [loaded,show]=useState('');
  const key=year+'/'+(site??date);
  const rows=loaded===key?job.result?.rows:undefined;
  const selected=btm?day||year+'-01-01':date;
  const period=btm?rows?.filter(r=>r.datetime.startsWith(selected)):rows;
  const prices=snapshot.study?.preview.markets.map(m=>({key:m+'_price',label:marketLabels[m],color:marketColors[m]}));
  return <div className="space-y-3">
    <div className="flex flex-wrap gap-3 items-center">
      <label>PV year <select value={year} disabled={job.busy} onChange={e=>{choose(+e.target.value);changeDay('');}}>
        {years.map(y=><option key={y}>{y}</option>)}</select></label>
      {btm?<label>Site <select disabled={job.busy} value={site} onChange={e=>pick(e.target.value)}>
        {result.sites?.map(s=><option key={s}>{s}</option>)}</select></label>:
        <label>Delivery day <select disabled={job.busy} value={date} onChange={e=>changeDay(e.target.value)}>
          {dates.map(d=><option key={d}>{d}</option>)}</select></label>}
      {btm&&<label>Day (UTC) <input type="date" min={year+'-01-01'} max={year+'-12-31'} value={selected} onChange={e=>changeDay(e.target.value)}/></label>}
      {!rows&&<button className="primary-action" disabled={job.busy}
        onClick={()=>void job.start('/api/'+snapshot.kind+'/runs/'+snapshot.run.runId+'/detail',
          {year,site,date:btm?undefined:date,candidate:cell.id},()=>show(key))}>{job.busy?'Loading…':'Load dispatch'}</button>}
      {btm&&rows&&<button className="outline-action" onClick={()=>download('btm-'+year+'.csv',Papa.unparse(rows))}>Export full year CSV</button>}
    </div>
    {job.error&&<p role="alert" className="notice">{job.error}</p>}
    {period&&(!period.length?<p>Select a date in {year}.</p>:<DispatchPlots rows={period} flows={btm?btmFlows:hybridFlows}
      prices={prices} clock="UTC" filename={snapshot.kind+'-'+cell.id+'-'+selected+'.csv'}/>)}
  </div>;
}

function saveGrid(data:SolarRanking,terms:Pricing){
  download('solar-battery-sizing.csv',Papa.unparse(data.cells.map(c=>({
    pv_mwp:data.pv,power_mw:c.mw,energy_mwh:c.mwh,duration_h:c.hours,mw_per_mwp:c.mw/data.pv,mwh_per_mwp:c.mwh/data.pv,
    basis:data.basis,period_years:data.period,annual_years:data.annualYears,selected:c.id===data.winner,
    tested:c.tested,within_budget:c.eligible,budget_eur:terms.budget,bess_capex_eur:c.capex,project_capex_eur:c.projectCapex,
    project_after_wear_eur:c.operating,added_after_wear_eur:c.increment,bess_opex_eur:c.opex,bess_capital_recovery_eur:c.capitalCharge,
    added_net_eur:c.net,project_net_eur:c.projectNet,bess_irr_percent:c.irrPercent,payback_years:c.paybackYears,
    discharge_mwh:c.discharge,curtailed_mwh:c.curtail,wear_eur:c.wear,...terms.costs
  }))));
}

function Marginal({row,cells}:{row:SolarCell;cells:SolarCell[]}){
  const power=cells.find(c=>c.mw>row.mw&&c.hours===row.hours);
  const energy=cells.find(c=>c.mw===row.mw&&c.hours>row.hours);
  return <div className="sub space-y-1">
    {([['MW',power],['MWh',energy]] as const).map(([unit,c])=>{
      const delta=c&&(unit==='MW'?c.mw-row.mw:c.mwh-row.mwh);
      const value=c?.tested&&delta?(c.net!-row.net!)/delta:null;
      return <p key={unit}>{unit==='MW'?'Next power at the same duration':'Next duration at the same power'} · {c?
        <>{size(c)} · {value==null?'Untested':amount(c.net!-row.net!)+' net change ('+amount(value)+'/'+unit+')'}{!c.eligible&&' · Over budget'}</>:'Highest step'}</p>;
    })}
  </div>;
}

function Compare({data,ids,select}:{data:SolarRanking;ids:number[];select:(id:number)=>void}){
  const rows:[string,(c:SolarCell)=>string][]=[
    ['Duration',c=>fmt(c.hours)+' h'],['Power / PV',c=>number(c.mw/data.pv,4)+' MW/MWp'],
    ['Energy / PV',c=>number(c.mwh/data.pv,4)+' MWh/MWp'],['Battery CAPEX',c=>money(c.capex)],
    ['Project CAPEX',c=>money(c.projectCapex)],['Added margin after wear',c=>amount(c.increment!)],
    ['Battery OPEX',c=>amount(c.opex)],['Battery capital recovery',c=>amount(c.capitalCharge)],
    ['Additional net',c=>amount(c.net!)],['Full project net',c=>amount(c.projectNet!)],
    ['Battery IRR',c=>c.irrPercent==null?'—':number(c.irrPercent)+'%'],
    ['Battery payback',c=>c.paybackYears==null?'—':number(c.paybackYears)+' yr'],
    ['Discharge',c=>number(c.discharge!)+' MWh'],['Curtailment',c=>number(c.curtail!)+' MWh']
  ];
  return <div className="overflow-auto"><table className="case-table shortlist">
    <thead><tr><th>Configuration</th>{ids.map(id=><th key={id}><button className="text-action" onClick={()=>select(id)}>
      {size(data.cells[id])}{!data.cells[id].eligible&&' · Over budget'}</button></th>)}</tr></thead>
    <tbody>{rows.map(([label,render])=><tr key={label} className={label==='Additional net'?'emphasis':''}>
      <th>{label}</th>{ids.map(id=><td key={id}>{render(data.cells[id])}</td>)}</tr>)}</tbody>
  </table></div>;
}

interface Props {
  adoptDesign?:(cell:SolarCell)=>void;
  snapshot:SolarSnapshot;result:SolarSearchResult;apply:(terms:Pricing,data:SolarRanking)=>void;
}
export default function SolarSearchResults({snapshot,result,apply,adoptDesign}:Props){
  const setup=snapshot.settings;
  const original={costs:setup.costs!,budget:setup.search!.budget};
  const [terms,edit]=useState<Pricing>(original);
  const [preview,render]=useState<{terms:Pricing;data:SolarRanking}>();
  const [error,warn]=useState('');
  const changed=JSON.stringify(terms)!==JSON.stringify(original);
  const valid=validProject(terms.costs)&&(terms.budget==null||terms.budget>=0&&terms.budget<=1e12);
  const run=snapshot.run.runId;
  useEffect(()=>{
    if(!changed||!valid)return;
    const controller=new AbortController();
    const timer=setTimeout(()=>{
      request<SolarRanking>('/api/solar/'+run+'/price',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(terms),signal:controller.signal}).then(data=>{
          if(!controller.signal.aborted){render({terms,data});warn('');}
        }).catch(e=>{if(!controller.signal.aborted)warn(e.message);});
    },250);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[run,changed,valid,terms]);
  const live=changed&&valid&&terms===preview?.terms;
  const data=live?preview.data:result.search;
  const {cells,pv}=data;
  const [pick,select]=useState<number>();
  const [pins,pin]=useState<number[]>([]);
  const grid=useRef<HTMLElement>(null);
  const show=(id:number)=>{select(id);grid.current?.scrollIntoView({block:'start'});};
  const row=cells[pick??data.winner],winner=cells[data.winner];
  const hours=[...new Set(cells.slice(1).map(c=>c.hours))];
  const powers=[...new Set(cells.slice(1).map(c=>c.mw))];
  const high=Math.max(1,...cells.filter(c=>c.eligible&&c.tested).map(c=>Math.abs(c.net!)));
  const tested=cells.filter(c=>c.tested&&c.id).length;
  const comparison=pins.length?pins:data.top;
  const budget=(live?terms:original).budget??Math.max(...cells.map(c=>c.capex));
  const btm=data.basis==='site';
  const basis=btm?'Median annual benefit across '+result.scenarioCount+' site and weather pairs':
    data.basis==='weather'?'Median across '+result.years.length+' weather years':'Total for the modelled period';
  return <div className="space-y-4">
    <section className="recommendation">
      <div><span>{!data.annualYears?'Exploratory · ':''}Best tested option · {fmt(pv)} MWp</span>
        <strong>{size(winner)}</strong><small>{winner.id?ratios(winner,pv):data.top.length?'No affordable battery tested adds positive net value.':'No tested battery is within budget.'}</small></div>
      <div><span>Additional net vs PV only</span><strong>{amount(winner.net!)}</strong><small>{btm?'Per year':'Modelled period'}</small></div>
      <div><span>Battery CAPEX</span><strong>{money(winner.capex)}</strong><small>{tested} of {cells.length-1} sizes tested</small></div>
      <button className="outline-action" onClick={()=>show(winner.id)}>Show best size</button>
    </section>
    <p className="sub">{basis}. Each design is paired with the same PV-only system before ranking.
      {' '}{data.cached} of {data.evaluations} simulations reused.</p>
    <p className="sub">{result.gridBill!=null&&'Grid-only bill '+money(result.gridBill)+' per year · '}
      PV-only project net {amount(cells[0].projectNet!)} · {(live?terms:original).costs.existingPV?'Existing PV, sunk CAPEX excluded':'New PV, capital recovery included'}</p>
    {!data.annualYears&&<p className="notice">Partial coverage. Costs are prorated to modelled days. Battery IRR and payback require complete years with at least 99% coverage.</p>}
    {data.untested>0&&<p className="notice">{data.untested} affordable sizes remain untested. Run the full grid with these inputs to include them.</p>}
    <details className="size-panel space-y-3 solar-reprice">
      <summary>Cost sensitivity and budget</summary>
      <p className="sub">Preview revised costs on tested sizes with dispatch held fixed. Apply the preview before saving a copy.</p>
      <BudgetField value={terms.budget} change={budget=>edit({...terms,budget})}/>
      <ProjectFields costs={terms.costs} change={costs=>edit({...terms,costs})}/>
      <div className="row-line"><button className="outline-action" onClick={()=>{edit(original);warn('');}}>Reset preview</button>
        <button className="primary-action" disabled={!live} onClick={()=>apply(terms,data)}>Apply revised costs</button></div>
    </details>
    {changed&&<p role="status" className="notice">{live?'Cost preview active. Save copy uses the previous costs until you apply the preview.':
      !valid?'Complete valid cost inputs. Showing the saved calculation.':error||'Updating prices…'}</p>}
    <section className="size-panel space-y-3" ref={grid}>
      <div className="row-line"><h2>Additional net vs PV only</h2>
        <button className="outline-action" onClick={()=>saveGrid(data,live?terms:original)}>Export sizing CSV</button></div>
      <div className="row-line"><button className="size-chip" aria-pressed={!row.id} onClick={()=>select(0)}>PV only · €0</button>
        <span className="sub">★ Best tested option · Green adds value · Red loses value</span></div>
      <div className="overflow-auto"><table className="choice-grid power-grid" aria-label="Additional net by power and duration">
        <thead><tr><th>MW / h</th>{hours.map(h=><th key={h}>{fmt(h)} h</th>)}</tr></thead>
        <tbody>{powers.map((mw,i)=><tr key={mw}><th>{fmt(mw)} MW</th>
          {cells.slice(1+i*hours.length,1+(i+1)*hours.length).map(c=>{
            const strength=Math.abs(c.net??0)/high;
            const label=!c.eligible?'Over budget':c.tested?amount(c.net!):'Untested';
            return <td key={c.id}><button aria-label={size(c)+', '+label} aria-pressed={row.id===c.id} onClick={()=>select(c.id)}
              style={{background:!c.eligible||!c.tested?'#eff3f7':'hsl('+(c.net!<0?8:174)+' 55% '+(97-25*strength)+'%)',color:'#092d43'}}>
              {winner.id===c.id?'★ ':''}{label}</button></td>;
          })}</tr>)}</tbody>
      </table></div>
      <div className="row-line selected-size">
        <div><strong>{size(row)}</strong><p className="sub">{row.id?ratios(row,pv):'PV-only baseline'}{!row.eligible&&' · Over budget'}</p></div>
        {row.tested&&<div className="flex flex-wrap gap-2">
          <button className="outline-action" aria-pressed={pins.includes(row.id)} disabled={pins.length>=5&&!pins.includes(row.id)}
            onClick={()=>pin(pins.includes(row.id)?pins.filter(i=>i!==row.id):[...pins,row.id])}>{pins.includes(row.id)?'Unpin':'Pin to compare'}</button>
          {adoptDesign&&!changed&&(btm||!!row.id)&&<button className="outline-action" onClick={()=>adoptDesign(row)}>Use in single system</button>}
          <Popover key={row.id} title={size(row)+' · Dispatch'} trigger="Inspect dispatch" primary>
            <Dispatch snapshot={snapshot} result={result} cell={row}/></Popover>
        </div>}
      </div>
      <Metrics items={[['Battery CAPEX',money(row.capex)],['Additional net',row.tested?amount(row.net!):'Untested'],
        ['Project CAPEX',money(row.projectCapex)],['Full project net',row.tested?amount(row.projectNet!):'Untested']]}/>
      {row.tested&&!!row.id&&<>
        <p className="sub">Added margin after wear {amount(row.increment!)} less {amount(row.opex)} battery OPEX and {amount(row.capitalCharge)} capital recovery.</p>
        <Marginal row={row} cells={cells}/>
      </>}
    </section>
    <section className="size-panel space-y-3">
      <div className="row-line"><h2>{pins.length?'Pinned sizes · '+pins.length+'/5':'Top affordable sizes'}</h2>
        {pins.length>0&&<button className="text-action" onClick={()=>pin([])}>Show top five</button>}</div>
      {comparison.length?<Compare data={data} ids={comparison} select={show}/>:<p>No tested battery fits the budget.</p>}
      <p className="sub">{btm?'Full project net measures savings against grid only. ':''}Battery returns use incremental cash after wear and OPEX. Payback is shown only within battery life.</p>
    </section>
    {budget>0&&<BudgetFrontier key={budget} data={data} budget={budget} select={show} solar/>}
    {result.coverage&&<details className="size-panel space-y-2"><summary>Coverage and exclusions</summary>
      {result.coverage.map(c=><p key={c.year}>{c.year} PV · {c.firstDate} to {c.lastDate} · {c.modelledDays}/{c.expectedDays} days · {c.excludedMarketDays} excluded for prices · {c.excludedPvDays} for PV</p>)}</details>}
  </div>;
}
