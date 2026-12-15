import {chartColors as color} from './format';
import {number} from './solarUi';
import type {SolarCell,Series} from './solar';

export const solarTabs=['Overview','Sizing','Energy & Markets','Dispatch','Investment'];
export function resultTab(previous?:string|null){
  if(['Markets','Consumption','Generation','Scenarios'].includes(previous??''))return 'Energy & Markets';
  return previous&&solarTabs.includes(previous)?previous:solarTabs[0];
}

const fmt=(n:number)=>number(n,Math.abs(n)<.1?5:2);
export const size=(r:SolarCell)=>r.pv===0?'Grid only':
  (r.pv!=null?fmt(r.pv*1000)+' kWp · ':'')+(!r.mw?'PV only':
    (r.policy==='pv_grid'?'Gray · ':r.policy==='pv'?'Green · ':'')+
    (r.pv!=null?fmt(r.mw*1000)+' kW / '+fmt(r.mwh*1000)+' kWh':fmt(r.mw)+' MW / '+fmt(r.mwh)+' MWh'));

export const solarDestinations=(site:boolean):Series[]=>[
  {key:site?'pvToLoadMW':'pvExportMW',label:site?'Direct to load':'Direct export',color:color.pv},
  {key:'pvChargeMW',label:'To battery',color:color.purple},
  ...(site?[{key:'exportMW',label:'Export',color:color.blue}]:[]),
  {key:'curtailMW',label:'Curtailed',color:'#b03d36'}
];
