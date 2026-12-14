import {serviceLabels,type JointInfo,type StudyPreview} from '../types';

export function marketPatterns(prices:StudyPreview['prices'],dates:string[],info?:JointInfo){
  const reserve=new Map(info?.prices?.map(d=>[d.date,d]));
  const series=new Map<string,(date:string)=>Array<number|null>>();
  if(dates.some(d=>prices[d]))series.set('Day-ahead',date=>prices[date]??[]);
  if(info?.prices)for(const k of info.config.services)series.set(serviceLabels[k],date=>reserve.get(date)?.[k]??[]);
  return [...series].map(([market,get])=>{
    const values:number[]=[];
    const bins=Array.from({length:7},()=>Array.from({length:24},()=>({sum:0,n:0})));
    for(const date of dates){
      const weekday=(new Date(date+'T00:00:00Z').getUTCDay()+6)%7;
      const row=get(date);
      if(!row.length)continue;
      for(let q=0;q<96;q++){
        const price=row[Math.floor(q*row.length/96)];
        if(price==null)continue;
        const cell=bins[weekday][Math.floor(q/4)];
        cell.sum+=price;cell.n++;values.push(price);
      }
    }
    values.sort((a,b)=>a-b);
    const pct=(p:number)=>values[Math.floor((values.length-1)*p)]??null;
    const profile=bins.map(row=>row.map(c=>c.n?c.sum/c.n:null));
    return {market,unit:market==='Day-ahead'?'€/MWh':'€/MW/h',hours:values.length/4,
      min:pct(0),p10:pct(.1),median:pct(.5),p90:pct(.9),max:pct(1),profile};
  });
}
