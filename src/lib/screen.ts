import type {Costs, Scenario, Shock, ShockKind} from '../types';

export const blank:Costs={mode:"off",energy:null,power:null,connection:null,fixed:null,variable:0,discount:null,life:null,availability:100,realisation:100,illustrative:false};
export const example:Costs={mode:"parametric",energy:100,power:120,connection:50000,fixed:5000,variable:0,discount:8,life:15,availability:98,realisation:85,illustrative:true};
export const fields=[
  ['energy','Energy · €/kWh'],['power','Power · €/kW'],['connection','Connection · €'],['fixed','Fixed OPEX · €/yr'],
  ['variable','OPEX · €/MWh installed/yr'],
  ['life','Life · years'],['discount','Discount · %'],['realisation','Realisation · %'],['availability','Availability · %']
] as const;
export function validCosts(costs:Costs){
  return fields.every(([key])=>{
    const v=key==='variable'?costs.variable??0:costs[key];
    if(v===null) return key!=='availability' && key!=='realisation';
    if(key==='life')return Number.isInteger(v)&&v>0&&v<=100;
    return Number.isFinite(v)&&v>=0&&v<=(['discount','realisation','availability'].includes(key)?100:1e12);
  });
}
export const hours=(s:Scenario)=>+(s.battery.capacityMWh/s.battery.maxPowerMW).toFixed(3)+' h';
export const money=(v:number|null|undefined)=>v==null?'—':new Intl.NumberFormat('en-IE',{style:'currency',currency:'EUR',maximumFractionDigits:0}).format(Math.abs(v)<.5?0:v);
export const shocks:Record<ShockKind,[string,string,number,number]>={
  floor:['Floor at zero','€/MWh',0,0],cap:['Price cap','€/MWh',150,1e7],
  compress:['Spread reduction','%',20,100],wear:['Wear','€/MWh',40,1e7],
  efficiency:['Efficiency','%',80,100],cycles:['Cycle limit','/day',1,1e7],
  upFee:['aFRR+ fee cut','%',20,100],downFee:['aFRR− fee cut','%',20,100],fcrFee:['FCR fee cut','%',20,100]
};
export const shockLabel=({kind,value}:Shock)=>kind==='floor'?'Floor at €0':shocks[kind][0]+' '+(shocks[kind][1].startsWith('€')?'€'+value+'/MWh':value+shocks[kind][1]);
export function exposure(size:Scenario, base:Scenario|undefined, prices:Record<string,number[]>, n:number){
  const before = new Map(base?.daily.map(d=>[d.date,d]));
  const days=size.daily.map(d=>{
    const a=before.get(d.date);
    return {date:d.date,margin:d.wearAdjustedMargin-(a?.wearAdjustedMargin??0),
      below:prices[d.date]?.some(p=>p<0),paid:d.negativeBuys-(a?.negativeBuys??0)};
  }).sort((a,b)=>b.margin-a.margin);
  const sum=(rows:typeof days)=>rows.reduce((v,r)=>v+r.margin,0);
  const total=sum(days), negative=days.filter(d=>d.below);
  const share=(v:number)=>total>.005?v/total:null;
  return {total,count:negative.length,share:days.every(d=>d.below!==undefined)?share(sum(negative)):null,
    direct:share(days.reduce((v,d)=>v+d.paid,0)), remaining:n<days.length?sum(days.slice(n)):null,
    removed:days.slice(0,n)};
}
