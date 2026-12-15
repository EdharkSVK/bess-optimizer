import {ReuseFile} from './Datasets';
import {rememberFile} from '../lib/datasets';
import {useEffect,useRef,useState} from 'react';
import {Check,Download,Upload,X} from 'lucide-react';
import {CartesianGrid,Line,LineChart,ResponsiveContainer,Tooltip,XAxis,YAxis,Legend} from 'recharts';
import {getProfile,type Technology,type ProfileInfo,type Overrides} from '../lib/solar';
import {request} from '../lib/api';
import {chartColors,chartTick,tip} from '../lib/format';
import {number} from '../lib/solarUi';
import {download} from '../lib/exports';

export function ProfileRow({kind,info,source,onChange,working,required}:{
  kind:'pv'|'load';info?:ProfileInfo;source:string;onChange:(profile?:ProfileInfo)=>void;
  working:(v:boolean)=>void;required:boolean;
}){
  const picker=useRef<HTMLInputElement>(null);
  const [error,warn]=useState('');
  const pv=kind==='pv';
  const label=pv?'PV generation':'Site consumption';
  async function upload(file:File,reuse=false){
    const data=new FormData();data.append('file',file);
    working(true);warn('');
    try{onChange(await request<ProfileInfo>('/api/profiles/upload/'+kind,{method:'POST',body:data}));if(!reuse)void rememberFile(kind,file);}
    catch(e){warn((e as Error).message+' The previous selection is still active.');}
    finally{working(false);}
  }
  function template(){
    const rows=['datetime,'+(pv?'capacity_factor':'load_mw')];
    for(let i=0;i<8760;i++)rows.push(new Date(Date.UTC(2025,0,1,i)).toISOString()+','+(pv?Math.max(0,Math.sin((i%24-6)*Math.PI/12)).toFixed(4):'0.1'));
    download(kind+'-example.csv',rows.join('\n'));
  }
  return <div className="dataset-row" data-included={!!info||!!source}>
    <div className="dataset-name"><span className="dataset-check" style={{background:pv?'#995100':'#155cb4'}}><Check size={14}/></span>
      <span><b>{label}</b><small>{pv?'Capacity factor':'MW'} · {info?.minutes??60} min</small></span></div>
    <div className="dataset-origin">{info?.filename||source||'Upload required'}</div>
    <div className="dataset-actions">
      <input hidden ref={picker} type="file" accept=".csv,text/csv" aria-label={label+' CSV'} onChange={e=>{
        const file=e.target.files?.[0];if(file)void upload(file);e.target.value='';
      }}/>
      <button title="Download annual example" aria-label={'Download '+label+' template'} onClick={template}><Download size={16}/></button>
      <button className="outline-action" aria-label={'Upload '+label} onClick={()=>picker.current?.click()}><Upload size={15}/>{info?'Replace':'Upload'}</button>
      {info&&<button aria-label={'Remove '+label} onClick={()=>{warn('');onChange();}}><X size={17}/></button>}
    </div>
    {info&&<p className="col-span-full sub">{info.intervals.toLocaleString()} intervals · {info.start.slice(0,10)} – {new Date(Date.parse(info.end)-1).toISOString().slice(0,10)} UTC · {number(info.total)} {pv?'full-load hours':'MWh'}</p>}
    {required&&<p className="col-span-full notice">Reattach the {label.toLowerCase()} CSV or <button className="text-action" onClick={()=>onChange()}>use built-in profile</button>.</p>}
    <ReuseFile kind={kind} choose={f=>void upload(f,true)}/>
    {error&&<p role="alert" className="col-span-full">{error}</p>}
  </div>;
}

export function ProfilePreview({tech,year,site,profiles,power,annual,btm}:{
  tech:Technology;year?:number;site?:string;profiles:Overrides;power:number;annual:number;btm:boolean
}){
  const [pv,setPV]=useState<{key:string;typical:number[];total:number}>();
  const [load,setLoad]=useState<{key:string;typical:number[];total:number}>();
  const [error,warn]=useState('');
  const key=tech+'-'+year;
  useEffect(()=>{
    const controller=new AbortController();
    const pending:Promise<void>[]=[];
    if(!profiles.pv&&year)pending.push(getProfile(tech,year,controller.signal).then(p=>{
      const sums=Array<number>(24).fill(0);
      p.capacityFactors.forEach((v,i)=>sums[i%24]+=v*24/p.capacityFactors.length);
      if(!controller.signal.aborted)setPV({key,typical:sums,total:p.fullLoadHours});
    }));
    if(!profiles.load&&site)pending.push(request<{typical:number[];total:number}>('/api/profiles/load/'+encodeURIComponent(site),{signal:controller.signal})
      .then(p=>{if(!controller.signal.aborted)setLoad({...p,key:site});}));
    Promise.all(pending).then(()=>{if(!controller.signal.aborted)warn('');}).catch(e=>{if(!controller.signal.aborted)warn(e.message);});
    return ()=>controller.abort();
  },[key,tech,year,site,profiles.pv,profiles.load]);
  const solar=profiles.pv??(pv?.key===key?pv:undefined);
  const usage=profiles.load??(load?.key===site?load:undefined);
  const rows=Array.from({length:24},(_,i)=>({hour:String(i).padStart(2,'0')+':00',
    pv:solar?.typical[i]==null?null:solar.typical[i]!*power,
    load:usage?.typical[i]==null?null:usage.typical[i]!*(annual||usage.total)/usage.total}));
  return <section className="size-panel space-y-3">
    <div className="row-line"><h2>Typical day</h2><span className="sub">UTC · MW</span></div>
    <p className="sub">{profiles.pv?.filename??('Czech PV · '+(year??'—'))} · {number(power)} MWp
      {btm&&' · '+(profiles.load?.filename??site??'Choose a site')}{btm&&!annual&&usage?' · Unscaled load':''}</p>
    {error&&<p role="alert">{error}</p>}
    <ResponsiveContainer width="100%" height={225}>
      <LineChart data={rows} margin={{right:12,top:8}}>
        <CartesianGrid stroke="#e1e9f1" vertical={false}/><XAxis dataKey="hour" tick={chartTick} minTickGap={20}/>
        <YAxis tick={chartTick} width={48}/><Tooltip contentStyle={tip} formatter={v=>number(Number(v))+' MW'}/><Legend/>
        <Line dataKey="pv" name="PV generation" stroke={chartColors.pv} strokeWidth={2.5} dot={false} isAnimationActive={false}/>
        {btm&&<Line dataKey="load" name="Consumption" stroke={chartColors.navy} strokeWidth={2.5} dot={false} isAnimationActive={false}/>}
      </LineChart>
    </ResponsiveContainer>
    <div className="row-line sub"><span>PV generation · {solar?number(solar.total*power)+' MWh':'—'}</span>
      {btm&&<span>Consumption · {annual?number(annual)+' MWh/year':'Enter annual load'}</span>}</div>
  </section>;
}
