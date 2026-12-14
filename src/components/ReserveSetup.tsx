import type { ReserveOptions, Service } from '../types';
import { serviceLabels } from '../types';

export default function ReserveSetup({ options, change, files, upload, busy, reuse, refresh, issue }: {
  options: ReserveOptions; change: (v:ReserveOptions)=>void; files: File[]; upload: (v:File[])=>void;
  busy:boolean; reuse:boolean; refresh:()=>void; issue:string;
}) {
  const {services,source,calls,blockMinutes}=options;
  const afrr=services.some(k=>k!=='fcr');
  function toggle(key:Service){
    change({...options,services:services.includes(key)?services.filter(k=>k!==key):[...services,key]});
  }
  return <fieldset disabled={busy} className="mt-4 border-t pt-4 space-y-3 min-w-0">
    <legend className="sr-only">Ancillary services</legend>
    <h3 className="font-semibold text-sm">Ancillary services</h3>
    <div className="flex flex-wrap gap-2">
      {(Object.keys(serviceLabels) as Service[]).map(k=>
        <button key={k} className="size-chip" aria-pressed={services.includes(k)} onClick={()=>toggle(k)}>{serviceLabels[k]}</button>)}
    </div>
    {!services.length ? <p className="sub">Optional · Add reserves to day-ahead sizing and investment results.</p> : <>
      <p className="sub">Co-optimise every size with day-ahead. Whole MW bids, 50% charge at both daily boundaries. Up to 366 calendar days.</p>
      <label className="block text-sm">Reserve prices
        <select className="w-full mt-1" value={source} onChange={e=>change({...options,source:e.target.value as ReserveOptions['source'],blockMinutes:240})}>
          <option value="cz">CZ · ČEPS + ENTSO-E</option><option value="csv">Upload CSV</option>
        </select>
      </label>
      {afrr&&<label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={calls} onChange={e=>change({...options,calls:e.target.checked})}/>Include aFRR activation</label>}
      {source==='csv'&&<label className="block text-sm">Commitment length
        <select className="w-full mt-1" value={blockMinutes} onChange={e=>change({...options,blockMinutes:Number(e.target.value)})}>
          {[15,30,60,120,240].map(n=><option key={n} value={n}>{n} minutes</option>)}
        </select>
      </label>}
      {reuse?<div className="sub">Using saved reserve inputs. <button className="text-action" onClick={refresh}>Replace inputs</button></div>:
        source==='cz'?<p className="sub">Use Czech day-ahead prices from 4 Sep 2025. Four-hour blocks. {afrr&&calls&&'Activation uses estimated system calls and indicative prices.'}</p>:
        <div className="space-y-2">
          <input type="file" aria-label="Reserve CSV files" multiple accept=".csv,text/csv" className="w-full text-xs" onChange={e=>upload(Array.from(e.target.files??[]))}/>
          {files.length>0&&<p className="sub break-all">{files.map(f=>f.name).join(', ')}</p>}
          <p className="sub">Use offset timestamps, minutes and fees in €/MW/h. {afrr&&calls&&'Include call fractions and energy prices.'} <a className="underline" href="/examples/reserves.csv" download>Download template</a></p>
        </div>}
      <p className="sub">Reserve coverage is checked when you run. Incomplete blocks disable that service.</p>
      {issue&&<p role="alert" className="text-sm text-amber-700">{issue}</p>}
    </>}
  </fieldset>;
}
