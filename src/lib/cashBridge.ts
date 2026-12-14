import {marketColors,serviceLabels,type EconomicRow,type Scenario,type Service} from '../types';

export function cashBridge(s:Scenario,fin:EconomicRow|undefined,services:Service[]){
  const flows:{name:string;value:number;color:string}[]=[];
  const total=(key:'upFee'|'downFee'|'fcrFee'|'activationEUR')=>s.daily.reduce((sum,d)=>sum+(d[key]??0),0);
  for(const k of services)flows.push({name:serviceLabels[k]+' fees',value:total(`${k}Fee`),color:marketColors[k]});
  const activation=total('activationEUR');
  if(activation)flows.push({name:'Activation',value:activation,color:marketColors.activation});
  const trading=s.totalRevenue-flows.reduce((v,r)=>v+r.value,0);
  flows.unshift({name:services.length?'Day-ahead':'Energy trades',value:trading,color:marketColors.daa});
  flows.push({name:'Wear',value:-s.wearCost,color:'#b0523e'});
  if(fin){
    const adjustment=fin.operating-s.wearAdjustedMargin;
    if(Math.abs(adjustment)>1e-8)flows.push({name:'Capture & uptime',value:adjustment,color:'#69788e'});
    if(fin.fixed!=null)flows.push({name:'Fixed OPEX',value:-fin.fixed,color:'#b0523e'});
    if(fin.capitalCharge!=null)flows.push({name:'Capital recovery',value:-fin.capitalCharge,color:'#914533'});
  }
  let sum=0;
  const rows=flows.map(f=>{
    const from=sum;sum+=f.value;
    return {...f,from,to:sum};
  });
  const result=fin?.net!=null?'Period net':fin?.fixed!=null?'After OPEX':fin&&Math.abs(fin.operating-s.wearAdjustedMargin)>1e-8?'Operating':'After wear';
  return [...rows,{name:result,value:sum,from:0,to:sum,color:'#002c5f'}];
}
