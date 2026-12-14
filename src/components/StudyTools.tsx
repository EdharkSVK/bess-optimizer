import {useMemo,useRef,useState,type ReactNode} from 'react';
import {Download,Maximize2,X} from 'lucide-react';
import {Line,LineChart,CartesianGrid,ReferenceLine,ResponsiveContainer,Tooltip,XAxis,YAxis} from 'recharts';
import Papa from 'papaparse';
import {download,scheduleRows} from '../lib/exports';
import {request} from '../lib/api';
import {marketPatterns} from '../lib/patterns';
import {drivers} from '../lib/insights';
import {chartTick,dateLabel,euro,tip} from '../lib/format';
import {hours,shockLabel} from '../lib/screen';
import {periodKey,type PeriodGrain} from '../lib/resultViews';
import {concentration,profile,type ProfileMetric} from '../lib/workspace';
import type {useAnalysis} from '../lib/useAnalysis';
import type {Coverage,DayResult,OptimizationResult,Scenario,StressCase} from '../types';

export function Popover({title,children,trigger,primary=false}:{title:string;children:ReactNode;trigger:ReactNode;primary?:boolean}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [opened,open]=useState(false);
  return <>
    <button className={primary?'primary-action':'outline-action'} onClick={()=>{open(true);dialog.current?.showModal();}}>{trigger}</button>
    <dialog aria-label={title} className="library-dialog study-dialog" ref={dialog} onClose={()=>open(false)}>
      <div className="row-line mb-4"><h2>{title}</h2><button aria-label="Close panel" onClick={()=>dialog.current?.close()}><X size={20}/></button></div>
      {opened&&children}
    </dialog>
  </>;
}

export function Expand({title,children}:{title:string;children:ReactNode}){
  const [big,set]=useState(false);
  return <div className={'expandable'+(big?' enlarged':'')} onKeyDown={e=>{if(e.key==='Escape')set(false);}}>
    <button aria-label={(big?'Collapse ':'Expand ')+title} title={big?'Collapse':'Expand chart'} className="expand-button" aria-pressed={big} onClick={()=>set(!big)}>{big?<X size={16}/>:<Maximize2 size={15}/>}</button>
    {big&&<h2>{title}</h2>}{children}
  </div>;
}

export function Curve({size,base,inspect}:{size:Scenario;base?:Scenario;inspect:(d:string)=>void}){
  const curve=concentration(drivers(size,base));
  const compare=base&&concentration(drivers(size));
  if(!curve)return <div className="size-panel">Cumulative shares require positive total margin. Try another size or a longer period.</div>;
  const points=curve.points.map((d,i)=>({...d,total:compare?.points[i].share}));
  return <section className="size-panel space-y-3">
    <h2>How many days earned half the margin?</h2>
    <div className="case-verdict">
      <div><span>Days to earn 50%</span><strong>{curve.half} of {size.daily.length}</strong></div>
      <div><span>Top 5% · {curve.top} days</span><strong>{curve.share.toFixed(1)}%</strong></div>
      <div><span>Highest contribution · {dateLabel(points[1].date)}</span><button className="text-action" onClick={()=>inspect(points[1].date)}>{euro(points[1].margin)} →</button></div>
    </div>
    <div className="keyline"><span><i style={{background:'#002c5f'}}/>{base?hours(base)+' → '+hours(size)+' added':hours(size)+' total'}</span>
      {compare&&<span><i style={{background:'#168fc4'}}/>{hours(size)} total · {compare.half} days to 50%</span>}</div>
    <Expand title="Cumulative margin by day rank">
      <ResponsiveContainer width="100%" height={285}><LineChart data={points} margin={{top:12,right:34}} onClick={s=>{
        const d=points[Number(s.activeLabel)];if(d?.date)inspect(d.date);
      }} style={{cursor:'pointer'}}>
        <CartesianGrid vertical={false} stroke="#dde7f1"/><XAxis tick={chartTick} dataKey="rank" type="number" domain={[0,'dataMax']} allowDecimals={false}/>
        <YAxis tick={chartTick} tickFormatter={v=>v+'%'}/><ReferenceLine y={50} stroke="#8399ab" strokeDasharray="4 4"/>
        <Tooltip contentStyle={tip} labelFormatter={v=>'Top '+v+' days'} formatter={v=>Number(v).toFixed(2)+'%'}/>
        <Line dataKey="share" name={base?'Added':'Total'} stroke="#002c5f" strokeWidth={3} dot={false} isAnimationActive={false}/>
        {compare&&<Line dataKey="total" name="Total" stroke="#168fc4" strokeDasharray="6 3" strokeWidth={2} dot={false} isAnimationActive={false}/>}
      </LineChart></ResponsiveContainer>
    </Expand>
    <p className="sub">Days ranked independently from highest to lowest margin. Select a rank to inspect the solid line’s delivery day. Losses can push the cumulative share above 100%.</p>
  </section>;
}

const metrics={chargeMW:'Charging · MW',dischargeMW:'Discharging · MW',socStartMWh:'Stored energy · MWh',price:'Day-ahead · €/MWh'};
export function Heatmap({days,metric,setMetric,timezone}:{days:DayResult[];metric:ProfileMetric;setMetric:(m:ProfileMetric)=>void;timezone:string}){
  const data=useMemo(()=>profile(days,metric),[days,metric]);
  const peak=Math.max(.00001,...data.flat().map(n=>Math.abs(n??0)));
  const [hover,show]=useState('');
  return <section className="size-panel space-y-3">
    <div className="row-line"><h2>Typical day by calendar month</h2>
      <select aria-label="Profile metric" value={metric} onChange={e=>{show('');setMetric(e.target.value as ProfileMetric);}}>
        {Object.entries(metrics).map(([m,label])=><option key={m} value={m}>{label}</option>)}</select></div>
    <p className="sub">Mean across available quarter-hours · {timezone} · {days.length} delivery days. Stored energy uses interval starts.</p>
    <Expand title={metrics[metric]}>
      <div className="overflow-auto"><table className="hour-grid"><thead><tr><th>Hour</th>{data[0].map((_,h)=><th key={h}>{String(h).padStart(2,'0')}</th>)}</tr></thead>
        <tbody>{data.map((r,m)=>{
          const name=new Date(2000,m,1).toLocaleString('en-GB',{month:'short'});
          return <tr key={m}><th>{name}</th>{r.map((v,h)=>{
            const text=name+' · '+String(h).padStart(2,'0')+':00 · '+(v===null?'No observations':v.toFixed(2)+' '+metrics[metric].split(' · ')[1]);
            return <td key={h} title={text} aria-label={text} tabIndex={0} onFocus={()=>show(text)} onMouseEnter={()=>show(text)}
              style={v===null?{}:{background:'rgba('+(v<0?'185,76,29':'0,74,148')+','+(.06+.94*Math.abs(v)/peak)+')'}}/>;
          })}</tr>;
        })}</tbody></table></div>
    </Expand>
    <div className="row-line"><span className="sub">Blue positive · orange negative · intensity 0 to {peak.toFixed(2)} · stripes missing</span><strong aria-live="polite">{hover||'Point to a cell for its value'}</strong></div>
  </section>;
}

interface Options {
  search?:import('../types').SizeSearch; prices:Record<string,number[]>;
  joint?:import('../types').JointInfo;
  view:string;good:Scenario[];pair:number;base?:Scenario;coverage:Coverage;url:string;analysis:ReturnType<typeof useAnalysis>;
  tests:StressCase[];active:string;grain:PeriodGrain;date:string;metric:ProfileMetric;
}
export function ExportPanel({view,joint,search,prices,good,pair,base,coverage,url,analysis,tests,active,grain,date,metric}:Options){
  const [loading,set]=useState(false);
  const [error,warn]=useState('');
  const size=good[pair],days=size.daily;
  const zone=coverage.desk?.zone??'CSV';
  const stress=view==='Stress tests'?(tests.find(t=>t.id===active)??tests.at(-1)):undefined;
  const focus=days.filter(d=>periodKey(d.date,grain)===date);
  const chosen=view==='Schedule'&&focus.length?focus:days;
  const market=view==='Market history';
  const label=base?hours(base)+' → '+hours(size):hours(size);
  const dimensions=(s:Scenario)=>({MW:s.battery.maxPowerMW,MWh:s.battery.capacityMWh,duration:hours(s)});
  function csv(name:string,rows:object[],period=days){
    const meta={zone,markets:market?'daa':[...coverage.markets,...(joint?.config.services??[])].join('+'),timezone:coverage.timezone,from:period[0].date,to:period.at(-1)!.date,days:period.length};
    download(['FlexOptima',zone,meta.from,meta.to,name].join('-')+'.csv',Papa.unparse(rows.map(d=>({...meta,...d})),{escapeFormulae:true}));
  }
  const daily=()=>drivers(size,base).map((d,i)=>({...dimensions(size),base_MWh:base?.battery.capacityMWh??null,
      base_margin_EUR:base?.daily[i].wearAdjustedMargin??null,size_margin_EUR:days[i].wearAdjustedMargin,
      basis:base?'incremental EUR':'total EUR',...d}));
  async function intervals(heat=false){
    set(true);warn('');
    try{
      const data:object[]=[];
      const ids=new Set(chosen.map(d=>d.date));
      for(const s of (base&&!heat?[base,size]:[size])){
        for(const t of stress?[undefined,stress]:[undefined]){
          const detail=await request<OptimizationResult>(url+(t?'/stress/'+t.id+'/':'/detail/')+s.index);
          const daily=detail.daily.filter(d=>ids.has(d.date));
          if(daily.length!==ids.size)throw new Error('Some dates are missing from the dispatch. Reopen this study.');
          const info={...dimensions(s),scenario:t?shockLabel(t.shock):'Historical'};
          if(heat)profile(daily,metric).forEach((r,m)=>r.forEach((v,h)=>data.push({...info,month:m+1,hour:h,metric:metrics[metric],mean:v})));
          else for(const row of scheduleRows({...detail,daily}))data.push({...info,...row});
        }
      }
      csv(heat?'profile':'intervals',data,chosen);
    }catch(e){warn((e as Error).message);}finally{set(false);}
  }
  function current(){
    if(view==='Sizing grid'&&search)return download('FlexOptima-auto-sizing.csv',Papa.unparse((analysis.financial?.ranking?.cells??search.grid).map(c=>({
      zone,limitMW:search.limitMW,budget:search.budget,...c})),{escapeFormulae:true}));
    if(view==='Price patterns')return csv('prices',marketPatterns(prices,days.map(d=>d.date),joint).flatMap(({profile,...stats})=>
      profile.flatMap((row,i)=>row.map((mean,hour)=>({...stats,weekday:i+1,hour,mean})))));
    if(view==='Strategies'||view==='Revenue by market')return csv('strategies',good.flatMap(s=>s.daily.map(d=>({
      ...dimensions(s),date:d.date,combinedEUR:d.wearAdjustedMargin,upFee:d.upFee,downFee:d.downFee,
      fcrFee:d.fcrFee,activationEUR:d.activationEUR,...d.comparison}))));
    if(view==='Typical profile')return intervals(true);
    if(view==='Schedule')return intervals();
    if(view==='Stress tests')return csv('stress',[undefined,...tests].map((t,i)=>{
      const s=t?t.scenarios[pair]:size;
      return {...dimensions(s),test:t?shockLabel(t.shock):'Historical',margin_EUR:s.wearAdjustedMargin,change_EUR:s.wearAdjustedMargin-size.wearAdjustedMargin,
        net_EUR:(t?analysis.financial?.tests[i-1]:analysis.financial?.base)?.rows[pair].net??null,...analysis.costs,offers:undefined};
    }));
    const data=analysis.financial;
    if(data){
      const terms={...analysis.costs,offers:undefined};
      if(view==='Investment'){
        if(data.offers.length)return csv('offers',data.offers.map(r=>({...terms,...r})));
        return csv('economics',good.map((s,i)=>({...dimensions(s),...terms,...data.base.rows[i]})));
      }
      if(view==='Duration curve')return csv('sizing',data.value.map((r,i)=>({...dimensions(good[i]),...r})));
      if(market||view==='Annual history'){
        const rows=(market?data.markets??[]:data.history).flatMap(s=>s.years.map(y=>({zone:s.zone,MW:s.mw,MWh:s.mwh,...y})));
        return download('FlexOptima-annual.csv',Papa.unparse(rows,{escapeFormulae:true}));
      }
    }
    if(view==='Detailed totals')return csv('sizing',good.map(s=>({...dimensions(s),gross_EUR:s.totalRevenue,wear_EUR:s.wearCost,margin_EUR:s.wearAdjustedMargin,cycles:s.cycles,margin_per_MW:s.perMW,margin_per_MWh:s.perMWh,added_margin_EUR:s.delta,EUR_per_added_MWh:s.incremental,buy_EUR_per_MWh:s.buyPrice,sell_EUR_per_MWh:s.sellPrice})));
    if(view==='Concentration')return csv('concentration',(concentration(drivers(size,base))?.points??[]).slice(1).map(d=>({...dimensions(size),basis:label,...d})));
    if(view==='Summary'){
      const buckets=new Map<string,{period:string;days_in_bucket:number;size_margin_EUR:number;base_margin_EUR:number|null;contribution_EUR:number}>();
      for(const row of daily()){
        const period=row.date.slice(0,analysis.month.length===7?10:7);
        const bucket=buckets.get(period)??{period,days_in_bucket:0,size_margin_EUR:0,base_margin_EUR:base?0:null,contribution_EUR:0};
        bucket.days_in_bucket++;
        bucket.size_margin_EUR+=row.size_margin_EUR;
        if(bucket.base_margin_EUR!==null)bucket.base_margin_EUR+=row.base_margin_EUR??0;
        bucket.contribution_EUR+=row.margin;
        buckets.set(period,bucket);
      }
      return csv('summary',[...buckets.values()].map(row=>({...dimensions(size),basis:label,...row})));
    }
    csv('cashflows',daily());
  }
  const invalid=loading||analysis.actions.running;
  return <Popover primary title="Export results" trigger={<><Download size={15}/>Export</>}>
    {view==='Sizing grid'?<p className="sub">Full study · {analysis.financial?.ranking?.current?'current':'original'} costs and all power levels</p>:market?<p className="sub">Independent Market Desk window · all requested markets and sizes</p>:<p className="sub">{zone} · {days[0].date} – {days.at(-1)!.date} · {days.length} eligible days · {['Detailed totals','Duration curve','Annual history','Investment'].includes(view)?'All sizes':label}</p>}
    <div className="download-list">
      <button disabled={invalid||(view==='Sizing grid'&&!analysis.financial?.ranking)||(!analysis.valid&&['Stress tests','Investment'].includes(view))||(['Duration curve','Investment','Annual history','Market history','Stress tests'].includes(view)&&!analysis.financial||market&&!analysis.financial?.markets?.length)||(view==='Concentration'&&!concentration(drivers(size,base)))} onClick={current}>{market||view==='Annual history'?'All annual observations · all sizes':('Current view · '+view)} CSV {view==='Schedule'&&'· '+chosen[0].date+' – '+chosen.at(-1)!.date}</button>
      {!market&&view!=='Sizing grid'&&<><button disabled={invalid} onClick={()=>csv('daily',daily())}>Selected period · Daily {base?'incremental':'total'} cash flows · {label} CSV</button>
      {view!=='Schedule'&&<button disabled={invalid} onClick={()=>intervals()}>Underlying intervals · {label}{stress?' + '+shockLabel(stress.shock):''} CSV</button>}</>}
      <button disabled={invalid||!analysis.valid||analysis.exporting} onClick={analysis.download}>{analysis.exporting?'Preparing workbook…':'Full study · All dates, sizes and tests · Excel'}</button>
    </div>
    {loading&&<p role="status">Preparing interval data…</p>}{(error||analysis.error)&&<p role="alert">{error||analysis.error}</p>}
  </Popover>;
}
