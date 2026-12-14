import {projectCapital} from '../lib/solar';
import {useState} from 'react';
import Papa from 'papaparse';
import {marketColors,marketLabels,markets} from '../types';
import type {SolarSnapshot,HybridResult,Detail} from '../lib/solar';
import {number,useSolarJob} from '../lib/solarUi';
import {money} from '../lib/screen';
import {download} from '../lib/exports';
import {DispatchPlots,Financing,Metrics,Plot,ResultsBar} from './SolarResults';
import MarketPreview from './MarketPreview';

const flows=[
  {key:'pvMW',label:'PV generation',color:'#ba6500'},{key:'pvExportMW',label:'Direct export',color:'#137a73'},
  {key:'pvChargeMW',label:'PV charging',color:'#6847bc'},{key:'gridChargeMW',label:'Grid charging',color:'#1759ae'},
  {key:'dischargeMW',label:'Discharge',color:'#bd3962'},{key:'curtailMW',label:'Curtailment',color:'#627489'}
];
const tabs=['Overview','Markets','Generation','Investment','Dispatch','Scenarios'];
const energy=(x:number)=>number(x)+' MWh';
export default function UtilityHybrid({snapshot,result}:{snapshot:SolarSnapshot;result:HybridResult}){
  const [tab,open]=useState('Overview');
  const [year,choose]=useState(result.years.at(-1)!.year);
  const [index,pick]=useState(0);
  const [typical,average]=useState(true);
  const detail=useSolarJob<Detail>();
  const [loaded,setLoaded]=useState('');
  const selected=result.years.find(item=>item.year===year)!;
  const coverage=result.coverage.find(item=>item.year===year)!;
  const date=selected.dates[index];
  const config=snapshot.settings;
  const {pvMWp,charging}=result.setup;
  const {maxPowerMW:mw,capacityMWh:mwh}=config.battery;
  const costs=config.costs;
  const prices=markets.filter(m=>m in selected.marketRevenue);
  const key=year+'/'+date;
  const dispatch=typical?selected.typical:loaded===key?detail.result?.rows:undefined;
  const daily=selected.daily.map(d=>({datetime:d.date,pv:d.pvMWh,margin:d.margin,...d.marketRevenue}));
  const cover=coverage.modelledDays+'/'+coverage.expectedDays+' days';
  const design=number(pvMWp)+' MWp · '+number(mw)+' MW / '+number(mwh)+' MWh';
  function select(y:number){choose(y);pick(0);}
  function loadDay(i:number){
    const day=selected.dates[i];
    pick(i);average(false);setLoaded(year+'/'+day);
    void detail.start('/api/hybrid/runs/'+snapshot.run.runId+'/detail',{year,date:day});
  }
  return <div className="space-y-4">
    <ResultsBar tabs={tabs} active={tab} open={open}>
      <b>{design}</b>
      <label>{result.mode==='weather'?'Weather year':'Year'} <select disabled={detail.busy} value={year} onChange={e=>{select(+e.target.value);average(true);}}>
        {result.years.map(y=><option key={y.year}>{y.year}</option>)}</select></label>
      <span className="sub">{result.priceYear&&result.priceYear+' prices · '}{cover} · {charging==='pv'?'PV only':'PV + grid'} charging</span>
      <button className="text-action ml-auto" onClick={()=>download('pv-bess-'+year+'.csv',Papa.unparse(selected.daily.map(({marketRevenue,...d})=>({...d,...marketRevenue}))))}>Export daily CSV</button>
    </ResultsBar>
    {tab==='Overview'&&<>
      <section className="recommendation"><div><span>PV + BESS · {year}</span><strong>{design}</strong><small>{coverage.firstDate} – {coverage.lastDate}</small></div>
        {costs&&<div><span>Installed CAPEX</span><strong>{money(projectCapital(costs,pvMWp,mw,mwh))}</strong></div>}
        <div><span>{costs?'Period net':'Margin after wear'}</span><strong>{money(selected.net??selected.margin)}</strong></div>
        <button className="outline-action" onClick={()=>open('Dispatch')}>Inspect dispatch</button>
      </section>
      <Metrics items={[['Trading revenue',money(selected.gross)],['Wear',money(selected.wear)],['After wear',money(selected.margin)],
        ['Generation',energy(selected.pvMWh)],['PV charging',energy(selected.pvChargeMWh)],['Grid charging',energy(selected.gridChargeMWh)],
        ['Total export',energy(selected.exportMWh)],['Curtailment',energy(selected.curtailMWh)]]}/>
      <section className="size-panel"><h2>Daily margin after wear · €</h2>
        <Plot data={daily} unit="€" series={[{key:'margin',label:'Margin',color:'#1265ad'}]}/></section>
      <p className="sub">{snapshot.profiles.pv?.filename??'Czech PV · '+config.technology} · Import limit {config.importLimitMW} MW · Export limit {config.exportLimitMW} MW · Perfect foresight</p>
    </>}
    {tab==='Markets'&&<>
      <Metrics items={prices.map(m=>[marketLabels[m],money(selected.marketRevenue[m])])}/>
      <section className="size-panel"><h2>Daily market contributions · €</h2>
        <Plot data={daily} series={prices.map(k=>({key:k,label:marketLabels[k],color:marketColors[k]}))} unit="€"/></section>
      {snapshot.study&&<MarketPreview study={snapshot.study} compact info={undefined}/>}
    </>}
    {tab==='Generation'&&<>
      <Metrics items={[['Generation',energy(selected.pvMWh)],['Direct export',energy(selected.pvExportMWh)],['To battery',energy(selected.pvChargeMWh)],
        ['Curtailed',energy(selected.curtailMWh)],['PV utilisation',selected.pvMWh?number((1-selected.curtailMWh/selected.pvMWh)*100)+'%':'—']]}/>
      <section className="size-panel"><h2>Daily generation · MWh</h2><Plot data={daily} unit="MWh" series={[{key:'pv',label:'Generation',color:'#b9650a'}]}/></section>
      <section className="size-panel"><h2>Typical day · Prague time</h2><Plot data={selected.typical} unit="MW" series={flows}/></section>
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
      {detail.busy&&!typical&&<p role="status">Loading {date}…</p>}
      {detail.error&&!typical&&<p role="alert">{detail.error}</p>}
      {dispatch&&<DispatchPlots rows={dispatch} filename={'pv-dispatch-'+year+'-'+(typical?'typical':date)+'.csv'}
        prices={prices.map(m=>({key:m+'_price',label:marketLabels[m],color:marketColors[m]}))}
        flows={flows} clock={typical?'Prague time · average of eligible days':date+' Prague delivery · UTC timestamps'}/>}
    </>}
    {tab==='Scenarios'&&<section className="size-panel space-y-3"><h2>{result.mode==='weather'?'Weather sensitivity':'Historical backtest'}</h2>
      <p className="sub">Select a year to inspect its results. Totals cover eligible days only.</p>
      <div className="overflow-auto"><table className="case-table"><thead><tr>{['Year','Eligible days','Generation','Revenue','Margin','Net','Market gaps','PV exclusions'].map(k=><th key={k}>{k}</th>)}</tr></thead>
        <tbody>{result.years.map((y,i)=>{const c=result.coverage[i];return <tr key={y.year}>
          <th><button disabled={detail.busy} className="text-action" onClick={()=>{select(y.year);average(true);open('Overview');}}>{y.year}</button></th>
          <td>{c.modelledDays}/{c.expectedDays}</td><td>{energy(y.pvMWh)}</td><td>{money(y.gross)}</td><td>{money(y.margin)}</td><td>{money(y.net)}</td>
          <td>{c.excludedMarketDays}</td><td>{c.excludedPvDays}</td></tr>;})}</tbody>
      </table></div>
      <Metrics items={([['Mean','mean'],['Median','median'],['Minimum','min'],['Maximum','max']] as const).map(([label,k])=>[label+' margin',money(result.margin[k])])}/>
    </section>}
  </div>;
}
