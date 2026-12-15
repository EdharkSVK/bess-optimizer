import Papa from 'papaparse';
import {marketColors,marketLabels,markets} from '../types';
import {download} from '../lib/exports';
import {chartColors as color,euro} from '../lib/format';
import {number} from '../lib/solarUi';
import type {PlotRow,SolarCell,SolarSearchResult,SolarSnapshot,SolarView} from '../lib/solar';
import {useSolarDetail} from '../lib/useSolarDetail';
import {solarDestinations} from '../lib/solarLabels';
import {DispatchPlots} from './SolarDispatch';
import {Metrics} from './SolarResults';
import {SolarCash,type CashStep} from './SolarCash';
import {PeriodPlot} from './SolarPeriod';
import MarketPreview from './MarketPreview';

type Scope={year:number;site?:string;dates:string[];offset:number};
function scenarios(result:SolarSearchResult){
  let offset=0;
  const list:Scope[]=[];
  for(const item of result.years){
    if(typeof item==='number'){
      for(const site of result.sites!)list.push({year:item,site,dates:[],offset:offset++});
    }else{
      list.push({year:item.year,dates:item.dates,offset});
      offset+=item.dates.length;
    }
  }
  return list;
}
const mwh=(n:number)=>number(n,3)+' MWh';
function siteDays(rows:PlotRow[],buy:number,sell:number){
  const days:PlotRow[]=[];
  for(let i=0;i<rows.length;i+=24){
    const block=rows.slice(i,i+24);
    const sum=(key:string)=>block.reduce((s,r)=>s+Number(r[key]),0);
    const before=sum('loadMW')*buy,after=sum('importMW')*buy-sum('exportMW')*sell;
    days.push({datetime:block[0].datetime.slice(0,10),before,after,benefit:before-after,
      peak:Math.max(...block.map(r=>+r.importMW)),discharge:sum('batteryToLoadMW'),
      pvToLoadMW:sum('pvToLoadMW'),pvChargeMW:sum('pvChargeMW'),exportMW:sum('exportMW'),
      curtailMW:sum('curtailMW'),importMW:sum('importMW')});
  }
  return days;
}

export function SolarOperations({snapshot,result,row,view,update,tab,year,site}:{
  snapshot:SolarSnapshot;result:SolarSearchResult;row:SolarCell;view:SolarView;update:(v:SolarView)=>void;
  tab:string;year:number;site?:string
}){
  const btm=snapshot.kind==='btm';
  const config=snapshot.settings;
  const list=scenarios(result);
  const scope=list.find(s=>s.year===year&&s.site===site)!;
  const trace=result.traces?.[row.id];
  const base=result.traces?.[0];
  const current=trace?.[scope.offset];
  const sources=snapshot.study?.preview.markets??markets.filter(m=>current&&typeof current[8]==='object'&&m in current[8]);
  const prices=sources.map(m=>({key:m+'_price',label:marketLabels[m],color:marketColors[m]}));
  const dispatch=tab==='Dispatch';
  const detail=useSolarDetail(snapshot,btm&&(dispatch||tab==='Consumption')&&{candidate:row.id,year,site});
  const daily:PlotRow[]=btm?siteDays(detail.result?.rows??[],config.importTariff!,config.exportTariff!):
    scope.dates.map((datetime,i)=>{
      const r=trace?.[scope.offset+i];
      return r?{datetime,margin:r[0],wear:r[1],discharge:r[2],curtailMW:r[3],pvChargeMW:r[4],grid:r[5],
        generation:r[6],pvExportMW:r[7],fees:r[9],benefit:r[0]-(base?.[scope.offset+i]?.[0]??0),
        ...(typeof r[8]==='object'?r[8]:{})}:{datetime};
    });
  const ordered=[...daily].sort((a,b)=>+a.discharge-Number(b.discharge));
  const day=daily.find(d=>d.datetime===view.day)??ordered[Math.floor(ordered.length/2)];
  const date=day?.datetime;
  const i=daily.indexOf(day);
  const load=useSolarDetail(snapshot,!btm&&dispatch&&!!date&&{candidate:row.id,year,date});
  const reference=useSolarDetail(snapshot,!btm&&dispatch&&!!load.result&&!!row.id&&{candidate:0,year,date});
  const task=btm?detail:load;
  const rows=btm?detail.result?.rows.slice(i*24,i*24+24):load.result?.rows;
  const inspect=(day:string)=>update({day,month:day.slice(0,7),tab:'Dispatch'});
  const period={data:daily,inspect,month:view.month,change:(month:string)=>update({month})};
  const sum=(key:string)=>daily.reduce((total,d)=>total+Number(d[key]??0),0);
  const peak=(key:string)=>daily.reduce((best,d)=>+best[key]>=+d[key]?best:d);
  const filename=snapshot.kind+'-'+row.id+'-'+year+'-'+(site??'market');
  const status=task.busy?<p role="status">Loading {btm?'hourly site data':date}…</p>:task.error?
    <p role="alert" className="notice">{task.error} <button className="text-action" onClick={task.retry}>Retry</button></p>:null;
  if(tab==='Scenarios')return <section className="size-panel space-y-3">
    <h2>Operating results by {btm?'site and weather year':'year'}</h2>
    <p className="sub">Selected design · after wear and import fees, before OPEX and capital recovery.</p>
    <div className="overflow-auto"><table className="case-table"><thead><tr>
      <th>PV year</th><th>{btm?'Site':'Delivery days'}</th><th>{btm?'Savings':'Margin'}</th><th>Discharge</th><th>Curtailment</th></tr></thead>
      <tbody>{list.map(s=>{
        const values=trace?.slice(s.offset,s.offset+(s.dates.length||1));
        const total=(key:0|2|3)=>values?.reduce((a,r)=>a+r[key],0)??0;
        return <tr key={s.offset} data-selected={scope===s}><th><button className="text-action"
          onClick={()=>update({year:s.year,site:s.site,day:undefined,month:undefined,tab:'Overview'})}>{s.year}</button></th>
          <td>{s.site??s.dates.length}</td><td>{values?euro(total(0)):'—'}</td><td>{values?mwh(total(2)):'—'}</td><td>{values?mwh(total(3)):'—'}</td></tr>;
      })}</tbody></table></div></section>;
  if(dispatch)return <>
    {day&&<div className="row-line"><div className="mode-buttons">
      <button className="outline-action" disabled={i<1} onClick={()=>inspect(daily[i-1].datetime)}>Previous day</button>
      <select aria-label={btm?'Date (UTC)':'Delivery date'} value={date} onChange={e=>inspect(e.target.value)}>
        {daily.map(d=><option key={d.datetime}>{d.datetime}</option>)}</select>
      <button className="outline-action" disabled={i===daily.length-1} onClick={()=>inspect(daily[i+1].datetime)}>Next day</button>
      </div>
      {daily.length>1&&(trace||btm)&&<div className="mode-buttons">{[
        ['Median discharge',ordered[Math.floor(ordered.length/2)]],
        [btm?'Peak import':'Most grid charging',peak(btm?'peak':'grid')],
        ['Most curtailed',peak('curtailMW')],[btm?'Largest bill reduction':'Largest margin gain',peak('benefit')],
        ['Idle day',ordered.find(d=>+d.discharge<1e-7&&+d.pvChargeMW<1e-7&&Number(d.grid??0)<1e-7)]
      ].map(([label,d])=>d&&<button key={String(label)} className="size-chip" onClick={()=>inspect((d as PlotRow).datetime)}>{String(label)}</button>)}</div>}
    </div>}
    {status}
    {rows&&<DispatchPlots rows={rows} prices={btm?undefined:prices} config={{...config,charging:row.policy??config.charging}} baseline={row.id?reference.result?.rows:rows}
      filename={filename+'-'+date+'.csv'} clock={date+(btm?' UTC':' Prague')}/>}
    {reference.error&&<p role="alert">PV-only reference unavailable. {reference.error}</p>}
    {btm&&detail.result&&<button className="outline-action" onClick={()=>download(filename+'.csv',Papa.unparse(detail.result!.rows))}>Export full year CSV</button>}
  </>;
  if(!trace)return <p className="notice">This saved version has no operating breakdown. Open Dispatch to replay a day with the current engine.</p>;
  const exportDays=<button className="text-action" onClick={()=>download(filename+'-days.csv',Papa.unparse(daily.map(r=>
    Object.fromEntries(Object.entries(r).map(([k,v])=>[k.replace(/MW$/,'MWh'),v])))))}>Export daily CSV</button>;
  const fixed=row.operating!-row.projectNet!;
  if(btm&&current){
    const [,wear,delivered,curtailed,charge,imports,pv,exports,direct,peakMW]=current;
    const annual=config.annualLoadMWh!;
    return <>
      <section className="size-panel space-y-3">
        <h2>{site} · {year} · hourly UTC</h2>
        <Metrics items={[['Demand',mwh(annual)],['Self-sufficiency',number((1-imports/annual)*100)+'%'],
          ['Imports',mwh(imports)],['Peak import',number(peakMW,4)+' MW'],['Solar',mwh(pv)],
          ['Direct solar',mwh(Number(direct))],['To battery',mwh(charge)],['Battery to load',mwh(delivered)],
          ['Storage losses',mwh(charge-delivered)],['Exports',mwh(exports)],['Curtailed',mwh(curtailed)],
          ['PV used or stored',pv?number((Number(direct)+charge)/pv*100)+'%':'—']]}/>
      </section>
      <SolarCash title={'Savings vs grid only · '+year+' · '+site} total="Annual net savings" steps={[
        ['Avoided imports',(annual-imports)*config.importTariff!],['Export receipts',exports*config.exportTariff!],
        ['Battery wear',-wear],['OPEX & capital recovery',-fixed]]}/>
      {status}
      {daily.length>0&&<>
        <section className="size-panel space-y-3"><div className="row-line"><h2>Energy bill before wear and investment</h2>{exportDays}</div>
          <PeriodPlot {...period} unit="€" series={[{key:'before',label:'Grid only',color:color.blue,group:'before'},
            {key:'after',label:'With project',color:color.teal}]}/></section>
        <section className="size-panel space-y-3"><h2>What served demand</h2><PeriodPlot {...period} unit="MWh"
          series={[{key:'pvToLoadMW',label:'Solar',color:color.pv},{key:'discharge',label:'Battery',color:color.teal},{key:'importMW',label:'Imports',color:color.blue}]}/></section>
        <section className="size-panel space-y-3"><h2>Solar allocation</h2><PeriodPlot {...period} unit="MWh" series={solarDestinations(true)}/></section>
      </>}
    </>;
  }
  const coverage=result.coverage?.find(c=>c.year===year);
  const fraction=coverage?coverage.modelledDays/(coverage.expectedDays*result.search.period):1;
  return <>
    <SolarCash title={'Project cash flow · '+scope.dates[0]+' – '+scope.dates.at(-1)} total="Project net" steps={[
      ...sources.map((m):CashStep=>[marketLabels[m],sum(m)]),['Metered import fees',-sum('fees')],
      ['Battery wear',-sum('wear')],['OPEX & capital recovery',-fixed*fraction]]}/>
    <section className="size-panel space-y-3">
      <div className="row-line"><h2>{year} · {daily.length} Prague delivery days</h2>{exportDays}</div>
      <Metrics items={[['PV energy',mwh(sum('generation'))],['PV charging',mwh(sum('pvChargeMW'))],
        ['Grid charging',mwh(sum('grid'))],['Discharge',mwh(sum('discharge'))],
        ['Storage losses',mwh(sum('pvChargeMW')+sum('grid')-sum('discharge'))],
        ['Equivalent cycles',row.mwh?number(sum('discharge')/Math.sqrt(config.battery.roundtripEfficiency)/row.mwh):'—'],
        ['Total export',mwh(sum('pvExportMW')+sum('discharge'))],['Curtailed',mwh(sum('curtailMW'))]]}/>
      <p className="sub">{sources.map(m=>marketLabels[m]+' '+euro(sum(m))).join(' + ')} − fees {euro(sum('fees'))} − wear {euro(sum('wear'))} = {euro(sum('margin'))} margin.</p>
      <PeriodPlot {...period} unit="€" series={tab==='Markets'?sources.map(m=>({key:m,color:marketColors[m],label:marketLabels[m]})):
        [{key:'margin',label:'Margin after fees and wear',color:color.teal}]}/>
      <button className="text-action" onClick={()=>inspect(peak('curtailMW').datetime)}>Inspect highest curtailment · {peak('curtailMW').datetime}</button>
    </section>
    <section className="size-panel space-y-3"><h2>Solar allocation</h2><PeriodPlot {...period} unit="MWh" series={solarDestinations(false)}/></section>
    {tab==='Markets'&&snapshot.study&&<MarketPreview study={snapshot.study} compact info={undefined}/>}
  </>;
}
