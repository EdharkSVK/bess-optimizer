import {useId,useState} from 'react';
import {Area,Bar,CartesianGrid,ComposedChart,Line,ReferenceLine,ResponsiveContainer,Tooltip,XAxis,YAxis} from 'recharts';
import Papa from 'papaparse';
import {download} from '../lib/exports';
import {chartColors as color,chartTick,compact,tip} from '../lib/format';
import {number} from '../lib/solarUi';
import type {PlotRow,Series,SolarSettings} from '../lib/solar';
import {solarDestinations} from '../lib/solarLabels';
import {Expand} from './StudyTools';

type Layer=Series&{kind?:'area'|'step'|'bar';group?:string};
export function SolarPlot({data,series,unit,sync,cursor,select,hover,limits=[],height=200}:{
  data:PlotRow[];series:Layer[];unit:string;sync?:string;cursor?:number;
  hover?:(i:number)=>void;select?:(i:number)=>void;limits?:[string,number][];height?:number
}){
  const [hidden,hide]=useState<string[]>([]);
  const title=series.map(x=>x.label).join(', ');
  const maxValue=unit==='MW'||unit==='MWh'?data.reduce((max,r)=>Math.max(max,...series.map(s=>Math.abs(Number(r[s.key]??0)))),0):0;
  const scale=maxValue>0&&maxValue<1?1000:1;
  const shown=scale===1000?unit.replace('M','k'):unit;
  const point=cursor!=null?data[cursor]:null;
  return <Expand title={title+' · '+unit}>
    <div className="solar-key">
      {series.map(item=><button key={item.key} aria-pressed={!hidden.includes(item.key)}
        style={{color:item.color}} onClick={()=>hide(hidden.includes(item.key)?hidden.filter(x=>x!==item.key):[...hidden,item.key])}>
        <i style={{background:item.color}}/>{item.label}{point&&' '+number(+point[item.key]*scale,3)}</button>)}
      <b>{shown}</b>
    </div>
    <div role="img" aria-label={title+' · '+unit} style={{cursor:select?'pointer':undefined}}>
      <ResponsiveContainer width="100%" height={height} minWidth={0}>
        <ComposedChart data={data} stackOffset="sign" syncId={sync} barCategoryGap="7%" margin={{top:12,right:14,left:0,bottom:0}}
          onMouseMove={e=>{if(hover&&e.activeTooltipIndex!=null)hover(+e.activeTooltipIndex);}}
          onClick={e=>{if(e.activeTooltipIndex!=null)(select??hover)?.(+e.activeTooltipIndex);}}>
          <CartesianGrid vertical={false} stroke={color.grid}/>
          <XAxis dataKey="datetime" tick={chartTick} interval="preserveStartEnd" minTickGap={23}
            tickFormatter={v=>String(v).length===10?String(v).slice(5):String(v)}/>
          <YAxis width={53} tick={chartTick} tickFormatter={v=>Math.abs(v*scale)<.1?number(v*scale,4):compact(v*scale)}/>
          <Tooltip contentStyle={tip} cursor={{fill:'#11366112'}} formatter={v=>number(Number(v)*scale,4)+' '+shown}/>
          {/* Keep price and charge panels on the same interval centres as the bars. */}
          {!series.some(s=>!s.kind||s.kind==='bar')&&<Bar dataKey="_alignment" tooltipType="none" legendType="none" isAnimationActive={false}/>}
          {series.filter(s=>!hidden.includes(s.key)).map(({key,label,color:c,kind,group})=>{
            const props={dataKey:key,name:label,isAnimationActive:false};
            return kind==='step'?<Line key={key} {...props} type="step" stroke={c} strokeWidth={2.25} dot={data.length===1}/>:
              kind==='area'?<Area key={key} {...props} type="step" stroke={c} strokeWidth={2} fill={c} fillOpacity={.3}/>:
              <Bar key={key} {...props} stackId={group??'net'} maxBarSize={60} fill={c}/>;
          })}
          <ReferenceLine y={0} stroke={color.zero}/>
          {point&&<ReferenceLine x={point.datetime} stroke={color.axis} strokeDasharray="3 3"/>}
          {limits.map(([label,y])=><ReferenceLine key={label} y={y} ifOverflow="extendDomain" strokeDasharray="4 3" stroke="#923430" label={{value:label,fill:'#923430',fontSize:11,position:'insideTopLeft'}}/>)}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  </Expand>;
}

const demand:Layer[]=[
  {key:'pvToLoadMW',label:'Direct solar',color:color.pv},
  {key:'batteryToLoadMW',label:'Battery',color:color.teal},
  {key:'importMW',label:'Imports',color:color.blue},
  {key:'loadMW',label:'Demand',kind:'step',color:color.navy}
];

export function DispatchPlots({rows,prices,filename,clock,config,baseline,local=false}:{
  local?:boolean;rows:PlotRow[];prices?:Series[];filename:string;clock:string;config?:SolarSettings;baseline?:PlotRow[]
}){
  const sync=useId();
  const [index,focus]=useState(0);
  const [zoom,set]=useState(false);
  const [mode,pick]=useState('');
  const site=!prices;
  const options=site?['Demand','Solar','Battery']:['Battery','Solar','Connection','Trades','Settlement'];
  const active=options.includes(mode)?mode:options[0];
  const discharge=site?'batteryToLoadMW':'dischargeMW';
  const prague=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Prague',hour:'2-digit',minute:'2-digit',timeZoneName:'shortOffset'});
  const data=rows.map((r,i)=>{
    const minutes=i*(site?60:15);
    const datetime=(local||!site)&&/(Z|[+-]\d\d:\d\d)$/.test(r.datetime)?prague.format(new Date(r.datetime)).replace(' GMT',' '):
      String(Math.floor(minutes/60)).padStart(2,'0')+':'+String(minutes%60).padStart(2,'0');
    const flow:PlotRow={...r,datetime,charging:-Number(r.pvChargeMW)||0,fromGrid:-Number(r.gridChargeMW??0)||0,
      grid:+r.exportMW-Number(r.gridChargeMW??0),reference:Number(baseline?.[i]?.exportMW??0)};
    for(const price of prices??[]){
      const m=price.key.split('_')[0]+'_';
      flow[m+'opening']=+r[m+'sell']-Number(r[m+'buy']);
      flow[m+'closing']=+r[m+'sellToClose']-Number(r[m+'buyToClose']);
    }
    return flow;
  });
  if(!data.length)return <p>No intervals for this day.</p>;
  const i=Math.min(index,data.length-1);
  const count=site?6:24;
  const start=zoom?Math.floor(i/count)*count:0;
  const common={data:zoom?data.slice(start,start+count):data,sync,cursor:i-start,hover:(n:number)=>focus(start+n)};
  const battery:Layer[]=[{key:discharge,label:'Discharge',color:color.teal},
    {key:'charging',label:'PV charge',color:color.pv},...site?[]:[{key:'fromGrid',label:'Grid charge',color:color.blue}]];
  const connection:Layer[]=[{key:'grid',label:'Net export',color:color.blue}];
  if(baseline)connection.push({key:'reference',label:'PV alone',color:color.pv,kind:'step'});
  const limits:[string,number][]=[];
  if(config?.exportLimitMW!=null)limits.push(['Export limit',config.exportLimitMW]);
  if(config?.charging!=='pv'&&config?.importLimitMW)limits.push(['Import limit',-config.importLimitMW]);
  const trades=prices?.flatMap(p=>active==='Settlement'?[{...p,key:p.key.replace('price','revenue')}]:[
    {...p,key:p.key.replace('price','opening')},
    {...p,key:p.key.replace('price','closing'),label:p.label+' · close',color:color.purple}
  ]);
  const series=active==='Demand'?demand:active==='Solar'?solarDestinations(site):active==='Battery'?battery:
    active==='Connection'?connection:trades!;
  const idle=rows.every(r=>+r[discharge]<1e-7&&+r.pvChargeMW<1e-7&&Number(r.gridChargeMW??0)<1e-7);
  return <section className="size-panel space-y-3">
    <div className="row-line"><h2>Dispatch · {clock}</h2><button className="outline-action"
      onClick={()=>download(filename,Papa.unparse(rows))}>Export dispatch CSV</button></div>
    <div className="mode-buttons">{options.map(name=><button key={name} className="size-chip" aria-pressed={name===active} onClick={()=>pick(name)}>{name}</button>)}</div>
    <div className="solar-scrub"><strong>{data[i].datetime}</strong>
      <input type="range" min="0" max={data.length-1} aria-label="Inspect interval" aria-valuetext={data[i].datetime}
        value={i} onChange={e=>focus(+e.target.value)}/>
      <button className="text-action" onClick={()=>set(!zoom)}>{zoom?'Full day':'Zoom 6 h'}</button>
    </div>
    {idle&&<p className="notice">No battery movement during this period. {rows.every(r=>+r.pvMW<1e-7)?'There was no solar generation.':'Inspect solar allocation and site limits.'}</p>}
    {prices&&<SolarPlot {...common} series={prices.map(p=>({...p,kind:'step'}))} unit="€/MWh" height={150}/>}
    <h3>{active==='Battery'?'Discharge above zero · charging below':active==='Solar'?'Where solar went':active==='Demand'?'What served demand':
      active==='Trades'?'Sales above zero · purchases below':active==='Settlement'?'Trading revenue before fees and wear':'Export above zero · imports below'}</h3>
    <SolarPlot {...common} series={series} unit={active==='Settlement'?'€':'MW'} limits={active==='Connection'?limits:[]}/>
    <SolarPlot {...common} series={[{key:'socMWh',label:'Stored energy at interval end',kind:'area',color:color.purple}]} unit="MWh" height={145}/>
    <p className="sub">{site?local?'Hourly · Prague time':'Hourly · UTC':'15 minutes · Prague delivery time'} · Select a legend item to hide it. CSV retains source timestamps.</p>
  </section>;
}
