import {SolarDecision,DecisionCash} from './SolarDecision';
import {ProfileOrigin} from './LoadPreview';
import {useEffect,useRef,useState} from 'react';
import Papa from 'papaparse';
import {SolarOperations} from './SolarOperations';
import {request} from '../lib/api';
import {download} from '../lib/exports';
import {euro} from '../lib/format';
import {money} from '../lib/screen';
import {type SolarView,type Pricing,type SolarCell,type SolarRanking,type SolarSearchResult,type SolarSnapshot} from '../lib/solar';
import {validProject} from '../lib/solarSizing';
import {number} from '../lib/solarUi';
import {DesignTools} from './DesignTools';
import {SizeCurve} from './SizeCurve';
import {BudgetFrontier} from './AutoSizing';
import {ResultsBar,Metrics} from './SolarResults';
import {BudgetField,ProjectFields} from './SolarSizingSetup';
import {size,resultTab,solarTabs} from '../lib/solarLabels';
import {DesignTable,Permissions,Projects} from './SolarAlternatives';

const fmt=(n:number)=>number(n,5);

const ratios=(r:SolarCell,pv:number)=>number(r.mw/pv,4)+' MW/MWp · '+number(r.mwh/pv,4)+' MWh/MWp';
const amount=(n:number)=>Math.abs(n)<100?euro(n):money(n);

function saveGrid(data:SolarRanking,terms:Pricing,selected:number,fee?:number|null){
  download('solar-battery-sizing.csv',Papa.unparse(data.cells.map(c=>({
    objective:data.recommendation?.objective,baseline:data.recommendation?.baseline,commercial_block:c.package??false,peak_verified:data.proven??false,target_verified:data.targetProven??false,minimum_capital:data.cells[data.winner].net!>0&&c.id===data.lean,target_percent:data.targetPercent,pv_mwp:c.pv??data.pv,policy:c.policy,import_fee_eur_per_mwh:c.policy==="pv_grid"?fee:0,grid_access_eur:c.gridConnection,grid_charge_mwh:c.gridCharge,pv_charge_mwh:c.pvCharge,power_mw:c.mw,energy_mwh:c.mwh,duration_h:c.hours,mw_per_mwp:c.pv===0?0:c.mw/(c.pv??data.pv),mwh_per_mwp:c.pv===0?0:c.mwh/(c.pv??data.pv),
    basis:data.basis,period_years:data.period,annual_years:data.annualYears,selected:c.id===selected,recommended:c.id===data.winner,
    tested:c.tested,within_budget:c.eligible,budget_eur:terms.budget,bess_capex_eur:c.capex,project_capex_eur:c.projectCapex,
    project_after_wear_eur:c.operating,added_after_wear_eur:c.increment,cost_scope:data.pvPlan?"project":"battery",opex_eur:c.opex,capital_recovery_eur:c.capitalCharge,
    added_net_eur:c.batteryNet??c.net,project_net_eur:c.projectNet,bess_irr_percent:c.irrPercent,payback_years:c.paybackYears,
    discharge_mwh:c.discharge,curtailed_mwh:c.curtail,wear_eur:c.wear,...terms.costs
  }))));
}

function Marginal({row,cells}:{row:SolarCell;cells:SolarCell[]}){
  const power=cells.filter(c=>c.mw>row.mw&&c.hours===row.hours).sort((a,b)=>a.mw-b.mw)[0];
  const energy=cells.filter(c=>c.mw===row.mw&&c.hours>row.hours).sort((a,b)=>a.hours-b.hours)[0];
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
    ['Duration',c=>fmt(c.hours)+' h'],['Power / PV',c=>number(c.pv===0?0:c.mw/(c.pv??data.pv),4)+' MW/MWp'],
    ['Energy / PV',c=>number(c.pv===0?0:c.mwh/(c.pv??data.pv),4)+' MWh/MWp'],['Battery CAPEX',c=>money(c.capex)],
    ['Project CAPEX',c=>money(c.projectCapex)],['Added margin after wear',c=>amount(c.increment!)],
    [data.pvPlan?'Project OPEX':'Battery OPEX',c=>amount(c.opex)],[data.pvPlan?'Project capital recovery':'Battery capital recovery',c=>amount(c.capitalCharge)],
    ['Additional net',c=>amount(c.batteryNet??c.net!)],['Full project net',c=>amount(c.projectNet!)],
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
  rerun?:(pricing:Pricing)=>void;
  view?:SolarView;setView:(v:SolarView)=>void;
  adoptDesign?:(cell:SolarCell)=>void;
  snapshot:SolarSnapshot;result:SolarSearchResult;apply:(terms:Pricing,data:SolarRanking)=>void;
}
export default function SolarSearchResults({snapshot,result,apply,adoptDesign,rerun,view={},setView}:Props){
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

  const btm=data.basis==='site';
  const project=!!data.pvPlan;
  const tab=resultTab(view.tab);
  const update=(patch:SolarView)=>setView({...view,...patch});
  const open=(tab:string)=>update({tab});
  const years=result.years.map(y=>typeof y==='number'?y:y.year);
  const year=years.find(y=>y===view.year)??years.at(-1)!;
  const site=result.sites?.find(s=>s===view.site)??result.sites?.[0];
  const winner=cells[data.winner];
  const row=view.candidate!=null&&cells[view.candidate]?.tested?cells[view.candidate]:winner;
  const pins=(view.pins??[]).filter(i=>cells[i]?.tested);
  const pin=(pins:number[])=>update({pins});
  const panel=useRef<HTMLDivElement>(null);
  const select=(id:number)=>{if(cells[id]?.tested)update({candidate:id});};
  function show(id:number){
    select(id);
    panel.current?.scrollIntoView({block:'start'});
  }
  const seeds=cells.slice(1,data.seedCount==null?undefined:1+data.seedCount);
  const hours=[...new Set(seeds.map(c=>c.hours))];
  const powers=[...new Set(seeds.map(c=>c.mw))];
  const high=Math.max(1,...cells.filter(c=>c.eligible&&c.tested).map(c=>Math.abs(c.net!)));
  const comparison=pins.length?pins:data.top;
  const pricing=live?terms:original;
  const budget=pricing.budget??Math.max(...cells.map(c=>c.capex));
  const costs=pricing.costs;
  const basis=btm?(result.scenarioCount===1?'Annual · one site and weather year':'Annual median · '+result.scenarioCount+' site-year pairs'):
    data.basis==='weather'?'Median across '+result.years.length+' weather years':'Total for the modelled period';
  const activePV=row.pv??pv;
  const charge=project?row.operating!-row.projectNet!:row.increment!-row.net!;
  const q=setup.search!;
  const options={data,row,select};
  const energy=tab==='Energy & Markets';
  const source=site?result.loadSources?.[site]:undefined;
  const chart={cells,project,select,row,label:size,target:data.targetPercent,winnerId:data.winner,leanId:data.lean,
    budget:pricing.budget,maximum:q.unit==='%'&&!project?q.limit*pv/100:q.limit,durations:q.durations,
    pvLimit:data.pvPlan?.limit,relative:project&&q.unit==='%'};
  return <div className="space-y-4">
    <ResultsBar tabs={solarTabs} active={tab} open={open}>
      <label>Selected design <select value={row.id} onChange={e=>select(+e.target.value)}>
        {cells.filter(c=>c.tested).map(c=><option key={c.id} value={c.id}>{c===winner?'★ ':''}{size(c)}{!c.eligible?' · Over budget':''}</option>)}
      </select></label>
      {years.length>1&&<label>PV year <select value={year} onChange={e=>update({year:+e.target.value,month:undefined,day:undefined})}>
        {years.map(y=><option key={y}>{y}</option>)}</select></label>}
      {site&&result.sites!.length>1&&<label>Site <select value={site} onChange={e=>update({site:e.target.value})}>{result.sites!.map(s=><option key={s} value={s}>{result.loadSources?.[s]?.label??s}</option>)}</select></label>}
      <span className="sub">{source?.label??site??(fmt(pv)+' MWp')} · {year}</span>
      {row!==winner&&<button className="text-action" onClick={()=>select(winner.id)}>Show recommended</button>}
    </ResultsBar>
    <div ref={panel} className="selected-tools">
      <b>{row===winner?'Recommended':'Selected'} · {money(project?row.projectCapex:row.capex)} CAPEX · {amount(row.net!)} net{!row.eligible&&' · Over budget'}</b>
      <button className="text-action" aria-pressed={pins.includes(row.id)} disabled={pins.length>=5&&!pins.includes(row.id)}
        onClick={()=>pin(pins.includes(row.id)?pins.filter(i=>i!==row.id):[...pins,row.id])}>{pins.includes(row.id)?'Unpin':'Pin to compare'}</button>
    </div>
    {!btm&&setup.charging!=='pv'&&setup.importFee==null&&<p className="notice">Grid import fees unknown and excluded.</p>}
    {!data.annualYears&&<p className="notice">Partial coverage. Costs are prorated to modelled days. Annual returns require at least 99% coverage.</p>}
    {data.untested>0&&<p className="notice">{data.untested} affordable sizes remain untested. Rerun to include them.</p>}
    {data.repriced&&<p className="notice">Repriced tested designs only. Re-optimise in Investment to search for new sizes under these assumptions.</p>}
    {changed&&<p role="status" className="notice">{live?'Cost preview active. Save copy uses the previous costs until you apply the preview.':
      !valid?'Complete valid cost inputs. Showing the saved calculation.':error||'Updating prices…'}</p>}

    {tab==='Overview'&&<>
      <SolarDecision {...options} basis={basis}/>
      <div className="solar-summary">
        <DesignTools {...chart} mini/>
        <DecisionCash data={data} row={row}/>
      </div>
      <div className="row-line">
        <p className="sub">{costs.existingPV?'Existing PV · sunk capital excluded':'New PV · capital recovery included'} · {data.cached} of {data.evaluations} simulations reused</p>
        <div className="mode-buttons"><button className="outline-action" onClick={()=>open('Sizing')}>Explore sizing</button>
          <button className="primary-action" onClick={()=>open('Dispatch')}>Inspect dispatch</button></div>
      </div>
    </>}
    {tab==='Sizing'&&<>
      {data.paired&&<Permissions {...options} result={result} sizing/>}
      {project&&<Projects {...options}/>}
    </>}
    {tab==='Investment'&&<>
      <section className="size-panel space-y-3"><h2>Selected investment</h2>
        <Metrics items={[[ 'Project net',amount(row.projectNet!)],['Battery net vs same PV',amount(row.batteryNet??row.net!)],['Project CAPEX',money(row.projectCapex)],['Battery CAPEX',money(row.capex)]]}/>
        <Metrics items={[['PV investment',money(row.projectCapex-row.capex)],['Battery power',money(row.mw*costs.batteryCapexPerMW)],
          ['Battery energy',money(row.mwh*costs.batteryCapexPerMWh)],['Connection & access',money(row.mw?(costs.connection??0)+(row.gridConnection??0):0)]]}/>
        <p>{project?'Project savings vs grid only':'Battery contribution vs PV only'} after wear {euro(project?row.operating!:row.increment!)} less {euro(row.opex)} OPEX and {euro(row.capitalCharge)} capital recovery = <b>{euro(row.net!)} net</b>.</p>
        <p className="sub">{euro(charge)} total fixed costs · Battery IRR {row.irrPercent==null?'—':number(row.irrPercent)+'%'} · Payback {row.paybackYears==null?'—':number(row.paybackYears)+' years'}</p>
        {pricing.budget!=null&&<p>{project?'Project':'Battery'} budget {money(pricing.budget)} · {money(pricing.budget-(project?row.projectCapex:row.capex))} remaining</p>}
      </section>
    <details open className="size-panel space-y-3 solar-reprice">
      <summary>Cost sensitivity and budget</summary>
      <p className="sub">Preview revised costs on tested sizes with dispatch held fixed. Apply before saving. Rerun to search for new sizes or change import fees.</p>
      <BudgetField project={project} value={terms.budget} change={budget=>edit({...terms,budget})}/>
      <ProjectFields newBuild={project} battery={data.pvPlan?.goal!=='solar'} costs={terms.costs} change={costs=>edit({...terms,costs})}/>
      <div className="row-line"><button className="outline-action" onClick={()=>{edit(original);warn('');}}>Reset preview</button>
        {rerun&&<button className="primary-action" disabled={changed&&!live} onClick={()=>rerun(pricing)}>Re-optimise with revised assumptions</button>}
        <button className="primary-action" disabled={!live} onClick={()=>apply(terms,data)}>Apply revised costs</button></div>
    </details>

    </>}
    {tab==='Sizing'&&<>
      <div className="row-line">
        <button className="outline-action" onClick={()=>saveGrid(data,pricing,row.id,setup.importFee)}>Export sizing CSV</button>
        {adoptDesign&&!changed&&activePV>0&&(btm||!!row.mw)&&<button className="outline-action" onClick={()=>adoptDesign(row)}>Use in single system</button>}
      </div>
      <DesignTools {...chart} blocks={!!q.powerBlockKW}/>
      {!project&&!data.paired&&<>
        <SizeCurve cells={cells} select={show} solar target={data.targetPercent} seedCount={data.seedCount} verified={data.verified} proven={data.proven}/>
        <section className="size-panel space-y-3">
          <details><summary>Starting grid · additional net vs PV only</summary>
          <button className="size-chip" aria-pressed={!row.id} onClick={()=>select(0)}>PV only · €0</button>
      <div className="overflow-auto"><table className="choice-grid power-grid" aria-label="Additional net by power and duration">
        <thead><tr><th>MW / h</th>{hours.map(h=><th key={h}>{fmt(h)} h</th>)}</tr></thead>
        <tbody>{powers.map((mw,i)=><tr key={mw}><th>{fmt(mw)} MW</th>
          {cells.slice(1+i*hours.length,1+(i+1)*hours.length).map(c=>{
            const strength=Math.abs(c.net??0)/high;
            const label=!c.eligible?'Over budget':c.tested?amount(c.net!):'Untested';
            return <td key={c.id}><button disabled={!c.tested} aria-label={size(c)+', '+label} aria-pressed={row.id===c.id} onClick={()=>select(c.id)}
              style={{background:!c.eligible||!c.tested?'#eff3f7':'hsl('+(c.net!<0?8:174)+' 55% '+(97-25*strength)+'%)',color:'#092d43'}}>
              {winner.id===c.id?'★ ':''}{label}</button></td>;
          })}</tr>)}</tbody>
      </table></div></details>

          {row.mw>0&&<><b>{ratios(row,pv)}</b><Marginal row={row} cells={cells}/></>}
        </section>
      </>}
      <details className="size-panel"><summary>All tested designs</summary><DesignTable {...options}/></details>
    <section className="size-panel space-y-3">
      <div className="row-line"><h2>{pins.length?'Pinned sizes · '+pins.length+'/5':'Top affordable sizes'}</h2>
        {pins.length>0&&<button className="text-action" onClick={()=>pin([])}>Show top five</button>}</div>
      {comparison.length?<Compare data={data} ids={comparison} select={show}/>:<p>No tested battery fits the budget.</p>}
      <p className="sub">{btm?'Full project net measures savings against grid only. ':''}Battery returns use incremental cash after wear and OPEX. Payback is shown only within battery life.</p>
    </section>

      {!project&&!data.paired&&budget>0&&<BudgetFrontier key={budget} data={data} budget={budget} select={show} solar/>}
    </>}
    {!['Sizing','Investment'].includes(tab)&&<SolarOperations snapshot={snapshot} result={result} row={row} year={year} site={site}
      view={view} update={update} tab={energy?btm?'Consumption':'Markets':tab}/>}
    {energy&&<details className="size-panel" open={view.tab==='Scenarios'}><summary>Scenario details</summary>
      <SolarOperations snapshot={snapshot} result={result} row={row} year={year} site={site}
        view={view} update={update} tab="Scenarios"/>
    </details>}
    <details className="size-panel space-y-2"><summary>Operating assumptions</summary>
      <p>{basis} · {project?'Annual savings vs grid only':'Incremental net vs same PV without storage'} · {data.targetPercent??95}% target</p>
      {source&&<ProfileOrigin source={source}/>}
      {btm?<p>{setup.annualLoadMWh} MWh · Import {setup.importTariff} €/MWh · Export {setup.exportTariff} €/MWh</p>:
        <p>{snapshot.study?.preview.markets.join(' → ').toUpperCase()} · {setup.charging==='compare'?'Both permissions':setup.charging==='pv'?'Solar only':'Solar and grid'}</p>}
      <p>{money(costs.batteryCapexPerMW/1000)}/kW · {money(costs.batteryCapexPerMWh/1000)}/kWh · {money(costs.connection??0)} connection · {money(costs.fixed??0)}/year fixed · {money(costs.batteryOpexPerMWhYear)}/MWh/year · {costs.batteryLifeYears} years · {number(100*costs.discountRate)}% discount rate</p>
      <p>{costs.existingPV?'PV sunk capital excluded':money(costs.pvCapexPerMWp/1000)+'/kWp · '+costs.pvLifeYears+' years'} · {money(costs.pvOpexPerMWpYear/1000)}/kWp/year</p>
      <button className="text-action" onClick={()=>download('study-assumptions.json',JSON.stringify({settings:{...setup,...pricing},datasets:snapshot.profiles,loadSources:result.loadSources,coverage:result.coverage,markets:snapshot.study?.preview.markets,
        basis,recommendation:data.recommendation,selected:row,winner,efficient:winner.net!>0&&data.lean!=null?cells[data.lean]:undefined,
        legacyReplay:snapshot.legacyReplay??false},null,2))}>Export assumptions</button>
      <p>{setup.technology} · {snapshot.profiles.pv?.filename??'Built-in PV'} · {number(setup.battery.roundtripEfficiency*100)}% efficiency · {euro(setup.battery.wearCostPerMWh)}/MWh internal wear</p>
      <p>{btm?'Hourly UTC · solar charging · overnight carry · '+(source?.label??snapshot.profiles.load?.filename??site):
        '15 minutes · Prague delivery · empty daily boundaries · '+(setup.charging==='pv'?'PV charging only':(setup.importFee==null?'Unknown import fee':euro(setup.importFee)+'/MWh import fee')+' · '+money(setup.gridConnection??0)+' grid access CAPEX')}</p>
      <p>Export limit {setup.exportLimitMW==null?'unlimited':setup.exportLimitMW+' MW'} · Perfect foresight</p>
      {data.pvPlan?.goal!=='solar'&&<p>{number(setup.battery.roundtripEfficiency*100,2)}% round-trip efficiency · {euro(setup.battery.wearCostPerMWh)}/MWh wear · {setup.battery.maxCyclesPerDay??'Unlimited'} cycles per Prague day · {btm?'Empty at both year boundaries':'Empty at both daily boundaries'}</p>}
      {!btm&&setup.charging!=='pv'&&<p>Grid import limit {setup.importLimitMW} MW · {setup.importFee==null?'Unknown import fee':euro(setup.importFee)+'/MWh import fee'} · {money(setup.gridConnection??0)} additional grid CAPEX. Charging permissions describe physical operation only.</p>}
    </details>
    {result.coverage&&<details className="size-panel space-y-2"><summary>Coverage and exclusions</summary>
      {result.coverage.map(c=><p key={c.year}>{c.year} PV · {c.firstDate} to {c.lastDate} · {c.modelledDays}/{c.expectedDays} days · {c.excludedMarketDays} excluded for prices · {c.excludedPvDays} for PV</p>)}</details>}
  </div>;
}
