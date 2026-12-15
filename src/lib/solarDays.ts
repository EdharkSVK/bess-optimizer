import type {PlotRow} from './solar';

const localDate=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Prague',year:'numeric',month:'2-digit',day:'2-digit'});
export function siteDays(rows:PlotRow[],buy:number,sell:number,limit:number,utc:boolean){
  const days:PlotRow[]=[];
  for(let i=0;i<rows.length;){
    const stamp=(r:PlotRow)=>utc?r.datetime.slice(0,10):localDate.format(new Date(r.datetime));
    const date=stamp(rows[i]);
    let end=i+1;
    while(end<rows.length&&stamp(rows[end])===date)end++;
    const block=rows.slice(i,end);
    const solarBill=block.reduce((total,r)=>total+(+r.loadMW-Number(r.pvToLoadMW))*buy-
      Math.min(limit,Math.max(0,+r.pvMW-Number(r.pvToLoadMW)))*sell,0);
    const sum=(key:string)=>block.reduce((s,r)=>s+Number(r[key]),0);
    const before=sum('loadMW')*buy,after=sum('importMW')*buy-sum('exportMW')*sell;
    days.push({datetime:date,offset:i,hours:end-i,before,solarBill,after,benefit:before-after,
      peak:Math.max(...block.map(r=>+r.importMW)),discharge:sum('batteryToLoadMW'),
      pvToLoadMW:sum('pvToLoadMW'),pvChargeMW:sum('pvChargeMW'),exportMW:sum('exportMW'),
      curtailMW:sum('curtailMW'),importMW:sum('importMW')});
    i=end;
  }
  return days;
}
