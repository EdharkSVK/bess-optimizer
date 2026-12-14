import { useState, useEffect } from 'react';
import { ApiError, request } from './api';
import { blank, shockLabel, validCosts } from './screen';
import type { Assessment, ReserveResult, Benchmark, MarketQuery, Costs, Shock, SizingState, StressCase } from '../types';

interface Status {kind:string;currentDate?:string;completed:number; total:number; status:string; shock?:Shock; error?:string; result?:{reserve?:ReserveResult;benchmark?:Benchmark;tests?:StressCase[];cancelled:boolean}}
type PricesRun = SizingState|null;
export const activeKey='flexoptima-calculation';

export function useAnalysis(run:PricesRun,setRun:React.Dispatch<React.SetStateAction<PricesRun>>,name:string){
  const [month,changeMonth]=useState('');
  const [costs,change]=useState<Costs>(blank);
  const [job,track]=useState('');
  const [message,tell]=useState('');
  const [error,warn]=useState('');
  const [exporting,busy]=useState(false);
  const [submitting,send]=useState(false);
  const [response,receive]=useState<{key:string;data?:Assessment;error?:string}>();
  const url=run?.result?.scenarios.some(s=>!s.error)?'/api/sizing/'+run.runId:'';
  const tests=run?.result?.tests;
  const valid=validCosts(costs);
  const body=JSON.stringify(valid?costs:blank);
  const key=url+month+(run?.result?.benchmark?.id??"")+body+JSON.stringify(tests?.map(t=>t.id));
  const running=!!job||submitting;
  useEffect(()=>{
    if(!url)return;
    const controller=new AbortController();
    const timer=setTimeout(()=>request<Assessment>(url+'/economics?month='+encodeURIComponent(month),{method:'POST',body,signal:controller.signal,
      headers:{'Content-Type':'application/json'}}).then(data=>{if(!controller.signal.aborted)receive({key,data});})
      .catch(e=>{if(!controller.signal.aborted)receive({key,error:e.message});}),100);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[url,body,key,month]);

  useEffect(()=>{
    if(!url||!job)return;
    let disposed=false;
    let timer:ReturnType<typeof setTimeout>;
    async function poll(){
      try{
        const s=await request<Status>('/api/runs/'+job);
        if(disposed)return;
        if(s.status==='completed'||s.status==='failed'){
          const market=s.kind==='benchmark';
          if(s.kind==='reserve'){
            const reserve=s.result?.reserve;
            if(reserve)setRun(old=>old?.result?{...old,result:{...old.result,reserve}}:old);
          }else if(market){
            const latest=s.result?.benchmark;
            if(latest)setRun(old=>old?.result?{...old,result:{...old.result,benchmark:latest}}:old);
          }else{
            const updated=s.result?.tests??(await request<SizingState>('/api/runs/'+url.split('/').pop())).result?.tests;
            if(disposed)return;
            setRun(old=>old?.result?{...old,result:{...old.result,tests:updated}}:old);
          }
          tell(s.error?'':s.result?.cancelled?'Stopped. Prior results remain available.':(s.kind==='reserve'?'Reserve backtest':market?'Market comparison':'Tests')+' complete. Save a copy to retain results.');
          warn(s.error??'');track('');sessionStorage.removeItem(activeKey);
        }else{
          tell((s.shock?shockLabel(s.shock):s.currentDate??'Starting')+' · '+s.completed+' / '+s.total+' scenario-days');
          timer=setTimeout(poll,750);
        }
      }catch(e){
        if(disposed)return;
        if(e instanceof ApiError&&e.status===404){warn(e.message);track('');tell('');sessionStorage.removeItem(activeKey);}
        else{tell('Connection interrupted. Retrying…');timer=setTimeout(poll,3500);}
      }
    }
    void poll();
    return ()=>{disposed=true;clearTimeout(timer);};
  },[job,url,setRun]);

  useEffect(()=>{
    if(job&&run) sessionStorage.setItem(activeKey,JSON.stringify({id:run.runId,stress:job,costs,name}));
  },[job,run,costs,name]);
  async function submit(tests:Shock[],query?:MarketQuery,form?:FormData){
    send(true);warn('');tell(form?'Preparing reserves…':query?'Reading market history…':'Preparing stress tests…');
    try{
      const data=form?await request<{runId:string}>(url+'/reserve',{method:'POST',body:form}):await request<{runId:string}>(url+(query?'/benchmark':'/stress'),{method:'POST',body:JSON.stringify(query??{tests}),headers:{'Content-Type':'application/json'}});
      sessionStorage.setItem(activeKey,JSON.stringify({id:run!.runId,stress:data.runId,costs,name}));
      track(data.runId);
    }catch(e){warn((e as Error).message);tell('');}
    finally{send(false);}
  }
  async function remove(id:string){
    warn('');send(true);
    try{
      await request(url+'/stress/'+id,{method:'DELETE'});
      setRun(old=>old?.result?{...old,result:{...old.result,tests:old.result.tests?.filter(t=>t.id!==id)}}:old);
      tell('');
    }catch(e){warn((e as Error).message);}
    finally{send(false);}
  }
  async function download(){
    busy(true);warn('');
    try{
      const r=await fetch(url+'/workbook',{method:'POST',headers:{'Content-Type':'application/json'},body});
      if(!r.ok)throw new Error(r.status===404?'Study expired. Reopen or recalculate to export.':'Workbook unavailable. Check inputs and retry.');
      const link=document.createElement('a');
      link.href=URL.createObjectURL(await r.blob());link.download='FlexOptima-'+run!.runId.slice(0,8)+'.xlsx';
      link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000);
    }catch(e){warn((e as Error).message);}
    finally{busy(false);}
  }
  function reset(){
    warn('');tell('');track('');change(blank);changeMonth('');
  }
  return {month,changeMonth,costs,change,valid,reset,track,exporting,download,message,
    error:error||(response?.key===key?response.error:''),
    financial:response?.key===key?response.data:undefined,
    dismiss:()=>{tell('');warn('');},
    cancel:()=>request('/api/sizing/'+job+'/cancel',{method:'POST'}).catch(e=>warn(e.message)),
    reserve:(form:FormData)=>submit([],undefined,form),benchmark:(q:MarketQuery)=>submit([],q),actions:{running,start:(tests:Shock[])=>submit(tests),remove}};
}
