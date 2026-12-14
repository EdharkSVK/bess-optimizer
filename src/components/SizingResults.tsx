import {useContext} from 'react';
import {Sources} from '../lib/sources';
import Overview from './Overview';
import {SearchGrid} from './AutoSizing';
import {MarketPatterns} from './MarketPatterns';
import {sameTerms} from '../lib/autoSize';
import Reserves from './Reserves';
import {Strategies,ReservePrices} from './ReserveInsights';
import {serviceLabels, type JointInfo} from '../types';
import { useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ArrowRight, CalendarDays, ChevronRight } from 'lucide-react';
import { compact, dateLabel, euro, percent, chartTick, tip } from '../lib/format';
import { drivers, statistics } from '../lib/insights';
import Investment from './Investment';
import {DurationValue} from './DurationValue';
import MarketHistory from './MarketHistory';
import StressTests from './StressTests';
import type { useAnalysis } from '../lib/useAnalysis';
import { money } from '../lib/screen';
import RevenueDrivers from './RevenueDrivers';
import MarketPreview from './MarketPreview';
import type { StudyPreview } from '../types';
import type { OptimizationResult, Scenario, SizingState } from '../types';
import { request } from '../lib/api';
import StudyResults,{type ViewPeriod} from './StudyResults';
import {Expand,Popover,Curve,Heatmap,ExportPanel} from './StudyTools';
import {history,inPeriod,worstCase,type ProfileMetric} from '../lib/workspace';
import {periodKey,type PeriodGrain} from '../lib/resultViews';
import type {Costs} from '../types';

const fmt = (n: number | null) => n === null ? '—' : n.toLocaleString('en-GB', { maximumFractionDigits: 2 });
const duration = (s: Scenario) => fmt(s.battery.capacityMWh / s.battery.maxPowerMW) + ' h';
const palette = Array.from({length:24},(_,i)=>['#002c5f','#155cb4','#57b3d9','#238b8d','#697586','#886a40'][i%6]);
const tooltip = tip;
const tick = chartTick;
const rows = [
  ['Gross trading revenue · €', 'totalRevenue'], ['Wear allowance · €', 'wearCost'],
  ['Wear-adjusted margin · €', 'wearAdjustedMargin'], ['Margin · €/MW', 'perMW'],
  ['Margin · €/MWh installed', 'perMWh'], ['Equivalent full cycles', 'cycles'],
  ['Mean buy price · €/MWh', 'buyPrice'], ['Mean sell price · €/MWh', 'sellPrice'],
  ['Additional margin · €', 'delta'], ['Margin per added MWh · €', 'incremental'],
] as const;

function Comparison({ scenarios }: { scenarios: Scenario[] }) {
  const [view, setView] = useState<'Monthly'|'Annual'|'Incremental'>('Monthly');
  const [metric, setMetric] = useState<'totalRevenue'|'wearAdjustedMargin'|'cycles'>('wearAdjustedMargin');
  const groups = new Map<string, Record<string,number>>();
  scenarios.forEach(s => s.daily.forEach(day => {
    const key = day.date.slice(0, view === 'Annual' ? 4 : 7);
    const group = groups.get(key) ?? {};
    group[s.index] = (group[s.index] || 0) + day[metric];
    groups.set(key, group);
  }));
  const incremental = view === 'Incremental';
  const data = incremental ? scenarios.slice(1).map((s,i) => ({
    label: duration(scenarios[i]) + ' → ' + duration(s), value: s.incremental
  })) : Array.from(groups, ([label, values]) => ({label, ...values}));
  return <>
    <div className="overflow-auto sized-table"><table className="w-full text-right text-sm tabular-nums whitespace-nowrap">
      <thead><tr><th className="text-left text-slate-400 font-normal py-3">Period totals</th>
        {scenarios.map((s,i) => <th key={s.index} style={{color:palette[i] === "#57b3d9" ? "#1b749a" : palette[i]}} className="pl-4">{duration(s)} · {fmt(s.battery.capacityMWh)} MWh</th>)}</tr></thead>
      <tbody>{rows.filter(([,k],i)=>(scenarios.length>1 || i<8)&&(!['buyPrice','sellPrice'].includes(k)||scenarios.some(s=>s[k]!==null))).map(([label, key]) => <tr key={key} className={'border-t border-white/10 ' + (key === 'wearAdjustedMargin' ? 'bg-sky-400/10 font-semibold text-sky-200' : '')}>
        <td className="text-left py-2">{label}</td>
        {scenarios.map(s => <td key={s.index} className="pl-4">{fmt(s[key])}</td>)}
      </tr>)}</tbody>
    </table></div>
    <p className="text-xs text-slate-400">Incremental figures compare adjacent successful sizes. Buy and sell prices include financial closures, weighted by traded volume.</p>
    <div className="flex flex-wrap gap-2 items-center">
      {(['Monthly','Annual','Incremental'] as const).filter(v => scenarios.length > 1 || v !== 'Incremental').map(v => <button key={v} className="size-chip" onClick={() => setView(v)} aria-pressed={view === v}>{v}</button>)}
      {incremental ? <span className="text-xs text-slate-300">Margin per added MWh · €</span> :
        <select aria-label="Comparison metric" className="size-date ml-auto text-sm" value={metric} onChange={e => setMetric(e.target.value as typeof metric)}>
          <option value="wearAdjustedMargin">Wear-adjusted margin · €</option><option value="totalRevenue">Gross revenue · €</option><option value="cycles">Full cycles</option>
        </select>}
    </div>
    <ResponsiveContainer width="100%" height={265}>
      <BarChart data={data} margin={{ right: 12, top: 8 }}>
        <CartesianGrid vertical={false} stroke="#e0e7ef"/><XAxis dataKey="label" tick={tick} minTickGap={16}/>
        <YAxis tick={tick} tickFormatter={fmt} width={66}/>
        <Tooltip cursor={{fill:'#eef5fc'}} contentStyle={tooltip} formatter={v => fmt(Number(v))}/>
        {incremental ? <Bar dataKey="value" name="€/added MWh" fill="#57B3D9" maxBarSize={80}/> :
          scenarios.map((s,i) => <Bar key={s.index} name={duration(s)} dataKey={String(s.index)} maxBarSize={62} fill={palette[i]}/>)}
      </BarChart>
    </ResponsiveContainer>
    {!incremental && <div className="flex flex-wrap justify-center gap-6 text-sm">{scenarios.map((s,i) => <span key={s.index} style={{color:palette[i] === "#57b3d9" ? "#1b749a" : palette[i]}}>● {duration(s)}</span>)}</div>}
  </>;
}

function Detail({url,dispatch,pair,heat,metric,setMetric,...period}:ViewPeriod & {
  url:string;dispatch:boolean;pair:Scenario[];heat:boolean;metric:ProfileMetric;setMetric:(m:ProfileMetric)=>void
}) {
  const [loaded, setLoaded] = useState<{url: string; detail: OptimizationResult}>();
  const [error, setError] = useState<{url: string; message: string}>();
  useEffect(() => {
    const controller = new AbortController();
    request<OptimizationResult>(url, {signal: controller.signal}).then(detail => { if (!controller.signal.aborted) setLoaded({url,detail}); }).catch(e => {
      if (!controller.signal.aborted) setError({url,message:e.message});
    });
    return () => controller.abort();
  }, [url]);
  return <>
    {loaded?.url !== url && <p role="status">{error?.url === url ? error.message : 'Loading dispatch…'}</p>}
    {loaded?.url===url&&(heat?<Heatmap key={period.month+metric} timezone={loaded.detail.coverage.timezone} days={loaded.detail.daily.filter(d=>d.date.startsWith(period.month))} metric={metric} setMetric={setMetric}/>:
      <StudyResults pair={pair} result={loaded.detail} {...period} dispatch={dispatch}/>)}
  </>;
}

type Analysis=ReturnType<typeof useAnalysis>;
const sections = ['Overview','Markets','Sizing','Investment','Dispatch'] as const;
type Section = typeof sections[number];
type StudyProps={study:StudyPreview;analysis:Analysis;run:SizingState;alternative:(v:Costs)=>void};

function JointSummary({info,good}:{info:JointInfo;good:Scenario[]}) {
  const {services,calls,source,blockMinutes}=info.config;
  const activation=calls&&services.some(k=>k!=='fcr');
  return <section className="size-panel space-y-2">
    <div className="row-line"><h2>Revenue by market · EUR</h2>
      <span className="sub">{source==='cz'?'ČEPS + ENTSO-E':'Reserve CSV'} · {blockMinutes} min blocks · {activation?'With activation':'Capacity only'}</span>
    </div>
    <div className="overflow-auto"><table className="case-table">
      <thead><tr><th>Duration</th><th>Day-ahead</th>
        {services.map(k=><th key={k}>{serviceLabels[k]} fees</th>)}
        {activation&&<th>Activation</th>}<th>Wear</th><th>Margin</th></tr></thead>
      <tbody>{good.map(s=>{
        const fee=(k:'upFee'|'downFee'|'fcrFee'|'activationEUR')=>s.daily.reduce((sum,d)=>sum+(d[k]??0),0);
        const da=s.totalRevenue-fee('upFee')-fee('downFee')-fee('fcrFee')-fee('activationEUR');
        return <tr key={s.index}><th>{duration(s)}</th><td>{euro(da)}</td>
          {services.map(k=><td key={k}>{euro(fee(`${k}Fee`))}</td>)}
          {activation&&<td>{euro(fee('activationEUR'))}</td>}<td>{euro(-s.wearCost)}</td><td><b>{euro(s.wearAdjustedMargin)}</b></td></tr>;
      })}</tbody>
    </table></div>
    <p className="sub">Full study coverage · {services.map(k=>serviceLabels[k]+' '+info.coverage[k]+'/'+info.blocks).join(' · ')} complete blocks.
      Missing blocks disable that service. {activation&&source==='cz'&&'Activation uses a system-wide proxy.'}</p>
  </section>;
}

function Results({good:allGood,study,url,analysis,run,alternative}: StudyProps & {good:Scenario[];url:string}) {
  const joint=run.result?.joint;
  const op=run.result?.operation;
  const hasStrategies=!!joint&&!!allGood[0].daily[0].comparison;
  const search=run.result?.search;
  const changed=!!search&&!sameTerms(search.costs,analysis.costs);
  const sources=useContext(Sources);
  const pages:Record<Section,string[]>={
    Overview:[],
    Markets:[...(hasStrategies?['Strategies']:[]),...(joint?['Revenue by market']:[]),'Revenue drivers',
      ...(joint?.prices||Object.keys(study.prices).length?['Price patterns']:[]),'Concentration',...(sources.configured||run.result?.benchmark?['Market history']:[]),'Reserves'],
    Sizing:[...(search?['Sizing grid']:[]),'Duration curve','Detailed totals','Annual history'],
    Investment:['Costs & returns','Stress tests'], Dispatch:['Schedule','Typical profile']
  };
  const [section, setSection] = useState<Section>('Overview');
  const [tabs,tab] = useState<Record<Section,string>>({Overview:'Summary',Markets:pages.Markets[0],Sizing:pages.Sizing[0],Investment:'Costs & returns',Dispatch:'Schedule'});
  const view=tabs[section]==='Costs & returns'?'Investment':tabs[section];
  function open(key:Section,page?:string){
    if(page)tab({...tabs,[key]:page});
    setSection(key);
    window.scrollTo({top:0});
  }
  const {month,changeMonth:setMonth}=analysis;
  const good=inPeriod(allGood,month);
  const [pair, setPair] = useState(search?.index??good.length-1);
  const [incremental, setIncremental] = useState(false);
  const [date, setDate] = useState('');
  const [grain,setGrain]=useState<PeriodGrain>('day');
  const [metric,setMetric]=useState<ProfileMetric>('chargeMW');
  const [stressDate,setStressDate]=useState('');
  const [sort,setSort]=useState('Highest margin');
  const [report,setReport]=useState(false);
  const [active,focus]=useState('');
  const [n,setN]=useState(10);
  const [baseCosts,setBaseCosts]=useState<Costs>();
  const size=good[pair];
  const comparison=view==='Summary'||view==='Revenue drivers'||view==='Concentration';
  const base = comparison&&incremental?good[pair-1]:undefined;
  const rows = drivers(size,base);
  const selectedPeriod=size.daily.some(d=>periodKey(d.date,grain)===date)?date:periodKey(size.daily[0].date,grain);
  const stats = statistics(rows);
  const best = stats.ranked[0];
  const metrics = base ? [
    [duration(base)+' margin',euro(base.wearAdjustedMargin)], [duration(size)+' margin',euro(size.wearAdjustedMargin)],
    ['Additional margin',euro(stats.total)],['Per added MWh',euro(size.incremental!)]
  ] : [['Gross margin',euro(size.totalRevenue)],['Wear allowance',euro(size.wearCost)],['Margin after wear',euro(stats.total)],['Full cycles',fmt(size.cycles)]];
  const months = new Map<string,{date:string; margin:number; delta:number; days:number}>();
  rows.forEach((day,i) => {
    const key = day.date.slice(0,month.length===7?10:7);
    const group = months.get(key) ?? {date:key, margin:0, delta:0, days:0};
    group.margin += base ? base.daily[i].wearAdjustedMargin : size.daily[i].totalRevenue;
    group.delta += day.margin; group.days++;
    months.set(key,group);
  });
  const monthly = [...months.values()];
  function inspect(day:string) {
    setGrain('day');setDate(day);open('Dispatch','Schedule');
  }
  function explore(key:string) {
    if(key.length===10){inspect(key);return;}
    if(key)setMonth(key);
    open('Markets','Revenue drivers');
  }
  const b = size.battery;
  const single = good.length === 1;
  const source = study.preview;
  const quality=history(source,month);
  if(analysis.financial){
    const years=analysis.financial.base.annualYears;
    quality.label=years>1?'Multi-year benchmark':years?'Annual benchmark':quality.dates.length<90?'Exploratory':'Partial coverage';
  }
  const tests=(run.result?.tests??[]).map(t=>({...t,scenarios:inPeriod(t.scenarios,month)}));
  const fin=analysis.financial?.base.rows[pair];
  const worst=worstCase(tests,pair);
  const periods=[...new Set(allGood[0].daily.map(d=>d.date.slice(0,7)))];
  const years=[...new Set(periods.map(d=>d.slice(0,4)))];
  const external=view==='Market history';
  const allSizes=view==='Investment'||section==='Sizing'||external||view==='Revenue by market'||view==='Price patterns';
  const detail=view==='Schedule'||view==='Typical profile';
  return <div className="space-y-4">
    <div className="study-bar">
      <nav className="study-tabs" aria-label="Study sections">
        {sections.map(label => <button key={label} aria-current={section===label?'page':undefined} onClick={()=>open(label)}>{label}</button>)}
      </nav>
      {view!=='Reserves'&&<div className="scope-row">
        <b>{view==='Sizing grid'?'Full search':external?'Day-ahead benchmark':source.desk?.zone??'CSV'} · {view==='Sizing grid'&&search?'≤ '+fmt(search.limitMW):fmt(b.maxPowerMW)} MW</b>
        {!external&&view!=='Sizing grid'&&<>
        <select aria-label="Study period" value={month} onChange={e=>setMonth(e.target.value)}>
          <option value="">Full study</option>{years.length>1&&years.map(y=><option key={y} value={y}>{y}</option>)}{periods.map(k=><option key={k} value={k}>{dateLabel(k)}</option>)}
        </select>
        {allSizes||single?<span>{single?duration(size):'All sizes'}</span>:
          <select aria-label="Battery comparison" value={(base?'delta':'size')+pair} onChange={e=>{
            const value=e.target.value;setPair(Number(value.replace(/^\D+/,'')));if(comparison)setIncremental(value.startsWith('delta'));
          }}>
            {good.map((s,i)=><option key={i} value={'size'+i}>{duration(s)} · {fmt(s.battery.capacityMWh)} MWh</option>)}
            {comparison&&good.slice(1).map((s,i)=><option key={'d'+i} value={'delta'+(i+1)}>{duration(good[i])} → {duration(s)} · Added margin</option>)}
          </select>}
        <span className="history-tag">{quality.label} · {quality.dates.length}/{quality.total} days</span></>}
        <div className="flex gap-2 ml-auto">
          <Popover title="Assumptions & coverage" trigger="Assumptions & data">
            <div className="space-y-3">
              <p>{quality.label} · {quality.dates.length} days included · {quality.clock} clock changes · {quality.other} other exclusions</p>
              <p className="sub">Exploratory below 90 days. Annual benchmarks need whole years, at least 99% of days and 99% of eligible blocks for each reserve. These labels describe coverage only.</p>
              {!!quality.excluded.length&&<details><summary>Excluded dates in this period</summary>{quality.excluded.map(d=><p key={d.date}>{d.date} · {d.reasons.join(', ')}</p>)}</details>}
      <section className="size-panel space-y-3">
        <h2>Calculation basis</h2>
        <p>{fmt(b.maxPowerMW)} MW · {good.map(s=>fmt(s.battery.capacityMWh)).join(' / ')} MWh · {fmt(b.roundtripEfficiency*100)}% round-trip efficiency · €{fmt(b.wearCostPerMWh)} per internal discharged MWh · {b.maxCyclesPerDay===null?'No daily cycle cap':b.maxCyclesPerDay+' cycles/day max'}</p>
        <p className="sub">Perfect foresight. {op?`Charge limits ${op.minimum}–${op.maximum}%, target ${op.target}%. `:
          joint?'Daily 50% start and end. ':'Daily empty start and end. '}
          {op?.carry?'Rolling 48 hours with resets at gaps. ':'No overnight carry. '}
          {joint&&'Buy and sell averages cover day-ahead trades only. '}Trading fees and liquidity constraints are excluded.</p>
        {joint&&<ReservePrices info={joint}/>}
        {joint?.sources.map((s,i)=><p key={i} className="sub break-all">{s}</p>)}
        {source.files.map(f=><p className="sub break-all" key={f.market}>{f.filename} · SHA-256 {f.sha256}</p>)}
      </section>
      <p className="sub">Solver cache · {run.result?.cachedDays==null?'Not recorded for this run':run.result.cachedDays+' scenario-days reused in this run'}</p>
              <h2>Full study · validated prices</h2><MarketPreview study={study} compact={false} info={joint}/>
            </div>
          </Popover>
          <ExportPanel {...{view,good,pair,base,joint,search,prices:study.prices,coverage:source,url,analysis,tests,active,grain,date:selectedPeriod,metric}}/>
        </div>
      </div>}
    </div>
    {pages[section].length>0&&<div className="sub-pages flex gap-2 flex-wrap">{pages[section].map(p=>
      <button key={p} className="size-chip" aria-pressed={p===tabs[section]} onClick={()=>open(section,p)}>{p}</button>)}</div>}
    {search&&changed&&view!=='Summary'&&view!=='Sizing grid'&&<div className="notice">Showing the original {fmt(b.maxPowerMW)} MW group. <button className="text-action" onClick={()=>open('Sizing','Sizing grid')}>Compare all tested powers at current costs</button></div>}
    {view==='Sizing grid'&&search&&<SearchGrid search={search} power={b.maxPowerMW} url={url} costs={analysis.costs} change={analysis.change} data={analysis.financial?.ranking}/>}
    {view==='Price patterns'&&<MarketPatterns prices={study.prices} dates={quality.dates} joint={joint}/>}
    {hasStrategies&&joint&&view==='Strategies'&&<Strategies info={joint} good={good} size={size} carry={!!op?.carry}/>}
    {joint&&view==='Investment'&&analysis.financial?.reserveCoverage?.adequate===false&&
      <div role="status" className="notice">Partial reserve data. IRR and payback need at least 99% of eligible blocks for every selected service. Period margins and costs still cover all modelled days.</div>}
    {joint&&(view==='Revenue by market'||view==='Detailed totals')&&<JointSummary info={joint} good={good}/>}
    {joint&&view==='Stress tests'&&<p className="sub">Floor, cap and spread tests change day-ahead prices. Fee cuts affect only the named service. Both re-optimise awards and dispatch.</p>}
    {view==='Reserves'&&<p className="sub">This separate backtest compares one battery with and without reserves at 50% daily boundaries. To change sizing and investment results, use Edit inputs → Ancillary services.</p>}
    {view==='Reserves'&&<Reserves sizes={allGood} coverage={source} initial={size.index}
      result={run.result?.reserve} analysis={analysis}/>}
    {view==='Investment'&&<Investment {...{good,url,tests,alternative}} costs={analysis.costs} change={v=>{
      if(!baseCosts)setBaseCosts(analysis.costs);analysis.change(v);
    }} resetBase={baseCosts?()=>{analysis.change(baseCosts);setBaseCosts(undefined);}:undefined}
      data={analysis.financial} stress={()=>open('Investment','Stress tests')}/>}
    {view==='Duration curve'&&<DurationValue good={good} chosen={pair} pick={i=>{setPair(i);setIncremental(false);}} data={analysis.financial} inspect={i=>{setPair(i);setIncremental(false);open('Dispatch','Schedule');}} invest={()=>open('Investment','Costs & returns')}/>}
    {(external||view==='Annual history')&&<MarketHistory key={view} external={external} series={external?analysis.financial?.markets:analysis.financial?.history}
      benchmark={run.result?.benchmark} start={analysis.benchmark} count={good.length} running={analysis.actions.running} zone={source.desk?.zone??'CZ'}/>}
    {view==='Stress tests' && <StressTests services={joint?.config.services} good={good} url={url} study={study} tests={tests} financial={analysis.financial} actions={analysis.actions}
      stressDate={stressDate} setStressDate={setStressDate} selected={pair} active={active} focus={focus} n={n} setN={setN} increment={incremental} setIncrement={setIncremental} illustrative={analysis.costs.illustrative}/>}
    {view==='Summary' && <>
      {base?<><h2>Value of extra storage</h2>
        <div className="metrics">{metrics.map(([label,value],i)=><div key={i}><span>{label}</span><strong>{value}</strong></div>)}</div></>:
        <Overview {...{good,size,search,changed}} data={analysis.financial} costs={analysis.costs} filtered={!!month}
          services={joint?.config.services??[]} invest={()=>open('Investment','Costs & returns')}
          partial={!!run.result?.cancelled||allGood.length!==run.result?.requested} pick={setPair} grid={()=>open('Sizing','Sizing grid')}/>}
      {hasStrategies&&<button className="text-action" onClick={()=>open('Markets','Strategies')}>Compare day-ahead and reserve strategies <ArrowRight size={15}/></button>}
      <div className="next-analysis">
        <button onClick={()=>open('Investment','Costs & returns')}><span>Investment</span>
          {fin?.net==null?'Test break-even costs':duration(size)+' net '+money(fin.net)+(analysis.costs.illustrative?' · illustrative':'')}<ChevronRight size={16}/></button>
        <button onClick={()=>{focus(worst?.id??'');setStressDate('');open('Investment','Stress tests');}}><span>Stress tests</span>
          {worst?duration(size)+' worst change '+money(worst.scenarios[pair].wearAdjustedMargin-size.wearAdjustedMargin):'Test revenue resilience'}<ChevronRight size={16}/></button>
      </div>
      <div className="overview-grid">
        <section className="size-panel">
          <div className="row-line"><h2>{month.length===7?'Daily':'Monthly'} margin after wear</h2><span className="sub">EUR · modelled days</span></div>
          <div className="keyline">
            {base && <span><i style={{background:palette[pair-1]}}/>{duration(base)}</span>}
            <span><i style={{background:palette[pair]}}/>{duration(size)}</span>
          </div>
          <Expand title="Margin after wear · EUR"><ResponsiveContainer width="100%" height={228}>
            <BarChart data={monthly} margin={{top:8,right:8}} barGap={1}
              onClick={state=>{ if(state.activeLabel) explore(String(state.activeLabel)); }} style={{cursor:'pointer'}}>
              <CartesianGrid vertical={false} stroke="#e0e7ef"/>
              <XAxis dataKey="date" tick={chartTick} tickLine={false} axisLine={false} minTickGap={8}
                tickFormatter={d => monthly.length<=12 && monthly[0].date.slice(0,4)===monthly.at(-1)?.date.slice(0,4) ? dateLabel(d).split(' ')[0]:dateLabel(d)}/>
              <YAxis width={53} tick={chartTick} tickLine={false} axisLine={false} tickFormatter={compact}/>
              <Tooltip labelFormatter={d=>dateLabel(String(d))} cursor={{fill:'#edf4fa'}} contentStyle={tip} formatter={v=>euro(Number(v))}/>
              {base && <Bar dataKey="margin" name={duration(base)} fill={palette[pair-1]} maxBarSize={55} isAnimationActive={false}/>}
              <Bar dataKey={base ? (d:typeof monthly[number])=>d.margin+d.delta : 'delta'} name={duration(size)} fill={palette[pair]} maxBarSize={55} isAnimationActive={false}/>
            </BarChart>
          </ResponsiveContainer></Expand>
          <div className="row-line">
            <span className="sub">{month.length===7?'Select a day to inspect dispatch.':'Select a month to inspect its daily cash flows.'}</span>
            <select aria-label={month.length===7?'Explore day':'Explore month'} value="" onChange={e=>explore(e.target.value)}><option value="" disabled>{month.length===7?'Explore day':'Explore month'}</option>
              {monthly.map(d=><option key={d.date} value={d.date}>{dateLabel(d.date)} · {d.days} days</option>)}</select>
          </div>
        </section>
        <section className="size-panel findings">
          <h2>{base?'What drove the difference?':'Where margin came from'}</h2>
          {stats.summer!==null && <p><strong>{percent(stats.summer)}</strong> of {base?'added ':''}margin came from April through September within the study.</p>}
          {stats.topTen!==null && <p><strong>{percent(stats.topTen)}</strong> came from the ten highest-value days.</p>}
          <p><strong>{stats.flat} of {rows.length}</strong> days had zero {base?'added ':''}margin.{stats.loss>0 && ' '+stats.loss+' days were negative.'}</p>
          <button className="featured-day" onClick={()=>inspect(best.date)}>
            <CalendarDays size={18}/><span>Highest {base?'added ':''}margin · {dateLabel(best.date)}<b>{euro(best.margin)}</b></span><ChevronRight size={17}/>
          </button>
          <button className="text-action" onClick={()=>explore('')}>Explain cash flows <ArrowRight size={15}/></button>
        </section>
      </div>
      {!single && good.length<=6 && <section className="size-panel"><div className="row-line"><h2>Incremental margin per added MWh</h2>
        <button className="text-action" onClick={()=>open('Sizing','Duration curve')}>Compare all sizes <ArrowRight size={15}/></button></div>
        <div className="increment-list">{good.slice(1).map((s,i) => <button key={i} aria-pressed={!!base&&pair===i+1} onClick={()=>{setPair(i+1);setIncremental(true);}}>
          <span>{duration(good[i])} → {duration(s)}</span>
          <span className="track"><i style={{width:100*Math.abs(s.incremental!)/Math.max(.0001,...good.map(g=>Math.abs(g.incremental??0)))+'%',background:s.incremental!<0?'#ab532f':palette[i+1]}}/></span>
          <b>{euro(s.incremental!)}</b>
        </button>)}</div>
      </section>}
    </>}
    {view==='Detailed totals' && <section className="size-panel space-y-4"><h2>All battery sizes</h2><Comparison scenarios={good}/></section>}
    {view==='Revenue drivers' && <>
      <RevenueDrivers rows={rows} sort={sort} setSort={setSort} inspect={inspect}/>
      {!base&&<button className="text-action" onClick={()=>setReport(!report)}>{report?'Hide':'Show'} revenue, cycles and market detail</button>}
    </>}
    {view==='Concentration'&&<Curve size={size} base={base} inspect={inspect}/>}
    {(detail||(view==='Revenue drivers'&&!base&&report))&&<div className="space-y-4">
      <Detail pair={incremental&&pair>0?[good[pair-1],size]:[]} url={url+'/detail/'+size.index} month={month}
        detailGrain={grain} setDetailGrain={setGrain} selectedPeriod={selectedPeriod} setSelectedPeriod={setDate}
        dispatch={detail} heat={view==='Typical profile'} metric={metric} setMetric={setMetric}/>
    </div>}
  </div>;
}

export default function SizingResults({ run,study,analysis,alternative }: StudyProps) {
  const result = run.result!;
  const good = result.scenarios.filter(s=>!s.error);
  return <>
    {result.cancelled && <p role="status">Stopped early · {good.length} of {result.requested} completed</p>}
    {result.scenarios.filter(s=>s.error).map(s=><p role="alert" key={s.index}>{duration(s)} failed · {s.error}</p>)}
    {!!good.length && <Results alternative={alternative} good={good} run={run} analysis={analysis} study={study} url={'/api/sizing/'+run.runId}/>}
  </>;
}
