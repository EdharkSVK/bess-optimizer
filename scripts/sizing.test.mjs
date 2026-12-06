import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
const source=await readFile(new URL('../src/lib/sizing.ts',import.meta.url),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
const {baseCostRates,serializeCosts,serializeSearch,sizingPlots}=await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
const lives={pvLifeYears:'25',batteryLifeYears:'15',discountRate:'.08'};
test('base rates are the agreed editable amounts and percentage units',()=>{
 assert.deepEqual(baseCostRates,{pvCapexPerMWp:'1000000',pvOpexPerMWpYear:'15000',batteryCapexPerMW:'0',batteryCapexPerMWh:'250000',batteryOpexPercentCapex:'3'});
 const c=serializeCosts({...baseCostRates,...lives},'percent');assert.equal(c.batteryOpexPercentCapex,3);assert.equal(c.batteryOpexPerMWhYear,undefined);
});
test('edits persist and exactly one OPEX basis is sent',()=>{
 const v={...baseCostRates,...lives,batteryCapexPerMWh:'300000',batteryOpexPerMWhYear:'123'};
 assert.equal(serializeCosts(v,'percent').batteryCapexPerMWh,300000);
 const c=serializeCosts(v,'energy');assert.equal(c.batteryOpexPerMWhYear,123);assert.equal(c.batteryOpexPercentCapex,undefined);
});
test('missing costs cannot silently become free equipment',()=>{
 assert.throws(()=>serializeCosts({...baseCostRates,...lives,pvCapexPerMWp:''},'percent'),/cost/i);
 assert.throws(()=>serializeCosts({...baseCostRates,...lives,batteryOpexPercentCapex:'101'},'percent'));
});
test('search requires finite positive physical limits',()=>{
 assert.deepEqual(serializeSearch({maxPvMWp:'1.5',maxBatteryMW:'.2',maxBatteryMWh:'.8'}),{maxPvMWp:1.5,maxBatteryMW:.2,maxBatteryMWh:.8});
 for(const v of ['','0','-1','Infinity','10001'])assert.throws(()=>serializeSearch({maxPvMWp:v,maxBatteryMW:'1',maxBatteryMWh:'4'}));
});

const trial=(p,w,e,s,c=1)=>({size:p?{pvMWp:p,batteryMW:w,batteryMWh:e}:null,medianNetSavings:s,annualFixedCost:c,phase:'test'});
test('sizing charts preserve every battery combination and pair PV sizes exactly',()=>{
 const rows=[trial(0,0,0,0,0),trial(.1,0,0,20),trial(.2,0,0,15),trial(.2,.05,.1,30),trial(.2,.1,.1,25),trial(.3,.1,.2,-10)];
 const plots=sizingPlots(rows,.1,{pvMWp:.2,batteryMW:.05,batteryMWh:.1});
 assert.equal(plots.battery.length,3);assert.equal(plots.pv.length,4);
 assert.equal(plots.pv.find(r=>r.pvMWp===.2).pvBess,30);assert.equal(plots.pv.find(r=>r.pvMWp===.2).pvOnly,15);
 assert.equal(plots.pv.find(r=>r.pvMWp===.3).pvOnly,null);assert.equal(plots.pv.find(r=>r.pvMWp===0).pvBess,null);
 assert.equal(plots.battery.filter(r=>r.selected).length,1);assert.equal(plots.battery.find(r=>r.selected).batteryMW,.05);
 assert.deepEqual(rows,[trial(0,0,0,0,0),trial(.1,0,0,20),trial(.2,0,0,15),trial(.2,.05,.1,30),trial(.2,.1,.1,25),trial(.3,.1,.2,-10)]);
});
test('automatic chart focus includes both winners and keeps full-range data available',()=>{
 const rows=[trial(0,0,0,0),trial(.05,0,0,2),trial(10,0,0,-1e6),trial(.1,.02,.1,-5),trial(10,3,12,-2e6)];
 const plots=sizingPlots(rows,.05,{pvMWp:.1,batteryMW:.02,batteryMWh:.1});
 assert(plots.focusPV>=.1 && plots.focusPV<10);assert(plots.focusBattery>=.1&&plots.focusBattery<12);
 assert.equal(plots.pv.at(-1).pvMWp,10);assert.equal(plots.battery.at(-1).batteryMWh,12);
 assert.equal(plots.pv.find(r=>r.pvMWp===.05).pvOnly,2);
});
test('negative build scores remain negative; grid is only a zero reference',()=>{
 const plots=sizingPlots([trial(0,0,0,0),trial(.1,0,0,-5),trial(.1,.02,.1,-10)],.1,{pvMWp:.1,batteryMW:.02,batteryMWh:.1});
 assert.equal(plots.pv.find(r=>r.pvMWp===.1).pvOnly,-5);assert.equal(plots.battery[0].savings,-10);
 assert.equal(plots.pv.find(r=>r.pvMWp===0).pvOnly,0);
});
