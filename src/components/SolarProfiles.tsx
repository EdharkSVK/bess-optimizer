import {ReuseFile} from './Datasets';
import {rememberFile} from '../lib/datasets';
import {useEffect,useRef,useState} from 'react';
import {Check,Download,Upload,X} from 'lucide-react';
import {SolarPlot} from './SolarDispatch';
import {getProfile,type Technology,type ProfileInfo,type PvProfile,type PlotRow} from '../lib/solar';
import {request} from '../lib/api';
import {chartColors} from '../lib/format';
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

export function ProfilePreview({tech,year,profile,power}:{
  tech:Technology;year?:number;profile?:ProfileInfo;power:number
}){
  const [pv,setPV]=useState<{key:string;value?:PvProfile;error?:string}>();
  const [monthly,pick]=useState(false);
  const key=tech+'-'+year;
  useEffect(()=>{
    if(profile||!year)return;
    const controller=new AbortController();
    void getProfile(tech,year,controller.signal).then(value=>{
      if(!controller.signal.aborted)setPV({key,value});
    }).catch(e=>{if(!controller.signal.aborted)setPV({key,error:e.message});});
    return ()=>controller.abort();
  },[key,tech,year,profile]);
  const builtIn=!profile&&pv?.key===key?pv.value:undefined;
  const months=monthly&&!!builtIn;
  const totals=Array<number>(months?12:24).fill(0);
  if(builtIn&&year){
    const values=builtIn.capacityFactors;
    let offset=0;
    for(let m=0;m<12;m++){
      const end=offset+new Date(Date.UTC(year,m+1,0)).getUTCDate()*24;
      for(;offset<end;offset++)totals[months?m:offset%24]+=values[offset]*(months?1:24/values.length);
    }
  }
  const rows=(profile?.typical??totals).map((value,i):PlotRow=>({
    datetime:months?String(i+1).padStart(2,'0'):String(i).padStart(2,'0')+':00',
    ...(value!=null?{pv:value*power}:{})
  }));
  const total=profile?.total??builtIn?.fullLoadHours;
  return <section className="size-panel space-y-3">
    <div className="row-line"><h2>PV generation</h2><span className="sub">UTC · {number(power)} MWp</span></div>
    <p className="sub">{profile?.filename??('Czech PV · '+(year??'—'))} · {total!=null?number(total*power)+' MWh in profile':'—'}</p>
    {total==null?<p role="status">{pv?.key===key&&pv.error||'Preparing PV profile…'}</p>:<>
      {builtIn&&<div className="mode-buttons">{['Typical day','Monthly'].map((name,i)=>
        <button key={name} className="size-chip" aria-pressed={months===!!i} onClick={()=>pick(!!i)}>{name}</button>)}</div>}
      <SolarPlot data={rows} unit={months?'MWh':'MW'} height={225}
        series={[{key:'pv',label:months?'Monthly generation':'Typical hourly output',color:chartColors.pv,kind:months?'bar':'area'}]}/>
      <p className="sub">Profile preview before matching delivery dates and applying export limits.</p>
    </>}
  </section>;
}
