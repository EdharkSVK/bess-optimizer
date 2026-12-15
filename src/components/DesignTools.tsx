import {useState} from 'react';
import {CartesianGrid,ReferenceLine,ResponsiveContainer,Scatter,ScatterChart,Tooltip,XAxis,YAxis} from 'recharts';
import {chartTick,compact,euro,tip} from '../lib/format';
import {money} from '../lib/screen';
import {number} from '../lib/solarUi';
import {Expand} from './StudyTools';

type Blocks={powerBlockKW?:number|null;energyBlockKWh?:number|null};
export function BlockFields({value,change}:{value:Blocks;change:(blocks:Blocks)=>void}){
  return <details className="form-extra">
    <summary>Commercial battery blocks · {value.powerBlockKW&&value.energyBlockKWh?value.powerBlockKW+' kW / '+value.energyBlockKWh+' kWh':'optional'}</summary>
    <p className="sub">Enter inverter and usable energy increments separately. Nearby whole blocks are dispatched at the same unit costs, within your limits.</p>
    <div className="battery-fields">{(['powerBlockKW','energyBlockKWh'] as const).map((key,i)=>
      <label key={key}>{i?'Energy increment (kWh)':'Power increment (kW)'}
        <input type="number" step="any" min=".001" max="1000000000" className="w-full" value={value[key]??''}
          onChange={e=>change({[key]:e.target.value===''?null:e.target.valueAsNumber})}/></label>)}</div>
  </details>;
}

type Point={id:number;mw:number;mwh:number;capex:number;net?:number|null;eligible:boolean;tested:boolean;
  projectCapex?:number;pv?:number;hours:number;package?:boolean;policy?:string};
type Props<T extends Point>={cells:T[];project?:boolean;select:(id:number)=>void;row:T;label:(c:T)=>string;
  mini?:boolean; winnerId?:number; leanId?:number; target?:number;budget?:number|null;maximum:number;durations:number[];blocks?:boolean;pvLimit?:number;relative?:boolean};
const fmt=(x:number)=>x!==0&&Math.abs(x)<.0001?x.toPrecision(3):number(x,4);
export function DesignTools<T extends Point>({cells,project=false,select,row,label,mini,winnerId,leanId,target=95,budget,maximum,durations,blocks,pvLimit,relative}:Props<T>){
  const [dimension,choose]=useState(project?'PV':'Power');
  const [policy,setPolicy]=useState('all');
  const cost=(c:T)=>project?c.projectCapex!:c.capex;
  const tested=cells.filter(c=>c.tested&&c.eligible&&c.net!=null)
    .sort((a,b)=>b.net!-a.net!||cost(a)-cost(b)||a.mw-b.mw||a.mwh-b.mwh);
  const win=tested.find(c=>c.id===winnerId)??tested[0];
  if(!win)return null;
  const peak=Math.max(0,win.net!);
  const points=tested.map(c=>({id:c.id,x:cost(c),y:c.net!,name:label(c)})).sort((a,b)=>a.x-b.x||b.y-a.y);
  const efficient=points.filter((p,i)=>p.y>=0&&(!i||p.x!==points[i-1].x));
  let prev=-Infinity;
  const curve=[];
  for(const p of efficient)if(p.y>prev){prev=p.y;curve.push(p);}
  const lean=points.find(p=>p.id===leanId)??curve.find(p=>p.y>=peak*target/100-1e-6);
  const leading=points.find(p=>p.id===win.id);
  const packages=tested.filter(c=>c.package);
  const active=points.find(p=>p.id===row.id);
  const high=relative?maximum*(win.pv??1)/100:maximum;
  const limits=[];
  if(pvLimit&&win.pv!=null&&win.pv>=pvLimit*.99999)limits.push('PV site limit');
  if(win.mw>0){
    if(win.mw>=high*.99999)limits.push('maximum power');
    if(durations.length>1&&win.hours>=Math.max(...durations)*.99999)limits.push('longest duration');
    if(durations.length>1&&win.hours<=Math.min(...durations)*1.00001)limits.push('shortest duration');
  }
  if(budget!=null&&cost(win)>=budget*.99999)limits.push('budget');
  const paired=tested.some(c=>c.policy==='pv_grid')&&tested.some(c=>c.policy==='pv'&&c.mw);
  const matrix=new Map<string,T>();
  const values=mini?[]:tested.filter(c=>(dimension==='PV'||c.mw>0)&&(!paired||policy==='all'||!c.mw||policy===c.policy));
  const coords=(c:T)=>dimension==='PV'?[fmt(1000*c.pv!),fmt(c.mwh*1000)]:[fmt(c.mw),fmt(c.hours)];
  for(const c of values){
    const key=coords(c).join('/');
    if(!matrix.has(key))matrix.set(key,c);
  }
  const focus=values.includes(row)?[row,...values]:values;
  const axis=(i:number)=>[...new Set(focus.map(c=>coords(c)[i]))];
  const ordered=(items:string[])=>items.slice(0,40).sort((a,b)=>+a.replaceAll(',','')- +b.replaceAll(',',''));
  const rows=axis(0),cols=axis(1),xs=ordered(rows),ys=ordered(cols);
  const sparse=winnerId!=null;
  const scatter=sparse&&(matrix.size<rows.length*cols.length*.55||rows.length>40||cols.length>40);
  const designs=[...matrix.values()].map(c=>({id:c.id,name:label(c),net:c.net!,
    x:dimension==='PV'?c.pv!*1000:c.mw,y:dimension==='PV'?c.mwh*1000:c.hours}));
  // Rank colours separately for gains and losses so a single outlier
  // cannot wash out differences among the other designs.
  const colours=new Map<number,string>([[0,'#eef2f6']]);
  for(const sign of [-1,1]){
    const nets=[...new Set([...matrix.values()].map(c=>c.net!).filter(n=>n*sign>0))].sort((a,b)=>(a-b)*sign);
    nets.forEach((v,i)=>colours.set(v,'hsl('+(sign<0?8:174)+' 55% '+(96-37*(i+1)/nets.length)+'%)'));
  }
  return <>
    <section className="size-panel space-y-3">
      <div className="row-line"><h2>Investment efficiency</h2><span className="sub">{project?'Project':'Battery'} CAPEX · €</span></div>
      <p className="sub">Net value by investment · {curve.length>1?'Teal connects the best tested results at increasing budgets.':'Each point represents an affordable tested design.'}</p>
      <Expand title="Investment efficiency">
        <ResponsiveContainer width="100%" height={mini?210:266} minWidth={0}>
          <ScatterChart margin={{left:2,right:26,top:15,bottom:8}}>
            <CartesianGrid stroke="#dce5ec" vertical={false}/>
            <XAxis type="number" dataKey="x" tick={chartTick} tickFormatter={v=>'€'+compact(v)} minTickGap={20} name="CAPEX"/>
            <YAxis type="number" dataKey="y" tick={chartTick} tickFormatter={v=>'€'+compact(v)} width={70} name="Net" domain={['auto','auto']}/>
            <Tooltip content={({payload})=>{
              const p=payload?.[0]?.payload;
              return p?<div style={{...tip,padding:10}}><b>{p.name}</b><p>{money(p.x)} CAPEX</p><p>{euro(p.y)} net</p></div>:null;
            }}/>
            <ReferenceLine y={0} stroke="#879aaa"/>
            {peak>0&&<ReferenceLine y={peak*target/100} stroke="#87500e" strokeDasharray="4 4"/>}
            {[points,curve,peak>0&&leading?[leading]:[],peak>0&&lean?[lean]:[],active?[active]:[]].map((set,i)=><Scatter key={i} data={set} isAnimationActive={false}
              line={i===1?{strokeWidth:2.4}:false} fill={['#6482a5','#087568','#063b72','#a25704','#8136aa'][i]} shape={i===4?'diamond':i===3?'triangle':i===2?'square':'circle'}
              onClick={p=>select(p.payload.id)} cursor="pointer"/>)}
          </ScatterChart>
        </ResponsiveContainer>
      </Expand>
      <div className="row-line"><span className="sub"><b style={{color:'#71319c'}}>◆ Selected</b> {peak>0&&<> · <b style={{color:'#063b72'}}>■ Peak</b> · <b style={{color:'#914906'}}>▲ {target}% target</b></>}</span>
        {!mini&&lean&&peak>0&&<button className="text-action" onClick={()=>select(lean.id)}>Keep {target}% · save {money(cost(win)-lean.x)} upfront</button>}</div>
      {!mini&&limits.length>0&&peak>0&&<p className="notice">The leading design reaches the {limits.join(' and ')}. Check the range before choosing equipment.</p>}
      {!mini&&blocks&&<div className="space-y-2"><h3>Commercial alternatives</h3>
        {!packages.length&&<p>No nearby whole blocks fit the limits. Check increments, durations and budget.</p>}
        {packages.map(c=><div key={c.id} className="row-line">
          <button className="text-action" onClick={()=>select(c.id)}>{label(c)}</button>
          <span>{money(cost(c))} · {euro(c.net!)} net · {euro(peak-c.net!)} below peak</span>
        </div>)}</div>}
    </section>
    {matrix.size>1&&<section className="size-panel space-y-3">
      <div className="row-line"><h2>Net value by design</h2>
        {project&&<div className="mode-buttons">{['PV','Power'].map(k=><button key={k} className="size-chip" aria-pressed={dimension===k} onClick={()=>choose(k)}>{k==='PV'?'PV × storage':'Power × duration'}</button>)}</div>}
        {paired&&<label>Charging <select value={policy} onChange={e=>setPolicy(e.target.value)}>
          <option value="all">Best of both</option><option value="pv">Green</option><option value="pv_grid">Gray</option></select></label>}
      </div>
      {scatter?<div>
        <p className="sub">{dimension==='PV'?'PV capacity (kWp) × usable energy (kWh)':'Power (MW) × duration (h)'} · Highest tested net at each point. Darker teal indicates higher gains. Red indicates losses.</p>
        <Expand title="Tested designs">
          <ResponsiveContainer width="100%" height={280} minWidth={0}>
            <ScatterChart margin={{left:2,right:26,top:15,bottom:8}}>
              <CartesianGrid stroke="#dce5ec"/>
              <XAxis dataKey="x" type="number" tick={chartTick} tickFormatter={fmt}/>
              <YAxis dataKey="y" type="number" tick={chartTick} tickFormatter={fmt} width={66}/>
              <Tooltip content={({payload})=>{
                const p=payload?.[0]?.payload;
                return p?<div style={{...tip,padding:10}}><b>{p.name}</b><p>{euro(p.net)} net</p></div>:null;
              }}/>
              <Scatter data={designs} isAnimationActive={false} cursor="pointer" onClick={p=>select(p.payload.id)}
                shape={({cx,cy,payload})=><circle cx={cx} cy={cy} r={payload.id===row.id?8:6} fill={colours.get(payload.net)}
                  stroke={payload.id===row.id?'#71319c':payload.id===win.id?'#002d62':'#42616b'} strokeWidth={payload.id===row.id||payload.id===win.id?3:1}/>}/>
            </ScatterChart>
          </ResponsiveContainer>
        </Expand>
      </div>:<>
      <p className="sub">Highest tested net in each cell · ★ overall peak · darker teal ranks higher gains, darker red ranks larger losses. Blank cells have no tested result within budget. {dimension==='PV'?'Rows are solar kWp. Columns are usable kWh.':'Rows are battery MW. Columns are hours.'}</p>
      {(rows.length>40||cols.length>40)&&<p className="sub">Showing up to 40 values per axis, prioritising the selected and highest net designs. All sizes remain selectable.</p>}
      <div className="overflow-auto max-h-96"><table className="choice-grid power-grid design-map">
        <thead><tr><th>{dimension==='PV'?'kWp / kWh':'MW / h'}</th>{ys.map(y=><th key={y}>{y}</th>)}</tr></thead>
        <tbody>{xs.map(x=><tr key={x}><th>{x}</th>{ys.map(y=>{
          const c=matrix.get(x+'/'+y);
          return <td key={y}>{c&&<button title={label(c)} aria-label={label(c)+' · '+euro(c.net!)} aria-pressed={row.id===c.id}
            onClick={()=>select(c.id)} style={{background:colours.get(c.net!),color:'#092d43'}}>
            {c.id===win.id&&peak>0?'★ ':''}{money(c.net)}</button>}</td>;
        })}</tr>)}</tbody>
      </table></div></>}
    </section>}
  </>;
}
