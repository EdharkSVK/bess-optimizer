import {projectCapital} from '../lib/solar';
import type {ReactNode} from 'react';
export {DispatchPlots} from './SolarDispatch';
import {money} from '../lib/screen';
import {number} from '../lib/solarUi';
import type {ProjectCosts} from '../lib/solar';

export function ResultsBar({tabs,active,open,children}:{tabs:string[];active:string;open:(name:string)=>void;children:ReactNode}){
  return <div className="study-bar">
    <nav className="study-tabs" aria-label="Study sections">{tabs.map(name=><button key={name}
      aria-current={active===name?'page':undefined} onClick={()=>open(name)}>{name}</button>)}</nav>
    <div className="scope-row">{children}</div>
  </div>;
}

export function Metrics({items}:{items:[string,string][]}){
  return <div className="metrics solar-metrics">{items.map(([name,value])=><div key={name}><span>{name}</span><strong>{value}</strong></div>)}</div>;
}

export function Financing({costs,pv,mw,mwh,capital,opex,net,annual,label}:{
  costs?:ProjectCosts|null;pv:number;mw:number;mwh:number;capital:number;opex:number;net:number;annual:boolean;label:string
}){
  if(!costs)return <p className="notice">To calculate returns, open Edit inputs and include project costs in Investment.</p>;
  const capex=projectCapital(costs,pv,mw,mwh);
  const pvCapital=costs.existingPV?0:pv*costs.pvCapexPerMWp;
  const cash=net+capital;
  const payback=annual&&cash>0&&capex>0?capex/cash:null;
  return <section className="size-panel space-y-4">
    <div className="row-line"><h2>Project economics</h2><span className="sub">{label}</span></div>
    <Metrics items={[[ 'Installed CAPEX',money(capex)],['Operating cash after OPEX',money(cash)],
      ['Net after capital recovery',money(net)],['Simple payback',payback?number(payback)+' yr':'—']]}/>
    {([[costs.existingPV?'Existing PV · sunk CAPEX excluded':'PV CAPEX',pvCapital],['Battery CAPEX incl. connection',capex-pvCapital],
      ['Project OPEX',opex],['Capital recovery',capital]] as const).map(([k,v])=><div key={k} className="review-row"><span>{k}</span><b>{money(v)}</b></div>)}
    <p className="sub">Discount rate {number(costs.discountRate*100)}% · PV life {costs.pvLifeYears} years · Battery life {costs.batteryLifeYears} years.
      {' '}Payback uses the selected annual contribution after wear and OPEX, before capital recovery.</p>
    {!payback&&<p className="notice">{!annual?'Payback requires 99% coverage of a full calendar year.':'Payback requires positive CAPEX and operating cash.'}</p>}
  </section>;
}
