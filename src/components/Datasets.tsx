import {useState,useRef} from 'react';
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
    <p className="sub">Choose Reuse CSV beside a compatible study input. Removing a file leaves attached inputs and saved studies intact.</p>
    {entries.map(e=><div className="row-line" key={e.id}>
      <div className="min-w-0 break-all"><b>{e.file.name}</b>
        <p className="sub">{datasetLabels[e.kind]} · {stamp(e.added)} · {Math.ceil(e.file.size/1024)} KB</p></div>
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
