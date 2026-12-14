import type { Coverage, Scenario, StressCase, DayResult } from '../types';

export function history(coverage:Coverage, month='') {
  const dates=coverage.includedDates.filter(d=>d.startsWith(month));
  const excluded=coverage.excludedDates.filter(d=>d.date.startsWith(month));
  const clock=excluded.filter(d=>d.reasons.some(v=>/clock.change|daylight saving/i.test(v))).length;
  const counts=new Map<string,number>();
  dates.forEach(d=>counts.set(d.slice(0,4),(counts.get(d.slice(0,4))??0)+1));
  const years=[...counts].filter(([year,n])=>n/(new Date(Date.UTC(+year,1,29)).getUTCMonth()===1?366:365)>=.99).length;
  const label=dates.length<90?'Exploratory':!years?'Partial years':years===1?'Annual benchmark':'Multi-year benchmark';
  return {label,years,dates,excluded,clock,other:excluded.length-clock,total:dates.length+excluded.length};
}

export function inPeriod(scenarios:Scenario[],month:string) {
  if(!month)return scenarios;
  return scenarios.map((s,i)=>{
    const daily=s.daily.filter(d=>d.date.startsWith(month));
    const sum=(k:'totalRevenue'|'wearCost'|'wearAdjustedMargin'|'cycles')=>daily.reduce((t,d)=>t+d[k],0);
    function weightedPrice(side:'buy'|'sell'){
      let volume=0, amount=0;
      for(const day of daily){
        const mwh=day[`${side}MWh`], eur=day[`${side}EUR`];
        if(mwh==null||eur==null)return null;
        volume+=mwh;amount+=eur;
      }
      return volume>1e-8?amount/volume:null;
    }
    const margin=sum('wearAdjustedMargin');
    const delta=i?margin-scenarios[i-1].daily.filter(d=>d.date.startsWith(month)).reduce((t,d)=>t+d.wearAdjustedMargin,0):null;
    return {...s,daily,cycles:sum('cycles'),totalRevenue:sum('totalRevenue'),wearCost:sum('wearCost'),
      wearAdjustedMargin:margin,perMWh:margin/s.battery.capacityMWh,perMW:margin/s.battery.maxPowerMW,
      delta,incremental:delta!==null&&s.addedMWh?delta/s.addedMWh:null,buyPrice:weightedPrice('buy'),sellPrice:weightedPrice('sell')};
  });
}
export function worstCase(tests:StressCase[],i:number) {
  return tests.reduce<StressCase|undefined>((worst,t)=>!worst||t.scenarios[i].wearAdjustedMargin<worst.scenarios[i].wearAdjustedMargin?t:worst,undefined);
}

export function concentration(values:{date:string;margin:number}[]){
  const sorted=[...values].sort((a,b)=>b.margin-a.margin||a.date.localeCompare(b.date));
  const total=sorted.reduce((t,d)=>t+d.margin,0);
  if(total<.005)return null;
  let running=0;
  const points=[{rank:0,share:0,date:'',margin:0},...sorted.map((d,i)=>{
    running+=d.margin;
    return {...d,rank:i+1,share:100*running/total};
  })];
  const top=Math.ceil(sorted.length*.05);
  return {points,half:points.find(d=>d.share>=50-1e-8)!.rank,top,share:points[top].share};
}

export type ProfileMetric='chargeMW'|'dischargeMW'|'socStartMWh'|'price';
export function profile(days:DayResult[],metric:ProfileMetric) {
  const sums=Array.from({length:12},()=>Array<number>(24).fill(0));
  const counts=Array.from({length:12},()=>Array<number>(24).fill(0));
  for(const d of days){
    const month=Number(d.date.slice(5,7))-1;
    for(const point of d.schedule){
      const hour=Number(point.datetime.slice(11,13));
      const v=metric==='price'?point.trades.daa?.price:point[metric];
      if(v!=null){sums[month][hour]+=v;counts[month][hour]++;}
    }
  }
  return sums.map((row,m)=>row.map((v,h)=>counts[m][h]?v/counts[m][h]:null));
}

export function durationRange(from:number,to:number,step:number){
  if(![from,to,step].every(n=>Number.isFinite(n)&&n>0)||to<from)return [];
  const count=(to-from)/step;
  if(count>23+1e-8||Math.abs(Math.round(count)-count)>1e-8||step<.000001)return [];
  return Array.from({length:Math.round(count)+1},(_,i)=>+(from+i*step).toFixed(8));
}
export function annualStats(values:number[]){
  if(!values.length)return null;
  const sorted=[...values].sort((a,b)=>a-b);
  const mean=values.reduce((a,b)=>a+b,0)/values.length;
  const m=Math.floor(values.length/2);
  return {count:values.length,min:sorted[0],max:sorted.at(-1)!,
    median:values.length%2?sorted[m]:(sorted[m-1]+sorted[m])/2,
    deviation:values.length<2?null:Math.sqrt(values.reduce((s,n)=>s+(n-mean)**2,0)/values.length)};
}
