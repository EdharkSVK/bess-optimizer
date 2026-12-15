import {useSolarDetail} from '../lib/useSolarDetail';
import {projectCapital} from '../lib/solar';
import {useEffect,useMemo,useState} from 'react';
import {btmMetrics,type BtmDetail,type BtmEnergyFlows,type SolarView,type BtmMetric,type BtmResult,type SolarSnapshot} from '../lib/solar';
import {action,field,money,number,secondary} from '../lib/solarUi';
import {ErrorMessage} from './SolarUi';
import {ResultsBar,Metrics,Financing,DispatchPlots} from './SolarResults';
import {SolarCash,type CashStep} from './SolarCash';
import BtmEnergyChart from './BtmEnergyChart';
import BtmEarningsChart from './BtmEarningsChart';
import Papa from 'papaparse';
import {download} from '../lib/exports';

import {resultTab,solarTabs} from '../lib/solarLabels';
import {siteDays} from '../lib/solarDays';

const panel='size-panel';
const energyViews = [
  ['average', 'All-scenario average'], ['range', 'Selected interval'], ['day', 'Exact day'],
] as const;
const calendarMonths = Array.from({ length: 12 }, (_, i) => ({
  value: String(i + 1).padStart(2, '0'),
  label: new Intl.DateTimeFormat('en-GB', { month: 'short', timeZone: 'UTC' })
    .format(new Date(Date.UTC(2000, i, 1))),
}));

function monthBounds(year: number, month: string) {
  const end = new Date(Date.UTC(year, Number(month), 0)).getUTCDate();
  return [`${year}-${month}-01`, `${year}-${month}-${end}`] as const;
}

function averageByHour(rows: BtmDetail['rows']): BtmEnergyFlows[] {
  if (!rows.length) return [];
  // The detail API supplies complete UTC days in chronological hourly order.
  const days = rows.length / 24;
  return Array.from({ length: 24 }, (_, hour) => {
    let loadMW = 0, pvToLoadMW = 0, pvChargeMW = 0, batteryToLoadMW = 0, exportMW = 0;
    for (let i = hour; i < rows.length; i += 24) {
      const row = rows[i];
      loadMW += row.loadMW;
      pvToLoadMW += row.pvToLoadMW;
      pvChargeMW += row.pvChargeMW;
      batteryToLoadMW += row.batteryToLoadMW;
      exportMW += row.exportMW;
    }
    return { loadMW: loadMW / days, pvToLoadMW: pvToLoadMW / days, pvChargeMW: pvChargeMW / days,
      batteryToLoadMW: batteryToLoadMW / days, exportMW: exportMW / days };
  });
}

export default function BehindMeter({result,snapshot,setSelection}:{result:BtmResult;snapshot:SolarSnapshot;setSelection:(v:SolarView)=>void}){
  const mode=snapshot.settings.mode;
  const saved=snapshot.view;
  const [tab,open]=useState(resultTab(saved?.tab));
  const decision=result.recommendation;
  // The manual study lists benchmarks first and the user's configuration last.
  const initialCandidate = mode === 'manual' ? result.candidates.length - 1 : result.ranking[0];
  const [candidate, setCandidate] = useState(saved?.candidate!=null&&result.candidates[saved.candidate]?saved.candidate:initialCandidate);
  const [year, setYear] = useState(result.years.find(y=>y===saved?.year)??result.years.at(-1)!);
  const [site, setSite] = useState(result.sites.find(s=>s===saved?.site)??result.sites[0]);
  const [metric, setMetric] = useState<BtmMetric>('netSavings');
  const [view, setView] = useState<(typeof energyViews)[number][0]>('day');
  const [date, setDate] = useState(saved?.day??'');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const detail=useSolarDetail<BtmDetail>(snapshot,(tab==='Energy & Markets'||tab==='Dispatch'&&view!=='average')&&{candidate,year,site});
  const dispatch=detail.result?.rows;
  const firstDate = `${year}-01-01`;
  const local=view==='day'&&!snapshot.legacyReplay;
  const lastDate = local?`${year+1}-01-01`:`${year}-12-31`;
  const days=useMemo(()=>siteDays(dispatch??[],result.setup.importTariff,result.setup.exportTariff,
      result.setup.exportLimitMW??Infinity,!local).map(d=>({
        date:d.datetime,peak:+d.peak,discharge:+d.discharge,solar:+d.curtailMW,offset:+d.offset,hours:+d.hours
      })).sort((a,b)=>a.discharge-b.discharge),[dispatch,local,result.setup]);
  const median=days[Math.floor(days.length/2)]?.date;
  const day = date >= firstDate && date <= lastDate ? date : median??year+'-06-21';
  useEffect(()=>setSelection({tab,year,site,candidate,day:date||median}),[setSelection,tab,year,site,candidate,date,median]);
  const selectedDay=days.find(d=>d.date===day);
  const periodStart = view === 'day' ? day : from >= firstDate && from <= lastDate ? from : firstDate;
  const periodEnd = view === 'day' ? day : to >= firstDate && to <= lastDate ? to : lastDate;
  const validPeriod = periodStart <= periodEnd;
  const intervalMonth = periodStart.slice(5, 7);
  const [monthStart, monthEnd] = monthBounds(year, intervalMonth);
  const preset = periodStart === firstDate && periodEnd === lastDate ? 'full'
    : periodStart === monthStart && periodEnd === monthEnd ? intervalMonth : 'custom';
  const flows=result.candidates[candidate].averageDay;
  const energyProfile = view === 'average'
    ? `All-scenario average · ${result.scenarioCount} ${result.scenarioCount === 1 ? 'scenario' : 'scenarios'} · full years`
    : view === 'day' ? `${site} · ${day} ${local?'Prague':'UTC'}` : `${site} · ${periodStart} to ${periodEnd} UTC · average by hour`;
  const energyFilename='btm-energy-all-scenarios.csv';

  const annualColumns: BtmMetric[] = ['baselineBill', 'importCost', 'exportReceipts', 'wear',
    ...(result.costsIncluded ? ['annualizedCapex', 'fixedOpex'] as const : []),
    'netSavings', 'peakImportMW', 'peakExportMW'];
  const selectedScenario = result.candidates[candidate].scenarios.find(row => row.year === year && row.site === site)!;
  const format = (key: BtmMetric, value: number) => ['baselineBill', 'importCost', 'exportReceipts', 'wear', 'batteryBenefit',
    'annualizedCapex', 'fixedOpex', 'netSavings'].includes(key) ? money(value) : number(value);

  function changePeriod(month: string) {
    const [start, end] = month === 'full' ? [firstDate, lastDate] : monthBounds(year, month);
    setFrom(start);
    setTo(end);
  }

  function stepDay(amount: number) {
    const next = new Date(`${day}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + amount);
    setDate(next.toISOString().slice(0, 10));
  }

  const current=result.candidates[candidate];
  const costs=snapshot.settings.costs;
  const row=selectedScenario;
  const {annualLoadMWh,importTariff,exportTariff}=result.setup;
  const project=current.size;
  const matching=(i:number)=>result.candidates[i].scenarios.find(d=>d.year===year&&d.site===site)!;
  const fraction=(a:number,b:number)=>b?number(100*a/b,1)+'%':'—';
  const selfSufficiency=fraction(annualLoadMWh-row.importedMWh,annualLoadMWh);
  const selfUse=fraction(row.directMWh+row.pvChargeMWh,row.pvMWh);
  const siteName=(key:string)=>result.loadSources?.[key]?.label??key;
  const scope=siteName(site)+' · '+year;
  const selection=mode==='sizing'&&!decision?<p className="notice">Highest median net savings in this saved comparison · {result.candidates[result.ranking[0]].label}</p>:decision&&costs&&<section className="size-panel space-y-3">
    <h2>{decision.objective} vs grid only</h2>
    <p className="sub">Best tested · {result.candidates.length-1} manual {result.candidates.length===2?'configuration':'configurations'} across {result.scenarioCount} site-year {result.scenarioCount===1?'pair':'pairs'}</p>
    {decision.peakId==null?<p className="decision-note">Keep grid only. No tested configuration improves net savings.</p>:
      <div className="decision-options">{[decision.peakId,decision.efficientId].map((id,i)=>{
        if(id==null)return null;
        const item=result.candidates[id],s=item.size!;
        return <button key={i} aria-pressed={candidate===id} onClick={()=>setCandidate(id)}>
          <b>{i?'Lowest CAPEX retaining 95%':'Maximum net value'} · {item.label}</b>
          <strong>{number(s.pvMWp,4)} MWp · {s.batteryMW?number(s.batteryMW,4)+' MW / '+number(s.batteryMWh,4)+' MWh':'PV only'}</strong>
          <span>{money(projectCapital(costs,s.pvMWp,s.batteryMW,s.batteryMWh))} upfront · {money(item.summary.netSavings.median)} per year</span>
        </button>;
      })}</div>}
  </section>;
  const comparison=<section className="size-panel space-y-3">
    <div className="row-line"><h2>System comparison</h2><span className="sub">{scope} · {costs?'After project costs':'Before project costs'}</span></div>
    <div className="overflow-auto"><table className="case-table"><thead><tr>
      {['Configuration','Net electricity bill','Annual savings','Self-sufficiency','Installed CAPEX','Battery benefit'].map(k=><th key={k}>{k}</th>)}
    </tr></thead><tbody>{result.candidates.map((item,i)=>{
      const r=matching(i),v=item.size;
      return <tr key={i} className={candidate===i?'emphasis':''}><th><button disabled={detail.busy} className="text-action" onClick={()=>setCandidate(i)}>{item.label}</button>
        {v&&<small className="block">{v.pvMWp} MWp · {v.batteryMW} MW / {v.batteryMWh} MWh</small>}</th>
        <td>{money(r.importCost-r.exportReceipts)}</td><td>{money(r.netSavings)}</td>
        <td>{fraction(annualLoadMWh-r.importedMWh,annualLoadMWh)}</td>
        <td>{v&&costs?money(projectCapital(costs,v.pvMWp,v.batteryMW,v.batteryMWh)):'—'}</td>
        <td>{v?.batteryMW?money(r.batteryBenefit):'—'}</td></tr>;
    })}</tbody></table></div>
    <p className="sub">Battery benefit compares annual savings with PV alone at the same installed MWp. Net bill includes export receipts.</p>
  </section>;
  return <div className="space-y-4">
    <ResultsBar tabs={solarTabs} active={tab} open={open}>
      <label>Configuration <select disabled={detail.busy} value={candidate} onChange={e=>setCandidate(+e.target.value)}>
        {result.candidates.map((c,i)=><option key={i} value={i}>{c.label}</option>)}</select></label>
      <label>Weather year <select disabled={detail.busy} value={year} onChange={e=>{setYear(+e.target.value);setFrom('');setTo('');setDate('');}}>
        {result.years.map(y=><option key={y}>{y}</option>)}</select></label>
      <label>Consumption <select disabled={detail.busy} value={site} onChange={e=>setSite(e.target.value)}>
        {result.sites.map(k=><option key={k} value={k}>{siteName(k)}</option>)}</select></label>
      <button className="text-action ml-auto" onClick={()=>download('btm-scenarios.csv',Papa.unparse(current.scenarios))}>Export scenarios CSV</button>
    </ResultsBar>
    {tab==='Overview'&&<>
      {selection}
      <section className="recommendation"><div><span>{current.label} · {scope}</span>
        <strong>{project?project.pvMWp+' MWp · '+project.batteryMW+' MW / '+project.batteryMWh+' MWh':'Grid only'}</strong>
        <small>{number(annualLoadMWh)} MWh/year · Import {importTariff} €/MWh · Export {exportTariff} €/MWh</small></div>
        <div><span>Net electricity bill</span><strong>{money(row.importCost-row.exportReceipts)}</strong></div>
        <div><span>{costs?'Net annual savings':'Operating savings'}</span><strong>{money(row.netSavings)}</strong></div>
        <button className="outline-action" onClick={()=>open('Dispatch')}>Inspect dispatch</button>
      </section>
      <Metrics items={[[ 'Grid-only bill',money(row.baselineBill)],['Bill reduction',money(row.baselineBill-row.importCost+row.exportReceipts)],
        ['Battery benefit',project?.batteryMW?money(row.batteryBenefit):'—'],['Self-sufficiency',selfSufficiency]]}/>
      <SolarCash title={'Savings vs grid only · '+scope} total={costs?'Annual net savings':'Operating savings'} steps={[
        ['Avoided imports',row.baselineBill-row.importCost],['Export receipts',row.exportReceipts],['Battery wear',-row.wear],
        ...(costs?[['OPEX',-row.fixedOpex],['Capital recovery',-row.annualizedCapex]] as CashStep[]:[])]}/>
      {comparison}
      <p className="sub">{snapshot.profiles.pv?.filename??'Czech PV · '+result.setup.technology} · {siteName(site)} · {result.scenarioCount} {result.scenarioCount===1?'scenario':'scenarios'}</p>
      <BtmEarningsChart earnings={current.earnings} annualMedian={current.summary.netSavings.median} label={current.label+' · All scenarios'}/>
    </>}
    {tab==='Energy & Markets'&&<>
      <Metrics items={[[ 'Annual load',number(annualLoadMWh)+' MWh'],['Self-consumption',selfUse],['Self-sufficiency',selfSufficiency],
        ['Peak import',number(row.peakImportMW)+' MW'],['Grid imports',number(row.importedMWh)+' MWh'],['Grid exports',number(row.exportedMWh)+' MWh'],
        ['Peak export',number(row.peakExportMW)+' MW'],['Curtailed PV',number(row.curtailedMWh)+' MWh']]}/>
      <p className="sub">Self-consumption includes PV used on site and sent to storage. Self-sufficiency measures consumption served without imports.</p>
      {detail.busy&&<p role="status">Loading {scope}…</p>}
      {detail.error&&<p role="alert">{detail.error}</p>}
      {dispatch&&<section className="size-panel"><BtmEnergyChart flows={averageByHour(dispatch)} filename="btm-typical.csv" hourlyBars profile={current.label+' · '+scope}/></section>}
    </>}
    {tab==='Investment'&&(project?<Financing costs={costs} pv={project.pvMWp} mw={project.batteryMW} mwh={project.batteryMWh}
      label={scope} annual capital={row.annualizedCapex} opex={row.fixedOpex} net={row.netSavings}/>:<p className="notice">Grid only has no investment. Choose a project above.</p>)}
    {tab==='Energy & Markets'&&<details className="size-panel" open={saved?.tab==='Scenarios'}><summary>Scenario details</summary><section className="size-panel space-y-4">
      <h2>{current.label} · {result.scenarioCount} {result.scenarioCount===1?'scenario':'scenarios'}</h2>
      <div>
        <label className="text-sm text-slate-300">Inspect metric<select className={field} value={metric}
          onChange={e => setMetric(e.target.value as BtmMetric)}>{Object.entries(btmMetrics).map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select></label>
      </div>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {(['mean', 'median', 'min', 'max'] as const).map(key => <div key={key} className="rounded-lg border border-white/10 p-3">
          <dt className="text-xs capitalize text-slate-400">{key}</dt><dd className="mt-1 font-semibold tabular-nums">{format(metric, result.candidates[candidate].summary[metric][key])}</dd>
        </div>)}
      </dl>
      <div className="overflow-auto max-h-96"><table className="case-table">
        <thead><tr><th>Weather</th><th>Consumption</th><th>{btmMetrics[metric]}</th><th>Annual savings</th></tr></thead>
        <tbody>{current.scenarios.map(r=><tr key={r.year+r.site}><th>
          <button className="text-action" disabled={detail.busy} onClick={()=>{setYear(r.year);setSite(r.site);open('Overview');}}>{r.year}</button></th>
          <td>{siteName(r.site)}</td><td>{format(metric,r[metric])}</td><td>{money(r.netSavings)}</td></tr>)}</tbody>
      </table></div>
    </section></details>}
    {tab==='Dispatch'&&<>
    <section id="btm-dispatch" className={`${panel} scroll-mt-16 space-y-4 lg:scroll-mt-4`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold">Dispatch</h3>
          <p className="mt-1 text-sm text-slate-400">{result.candidates[candidate].label} · {energyProfile}</p>
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Energy chart view">
          {energyViews.map(([key, label]) => <button key={key} type="button" className={view === key ? action : secondary}
            aria-pressed={view === key} onClick={() => setView(key)}>{label}</button>)}
        </div>
      </div>
      {view !== 'average' && <>
        {view === 'range' && <label className="block max-w-xs text-sm text-slate-300">Dispatch period
          <select className={field} value={preset} onChange={e => changePeriod(e.target.value)}>
            <option value="full">Full year</option>
            {calendarMonths.map(month => <option key={month.value} value={month.value}>{month.label}</option>)}
            <option value="custom" disabled>Custom dates</option>
          </select>
        </label>}
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-[repeat(4,minmax(0,1fr))_auto] sm:items-end">
          {view === 'day' ? <label className="text-sm text-slate-300">Date ({local?'Prague':'UTC'})<input className={field} type="date" min={firstDate} max={lastDate}
            value={day} onChange={e => setDate(e.target.value)} /></label> : <>
            <label className="text-sm text-slate-300">From (UTC)<input className={field} type="date" min={firstDate} max={periodEnd}
              value={periodStart} onChange={e => setFrom(e.target.value)} /></label>
            <label className="text-sm text-slate-300">Through (UTC)<input className={field} type="date" min={periodStart} max={lastDate}
              value={periodEnd} onChange={e => setTo(e.target.value)} /></label>
          </>}
          {detail.error && <button type="button" className={secondary} onClick={detail.retry}>Retry</button>}
        </div>
        {view === 'day' && <div className="flex flex-wrap gap-2">
          <button type="button" className={secondary} disabled={day <= firstDate} onClick={() => stepDay(-1)}>Previous day</button>
          <button type="button" className={secondary} disabled={day >= lastDate} onClick={() => stepDay(1)}>Next day</button>
          {days.length>0&&<>
            <button type="button" className={secondary} onClick={()=>setDate(median)}>Median discharge</button>
            <button type="button" className={secondary} onClick={()=>setDate(days.reduce((a,b)=>a.peak>=b.peak?a:b).date)}>Peak import</button>
            <button type="button" className={secondary} onClick={()=>setDate(days.reduce((a,b)=>a.solar>=b.solar?a:b).date)}>Most curtailed</button>
          </>}
        </div>}
        {!validPeriod && <ErrorMessage error="The end date must be on or after the start date." />}
        <p className="text-sm text-slate-400">Selected year and site · {format(metric, selectedScenario[metric])} {btmMetrics[metric].toLowerCase()}</p>
        {detail.busy&&<p role="status">Loading hourly dispatch…</p>}
        <ErrorMessage error={detail.error??''} />
      </>}
      {view==='average' && flows && flows.length > 0 && <BtmEnergyChart flows={flows} filename={energyFilename}
        profile={`${result.candidates[candidate].label} · ${energyProfile}`} hourlyBars />}
    </section>
      {local&&selectedDay&&(day===firstDate||day===lastDate)&&<p className="notice">Partial local day at the boundary of the UTC study year.</p>}
      {view!=='average'&&dispatch&&validPeriod&&(view!=='day'||selectedDay)&&<DispatchPlots local={local}
        rows={view==='day'?dispatch.slice(selectedDay!.offset,selectedDay!.offset+selectedDay!.hours):Array.from({length:24},(_,i)=>{
          const rows=dispatch.filter(r=>r.datetime.slice(0,10)>=periodStart&&r.datetime.slice(0,10)<=periodEnd&&Number(r.datetime.slice(11,13))===i);
          const mean=(key:string)=>rows.reduce((v,r)=>v+Number(r[key]),0)/rows.length;
          return {datetime:'2000-01-01T'+String(i).padStart(2,'0')+':00:00',...Object.fromEntries(Object.keys(rows[0]).filter(k=>k!=='datetime').map(k=>[k,mean(k)]))};
        })} filename="btm-dispatch.csv" clock={view==='day'?day+(local?' Prague':' UTC'):'Average by hour · UTC'}/>}
      {dispatch&&view!=='average'&&<button className="outline-action" onClick={()=>download('btm-annual-dispatch.csv',Papa.unparse(dispatch))}>Export full-year dispatch</button>}
    </>}
    {tab==='Sizing'&&<>
    {selection}
    {comparison}
    <section id="btm-annual-details" className={`${panel} scroll-mt-16 space-y-3 lg:scroll-mt-4`}>
      <h3 className="text-lg font-semibold">Annual details</h3>
      <div className="overflow-auto"><table className="w-full min-w-[500px] text-sm">
        <thead className="border-b border-white/15 text-left text-slate-400"><tr><th className="py-2 pr-3">Configuration</th>
          {annualColumns.map(key =>
            <th key={key} className="px-2 text-right font-normal">{key === 'netSavings' ? 'Median net annual savings' : btmMetrics[key]}</th>)}</tr></thead>
        <tbody>{result.ranking.map(index => { const item = result.candidates[index]; return <tr key={item.label} className="border-b border-white/10">
          <th scope="row" className="py-3 pr-3 text-left font-medium text-slate-100">{item.label}{item.size &&
            <span className="mt-0.5 block whitespace-nowrap text-xs font-normal text-slate-400">{item.size.pvMWp} MWp / {item.size.batteryMW} MW / {item.size.batteryMWh} MWh</span>}</th>
          {annualColumns.map(key =>
            <td key={key} className={`px-2 text-right tabular-nums ${key === 'netSavings' ? 'font-semibold text-emerald-200' : ''}`}>
              {format(key, item.summary[key][key === 'netSavings' ? 'median' : 'mean'])}</td>)}
        </tr>; })}</tbody>
      </table></div>
      <p className="text-xs text-slate-400">The median net annual savings is the sizing result. The other columns show scenario means.</p>
    </section>
    </>}
  </div>;
}
