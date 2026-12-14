import {hours,money} from '../lib/screen';
import type {Assessment,Costs,Scenario,SizeSearch} from '../types';

const fmt=(x:number)=>x.toLocaleString('en-GB',{maximumFractionDigits:2});
const dimension=(s:Scenario)=>fmt(s.battery.maxPowerMW)+' MW / '+fmt(s.battery.capacityMWh)+' MWh';

interface Props{
  good:Scenario[]; size:Scenario; data?:Assessment; costs:Costs; search?:SizeSearch;
  partial:boolean; changed:boolean; filtered:boolean; pick:(i:number)=>void; grid:()=>void;
}

export default function Overview({good,size,data,costs,search,partial,changed,filtered,pick,grid}:Props){
  const years=data?.base.annualYears??0;
  const period=years===1?'Annual':years?'Annual average':'Period';
  const byYear=years||1;
  const fin=data?.base.rows.find(r=>r.index===size.index);
  const ranked=data?.base.rows.filter(r=>r.net!=null).sort((a,b)=>b.net!-a.net!)[0];
  const winner=ranked?good.find(s=>s.index===ranked.index):undefined;
  const reserves=size.daily.every(d=>d.comparison?.upliftEUR!=null);
  const uplift=reserves?size.daily.reduce((sum,d)=>sum+d.comparison!.upliftEUR!,0):null;
  const cells=[
    ['Revenue',money(size.totalRevenue/byYear)],['Revenue / MW',money(size.totalRevenue/size.battery.maxPowerMW/byYear)],
    ['Margin after wear',money(size.wearAdjustedMargin/byYear)],['Full cycles',fmt(size.cycles/byYear)],
    ...(reserves?[['Reserve uplift',money(uplift!/byYear)]]:[['Wear cost',money(size.wearCost/byYear)]]),
    ['Project IRR',fin?.irrPercent==null?'—':fmt(fin.irrPercent)+'%'],
    ['Payback',fin?.paybackYears==null?'—':fmt(fin.paybackYears)+' yr'],
    ['Break-even CAPEX',money(years?fin?.maxCapex:null)]
  ];
  const original=search?.grid.find(c=>c.mw===good[search.index].battery.maxPowerMW&&c.mwh===good[search.index].battery.capacityMWh);
  const provisional=partial||!years||costs.illustrative;
  return <div className="space-y-3">
    {search&&<div className="case-verdict">
      <div><strong>{changed||filtered?'Original search · full study':search.positive?'Best tested size':'No size covers its costs'}</strong>
        <p>{dimension(good[search.index])} · {hours(good[search.index])} · {money(original?.net)} period net · {search.tested} affordable sizes · {money(search.budget)} budget</p>
        {(changed||filtered)&&<p>Detailed results cover this power only. {changed?'Use Edit inputs to rerun with new costs.':'Clear the period filter to see full results.'}</p>}
      </div>
      <button className="outline-action" onClick={grid}>View sizing grid</button>
    </div>}
    {!search&&winner&&ranked&&!partial&&<div className="row-line">
      <b>{ranked.net!>0?(provisional?'Highest period net':'Recommended size')+' · '+dimension(winner):'No tested size covers its costs'} · {money(ranked.net)} net</b>
      {winner!==size&&<button className="text-action" onClick={()=>pick(good.indexOf(winner))}>Show {hours(winner)}</button>}
    </div>}
    <div className="row-line"><h2>{dimension(size)} · {hours(size)}</h2>
      <span className="sub">{period} performance · {size.daily.length} modelled {size.daily.length===1?'day':'days'} · Perfect foresight{costs.illustrative?' · Illustrative costs':''}</span></div>
    <div className="metrics overview-metrics">{cells.map(([label,value])=><div key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>
    <p className="sub">{partial&&'Incomplete comparison. '}
      {data?.reserveCoverage?.adequate===false&&'Reserve coverage below 99%. '}
      {data&&!years&&'Period totals only. Annual returns require whole years and 99% coverage of days and each reserve service. '}
      {costs.mode==='off'?'Enter costs under Investment for financial metrics. ':''}
      {reserves&&'Reserve uplift measures the change in margin versus day-ahead alone.'}</p>
  </div>;
}
