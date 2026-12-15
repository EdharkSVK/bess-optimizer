import {useSyncExternalStore} from 'react';
import {marketLabels,type Market,type Service} from '../types';

export type DatasetKind=Market|Service|'pv'|'load'|'combined';
export const datasetLabels={...marketLabels,pv:'PV generation',load:'Site consumption',combined:'Combined reserves'};
type Entry={id:string;kind:DatasetKind;file:File;added:number};
type Store={entries:Entry[];warning:string};
let snapshot:Store={entries:[],warning:''};
const listeners=new Set<()=>void>();
function publish(entries:Entry[],warning=snapshot.warning){
  snapshot={entries:entries.sort((a,b)=>b.added-a.added),warning};
  listeners.forEach(fn=>fn());
}
function subscribe(fn:()=>void){
  listeners.add(fn);
  return ()=>{listeners.delete(fn);};
}
export function useDatasets(){
  return useSyncExternalStore(subscribe,()=>snapshot);
}

const fallback='Browser storage unavailable. New files can only be reused until this page closes.';
function open(){
  return new Promise<IDBDatabase>((resolve,reject)=>{
    const req=indexedDB.open('flexoptima.uploads',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('files',{keyPath:'id'});
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
}
async function refresh(db:IDBDatabase){
  const entries=await new Promise<Entry[]>((resolve,reject)=>{
    const req=db.transaction('files').objectStore('files').getAll();
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
  publish(entries);
}
const channel=typeof window==='undefined'||typeof BroadcastChannel==='undefined'?null:new BroadcastChannel('flexoptima.uploads');
const database=open().then(async db=>{
  await refresh(db);
  if(channel)channel.onmessage=()=>void refresh(db).catch(()=>publish(snapshot.entries,fallback));
  return db;
}).catch(()=>{publish(snapshot.entries,fallback);return null;});

async function write(id:string,entry?:Entry){
  const db=await database;
  const entries=snapshot.entries.filter(e=>e.id!==id);
  if(entry)entries.push(entry);
  publish(entries);
  if(!db)return;
  try{
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction('files','readwrite');
      tx.oncomplete=()=>resolve();
      tx.onabort=()=>reject(tx.error);
      const store=tx.objectStore('files');
      if(entry)store.put(entry);else store.delete(id);
    });
    channel?.postMessage(id);
  }catch{
    if(!entry)await refresh(db).catch(()=>undefined);
    publish(snapshot.entries,entry?fallback:'Could not remove this file from browser storage. Try again.');
  }
}
export async function rememberFile(kind:DatasetKind,file:File){
  const buffer=await file.arrayBuffer().catch(()=>null);
  if(!buffer){publish(snapshot.entries,'Could not copy the CSV. Check the original file and upload again.');return;}
  const hash=globalThis.crypto?.subtle?Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buffer))).join('-'):String(Date.now())+Math.random();
  const id=[kind,file.name,hash].join('/');
  // Copy uploaded bytes. Reuse must survive moving or editing the source CSV.
  await write(id,{id,kind,added:Date.now(),file:new File([buffer],file.name,{type:file.type,lastModified:file.lastModified})});
}
export function removeFile(id:string){return write(id);}

type WindowDates={start:string;end:string};
const periodKey='flexoptima.lastCzechPeriod';
export function rememberPeriod({start,end}:WindowDates){
  try{localStorage.setItem(periodKey,JSON.stringify({start,end}));}catch{/* Optional convenience. */}
}
export function lastPeriod():WindowDates|undefined{
  try{
    const period=JSON.parse(localStorage.getItem(periodKey)??'null');
    if(period?.start&&period?.end&&[period.start,period.end].every(v=>/^\d{4}-\d{2}-\d{2}$/.test(v)))return period;
  }catch{return;}
}
