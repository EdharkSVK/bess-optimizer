import type {SolarKind,SolarSnapshot,SaveSolar} from '../lib/solar';
import {solarNames} from '../lib/solar';
import { useImperativeHandle, type Ref, useEffect, useRef, useState } from 'react';
import { Copy, FolderOpen, Pencil, Trash2, X } from 'lucide-react';
import { request } from '../lib/api';
import type { Costs, BessParameters, SizingState, StudyPreview } from '../types';

interface Item {
  kind?:SolarKind; scenarios?:number;
  id:string; name:string; source:string; start:string; end:string; days:number;
  sizes:number; requested:number; power:number; markets:string[]; saved:string;
}
export interface Snapshot { search?:import('../types').SearchConfig; operation?:import('../types').Operation; options?:import('../types').ReserveOptions; costs?:Costs; name:string; run:SizingState; study:StudyPreview; batteries:BessParameters[] }

export default function StudyLibrary({runId, name, onOpen, onSave, disabled, costs, canSave, saveRef, solarSave, openSolar, allowOpen}: {
  solarSave:Ref<(value:SaveSolar)=>void>;openSolar:(value:SolarSnapshot)=>void;
  saveRef:Ref<(alternative?:Costs)=>void>;allowOpen:(kind?:SolarKind)=>boolean;runId?:string; costs:Costs; canSave:boolean; name:string; onOpen:(s:Snapshot)=>void; onSave:(s:string)=>void; disabled:boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [items,setItems] = useState<Item[]>([]);
  const [action,mode] = useState<'list'|'save'|'rename'|'remove'|'duplicate'>('list');
  const [target,select] = useState<Item>();
  const [alternative,setAlternative]=useState<Costs>();
  const [solar,setSolar]=useState<SaveSolar>();
  const [filter,setFilter]=useState('all');
  const filtered=items.filter(item=>filter==='all'||filter===(item.kind??'standalone'));
  const [title,edit] = useState('');
  const [busy,working] = useState(false);
  const [error,warn] = useState('');
  useEffect(()=>{
    // Restore native dialog focus after the form changes.
    if(action!=='list'&&action!=='remove') ref.current?.querySelector('input')?.select();
  },[action]);
  async function handle(task:()=>Promise<void>){
    working(true);warn('');
    try{await task();}catch(e){warn(e instanceof Error?e.message:'Study storage error');}
    finally{working(false);}
  }
  async function list(){
    mode('list');setItems(await request<Item[]>('/api/library'));
  }
  async function submit(){
    if(action==='duplicate'){
      await request('/api/library/'+target?.id+'/duplicate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:title.trim()})});
      await list();return;
    }
    const save = action==='save';
    const url = save ? (solar?'/api/solar/'+solar.runId:'/api/sizing/'+runId)+'/save' : '/api/library/'+target?.id;
    const method = save?'POST':action==='remove'?'DELETE':'PATCH';
    await request(url,{method,headers:{'Content-Type':'application/json'},body:method==='DELETE'?undefined:JSON.stringify({name:title.trim(),...(save&&!solar?{costs:alternative??costs}:{pricing:solar?.pricing,view:solar?.view})})});
    if(save){if(solar)solar.saved(title.trim());else if(!alternative)onSave(title.trim());ref.current?.close();}
    else await list();
  }
  useImperativeHandle(solarSave,()=>value=>{
    setSolar(value);setAlternative(undefined);edit(value.name);mode('save');warn('');ref.current?.showModal();
  });
  useImperativeHandle(saveRef,()=>value=>{if(canSave&&runId&&!disabled){setSolar(undefined);setAlternative(value);edit(value?name.slice(0,55)+" · "+value.energy+" €/kWh · "+value.realisation+"%":name);mode('save');warn('');ref.current?.showModal();}});
  return <>
    <button disabled={disabled} onClick={()=>{ref.current?.showModal();void handle(list);}}><FolderOpen size={16}/>Study library</button>
    <dialog ref={ref} className="library-dialog flex-study">
      <div className="row-line"><h2>{{list:'Saved studies',duplicate:'Duplicate study',save:'Save a local copy',rename:'Rename study',remove:'Delete saved study?'}[action]}</h2>
        <button aria-label="Close library" onClick={()=>ref.current?.close()}><X size={20}/></button></div>
      {action==="save"&&alternative&&<p>Alternative · €{alternative.energy}/kWh · {alternative.realisation}% realisation. Saves the full study and leaves active assumptions unchanged.</p>}
      <p className="sub my-3">Stored on this host with study settings, prices, profiles and results. Anyone with access to this app can view saved studies.</p>
      {error && <p role="alert">{error}</p>}
      {busy ? <p role="status">Working…</p> : action==='list' ? <>
        <label>Study type <select value={filter} onChange={e=>setFilter(e.target.value)}>
          <option value="all">All studies</option><option value="standalone">Standalone BESS</option>
          <option value="hybrid">PV + BESS</option><option value="btm">BtM</option>
        </select></label>
        {!filtered.length && !error && <p>No matching studies. Run a study and select Save copy.</p>}
        {filtered.map(item=><div className="library-item" key={item.id}>
          <button onClick={()=>void handle(async()=>{
            if(!allowOpen(item.kind))return;
            const saved = await request<Snapshot|SolarSnapshot>('/api/library/'+item.id+'/open',{method:'POST'});
            if("kind" in saved)openSolar(saved);else onOpen(saved);ref.current?.close();
          })}>
            <strong>{item.name}</strong><span>{item.kind?solarNames[item.kind]:'Standalone BESS · '+item.source} · {item.markets.join(' + ').toUpperCase()} · {item.start} – {item.end}</span>
            <span>{item.kind?item.scenarios+' scenarios':item.days+' days · '+item.power+' MW · '+item.sizes+'/'+item.requested+' sizes'} · saved {new Date(item.saved).toLocaleString('en-GB')}</span>
          </button>
          <button aria-label={'Duplicate '+item.name} title="Duplicate study" onClick={()=>{select(item);edit(item.name.slice(0,90)+' · Copy');mode('duplicate');}}><Copy size={16}/></button>
          <button aria-label={'Rename '+item.name} onClick={()=>{select(item);edit(item.name);mode('rename');}}><Pencil size={16}/></button>
          <button aria-label={'Delete '+item.name} onClick={()=>{select(item);mode('remove');}}><Trash2 size={16}/></button>
        </div>)}
      </> : <form onSubmit={e=>{e.preventDefault();void handle(submit);}}>
        {action==='remove'?<p>Delete “{target?.name}” from this computer? This cannot be undone.</p>:
          <label>Study name<input className="w-full mt-2" value={title} required maxLength={100} onChange={e=>edit(e.target.value)}/></label>}
        <div className="flex justify-end gap-3 mt-5">
          <button type="button" className="outline-action" onClick={()=>action==='save'?ref.current?.close():mode('list')}>Cancel</button>
          <button className="primary-action" disabled={action!=='remove'&&!title.trim()}>{action==='remove'?'Delete permanently':action==='save'?'Save copy':action==='duplicate'?'Duplicate':'Rename'}</button>
        </div>
      </form>}
    </dialog>
  </>;
}
