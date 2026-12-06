import { useState } from 'react';
import { Download } from 'lucide-react';
import Papa from 'papaparse';
import { CartesianGrid, ComposedChart, Line, ReferenceDot, ReferenceLine, Scatter, ScatterChart, Tooltip, XAxis, YAxis } from 'recharts';
import type { BtmResult } from '../lib/solar';
import { sizingPlots } from '../lib/sizing';
import { download } from '../lib/exports';
import { money, number, panel, secondary } from '../lib/solarUi';
import ModelChart from './ModelChart';

const pvColor = 'hsl(var(--chart-1))';
const storageColor = 'hsl(var(--chart-2))';
const ticks = {fill:'hsl(var(--muted-foreground))',fontSize:11};
const currency = new Intl.NumberFormat('en-IE',{style:'currency',currency:'EUR',notation:'compact',maximumFractionDigits:1});

export default function SizingSavingsChart({result}: {result:BtmResult}) {
  const [fullRange,setFullRange] = useState(false);
  const search = result.search;
  if (!search?.tested) return null;
  const pvWinner = result.candidates[search.pvOnlyCandidate];
  const bessWinner = result.candidates[search.pvBessCandidate];
  if (!bessWinner.size) return null;
  const plots = sizingPlots(search.tested,pvWinner.size?.pvMWp ?? 0,bessWinner.size);
  const pvRows = plots.pv.filter(p=>fullRange || p.pvMWp<=plots.focusPV*(1+1e-10));
  const battery = plots.battery.filter(p=>fullRange || (p.batteryMWh<=plots.focusBattery*(1+1e-10)
    && p.pvMWp<=plots.focusPV*(1+1e-10) && p.batteryMW<=bessWinner.size!.batteryMW*2*(1+1e-10)))
    .sort((a,b)=>Number(a.selected)-Number(b.selected));
  const table = [...search.tested].sort((a,b)=>b.medianNetSavings-a.medianNetSavings);
  function exportCsv() {
    download('sizing-net-savings.csv',Papa.unparse(search!.tested.map(t=>({
      pv_mwp:t.size?.pvMWp ?? 0,battery_mw:t.size?.batteryMW ?? 0,battery_usable_mwh:t.size?.batteryMWh ?? 0,
      median_net_savings_eur_per_year:t.medianNetSavings,annual_fixed_project_cost_eur:t.annualFixedCost,
      phase:t.phase,reference:t.size ? 'project' : 'grid only',
    })),{escapeFormulae:true}));
  }
  return <section id="sizing-savings" className={`${panel} scroll-mt-16 space-y-6`} aria-label="Sizing savings charts">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div><h2 className="text-2xl font-bold">Why these sizes?</h2>
        <p className="mt-2 max-w-[75ch] text-sm text-muted-foreground">Compare net annual savings after wear, annualized investment and O&amp;M. Higher is better. Every point comes from a tested design across the same weather years.</p></div>
      <button type="button" className={`${secondary} inline-flex items-center gap-2`} onClick={exportCsv}><Download size={14} aria-hidden="true"/> Export sizing CSV</button>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
      <p className="max-w-[60ch] text-sm text-muted-foreground">{fullRange ? 'All tested capacities are shown.' : 'The view automatically focuses around both selected designs. The full searched range remains available.'}</p>
      <button type="button" className={secondary} aria-pressed={fullRange} onClick={()=>setFullRange(!fullRange)}>{fullRange ? 'Focus on selected sizes' : 'Show full tested range'}</button>
    </div>
    <div className="space-y-3">
      <h3 className="text-lg font-bold">PV size and net savings</h3>
      <p className="max-w-[75ch] text-sm text-muted-foreground">The solar line shows PV only. The storage line keeps the highest net savings among tested power/energy combinations at each PV size. Lines connect tested points as a visual guide; they do not establish an optimum between points.</p>
      <div className="h-[340px] w-full" role="group" aria-label="Net annual savings by PV capacity" data-testid="sizing-pv-chart">
        <ModelChart>
          <ComposedChart data={pvRows} margin={{top:12,right:14,left:0,bottom:22}}>
            <CartesianGrid vertical={false} stroke="hsl(var(--border))" strokeDasharray="3 5"/>
            <XAxis type="number" dataKey="pvMWp" domain={[0,'dataMax']} tick={ticks} tickLine={false} axisLine={false} minTickGap={24} tickFormatter={v=>number(Number(v),5)} label={{value:'PV capacity (MWp)',position:'insideBottom',offset:-14,fill:'hsl(var(--muted-foreground))',fontSize:12}}/>
            <YAxis width={67} tick={ticks} tickLine={false} axisLine={false} domain={['auto','auto']} tickFormatter={v=>currency.format(Number(v))}/>
            <ReferenceLine y={0} ifOverflow="extendDomain" stroke="hsl(var(--foreground))" strokeDasharray="3 4"/>
            <Tooltip content={({active,payload})=>{
              const row=payload?.[0]?.payload as typeof plots.pv[number]|undefined;
              if (!active||!row)return null;
              const bess=plots.battery.find(p=>p.pvMWp===row.pvMWp&&p.savings===row.pvBess);
              return <div className="max-w-64 space-y-1 rounded-lg border border-border bg-popover p-3 text-sm text-popover-foreground shadow-lg"><p className="font-bold">{number(row.pvMWp,6)} MWp PV</p>
                {row.pvOnly!=null&&<p>PV only: {money(row.pvOnly)} / year</p>}
                {bess&&<><p>Best tested with storage: {money(bess.savings)} / year</p><p className="text-xs">{number(bess.batteryMW,6)} MW / {number(bess.batteryMWh,6)} MWh usable</p></>}</div>;
            }}/>
            <Line type="linear" dataKey="pvOnly" name="PV only" connectNulls stroke={pvColor} strokeWidth={2} dot={{r:2}} activeDot={{r:5}} isAnimationActive={false}/>
            <Line type="linear" dataKey="pvBess" name="Best tested PV + BESS at each PV size" connectNulls stroke={storageColor} strokeWidth={2} strokeDasharray="5 3" dot={{r:2}} activeDot={{r:5}} isAnimationActive={false}/>
            {pvWinner.size&&<ReferenceDot className="pointer-events-none" x={pvWinner.size.pvMWp} y={pvWinner.summary.netSavings.median} r={6} fill={pvColor} stroke="hsl(var(--foreground))" strokeWidth={2} ifOverflow="extendDomain"/>}
            <ReferenceDot className="pointer-events-none" x={bessWinner.size.pvMWp} y={bessWinner.summary.netSavings.median} r={6} fill={storageColor} stroke="hsl(var(--foreground))" strokeWidth={2} ifOverflow="extendDomain"/>
          </ComposedChart>
        </ModelChart>
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-muted-foreground"><span className="inline-flex items-center gap-2"><span className="w-5 border-t-2" style={{borderColor:pvColor}} aria-hidden="true"/> PV only</span><span className="inline-flex items-center gap-2"><span className="w-5 border-t-2 border-dashed" style={{borderColor:storageColor}} aria-hidden="true"/> Best tested with storage at each PV size</span><span>Outlined points mark the selected projects</span></div>
      <p className="text-xs text-muted-foreground">{pvRows.length} of {plots.pv.length} tested PV capacities shown · vertical axis: median EUR/year · dashed zero line: grid-only reference.</p>
    </div>
    <div className="space-y-3 border-t border-border pt-6">
      <h3 className="text-lg font-bold">Battery size and net savings</h3>
      <p className="max-w-[75ch] text-sm text-muted-foreground">Each dot is one tested PV + BESS combination. PV capacity and battery power also vary; this is a projection of the search, not an isolated battery-energy sensitivity. Hover for all three sizes. The outlined dot is the selected storage project.</p>
      <div className="h-[340px] w-full" role="group" aria-label="Net annual savings by battery energy" data-testid="sizing-battery-chart">
        <ModelChart>
          <ScatterChart margin={{top:12,right:14,left:0,bottom:22}}>
            <CartesianGrid vertical={false} stroke="hsl(var(--border))" strokeDasharray="3 5"/>
            <XAxis type="number" dataKey="batteryMWh" name="Usable battery energy" domain={[0,'dataMax']} tick={ticks} tickLine={false} axisLine={false} minTickGap={24} tickFormatter={v=>number(Number(v),5)} label={{value:'Usable battery energy (MWh)',position:'insideBottom',offset:-14,fill:'hsl(var(--muted-foreground))',fontSize:12}}/>
            <YAxis type="number" dataKey="savings" name="Net annual savings" width={67} tick={ticks} tickLine={false} axisLine={false} domain={['auto','auto']} tickFormatter={v=>currency.format(Number(v))}/>
            <ReferenceLine y={0} ifOverflow="extendDomain" stroke="hsl(var(--foreground))" strokeDasharray="3 4"/>
            <ReferenceLine y={pvWinner.summary.netSavings.median} ifOverflow="extendDomain" stroke={pvColor} strokeDasharray="6 4"/>
            <Tooltip cursor={{stroke:'hsl(var(--muted-foreground))',strokeDasharray:'3 4'}} content={({active,payload})=>{
              const row=payload?.[0]?.payload as typeof plots.battery[number]|undefined;
              if(!active||!row)return null;
              return <div className="max-w-64 space-y-1 rounded-lg border border-border bg-popover p-3 text-sm text-popover-foreground shadow-lg"><p className="font-bold">{money(row.savings)} / year</p><p>{number(row.pvMWp,6)} MWp PV</p><p>{number(row.batteryMW,6)} MW / {number(row.batteryMWh,6)} MWh usable storage</p><p className="text-xs">Annual investment + O&amp;M {money(row.fixedCost)}</p>{row.selected&&<p className="font-bold">Selected storage project</p>}</div>;
            }}/>
            <Scatter name="Tested PV + BESS designs" data={battery} fill={storageColor} fillOpacity={.6} isAnimationActive={false}/>
            <ReferenceDot className="pointer-events-none" x={bessWinner.size.batteryMWh} y={bessWinner.summary.netSavings.median} r={7} fill="hsl(var(--card))" stroke={storageColor} strokeWidth={3} ifOverflow="extendDomain"/>
          </ScatterChart>
        </ModelChart>
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-muted-foreground"><span className="inline-flex items-center gap-2"><span className="h-2 w-2 rounded-full" style={{backgroundColor:storageColor}} aria-hidden="true"/> Tested PV + BESS design</span><span className="inline-flex items-center gap-2"><span className="w-5 border-t-2 border-dashed" style={{borderColor:pvColor}} aria-hidden="true"/> Best tested PV-only alternative</span></div>
      <p className="text-xs text-muted-foreground">{battery.length} of {plots.battery.length} tested storage combinations shown · vertical axis: median EUR/year. A storage design above the solar reference beats the independently sized PV-only project.</p>
      {!fullRange&&<p className="text-xs text-muted-foreground">Focused storage view: PV up to {number(plots.focusPV,6)} MWp, battery power up to {number(bessWinner.size.batteryMW*2,6)} MW and usable energy up to {number(plots.focusBattery,6)} MWh. Use the full range to inspect larger designs.</p>}
    </div>
    <details className="border-t border-border pt-4 text-sm"><summary className="font-medium">Inspect all tested sizes and savings</summary>
      <div className="mt-4 max-h-96 overflow-auto" tabIndex={0} role="region" aria-label="All tested sizing designs"><table className="w-full min-w-[640px] text-sm"><caption className="mb-3 text-left text-xs text-muted-foreground">All tested designs, ranked by median net annual savings. The CSV includes the complete range.</caption><thead><tr className="border-b border-border text-left"><th className="p-2">PV (MWp)</th><th className="p-2">Battery (MW)</th><th className="p-2">Usable energy (MWh)</th><th className="p-2">Net savings (EUR/year)</th><th className="p-2">Annual investment + O&amp;M</th></tr></thead><tbody>{table.map((row,i)=><tr key={i} className="border-b border-border tabular-nums"><th scope="row" className="p-2 text-left font-normal">{row.size ? number(row.size.pvMWp,6) : 'Grid only · reference'}</th><td className="p-2">{number(row.size?.batteryMW??0,6)}</td><td className="p-2">{number(row.size?.batteryMWh??0,6)}</td><td className="p-2 font-semibold">{money(row.medianNetSavings)}</td><td className="p-2">{money(row.annualFixedCost)}</td></tr>)}</tbody></table></div>
    </details>
  </section>;
}
