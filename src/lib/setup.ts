import type {BessParameters,DeskWindow,Operation,ReserveOptions,SearchInputs,Service} from '../types';
export interface Assumptions {
  params:BessParameters; operation:Operation; sizes:string; automatic:boolean; compare:boolean;
  search:SearchInputs; withCosts:boolean;
}
export interface SetupDraft extends Assumptions {
  linked:boolean; period:DeskWindow; product:string; timezone:string;
  options:ReserveOptions; required:string[]; step:number;
  intervals?:Partial<Record<Service,number|null>>;
}
export const draftKey='flexoptima.setup.v15';
export const lastKey='flexoptima.assumptions.v15';
export function readSetup<T>(key:string):T|undefined{
  try{return JSON.parse(localStorage.getItem(key)??'null',(_,v)=>v==='__missing_number__'?NaN:v)??undefined;}
  catch{return undefined;}
}
export function saveSetup(key:string,value?:SetupDraft|Assumptions){
  try{
    if(value)localStorage.setItem(key,JSON.stringify(value,(_,v)=>typeof v==='number'&&!Number.isFinite(v)?'__missing_number__':v));
    else localStorage.removeItem(key);
    return true;
  }catch{return false;}
}
export function estimate(start:number,completed:number,total:number){
  const elapsed=(Date.now()-start)/1000;
  if(completed<=0||elapsed<1)return 'Estimating time…';
  if(completed>=total)return 'Finishing…';
  const seconds=Math.ceil(elapsed*(total-completed)/completed);
  return 'About '+(seconds<60?seconds+' s':Math.ceil(seconds/60)+' min')+' left';
}
