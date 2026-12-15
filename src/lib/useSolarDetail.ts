import {useEffect,useState} from 'react';
import {ApiError} from './api';
import {getJob,queueJob,type Detail,type SolarSnapshot} from './solar';

const cache=new Map<string,Promise<Detail>>();
const delay=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));

async function replay(url:string,payload:string){
  const controller=new AbortController();
  for(let i=0;;i++){
    try{
      const {runId}=await queueJob(url,JSON.parse(payload));
      for(;;){
        await delay(350);
        const job=await getJob<Detail>(runId,controller.signal);
        if(job.result)return job.result;
        if(job.error||job.status==='failed')throw new Error(job.error||'Dispatch failed.');
      }
    }catch(error){
      if(!(error instanceof ApiError)||error.status!==409||i>=10)throw error;
      await delay(500);
    }
  }
}

// A BtM replay covers the whole year. Hybrid replay covers one delivery day.
export function useSolarDetail<T extends Detail=Detail>(snapshot:SolarSnapshot,params:object|false){
  const url='/api/'+snapshot.kind+'/runs/'+snapshot.run.runId+'/detail';
  const payload=params?JSON.stringify(params):'';
  const [attempt,retry]=useState(0);
  const key=url+payload;
  const [value,set]=useState<{key:string;attempt:number;result?:T;error?:string}>();
  useEffect(()=>{
    if(!payload)return;
    let active=true;
    const timer=setTimeout(()=>{
      if(!cache.has(key)){
        if(cache.size>=8)cache.delete(cache.keys().next().value!);
        cache.set(key,replay(url,payload));
      }
      void cache.get(key)!.then(result=>{
        if(active)set({key,attempt,result:result as T});
      },e=>{
        cache.delete(key);
        if(active)set({key,attempt,error:e.message});
      });
    },120);
    return ()=>{clearTimeout(timer);active=false;};
  },[url,key,payload,attempt]);
  const current=value?.key===key&&value.attempt===attempt?value:undefined;
  return {result:current?.result,error:current?.error,busy:!!payload&&!current,retry:()=>retry(n=>n+1)};
}
