import {fields, validCosts} from './screen';
import type {Costs, SearchInputs} from '../types';

export function sameTerms(a:Costs,b:Costs){
  return a.mode===b.mode && a.illustrative===b.illustrative && fields.every(([key])=>key==='variable'?(a.variable??0)===(b.variable??0):a[key]===b[key]);
}

export function previewSearch({stepMW,budget,costs,adaptive,screenMinutes,powerBlockKW,energyBlockKWh}:SearchInputs,limit:number,hours:number[],joint:boolean){
  const count=Math.max(1,Math.ceil(limit/stepMW-1e-10));
  const fail=(error:string)=>({error,total:0,tested:0});
  if(adaptive&&(powerBlockKW!=null||energyBlockKWh!=null)&&![powerBlockKW,energyBlockKWh].every(x=>x!=null&&x>=.001&&x<=1e9))
    return fail('Enter both commercial block sizes or leave both blank.');
  if(adaptive&&screenMinutes!=null&&!(screenMinutes>0&&screenMinutes<=1440))return fail('Choose a screening time above zero and up to 1,440 minutes.');
  if(!(stepMW>=.01&&stepMW<=limit&&count<=24))return fail('Choose a step within the grid limit for up to 24 power levels.');
  if(joint&&stepMW<1)return fail('Reserve bids require a power step of at least 1 MW.');
  if(!(budget>0&&budget<=1e12))return fail('Enter a positive investment budget.');
  if(!validCosts(costs)||fields.some(([key])=>key!=='variable'&&costs[key]==null))
    return fail('Complete all costs, percentages and project life. Enter 0 for a known zero cost.');
  let tested=0;
  for(let i=1;i<=count;i++){
    let mw=i===count?limit:i*stepMW;
    const edge=(budget-costs.connection!)/(1000*(costs.power!+Math.min(...hours)*costs.energy!));
    if(adaptive&&i===1&&edge>=(joint?1:.01)&&edge<mw)mw=edge;
    for(const h of hours){
      const capex=mw*h*1000*costs.energy!+mw*1000*costs.power!+costs.connection!;
      if(capex<=budget*(1+1e-12))tested++;
    }
  }
  return {total:count*hours.length,tested,error:tested?'':'No size fits this budget. Reduce the step or duration, or raise the budget.'};
}
