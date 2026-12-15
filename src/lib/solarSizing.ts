import {batteryCapital,type ProjectCosts,type SolarSearch} from './solar';

export const defaultSearch:SolarSearch={unit:'%',step:25,limit:100,durations:[1,2,4],budget:null,refine:false};
export const blankCosts:ProjectCosts={pvCapexPerMWp:NaN,batteryCapexPerMW:NaN,batteryCapexPerMWh:NaN,
  pvOpexPerMWpYear:NaN,batteryOpexPerMWhYear:0,connection:0,fixed:0,pvLifeYears:25,batteryLifeYears:15,discountRate:.08};

// V1.6 snapshots and the solar API store MW-based costs and a fractional rate.
export const labels={
  pvCapexPerMWp:'PV CAPEX (€/kWp)',pvOpexPerMWpYear:'PV OPEX (€/kWp/year)',pvLifeYears:'PV life (years)',
  batteryCapexPerMWh:'Battery energy (€/kWh)',batteryCapexPerMW:'Battery power (€/kW)',
  connection:'Additional connection & installation (€)',fixed:'Fixed battery OPEX (€/year)',
  batteryOpexPerMWhYear:'Battery OPEX (€/MWh installed/year)',batteryLifeYears:'Battery life (years)',
  discountRate:'Discount rate (%)'
};
export type CostKey=keyof typeof labels;
export function costScale(k:CostKey){
  return k==='discountRate'?0.01:k.includes('Capex')||k==='pvOpexPerMWpYear'?1000:1;
}
export function costKeys(costs:ProjectCosts,battery:boolean){
  return (Object.keys(labels) as CostKey[]).filter(k=>k==='discountRate'||(k.startsWith('pv')?
    !costs.existingPV||k==='pvOpexPerMWpYear':battery));
}
export function validProject(costs:ProjectCosts,battery=true){
  return costKeys(costs,battery).every(k=>{
    const v=costs[k]??0;
    return Number.isFinite(v)&&v>=0&&(!k.includes('Life')||Number.isInteger(v)&&v>=1&&v<=100)&&(k!=='discountRate'||v<=1);
  });
}
export function previewGrid(q:SolarSearch,pv:number,costs?:ProjectCosts|null){
  const n=Math.max(1,Math.ceil(q.limit/q.step-1e-10));
  if(!(q.step>=.000001&&q.step<=q.limit&&q.limit<=1e6&&n<=24))
    return {error:'Choose a step within the maximum for up to 24 power levels.'};
  if(!q.durations.length||q.durations.length>24)return {error:'Select 1–24 durations.'};
  if(q.budget!=null&&!(q.budget>=0&&q.budget<=1e12))return {error:'Check the battery budget.'};
  const scale=q.unit==='MW'?1:pv/100;
  const levels=Array.from({length:n},(_,i)=>(i===n-1?q.limit:q.step*(i+1))*scale);
  const known=q.budget==null||costs&&validProject(costs);
  if(q.adaptive&&known&&q.budget!=null&&costs){
    const edge=(q.budget-(costs.connection??0))/(costs.batteryCapexPerMW+Math.min(...q.durations)*costs.batteryCapexPerMWh);
    if(edge>0&&edge<levels[0])levels[0]=edge;
  }
  let eligible=0,coarse=0;
  const sample=(i:number,size:number)=>i%2===0||i===size-1;
  levels.forEach((mw,i)=>q.durations.forEach((h,j)=>{
    if(!known||q.budget==null||batteryCapital(costs!,mw,h*mw)<=q.budget*(1+1e-12)){
      eligible++;
      if(sample(i,n)&&sample(j,q.durations.length))coarse++;
    }
  }));
  return {levels,eligible,total:n*q.durations.length,known,tests:q.adaptive?eligible+16:q.refine?Math.min(coarse+8,eligible):eligible};
}
