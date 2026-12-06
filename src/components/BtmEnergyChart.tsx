import ModelChart from './ModelChart';
import Papa from 'papaparse';
import { Area, Bar, CartesianGrid, ComposedChart, Line, ReferenceLine, XAxis, YAxis } from 'recharts';
import { ChartTooltip, ChartTooltipContent } from './ui/chart';
import { download } from '../lib/exports';
import type { BtmEnergyFlows } from '../lib/solar';
import { number, secondary } from '../lib/solarUi';

const dispatchSeries = [
  { key: 'pvToLoadMW', name: 'PV to site', color: 'hsl(var(--chart-1))' },
  { key: 'batteryToLoadMW', name: 'BESS discharge', color: 'hsl(var(--chart-2))' },
  { key: 'exportMW', name: 'PV export', color: 'hsl(var(--chart-3))' },
  { key: 'batteryCharge', name: 'PV to battery', color: 'hsl(var(--chart-4))' },
] as const;

export default function BtmEnergyChart({ flows, filename, profile, hourlyBars }: {
  flows: BtmEnergyFlows[];
  filename: string;
  profile: string;
  hourlyBars: boolean;
}) {
  const rows = flows.map((flow, hour) => ({
    ...flow,
    hour: `${String(hour).padStart(2, '0')}:00`,
    batteryCharge: 0 - flow.pvChargeMW,
  }));

  function exportChart() {
    download(filename, Papa.unparse(rows.map(row => ({
      profile,
      hour_utc: row.hour,
      site_consumption_mw: row.loadMW,
      pv_to_site_mw: row.pvToLoadMW,
      bess_discharge_mw: row.batteryToLoadMW,
      pv_export_mw: row.exportMW,
      bess_charge_mw: row.batteryCharge,
    }))));
  }

  return <div className="space-y-3">
    <div className="flex justify-end">
      <button type="button" className={secondary} onClick={exportChart}>Export energy chart CSV</button>
    </div>
    <div className="h-[320px] w-full sm:h-[360px]" role="group"
      aria-label="Hourly site consumption, stacked production and export, and PV-to-battery charging in megawatts">
      <ModelChart>
        <ComposedChart data={rows} stackOffset="sign" barCategoryGap="12%" margin={{ top: 8, right: 16, bottom: 8, left: 12 }}>
          <CartesianGrid vertical={false} stroke="hsl(var(--border))" strokeDasharray="3 5" />
          <XAxis dataKey="hour" minTickGap={18} tick={{ fill: 'hsl(var(--muted-foreground))', fontSize: 11 }}
            label={{ value: 'UTC', position: 'insideBottomRight', offset: -5, fill: 'hsl(var(--muted-foreground))', fontSize: 11 }} />
          <YAxis tick={{ fill: 'hsl(var(--muted-foreground))', fontSize: 11 }} tickFormatter={value => number(Number(value), 3)}
            label={{ value: 'MW', angle: -90, position: 'insideLeft', fill: 'hsl(var(--muted-foreground))', fontSize: 11 }} />
          <ReferenceLine y={0} stroke="hsl(var(--muted-foreground))" zIndex={450} />
          <ChartTooltip cursor={false} content={<ChartTooltipContent indicator="line" labelFormatter={hour => `${hour} UTC`}
            formatter={(value, name) => <><span className="text-muted-foreground">{String(name)}</span><span className="ml-auto pl-4 font-medium tabular-nums">{typeof value === 'number' ? `${number(value, 4)} MW` : String(value)}</span></>} />} />
          {dispatchSeries.map(({ key, name, color }) => hourlyBars
            ? <Bar key={key} dataKey={key} stackId="production" name={name} fill={color} isAnimationActive={false} />
            : <Area key={key} type="linear" dataKey={key} stackId={key === 'batteryCharge' ? undefined : 'production'}
                baseValue={0} name={name}
                stroke={color} strokeWidth={1.5} fill={color} fillOpacity={0.38} isAnimationActive={false} />)}
          <Line dataKey="loadMW" name="Site consumption" stroke="hsl(var(--chart-load))" strokeWidth={2.5} dot={false} isAnimationActive={false} />
        </ComposedChart>
      </ModelChart>
    </div>
    <ul aria-label="Energy flow legend" className="flex flex-wrap justify-center gap-x-5 gap-y-3 pb-1 text-xs text-foreground">
      {dispatchSeries.map(({key,name,color}) => <li key={key} className="inline-flex min-h-6 items-center gap-2"><span className="h-2.5 w-2.5 rounded-sm" style={{backgroundColor:color}} aria-hidden="true" />{name}</li>)}
      <li className="inline-flex min-h-6 items-center gap-2"><span className="w-5 border-t-2" style={{borderColor:'hsl(var(--chart-load))'}} aria-hidden="true" />Site consumption</li>
    </ul>
  </div>;
}
