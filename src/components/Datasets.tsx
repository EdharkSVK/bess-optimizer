import Papa from 'papaparse';
import {useState,useRef,useEffect} from 'react';
import {lastPeriod,datasetLabels,rememberFile,removeFile,useDatasets,type DatasetKind} from '../lib/datasets';

const stamp=(time:number)=>new Date(time).toLocaleString('en-GB',{dateStyle:'short',timeStyle:'short'});
export function ReuseFile({kind,choose}:{kind:DatasetKind;choose:(file:File)=>void}){
  const {entries}=useDatasets();
  const files=entries.filter(e=>e.kind===kind);
  if(!files.length)return null;
  return <label className="reuse-file">Reuse CSV
    <select aria-label={'Reuse '+datasetLabels[kind]} value="" onChange={e=>{
      const selected=files.find(f=>f.id===e.target.value);
      if(selected)choose(selected.file);
    }}>
      <option disabled value="">Choose from library ({files.length})</option>
      {files.map(e=><option key={e.id} value={e.id}>{e.file.name} · {stamp(e.added)} · {Math.ceil(e.file.size/1024)} KB</option>)}
    </select>
  </label>;
}

export function DatasetNotice(){
  const {warning}=useDatasets();
  return <p className={warning?'notice':'sub'}>{warning||'Uploaded CSVs are kept in Data library on this browser. Reuse or remove them there. Each study validates its own selection.'}</p>;
}

function FileSummary({file,kind}:{file:File;kind:DatasetKind}){
  const [detail,set]=useState('Checking timestamps…');
  const compatible=kind==='pv'?'Existing PV + BESS · BtM':kind==='load'?'BtM':
    ['daa','ida','idc'].includes(kind)?'Standalone BESS · Existing PV + BESS':'Standalone BESS';
  useEffect(()=>{
    let live=true;
    const controller=new AbortController();
    const stamps:number[]=[];
    const dates:string[]=[];
    let incomplete=false;
    const finish=()=>{
      if(!live)return;
      if(stamps.length<2){set('Time coverage unavailable · validate in study');return;}
      const gaps=new Set<number>();
      for(let i=1;i<stamps.length;i++)gaps.add((stamps[i]-stamps[i-1])/60000);
      const intervals=[...gaps];
      const cadence=intervals.length===1&&intervals[0]>0?intervals[0]+' min':'Irregular timestamps';
      set(dates[0]+' – '+dates.at(-1)+' · '+cadence+' · '+stamps.length.toLocaleString('en-GB')+' rows · '+
        (incomplete||intervals.length!==1||intervals[0]<=0?'Check coverage':'Regular spacing'));
    };
    Papa.parse<string[]>(file,{skipEmptyLines:'greedy',worker:false,chunkSize:256*1024,
      chunk:({data,errors},parser)=>{
        if(controller.signal.aborted){parser.abort();return;}
        if(errors.length)incomplete=true;
        for(const row of data){
          const value=row[0]?.trim();
          if(!value||value.toLowerCase()==='datetime')continue;
          const time=Date.parse(value.match(/(Z|[+-]\d{2}:?\d{2})$/)?value:value+'Z');
          if(!Number.isFinite(time)){incomplete=true;continue;}
          dates.push(value.slice(0,10));stamps.push(time);
        }
      },complete:finish,error:()=>{if(live)set('File unavailable. Upload again.');}});
    return ()=>{live=false;controller.abort();};
  },[file]);
  return <div className="sub"><p>{detail}</p><p>Use in {compatible}</p></div>;
}

export function UploadedData(){
  const {entries}=useDatasets();
  const picker=useRef<HTMLInputElement>(null);
  const [kind,pick]=useState<DatasetKind>('daa');
  return <section className="size-panel space-y-3">
    <div className="row-line"><h2>My datasets · {entries.length}</h2>
      <label>Dataset type <select value={kind} onChange={e=>pick(e.target.value as DatasetKind)}>
        {Object.entries(datasetLabels).map(([id,label])=><option key={id} value={id}>{label}</option>)}
      </select></label>
      <button className="outline-action" onClick={()=>picker.current?.click()}>Add CSV</button>
      <input ref={picker} hidden type="file" accept=".csv,text/csv" multiple onChange={e=>{
        for(const f of Array.from(e.target.files??[]))void rememberFile(kind,f);
        e.target.value='';
      }}/>
    </div>
    <DatasetNotice/>
    <p className="sub">CSV uploads · Geography unspecified unless included in the file. Timestamp checks are indicative. Full coverage is validated in each study. Choose Reuse CSV beside a compatible study input. Removing a file leaves attached inputs and saved studies intact.</p>
    {entries.map(e=><div className="row-line" key={e.id}>
      <div className="min-w-0 break-words"><b>{e.file.name}</b>
        <p className="sub">{datasetLabels[e.kind]} · {stamp(e.added)} · {Math.ceil(e.file.size/1024)} KB</p><FileSummary file={e.file} kind={e.kind}/></div>
      <button className="outline-action" aria-label={'Remove '+e.file.name+' from library'} onClick={()=>void removeFile(e.id)}>Remove</button>
    </div>)}
  </section>;
}

type Period={start:string;end:string};
export function ReusePeriod({current,choose}:{current?:Period;choose:(dates:Period)=>void}){
  const period=lastPeriod();
  if(!period||current?.start===period.start&&current.end===period.end)return null;
  return <button className="text-action" onClick={()=>choose(period)}>
    Reuse built-in CZ prices · {period.start} – {period.end}
  </button>;
}
