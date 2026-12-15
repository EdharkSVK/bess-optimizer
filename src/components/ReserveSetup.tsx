import {ReuseFile} from './Datasets';
import {rememberFile} from '../lib/datasets';
import {useContext} from 'react';
import {Sources} from '../lib/sources';
import {useRef, useState} from 'react';
import {Check, Download, Upload, X} from 'lucide-react';
import Papa from 'papaparse';
import {marketColors,marketLabels,serviceLabels,type Market,type Service,type ReserveOptions,type JointInfo} from '../types';

export type ReserveFiles=Partial<Record<Service,{file:File;minutes:number|null}>>;
const products=Object.keys(serviceLabels) as Service[];
const intervals=[15,30,60,120,240];

interface RowProps {
  prefix?:string;
  market:Market|Service; included:boolean; source?:string; file?:File;
  choose?:(file?:File)=>void; toggle?:()=>void; locked?:boolean;
  coverage?:string; children?:React.ReactNode;
}

export function DatasetRow({prefix='',market,included,source,file,choose,toggle,locked,coverage,children}:RowProps){
  const picker=useRef<HTMLInputElement>(null);
  const label=marketLabels[market];
  return <div className="dataset-row" data-included={included}>
    <button type="button" className="dataset-name" aria-pressed={included} disabled={locked}
      onClick={()=>toggle?toggle():included?choose?.():picker.current?.click()} aria-label={label}>
      <span className="dataset-check" style={{background:included?marketColors[market]:undefined}}>
        {included&&<Check size={14} strokeWidth={3}/>}</span>
      <span><b>{label}</b><small>{market in serviceLabels?'€/MW/h':'€/MWh'}{coverage&&' · '+coverage}</small></span>
    </button>
    <div className="dataset-origin">{file?.name??source??'Optional CSV'}</div>
    <div className="dataset-actions">
      {choose?<><input ref={picker} hidden id={prefix+'file-'+market} aria-label={label+' CSV'} type="file" accept=".csv,text/csv"
        onChange={e=>{const f=e.target.files?.[0];if(f){choose(f);void rememberFile(market,f);}e.target.value='';}}/>
        <a aria-label={'Download '+label+' template'} title="Download template" download href={'/examples/'+market+'.csv'}><Download size={16}/></a>
        <button className="outline-action" aria-label={'Upload '+label} onClick={()=>picker.current?.click()}><Upload size={15}/>{file||included?'Replace':'Upload'}</button>
        {file&&<button aria-label={'Remove '+label} onClick={()=>choose()}><X size={17}/></button>}
      </>:locked?<span className="sub">{included?'Included':'Excluded'}</span>:
        <button className="size-chip" aria-label={(included?'Remove ':'Include ')+label} aria-pressed={included} onClick={toggle}>{included?'Included':'Include'}</button>}
    </div>
    {choose&&!locked&&<ReuseFile kind={market} choose={choose}/>}
    {children}
  </div>;
}

interface Props {
  options:ReserveOptions; files:ReserveFiles; combined:File[]; reuse:boolean;
  restoredIntervals?:Partial<Record<Service,number|null>>;
  info?:JointInfo; issue:string; saved?:Service[];
  change:(options:ReserveOptions,files:ReserveFiles,combined:File[],replace:boolean)=>void;
}

export default function ReserveSetup({options,files,combined,change,reuse,saved,info,issue,restoredIntervals}:Props){
  const enabled=useContext(Sources).reserves;
  const {services,source,calls,blockMinutes}=options;
  const [importError,warn]=useState('');
  const csv=source==='csv';
  const afrr=services.some(k=>k!=='fcr');
  function toggle(key:Service){
    const next=products.filter(k=>k===key?!services.includes(k):services.includes(k));
    change({...options,services:next},files,combined,false);
  }
  function choose(key:Service,file?:File,minutes:number|null=null){
    const next={...files};
    if(file)next[key]={file,minutes};else delete next[key];
    change({...options,services:products.filter(k=>!!next[k])},next,[],true);
  }
  function switchSource(next:ReserveOptions['source']){
    warn('');change({source:next,services:[],calls:false,blockMinutes:240},{},[],true);
  }
  async function importBundle(list:File[]){
    if(!list.length)return;
    warn('');
    const headers=await Promise.all(list.map(async f=>Papa.parse<string[]>((await f.slice(0,4096).text()).split(/\r?\n/)[0],{delimiter:','}).data[0]??[]));
    const selected=products.filter(k=>headers.some(h=>h.includes(k+'_eur_mw_h')));
    if(!selected.length){warn('Use the combined reserve template, or upload each datetime,price file in its own row.');return;}
    change({...options,services:selected},{},list,true);
  }
  const frozen=!!saved&&!combined.length&&!Object.keys(files).length&&csv;
  return <div className="space-y-3">
    <div className="row-line"><h3>Ancillary services</h3>
      {csv&&enabled&&!combined.length&&!Object.keys(files).length&&!frozen&&<button className="text-action" onClick={()=>switchSource('cz')}>Use built-in Czech prices</button>}
      {!csv&&<button className="text-action" onClick={()=>switchSource('csv')}>Use reserve CSVs</button>}
    </div>
    {!csv&&<p className="sub">ČEPS + ENTSO-E · Czech delivery dates from 4 Sep 2025 · 4-hour commitments</p>}
    {frozen&&<div className="row-line"><span className="sub">Saved reserve inputs</span><button className="text-action" onClick={()=>switchSource('csv')}>Replace files</button></div>}
    {!!combined.length&&<div className="row-line"><span className="sub break-all">{combined.map(f=>f.name).join(' · ')}</span>
      <button className="text-action" onClick={()=>switchSource('csv')}>Remove combined files</button></div>}
    <div className="dataset-list">{products.map(k=>{
      const item=files[k];
      const available=info?.coverage[k];
      return <DatasetRow key={k} market={k} included={services.includes(k)} file={item?.file}
        coverage={available==null?undefined:available+'/'+info!.blocks+' blocks'}
        source={!csv?'Built-in Czech prices':frozen?saved?.includes(k)?'Saved prices':'Unavailable':combined.length?'Combined CSV':undefined}
        choose={csv&&!combined.length&&!frozen?file=>choose(k,file,item?item.minutes:restoredIntervals?.[k]):undefined}
        locked={frozen&&!saved?.includes(k)} toggle={!csv||combined.length||frozen?()=>toggle(k):undefined}>
        {item&&<label className="interval-pick">Price interval
          <select aria-label={serviceLabels[k]+' price interval'} value={item.minutes??''} onChange={e=>choose(k,item.file,Number(e.target.value)||null)}>
            <option value="">Auto</option>{intervals.map(i=><option key={i} value={i}>{i} min</option>)}</select></label>}
      </DatasetRow>;
    })}</div>
    {csv&&!frozen&&<details className="form-extra"><summary>CSV format and combined files</summary>
      <p>Each file uses <code>datetime,price</code> in €/MW/h. Auto uses the longest interval up to 240 minutes aligned with all starts. For sparse data select the interval explicitly or include a minutes column. For activation add fraction and activation_price in €/MWh, or activated_mw with procured_mw.</p>
      <p>Combined files replace individual uploads. Include minutes, offset timestamps and named columns.</p>
      <ReuseFile kind="combined" choose={f=>void importBundle([f])}/>
      <input type="file" accept=".csv,text/csv" multiple aria-label="Combined reserve CSV files" onChange={e=>{const list=Array.from(e.target.files??[]);void importBundle(list);list.forEach(f=>void rememberFile('combined',f));e.target.value='';}}/>
      <a className="text-action" href="/examples/reserves.csv" download>Combined CSV example</a>
      {importError&&<p role="alert">{importError}</p>}
    </details>}
    {!!services.length&&<>
      <div className="row-line">
        {csv&&<label>Commitment length <select disabled={frozen} value={blockMinutes} onChange={e=>change({...options,blockMinutes:Number(e.target.value)},files,combined,true)}>
          {intervals.map(i=><option value={i} key={i}>{i} min</option>)}</select></label>}
        {afrr&&<label><input disabled={frozen} type="checkbox" checked={calls} onChange={e=>change({...options,calls:e.target.checked},files,combined,true)}/> Include aFRR activation</label>}
        {reuse&&<span className="sub">Using saved reserve inputs</span>}
        {reuse&&!csv&&enabled&&<button className="text-action" onClick={()=>change(options,files,combined,true)}>Refresh reserve inputs</button>}
      </div>
      {afrr&&calls&&!csv&&<p className="sub">Activation uses a system-wide proxy and indicative energy prices.</p>}
      {issue&&<p role="alert">{issue}</p>}
    </>}
  </div>;
}
