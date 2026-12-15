import {useSolarDetail} from '../lib/useSolarDetail';
import {solarDestinations} from '../lib/solarLabels';
import {SolarCash,type CashStep} from './SolarCash';
import {PeriodPlot} from './SolarPeriod';
import {projectCapital} from '../lib/solar';
import {useEffect,useState} from 'react';
import Papa from 'papaparse';
import {marketColors,marketLabels,markets} from '../types';
import type {SolarSnapshot,HybridResult,SolarView} from '../lib/solar';
import {number} from '../lib/solarUi';
import {money} from '../lib/screen';
import {download} from '../lib/exports';
import {DispatchPlots,Financing,Metrics,ResultsBar} from './SolarResults';
import MarketPreview from './MarketPreview';

import {resultTab,solarTabs} from '../lib/solarLabels';
const energy=(x:number)=>number(x)+' MWh';
export default function UtilityHybrid({snapshot,result,setSelection,onSize}:{onSize?:()=>void;snapshot:SolarSnapshot;result:HybridResult;setSelection:(v:SolarView)=>void}){
  const saved=snapshot.view;
  const [tab,open]=useState(resultTab(saved?.tab));
  const [year,choose]=useState(result.years.find(y=>y.year===saved?.year)?.year??result.years.at(-1)!.year);
  const [day,pick]=useState(saved?.day??'');
  const [typical,average]=useState(false);
  const [month,chooseMonth]=useState(saved?.month??'');
  const selected=result.years.find(item=>item.year===year)!;
  const coverage=result.coverage.find(item=>item.year===year)!;
  const ordered=[...selected.daily].sort((a,b)=>a.dischargeMWh-b.dischargeMWh);
  const date=selected.dates.includes(day)?day:ordered[Math.floor(ordered.length/2)].date;
  useEffect(()=>setSelection({tab,year,day:date,month}),[setSelection,tab,year,date,month]);
  const index=selected.dates.indexOf(date);
  const detail=useSolarDetail(snapshot,tab==='Dispatch'&&!typical&&{year,date});
  const config=snapshot.settings;
  const {pvMWp,charging}=result.setup;
  const {maxPowerMW:mw,capacityMWh:mwh}=config.battery;
  const costs=config.costs&&charging==='pv_grid'?{...config.costs,connection:(config.costs.connection??0)+(config.gridConnection??0)}:config.costs;
  const prices=markets.filter(m=>m in selected.marketRevenue);
  const dispatch=typical?selected.typical:detail.result?.rows;
  const daily=selected.daily.map(d=>({datetime:d.date,pvExportMW:d.pvExportMWh,pvChargeMW:d.pvChargeMWh,curtailMW:d.curtailMWh,margin:d.margin,...d.marketRevenue}));
  const cover=coverage.modelledDays+'/'+coverage.expectedDays+' days';
  const design=number(pvMWp)+' MWp · '+number(mw)+' MW / '+number(mwh)+' MWh';
  function select(y:number){choose(y);pick('');chooseMonth('');average(false);}
  function loadDay(i:number){pick(selected.dates[i]);chooseMonth(selected.dates[i].slice(0,7));average(false);open('Dispatch');}
  const period={data:daily,month,change:chooseMonth,inspect:(d:string)=>loadDay(selected.dates.indexOf(d))};
  return <div className="space-y-4">
    <ResultsBar tabs={solarTabs} active={tab} open={open}>
      <b>{design}</b>
      <label>{result.mode==='weather'?'Weather year':'Year'} <select disabled={detail.busy} value={year} onChange={e=>{select(+e.target.value);}}>
        {result.years.map(y=><option key={y.year}>{y.year}</option>)}</select></label>
      <span className="sub">{result.priceYear&&result.priceYear+' prices · '}{cover} · {charging==='pv'?'PV only':'PV + grid'} charging</span>
      <button className="text-action ml-auto" onClick={()=>download('pv-bess-'+year+'.csv',Papa.unparse(selected.daily.map(({marketRevenue,...d})=>({...d,...marketRevenue}))))}>Export daily CSV</button>
    </ResultsBar>
    {charging==='pv_grid'&&config.importFee==null&&<p className="notice">Grid import fees unknown and excluded.</p>}
    {tab==='Overview'&&<>
      <section className="recommendation"><div><span>PV + BESS · {year}</span><strong>{design}</strong><small>{coverage.firstDate} – {coverage.lastDate}</small></div>
        {costs&&<div><span>Installed CAPEX</span><strong>{money(projectCapital(costs,pvMWp,mw,mwh))}</strong></div>}
        <div><span>{costs?'Period net':'Margin after wear'}</span><strong>{money(selected.net??selected.margin)}</strong></div>
        <button className="outline-action" onClick={()=>open('Dispatch')}>Inspect dispatch</button>
      </section>
      <Metrics items={[['Trading revenue',money(selected.gross)],['Grid fees',money(selected.importFees??0)],['Wear',money(selected.wear)],['After wear',money(selected.margin)],
        ['Generation',energy(selected.pvMWh)],['PV charging',energy(selected.pvChargeMWh)],['Grid charging',energy(selected.gridChargeMWh)],
        ['Total export',energy(selected.exportMWh)],['Curtailment',energy(selected.curtailMWh)]]}/>
      <SolarCash title={'Market settlement · '+year} total={costs?'Project net':'Operating margin'} steps={[
        ...prices.map((m):CashStep=>[marketLabels[m],selected.marketRevenue[m]]),['Metered import fees',-(selected.importFees??0)],
        ['Battery wear',-selected.wear],...(costs?[[ 'OPEX',-(selected.fixedOpex??0)],['Capital recovery',-(selected.capitalCharge??0)]] as CashStep[]:[])]}/>
      <section className="size-panel"><h2>Margin after wear and fees · €</h2>
        <PeriodPlot {...period} unit="€" series={[{key:'margin',label:'Margin',color:'#1265ad'}]}/></section>
      <p className="sub">{snapshot.profiles.pv?.filename??'Czech PV · '+config.technology} · Import limit {config.importLimitMW} MW · Export limit {config.exportLimitMW} MW · Perfect foresight</p>
    </>}
    {tab==='Sizing'&&<section className="size-panel space-y-3">
      <h2>Manually specified battery</h2>
      <Metrics items={[[ 'PV',number(pvMWp,3)+' MWp'],['Power',number(mw,3)+' MW'],['Usable energy',energy(mwh)],['Charging',charging==='pv'?'Green · PV only':'Gray · PV + grid']]}/>
      <p>This run evaluates one design. Search sizes to compare net value with the same PV plant without storage.</p>
      {onSize&&<button className="outline-action" onClick={onSize}>Find the battery size</button>}
    </section>}
    {tab==='Energy & Markets'&&<>
      {selected.matchedDayAhead!=null&&<p className="sub">DA alone after wear {money(selected.matchedDayAhead)} ·
        Intraday gain {money(selected.margin-selected.matchedDayAhead)} · Same dates, solar and daily empty boundaries.</p>}
      <Metrics items={prices.map(m=>[marketLabels[m],money(selected.marketRevenue[m])])}/>
      <section className="size-panel"><h2>Market contributions · €</h2>
        <PeriodPlot {...period} series={prices.map(k=>({key:k,label:marketLabels[k],color:marketColors[k]}))} unit="€"/></section>
      {snapshot.study&&<MarketPreview study={snapshot.study} compact info={undefined}/>}
    </>}
    {tab==='Energy & Markets'&&<>
      <Metrics items={[['Generation',energy(selected.pvMWh)],['Direct export',energy(selected.pvExportMWh)],['To battery',energy(selected.pvChargeMWh)],
        ['Curtailed',energy(selected.curtailMWh)],['PV utilisation',selected.pvMWh?number((1-selected.curtailMWh/selected.pvMWh)*100)+'%':'—']]}/>
      <section className="size-panel"><h2>Solar allocation · MWh</h2>
        <PeriodPlot {...period} unit="MWh" series={solarDestinations(false)}/></section>
    </>}
    {tab==='Investment'&&<Financing costs={costs} pv={pvMWp} mw={mw} mwh={mwh} label={cover}
      capital={selected.capitalCharge??0} opex={selected.fixedOpex??0} net={selected.net??0} annual={coverage.modelledDays/coverage.expectedDays>=.99}/>}
    {tab==='Dispatch'&&<>
      <div className="row-line">
        <div className="mode-buttons"><button className="size-chip" aria-pressed={typical} onClick={()=>average(true)}>Typical day</button>
          <button className="size-chip" disabled={detail.busy} aria-pressed={!typical} onClick={()=>loadDay(index)}>Exact day</button></div>
        <div className="flex gap-2 flex-wrap">
          <button className="outline-action" disabled={detail.busy||!index} onClick={()=>loadDay(index-1)}>Previous day</button>
          <select aria-label="Delivery date" disabled={detail.busy} value={index} onChange={e=>loadDay(+e.target.value)}>
            {selected.dates.map((d,i)=><option key={d} value={i}>{d}</option>)}</select>
          <button className="outline-action" disabled={detail.busy||index===selected.dates.length-1} onClick={()=>loadDay(index+1)}>Next day</button>
        </div>
      </div>
      {selected.daily.length>1&&<div className="mode-buttons">
        {([['Median discharge',ordered[Math.floor(ordered.length/2)]],['Highest margin',selected.daily.reduce((a,b)=>a.margin>=b.margin?a:b)],
          ['Most curtailed',selected.daily.reduce((a,b)=>a.curtailMWh>=b.curtailMWh?a:b)]] as const).map(([name,d])=>
          <button key={name} className="size-chip" onClick={()=>loadDay(selected.dates.indexOf(d.date))}>{name}</button>)}
      </div>}
      {detail.busy&&!typical&&<p role="status">Loading {date}…</p>}
      {detail.error&&!typical&&<p role="alert">{detail.error}</p>}
      {dispatch&&<DispatchPlots rows={dispatch} filename={'pv-dispatch-'+year+'-'+(typical?'typical':date)+'.csv'}
        prices={prices.map(m=>({key:m+'_price',label:marketLabels[m],color:marketColors[m]}))}
        config={config} clock={typical?'Prague time · average of eligible days':date+' Prague delivery · UTC timestamps'}/>}
    </>}
    {tab==='Energy & Markets'&&<details className="size-panel" open={saved?.tab==='Scenarios'}><summary>Scenario details</summary><section className="size-panel space-y-3"><h2>{result.mode==='weather'?'Weather sensitivity':'Historical backtest'}</h2>
      <p className="sub">Select a year to inspect its results. Totals cover eligible days only.</p>
      <div className="overflow-auto"><table className="case-table"><thead><tr>{['Year','Eligible days','Generation','Revenue','Margin','Net','Market gaps','PV exclusions'].map(k=><th key={k}>{k}</th>)}</tr></thead>
        <tbody>{result.years.map((y,i)=>{const c=result.coverage[i];return <tr key={y.year}>
          <th><button disabled={detail.busy} className="text-action" onClick={()=>{select(y.year);open('Overview');}}>{y.year}</button></th>
          <td>{c.modelledDays}/{c.expectedDays}</td><td>{energy(y.pvMWh)}</td><td>{money(y.gross)}</td><td>{money(y.margin)}</td><td>{money(y.net)}</td>
          <td>{c.excludedMarketDays}</td><td>{c.excludedPvDays}</td></tr>;})}</tbody>
      </table></div>
      <Metrics items={([['Mean','mean'],['Median','median'],['Minimum','min'],['Maximum','max']] as const).map(([label,k])=>[label+' margin',money(result.margin[k])])}/>
    </section></details>}
  </div>;
}
