import {SolarPlot} from './SolarDispatch';
import type {PlotRow,Series} from '../lib/solar';

export function PeriodPlot({data,month,change,inspect,series,unit}:{
  data:PlotRow[];month?:string;change:(month:string)=>void;inspect:(day:string)=>void;
  series:(Series&{group?:string})[];unit:string
}){
  const months=[...new Set(data.map(r=>r.datetime.slice(0,7)))];
  const current=months.includes(month??'')?month:'';
  const aggregate=!current&&data.length>31;
  const rows=aggregate?months.map(datetime=>{
    const values=data.filter(r=>r.datetime.startsWith(datetime));
    return {datetime,...Object.fromEntries(series.map(s=>[s.key,values.reduce((sum,r)=>sum+Number(r[s.key]??0),0)]))};
  }):data.filter(r=>r.datetime.startsWith(current??''));
  function drill(i:number){if(aggregate)change(rows[i].datetime);else inspect(rows[i].datetime);}
  return <>
    <div className="row-line">
      <label>Period <select value={current} onChange={e=>change(e.target.value)}>
        <option value="">All dates</option>{months.map(m=><option key={m}>{m}</option>)}</select></label>
      <span className="sub">Select a {aggregate?'month for daily totals':'day for dispatch'}.</span>
      <select aria-label={aggregate?'Open month':'Open day'} value="" onChange={e=>drill(+e.target.value)}>
        <option value="" disabled>{aggregate?'Open month':'Open day'}</option>
        {rows.map((r,i)=><option key={r.datetime} value={i}>{r.datetime}</option>)}
      </select>
    </div>
    <SolarPlot data={rows} series={series} unit={unit} select={drill} height={245}/>
  </>;
}
