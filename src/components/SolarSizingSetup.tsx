import {BlockFields} from './DesignTools';
import {useState} from 'react';
import {number} from '../lib/solarUi';
import type {ProjectCosts,SolarSearch} from '../lib/solar';
import {costKeys,costScale,labels} from '../lib/solarSizing';
import {NumberField} from './SolarUi';

const visible=(n:number)=>Number.isFinite(n)?+n.toPrecision(12):'';
const numeric=(s:string)=>s===''?NaN:+s;

export function ProjectFields({costs,change,battery=true,newBuild=false}:{newBuild?:boolean;costs:ProjectCosts;change:(v:ProjectCosts)=>void;battery?:boolean}){
  const keys=costKeys(costs,battery);
  const fields=(pv:boolean)=><div className="case-fields">{keys.filter(k=>k.startsWith('pv')===pv).map(k=>
    <NumberField key={k} label={labels[k]} min={k.includes('Life')?1:0}
      max={k.includes('Life')||k==='discountRate'?100:undefined} value={visible((costs[k]??0)/costScale(k))}
      onChange={v=>change({...costs,[k]:numeric(v)*costScale(k)})}/>)}</div>;
  return <div className="space-y-3">
    {battery&&<><h3>Battery investment</h3>{fields(false)}
      <p className="sub">Energy × €/kWh + power × €/kW + one connection charge. Include only work required to add storage. Enter 0 for costs already included.</p></>}
    {!newBuild&&<details className="form-extra"><summary>Advanced · {costs.existingPV?'Existing PV':'New PV'} cost treatment</summary><div className="mode-buttons">{[false,true].map(value=><button key={String(value)} className="size-chip"
      aria-pressed={!!costs.existingPV===value} onClick={()=>change({...costs,existingPV:value,
        pvLifeYears:value&&(!Number.isInteger(costs.pvLifeYears)||costs.pvLifeYears<1||costs.pvLifeYears>100)?25:costs.pvLifeYears,
        pvCapexPerMWp:value&&!(costs.pvCapexPerMWp>=0)?0:costs.pvCapexPerMWp})}>
      {value?'Existing PV':'New PV'}</button>)}</div></details>}
    {costs.existingPV&&<p className="sub">PV capital already spent is excluded. Ongoing PV costs still apply.</p>}
    {fields(true)}
    {!battery&&<NumberField label={labels.discountRate} max={100} value={visible(costs.discountRate*100)}
      onChange={v=>change({...costs,discountRate:numeric(v)/100})}/>}
  </div>;
}

export function BudgetField({value,change,project=false}:{project?:boolean;value:number|null;change:(v:number|null)=>void}){
  return <NumberField label={project?"Project budget (€) · optional":"Battery budget (€) · optional"} required={false} value={value??''}
    onChange={v=>change(v===''?null:+v)}/>;
}

export function SolarGridFields({q,pv,change,project=false,singleSite=false,small=false,paired=false}:{paired?:boolean;small?:boolean;project?:boolean;singleSite?:boolean;q:SolarSearch;pv:number;change:(v:SolarSearch)=>void}){
  const [custom,add]=useState('');
  function toggle(h:number){
    change({...q,durations:q.durations.includes(h)?q.durations.filter(d=>d!==h):[...q.durations,h].sort((a,b)=>a-b)});
  }
  const scale=q.unit==='MW'?1:pv/100;
  const factor=small&&q.unit==='MW'?1000:1;
  const unit=q.unit==='MW'?(small?'kW':'MW'):'% of PV';
  return <div className="space-y-3">
    <div className="row-line"><h3>Battery search range</h3>
      <div className="mode-buttons">{(['%','MW'] as const).map(u=><button key={u} className="size-chip" aria-pressed={u===q.unit}
        onClick={()=>{
          const convert=(n:number)=>+(n*scale/(u==='MW'?1:pv/100)).toPrecision(12);
          change({...q,unit:u,step:convert(q.step),limit:convert(q.limit)});
        }}>{u==='%'?'% of PV':small?'kW':'MW'}</button>)}</div>
    </div>
    <div className="battery-fields">
      <NumberField label={'Maximum power ('+unit+')'} value={visible(q.limit*factor)} onChange={v=>change({...q,limit:numeric(v)/factor,step:q.adaptive?Math.max(.000001,numeric(v)/(3*factor)):q.step})}/>
    </div>
    <BudgetField project={project} value={q.budget} change={budget=>change({...q,budget})}/>
    <details className="form-extra"><summary>Advanced · {singleSite?'Continuous sizing':q.adaptive?'Adaptive search':q.refine?'Coarse search':'Full grid'} · {q.durations.join(' / ')} h{q.powerBlockKW?' · Equipment blocks':''}</summary>
    <div className="space-y-3">
      {singleSite?<p className="sub">Continuous battery sizing · shortest and longest selected durations set the bounds</p>:q.adaptive?<details><summary>Starting grid · {number(q.step*factor,4)} {unit} step</summary>
        <NumberField label={'Power step ('+unit+')'} value={visible(q.step*factor)} onChange={v=>change({...q,step:numeric(v)/factor})}/></details>:
        <NumberField label={'Power step ('+unit+')'} value={visible(q.step*factor)} onChange={v=>change({...q,step:numeric(v)/factor})}/>}
    </div>
    <p className="sub">{project?'A percentage scales the power limit with each PV size.':'Up to 24 power levels, including the exact maximum. PV capacity stays fixed.'}</p>
    <h3>{singleSite?'Duration bounds · shortest to longest selected':'Duration at rated power'}</h3>
    <div className="flex flex-wrap gap-2">{[...new Set([.5,1,2,3,4,6,8,...q.durations])].sort((a,b)=>a-b).map(h=>
      <button key={h} className="size-chip" aria-pressed={q.durations.includes(h)} onClick={()=>toggle(h)}>{number(h,4)} h</button>)}</div>
    <div className="flex flex-wrap items-end gap-2">
      <NumberField label="Custom duration (h)" value={custom} required={false} min={.01} max={168} onChange={add}/>
      <button className="outline-action" disabled={!(+custom>=.01&&+custom<=168)||q.durations.includes(+custom)||q.durations.length>=24}
        onClick={()=>{toggle(+custom);add('');}}>Add duration</button>
    </div>
    <div className="battery-fields">
      {!singleSite&&<label>Search method<select className="mt-1 w-full" value={q.adaptive?'adaptive':q.refine?'quick':'full'} onChange={e=>change({...q,...(project?{}:{powerBlockKW:null,energyBlockKWh:null}),adaptive:e.target.value==='adaptive',refine:e.target.value==='quick'})}>
        <option value="full">Full grid</option>{!project&&!paired&&<option value="quick">Coarse then refine</option>}<option value="adaptive">Find optimal size · adaptive</option></select></label>}</div>
    {(project||q.adaptive)&&<BlockFields value={q} change={patch=>change({...q,...patch})}/>}
    </details>
    <p className="sub">{project?'The budget covers PV, storage and connection together.':'The budget covers battery CAPEX including connection.'} Leave blank for no limit.
      {q.adaptive&&!singleSite&&' Start with your grid and refine MW and MWh between the shortest and longest durations. Select two or more durations for a range.'}
      {q.refine&&' Sample alternate steps and endpoints, then test neighbours of the leading battery. This can miss a better size.'}</p>
  </div>;
}
