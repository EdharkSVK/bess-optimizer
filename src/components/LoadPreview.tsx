import {useEffect,useMemo,useState} from 'react';
import {request} from '../lib/api';
import type {LoadSource,Overrides,Technology,PlotRow} from '../lib/solar';
import {number} from '../lib/solarUi';
import {chartColors as color} from '../lib/format';
import {SolarPlot} from './SolarDispatch';
import {Metrics} from './SolarResults';

type Replay={year:number;hourly:number[];pv:number[]|null;local:string[];source:LoadSource;total:number};
const labels=['Actual week','Day types','Monthly','Load duration'];
const sum=(values:number[])=>values.reduce((a,b)=>a+b,0);
const mean=(values:number[])=>sum(values)/values.length;

function prepare(data:Replay){
  const hours=Array.from({length:24},()=>({weekday:[] as number[],weekend:[] as number[],pv:[] as number[]}));
  const months=Array.from({length:12},(_,i)=>({datetime:String(i+1).padStart(2,'0'),load:0,pv:0}));
  let weekend=0,daytime=0;
  const rows=data.hourly.map((load,i)=>{
    const stamp=data.local[i],hour=Number(stamp.slice(11,13));
    const day=new Date(stamp.slice(0,10)).getUTCDay();
    const off=day===6||day===0;
    const pv=data.pv?.[i]??0;
    if(off)weekend+=load;
    if(hour>=8&&hour<18)daytime+=load;
    hours[hour][off?'weekend':'weekday'].push(load);
    hours[hour].pv.push(pv);
    const month=months[Number(stamp.slice(5,7))-1];
    month.load+=load;month.pv+=pv;
    return {datetime:stamp.slice(5,10)+' '+hour+':00 '+stamp.slice(13,16),load,pv,day,hour};
  });
  const typical=hours.map((h,i)=>({datetime:i+':00',weekday:mean(h.weekday),weekend:mean(h.weekend),pv:mean(h.pv)}));
  const sorted=[...data.hourly].sort((a,b)=>b-a);
  const duration=Array.from({length:201},(_,i)=>({datetime:(i/2)+'%',load:sorted[Math.round(i*(sorted.length-1)/200)],pv:0}));
  return {rows,typical,months,duration,weekend,daytime,peak:sorted[0],base:sorted.at(-1)!};
}

export function ProfileOrigin({source}:{source:LoadSource}){
  return <details className="form-extra">
    <summary>{source.kind==='measured'?'Measured demand':source.kind==='proxy'?'Representative profile':'Uploaded demand'} · {source.source.sourceYear} · Source and calendar</summary>
    <p>{source.description??source.label}</p>
    <p>{source.method==='monthly-day-type'?'Monthly working day, Saturday and Sunday or Czech holiday averages.':
      'Nearest seasonal weekday and local hour. Observed holidays stay in the data. Annual consumption is scaled after replay.'}</p>
    {source.source.calendarAssumption&&<p>{source.source.calendarAssumption}</p>}
    {source.source.url&&<a className="text-action" target="_blank" rel="noreferrer" href={source.source.url}>{source.source.source} · {source.source.license}</a>}
  </details>;
}

export function LoadPreview({site,year,annual,profiles,tech,power,limit=false}:{site:string;year:number;annual:number;profiles:Overrides;tech?:Technology;power:number;limit?:boolean}){
  const [mode,pick]=useState(0);
  const [date,choose]=useState('');
  const [response,set]=useState<{url:string;data?:Replay;error?:string}>();
  const params=new URLSearchParams({year:String(year),annual:String(annual>0?annual:1000)});
  if(profiles.load)params.set('loadProfileId',profiles.load.id);
  if(profiles.pv)params.set('pvProfileId',profiles.pv.id);
  else if(tech)params.set('technology',tech);
  const url='/api/profiles/load/'+encodeURIComponent(site)+'?'+params;
  useEffect(()=>{
    const controller=new AbortController();
    const timer=setTimeout(()=>void request<Replay>(url,{signal:controller.signal})
      .then(data=>{if(!controller.signal.aborted)set({url,data});})
      .catch(e=>{if(!controller.signal.aborted)set({url,error:e.message});}),170);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[url]);
  const data=response?.url===url?response.data:undefined;
  const plot=useMemo(()=>data&&prepare(data),[data]);
  if(!plot||!data)return <p className="size-panel sub" role="status">{response?.url===url?response.error:'Preparing consumption…'}</p>;
  const days=data.local.filter(t=>t.slice(11,13)==='00'&&t.startsWith(String(year))).map(t=>t.slice(0,10));
  const start=days.includes(date)?date:days.find(d=>new Date(d).getUTCDay()===1)??days[0];
  const end=new Date(Date.parse(start)+7*86400000).toISOString().slice(0,10);
  const selected=mode===0?plot.rows.filter((_,i)=>data.local[i].slice(0,10)>=start&&data.local[i].slice(0,10)<end):
    mode===1?plot.typical:mode===2?plot.months:plot.duration;
  const showPv=!!data.pv&&mode!==3&&power>0;
  const small=mode!==2&&Math.max(plot.peak,showPv?power:0)<1;
  const factor=small?1000:1;
  const rows=selected.map((r):PlotRow=>'weekday' in r?{datetime:r.datetime,weekday:r.weekday*factor,weekend:r.weekend*factor,pv:r.pv*power*factor}:
    {datetime:r.datetime,load:r.load*factor,pv:r.pv*power*factor});
  const kw=(v:number)=>number(v*1000,1)+' kW';
  return <section className="size-panel space-y-3">
    <div className="row-line"><h2>Consumption profile</h2><span className="sub">{year} · Prague time</span></div>
    <p>{data.source.label} · {number(data.total)} MWh{!(annual>0)&&' example'}</p>
    <div className="mode-buttons">{labels.map((v,i)=><button key={v} className="size-chip" aria-pressed={i===mode} onClick={()=>pick(i)}>{v}</button>)}</div>
    {mode===0&&<label>Week starting <input type="date" min={days[0]} max={days.at(-1)} value={start} onChange={e=>choose(e.target.value)}/></label>}
    <SolarPlot data={rows} unit={mode===2?'MWh':small?'kW':'MW'} height={225} series={[
      ...mode===1?[{key:'weekday',label:'Weekday',color:color.navy,kind:'step' as const},{key:'weekend',label:'Weekend',color:color.teal,kind:'step' as const}]:
        [{key:'load',label:'Demand',color:color.navy,kind:mode===2?'bar' as const:'area' as const,group:'load'}],
      ...showPv?[{key:'pv',label:limit?'PV at site limit':'Solar',color:color.pv,kind:mode===2?'bar' as const:'step' as const,group:'pv'}]:[]]}/>
    <p className="sub">{mode===3?'Share of hours at or above the indicated demand.':mode===2?'Monthly energy · January to December.':mode===0?'Replayed hourly observations within the selected UTC year.':'Average by local hour across this weather year.'}</p>
    <Metrics items={[[ 'Peak',kw(plot.peak)],['Minimum',kw(plot.base)],['Weekend',number(100*plot.weekend/data.total,1)+'%'],['08–18 h',number(100*plot.daytime/data.total,1)+'%']]}/>
    <ProfileOrigin source={data.source}/>
  </section>;
}
