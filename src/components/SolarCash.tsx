import {euro} from '../lib/format';

export type CashStep=[string,number];
export function SolarCash({title,steps,total}:{title:string;steps:CashStep[];total:string}){
  const rows=steps.map(([label,change],i)=>{
    const start=steps.slice(0,i).reduce((sum,step)=>sum+step[1],0);
    return {label,start,end:start+change,change};
  });
  const balance=rows.at(-1)?.end??0;
  rows.push({label:total,start:0,end:balance,change:balance});
  const low=Math.min(0,...rows.map(r=>r.end));
  const span=Math.max(0,...rows.map(r=>r.end))-low||1;
  const position=(v:number)=>100*(v-low)/span+'%';
  return <section className="size-panel space-y-3">
    <h2>{title}</h2>
    <div className="solar-bridge">{rows.map(({label,start,end,change},i)=><div key={label}>
      <span>{label}</span>
      <div aria-hidden="true">
        <i style={{left:position(0)}}/>
        <b style={{left:position(Math.min(start,end)),width:100*Math.abs(change)/span+'%',
          background:i===rows.length-1?'#003868':change<0?'#ab4039':'#087568'}}/>
      </div>
      <strong>{euro(change)}</strong>
    </div>)}</div>
  </section>;
}
