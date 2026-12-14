import {projectCapital} from '../lib/solar';
import {useId,type ReactNode} from 'react';
import {CartesianGrid,Legend,Line,LineChart,ReferenceLine,ResponsiveContainer,Tooltip,XAxis,YAxis} from 'recharts';
import Papa from 'papaparse';
import {chartColors,chartTick,compact,tip} from '../lib/format';
import {money} from '../lib/screen';
import {number} from '../lib/solarUi';
import type {PlotRow,ProjectCosts,Series} from '../lib/solar';
import {download} from '../lib/exports';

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

export function Plot({data,series,unit,sync}:{data:PlotRow[];series:Series[];unit:string;sync?:string}){
  return <div role="img" aria-label={series.map(s=>s.label).join(', ')+' · '+unit}>
    <ResponsiveContainer width="100%" height={238} minWidth={0}>
      <LineChart data={data} syncId={sync} margin={{top:12,right:18,bottom:3,left:0}}>
        <CartesianGrid vertical={false} stroke="#e1e9f1"/>
        <XAxis dataKey="datetime" tick={chartTick} minTickGap={30} tickFormatter={v=>v.length>10?v.slice(11,16):v.slice(5)}/>
        <YAxis tick={chartTick} tickFormatter={compact} width={57}/>
        <Tooltip contentStyle={tip} labelFormatter={v=>String(v).replace('T',' ').slice(0,16)} formatter={v=>number(Number(v),4)+' '+unit}/>
        <ReferenceLine y={0} stroke={chartColors.zero}/>
        <Legend/>
        {series.map(item=><Line key={item.key} dataKey={item.key} name={item.label} stroke={item.color} strokeWidth={2}
          type="stepAfter" isAnimationActive={false} dot={data.length===1}/>)}
      </LineChart>
    </ResponsiveContainer>
  </div>;
}

export function DispatchPlots({rows,flows,prices,filename,clock}:{rows:PlotRow[];flows:Series[];prices?:Series[];filename:string;clock:string}){
  const sync=useId();
  return <section className="size-panel space-y-3">
    <div className="row-line"><h2>Dispatch · {clock}</h2><button className="outline-action"
      onClick={()=>download(filename,Papa.unparse(rows))}>Export dispatch CSV</button></div>
    {prices&&<><h3>Market prices · €/MWh</h3><Plot data={rows} series={prices} unit="€/MWh" sync={sync}/></>}
    <h3>Energy flows · MW</h3><Plot data={rows} series={flows} unit="MW" sync={sync}/>
    <h3>State of charge · MWh</h3><Plot data={rows} series={[{key:'socMWh',label:'Stored energy at interval end',color:'#674bad'}]} unit="MWh" sync={sync}/>
  </section>;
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
