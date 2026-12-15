import Papa from 'papaparse';
import {download} from '../lib/exports';
import type {BtmEnergyFlows} from '../lib/solar';
import {SolarPlot} from './SolarDispatch';
import {chartColors as color} from '../lib/format';

export default function BtmEnergyChart({flows,filename,profile}:{
  flows:BtmEnergyFlows[];filename:string;profile:string;hourlyBars:boolean
}){
  const data=flows.map((r,h)=>({...r,datetime:String(h).padStart(2,'0')+':00',
    importMW:Math.max(0,r.loadMW-r.pvToLoadMW-r.batteryToLoadMW)}));
  return <div className="space-y-3">
    <div className="row-line"><h3>Average demand served · UTC</h3>
      <button className="outline-action" onClick={()=>download(filename,Papa.unparse(data.map(r=>({profile,...r}))))}>Export average CSV</button></div>
    <p className="sub">{profile} · Hourly averages can hide short events.</p>
    <SolarPlot data={data} unit="MW" series={[
      {key:'pvToLoadMW',label:'Direct solar',color:color.pv},
      {key:'batteryToLoadMW',label:'Battery',color:color.teal},
      {key:'importMW',label:'Imports',color:color.blue},
      {key:'loadMW',label:'Demand',kind:'step',color:color.navy}]}/>
  </div>;
}
