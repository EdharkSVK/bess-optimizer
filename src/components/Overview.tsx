import {money} from '../lib/screen';
import {euro} from '../lib/format';
import {cashBridge} from '../lib/cashBridge';
import {serviceLabels,type Assessment,type Costs,type Scenario,type SizeSearch,type Service} from '../types';

const fmt=(x:number)=>x.toLocaleString('en-GB',{maximumFractionDigits:2});
const dimension=(mw:number,mwh:number)=>fmt(mw)+' MW / '+fmt(mwh)+' MWh';

interface Props{
  good:Scenario[]; size:Scenario; data?:Assessment; costs:Costs; search?:SizeSearch;
  partial:boolean; changed:boolean; filtered:boolean; pick:(i:number)=>void; grid:()=>void;
  services:Service[]; invest:()=>void;
}

export default function Overview({good,size,data,costs,search,partial,changed,filtered,pick,grid,services,invest}:Props){
  const years=data?.base.annualYears??0;
  const period=years===1?'Annual':years?'Annual average':'Period';
  const byYear=years||1;
  const fin=data?.base.rows.find(r=>r.index===size.index);
  const rating=data?.ranking;
  const best=rating?.cells[rating.top[0]];
  const ranked=data?.base.rows.filter(r=>r.net!=null).sort((a,b)=>b.net!-a.net!)[0];
  const winner=search?best:ranked;
  const candidate=ranked&&good.find(s=>s.index===ranked.index);
  const chosen=(!search&&candidate?.battery)||size.battery;
  const mw=best?.mw??chosen.maxPowerMW;
  const mwh=best?.mwh??chosen.capacityMWh;
  const active=size.battery;
  const differs=active.maxPowerMW!==mw||active.capacityMWh!==mwh;
  const matched=size.daily.every(d=>d.matchedDayAhead!=null)?size.daily.reduce((sum,d)=>sum+d.matchedDayAhead!,0):null;
  const noBuild=!!search&&winner?.net!=null&&winner.net<=0;
  const hasUplift=size.daily.every(d=>d.comparison?.upliftEUR!=null);
  const uplift=size.daily.reduce((sum,d)=>sum+(d.comparison?.upliftEUR??0),0);
  const illustrative=(search&&!rating?.current?search.costs:costs).illustrative;
  const title=partial?'Partial comparison':search&&rating&&!best?'No tested size within budget':
    !winner?'Selected battery':winner.net!<=0?'No positive net contribution':search?.adaptive?'Best tested size':
    (search?rating?.annualYears:years)&&!illustrative&&!rating?.untested?'Recommended size':'Best tested size';
  const gaps=data?.reserveCoverage;
  const short=services.filter(k=>gaps&&(gaps.coverage[k]??0)<.99*gaps.blocks);
  const missing=!data?'Updating…':short.length?short.map(k=>serviceLabels[k]+' '+(100*(gaps!.coverage[k]??0)/gaps!.blocks).toFixed(2)+'%').join(' · ')+' · 99% required':
    !years?'Requires whole years with 99% day coverage':!fin?.capex?'Enter CAPEX and costs in Investment':'Requires positive annual cash flow';
  const metrics=[
    ['Revenue',money(size.totalRevenue/byYear)],['Revenue / MW',money(size.totalRevenue/active.maxPowerMW/byYear)],
    ['Margin after wear',money(size.wearAdjustedMargin/byYear)],['Full cycles',fmt(size.cycles/byYear)],
    hasUplift?['Reserve uplift',money(uplift/byYear)]:['Wear cost',money(size.wearCost/byYear)],
    ['Project IRR',fin?.irrPercent==null?'—':fmt(fin.irrPercent)+'%',missing],
    ['Payback',fin?.paybackYears==null?'—':fmt(fin.paybackYears)+' yr',fin?.irrPercent!=null?'Beyond project life':missing],
    ['Break-even CAPEX',money(years?fin?.maxCapex:null),years?'Enter fixed costs, life and discount':missing]
  ];
  const rows=cashBridge(size,fin,services);
  const low=Math.min(0,...rows.map(r=>r.to)),high=Math.max(0,...rows.map(r=>r.to));
  const pct=(x:number)=>100*(x-low)/(high-low||1)+'%';
  return <div className="space-y-4">
    <section className="recommendation">
      <div>
        <span>{title}</span>
        <strong>{noBuild?'No investment':search&&rating&&!best?'Review budget':dimension(mw,mwh)}</strong>
        <small>{search?(search.adaptive?'Adaptive search · ':'Full search · ')+search.tested+' tested · '+money(search.budget)+' budget':fmt(mwh/mw)+' h · '+size.daily.length+(size.daily.length===1?' day':' days')}
          {illustrative?' · Illustrative':''}</small>
      </div>
      {winner&&<><div><span>Installed CAPEX</span><strong>{money(noBuild?0:winner.capex)}</strong></div>
        <div><span>Period net</span><strong>{money(noBuild?0:winner.net)}</strong></div></>}
      {search?<button className="outline-action" onClick={grid}>View sizing grid</button>:
        candidate&&candidate!==size?<button className="outline-action" onClick={()=>pick(good.indexOf(candidate))}>Show best size</button>:
        <button className="outline-action" onClick={invest}>Investment costs</button>}
    </section>
    {search&&(changed||filtered||differs||!!rating?.untested)&&<p className="case-tip">
      {rating?.current?'Full study ranked using current costs. ':'The full search uses its original costs. '}
      {!!rating?.untested&&rating.untested+' newly affordable sizes need calculation. '}
      {differs&&'Use the sizing grid to inspect other powers.'}</p>}
    <div className="row-line"><h2>{dimension(active.maxPowerMW,active.capacityMWh)} · {fmt(active.capacityMWh/active.maxPowerMW)} h</h2>
      <span className="sub">{period} performance · {size.daily.length} modelled {size.daily.length===1?'day':'days'} · Perfect foresight</span></div>
    {matched!=null&&<p className="sub">Period DA alone after wear {euro(matched)} · Intraday gain {euro(size.wearAdjustedMargin-matched)} · Same days and daily empty boundaries.</p>}
    <div className="metrics overview-metrics">{metrics.map(([label,value,hint])=><div key={label}>
      <span>{label}</span><strong>{value}</strong>{value==='—'&&<small>{hint}</small>}</div>)}</div>
    <section className="size-panel">
      <div className="row-line"><h2>{fin?.net==null?'Revenue to margin':'Revenue to net contribution'}</h2>
        <span className="sub">Selected period · EUR</span></div>
      <div className="cash-bridge">{rows.map(r=><div key={r.name} title={r.name+' · '+euro(r.value)}>
        <span>{r.name}</span><div><i style={{left:pct(0)}}/><b style={{background:r.color,left:pct(Math.min(r.from,r.to)),width:100*Math.abs(r.value)/(high-low||1)+'%'}}/></div>
        <strong>{money(r.value)}</strong>
      </div>)}</div>
      {hasUplift&&<p className="sub">Reserve uplift compares margin after wear against day-ahead alone. It is already reflected in these flows.</p>}
    </section>
  </div>;
}
