import {euro} from '../lib/format';
import {money} from '../lib/screen';
import {size} from '../lib/solarLabels';
import {number} from '../lib/solarUi';
import type {SolarCell,SolarRanking} from '../lib/solar';
import {SolarCash} from './SolarCash';

export function SolarDecision({data,row,basis,select}:{data:SolarRanking;row:SolarCell;basis:string;select:(id:number)=>void}){
  const best=data.cells[data.winner];
  const project=!!data.pvPlan;
  const amount=(c:SolarCell)=>project?c.projectCapex:c.capex;
  const target=data.targetPercent??95;
  const decision=data.recommendation;
  const baseline=(decision?.baseline??(project?'Grid only':'Same PV without storage'))
    .replace(/^Grid/,'grid').replace(/^Same/,'the same');
  const lean=data.lean!=null?data.cells[data.lean]:data.cells.filter(c=>c.tested&&c.eligible&&c.net!>=best.net!*target/100-1e-6)
    .sort((a,b)=>amount(a)-amount(b)||b.net!-a.net!)[0]??best;
  const delta=amount(best)-amount(lean);
  const loss=best.net!-lean.net!;
  const annual=data.basis==='site';
  function card(c:SolarCell,efficient:boolean){
    const proven=efficient?data.targetProven:data.proven;
    return <button aria-pressed={c.id===row.id} onClick={()=>select(c.id)}>
      <span className="row-line"><b>{efficient?'Capital-efficient · '+target+'%':'Maximum net value'}</b>
        <small>{proven?efficient?'Minimum CAPEX verified':'Continuous optimum':'Best tested'}</small></span>
      <strong>{size(c)}</strong>
      <span className="decision-values"><span>Upfront investment<b>{money(amount(c))}</b></span>
        <span>{annual?'Annual net':'Period net'}<b>{euro(c.net!)}</b></span>
        <span>Retained<b>{number(100*c.net!/best.net!,1)}%</b></span></span>
    </button>;
  }
  return <section className="size-panel space-y-3">
    <div className="row-line"><h2>{decision?.objective??(project?'Annual net savings':'Additional net battery value')} vs {baseline}</h2>
      <span className="sub">{data.cells.filter(c=>c.tested).length} tested · {basis}</span></div>
    {best.net!>0?<><div className="decision-options">{card(best,false)}{card(lean,true)}</div>
      <p className="decision-note">{delta>0?<>Investing <b>{money(delta)}</b> more adds <b>{euro(loss)}{annual?' per year':' over the period'}</b> in net value.</>:
        'One design meets both objectives at the same upfront cost.'}</p></>:
      <div className="decision-note"><strong>Keep {baseline} · €0 additional investment</strong>
        <p>No affordable tested design improved net value under these assumptions. {data.untested>0?'Run sizing again to test newly affordable designs.':''}</p>
        <button className="text-action" onClick={()=>select(0)}>Inspect baseline</button></div>}
    {!!decision?.boundaries.length&&<p className="notice">The leading design reaches the {decision.boundaries.join(' and ')}. Review the limits in System.</p>}
    {data.proven&&<p className="sub">Hourly replay matched the continuous bound for this site and year within the selected limits.</p>}
    {!data.proven&&<p className="sub">Other sizes may perform better. The recommendation covers the tested configurations within budget.</p>}
  </section>;
}

export function DecisionCash({data,row}:{data:SolarRanking;row:SolarCell}){
  const project=!!data.pvPlan;
  return <SolarCash title={project?'Savings vs grid only':'Battery contribution vs PV only'}
    steps={[[project?'Site savings after wear':'Added margin after fees and wear',project?row.operating!:row.increment!],
      [project?'Project OPEX':'Battery OPEX',-row.opex],['Capital recovery',-row.capitalCharge]]}
    total={data.basis==='site'?'Annual net':'Period net'}/>;
}
