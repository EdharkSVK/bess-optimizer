import { useState } from 'react';
import type { FormEvent } from 'react';
import { request } from '../lib/api';
import type { BtmResult, Catalog } from '../lib/solar';
import { defaultBattery, field, panel, useSolarJob } from '../lib/solarUi';
import { baseCostRates, serializeCosts, serializeSearch } from '../lib/sizing';
import type { OpexBasis, SearchInputs } from '../lib/sizing';
import SizingSummary from './SizingSummary';
import SizingSavingsChart from './SizingSavingsChart';
import { BatteryFields, ErrorMessage, JobProgress, NumberField } from './SolarUi';
import { BtmResults } from './BehindMeter';
import Evidence from './ScreeningEvidence';
import { Button } from './ui/button';
import { Building2, LoaderCircle, Play, SlidersHorizontal, SunMedium } from 'lucide-react';

const costFields = {
  pvCapexPerMWp: 'PV investment (EUR/MWp)', batteryCapexPerMW: 'Battery power investment (EUR/MW)',
  batteryCapexPerMWh: 'Battery energy investment (EUR/MWh)', pvOpexPerMWpYear: 'PV operating cost (EUR/MWp/year)',
  pvLifeYears: 'PV life (years)',
  batteryLifeYears: 'Battery life (years)', discountRate: 'Discount rate (fraction, e.g. 0.08)',
};
type CustomLoad = { year: number; hourly: number[]; annualMWh: number };

export default function ScreeningBtm({ catalog }: { catalog: Catalog }) {
  const [presetId, setPreset] = useState('manufacturing-1');
  const [load, setLoad] = useState('');
  const [tariff, setTariff] = useState('');
  const [exportTariff, setExportTariff] = useState('');
  const [pv, setPv] = useState('1');
  const [power, setPower] = useState('1');
  const [energy, setEnergy] = useState('4');
  const [battery, setBattery] = useState(defaultBattery);
  const [limit, setLimit] = useState('');
  const [custom, setCustom] = useState<CustomLoad>();
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [technology, setTechnology] = useState<'industrial' | 'residential'>('industrial');
  const [costsEnabled, setCostsEnabled] = useState(false);
  const [costs, setCosts] = useState<Record<string, string>>({ pvLifeYears: '25', batteryLifeYears: '15', discountRate: '0.08' });
  const [sizingMode, setSizingMode] = useState<'manual' | 'automatic'>('automatic');
  const [opexBasis, setOpexBasis] = useState<OpexBasis>('percent');
  const [bounds, setBounds] = useState<SearchInputs>();
  const [physicalLimits, setPhysicalLimits] = useState(false);
  const job = useSolarJob<BtmResult>();
  const preset = catalog.presets.find(p => p.id === presetId);
  const automatic = costsEnabled && sizingMode === 'automatic';
  const opexKey = opexBasis === 'percent' ? 'batteryOpexPercentCapex' : 'batteryOpexPerMWhYear';

  function chooseSizing(mode: typeof sizingMode) {
    setSizingMode(mode);
    if (mode === 'automatic' && !bounds) setBounds({maxPvMWp: pv,
      maxBatteryMW: Number(power) > 0 ? power : '1', maxBatteryMWh: Number(energy) > 0 ? energy : '4'});
  }
  function updateBound(key: keyof SearchInputs, value: string) {
    setBounds({maxPvMWp:'', maxBatteryMW:'', maxBatteryMWh:'', ...bounds, [key]:value});
  }

  async function upload(file?: File) {
    if (!file) return;
    setUploading(true); setError(''); setCustom(undefined);
    const form = new FormData(); form.append('file', file);
    try { setCustom(await request<CustomLoad>('/api/profiles/load/validate', { method: 'POST', body: form })); }
    catch (e) { setError(String(e)); }
    finally { setUploading(false); }
  }

  function submit(e: FormEvent) {
    e.preventDefault(); setError('');
    const sizes = automatic ? [] : [{ pvMWp: Number(pv), batteryMW: Number(power), batteryMWh: Number(energy) }];
    void job.start('/api/btm/runs', {
      presetId: custom ? null : presetId,
      customLoad: custom ? { year: custom.year, hourly: custom.hourly } : null,
      technology, annualLoadMWh: Number(load), importTariff: Number(tariff), exportTariff: Number(exportTariff),
      exportLimitMW: limit === '' ? null : Number(limit), battery, sizes, mode: costsEnabled ? sizingMode : 'manual',
      search: automatic && physicalLimits ? serializeSearch(bounds ?? {maxPvMWp:'',maxBatteryMW:'',maxBatteryMWh:''}) : null,
      costs: costsEnabled ? serializeCosts(costs, opexBasis) : null,
    });
  }

  return <div className="space-y-6">
    <header className="max-w-3xl"><h1 className="text-[30px] font-bold sm:text-[38px]">How much could PV and a battery save?</h1>
      <p className="mt-4 max-w-[70ch] text-base text-muted-foreground">Describe your site once. Compare grid only, PV only and the same PV with storage across all available weather years.</p></header>
    <form className="space-y-5" onSubmit={e => { try { submit(e); } catch (err) { setError(String(err)); } }}>
      <fieldset disabled={job.busy || uploading} className="grid gap-5 disabled:opacity-60 xl:grid-cols-[.9fr_1.1fr]">
        <section className={`${panel} space-y-5`}><h2 className="flex items-center gap-3 text-xl font-bold"><Building2 size={21} strokeWidth={1.6} aria-hidden="true" />Your site</h2>
          <div className="grid gap-5"><label className="text-sm font-medium">Site type<select name="site-type" autoComplete="off" className={field} value={presetId} onChange={e => {
            const id = e.target.value; setPreset(id); setCustom(undefined);
            setTechnology(id === 'residential' ? 'residential' : 'industrial');
          }}>{catalog.presets.map(p => <option key={p.id} value={p.id} disabled={!p.available}>{p.label}{p.available ? '' : ' · source not installed'}</option>)}</select></label>
            <NumberField label="Annual electricity consumption (MWh)" value={load} min={.000001} onChange={setLoad} /></div>
          <p className="text-sm text-muted-foreground">{custom ? `Measured ${custom.year} load uploaded; scaled to your entered annual consumption.` : preset?.description}</p>
          <p className="text-sm text-muted-foreground">Use the annual consumption from your electricity bills. The selected profile is scaled to this total.</p>
          <details className="text-xs text-muted-foreground"><summary className="cursor-pointer">About these screening profiles</summary>
            <p className="mt-2">Manufacturing uses measured 2016 LG 1 / LG 6 / LG 8 traces, with their fluctuations preserved. Shift labels describe observed patterns, not verified factory schedules. Other weather years replay nearest seasonal observations with the same weekday and local hour; target holidays are not flattened. Residential excludes electric heating.</p>
            <p className="mt-2">Office and non-food retail use the published ELMAS 2018 sector aggregates (clusters 5 and 2). All 8,736 source values are retained; other dates replay nearest seasonal observations with the same weekday and hour. The source clock is assumed to be French local hour starts: its timezone/DST convention is unconfirmed. Repeated autumn hours reuse the same published value. These are French sector proxies, with holidays retained as observed.</p></details>
        </section>
        <section className={`${panel} space-y-5`}><h2 className="flex items-center gap-3 text-xl font-bold"><SunMedium size={22} strokeWidth={1.6} aria-hidden="true" />Equipment and tariffs</h2>
          <div className="grid gap-5 sm:grid-cols-2">
            {!automatic && <><NumberField label="PV capacity (MWp)" value={pv} min={.000001} onChange={setPv} />
            <NumberField label="Battery power (MW)" value={power} onChange={setPower} />
            <NumberField label="Usable battery energy (MWh)" value={energy} onChange={setEnergy} /></>}
            <NumberField label="Avoidable import tariff (EUR/MWh)" value={tariff} onChange={setTariff} />
            <NumberField label="Export tariff (EUR/MWh)" value={exportTariff} onChange={setExportTariff} />
          </div>{automatic && <p className="text-sm font-medium">The app will choose and compare PV-only and PV + BESS sizes automatically.</p>}<p className="text-xs text-muted-foreground">Use the energy costs actually avoided by self-consumption; exclude fixed charges. Storage charges only from surplus PV and carries energy overnight. {!automatic && 'Set both battery dimensions to zero for PV only.'}</p>
        </section>
        <details className={`${panel} space-y-4 xl:col-span-2`}><summary className="font-bold"><SlidersHorizontal size={17} className="mr-2 inline-block" aria-hidden="true" />Advanced settings<span className="ml-2 hidden font-normal text-muted-foreground sm:inline">Profiles, equipment and costs</span></summary>
          <div className="grid gap-3 pt-3 md:grid-cols-3"><BatteryFields value={battery} setValue={setBattery} dimensions={false} />
            <NumberField label="Export limit (MW), optional" value={limit} onChange={setLimit} required={false} />
            <label className="text-sm">PV technology<select className={field} value={technology} onChange={e => setTechnology(e.target.value as typeof technology)}><option value="industrial">Industrial rooftop</option><option value="residential">Residential rooftop</option></select></label></div>
          <label className="block text-sm">Measured load CSV · datetime,loadMW<input type="file" accept=".csv" className={field} onChange={e => void upload(e.target.files?.[0])} /></label>
          <p className="text-xs text-muted-foreground">One complete year of hourly UTC interval starts, explicit Z/+00:00 offset, no missing rows. The upload replaces the preset; its calendar pattern is replayed across weather years.</p>
          {custom && <button type="button" className="text-sm text-foreground underline" onClick={() => setCustom(undefined)}>Use selected preset instead</button>}
          <label className="block text-sm"><input type="checkbox" checked={costsEnabled} onChange={e => { setCostsEnabled(e.target.checked); if (e.target.checked) chooseSizing('automatic'); }} /> Include investment and operating costs</label>
          {costsEnabled && <div className="space-y-5 border-t border-border pt-5">
            <div className="flex flex-wrap items-center justify-between gap-3"><h3 className="font-bold">Editable project costs</h3><Button type="button" variant="outline" onClick={() => {setCosts({...costs,...baseCostRates}); setOpexBasis('percent');}}>Use base cost assumptions</Button></div>
            <p className="text-xs text-muted-foreground">Base rates: PV €1,000,000/MWp and €15,000/MWp/year; BESS €250,000/MWh, plus 3% of BESS CAPEX/year. Additional battery power CAPEX starts at €0/MW. Every rate remains editable; lives and discount rate are preserved.</p>
            <div className="grid gap-4 md:grid-cols-3">{Object.entries(costFields).map(([k, label]) => <NumberField key={k} label={label} min={k.includes('LifeYears') ? 1 : 0} max={k.includes('LifeYears') ? 100 : k === 'discountRate' ? 1 : undefined} value={costs[k] ?? ''} onChange={v => setCosts({ ...costs, [k]: v })} />)}
              <label className="block text-sm font-medium">Battery OPEX basis<select name="battery-opex-basis" className={field} value={opexBasis} onChange={e=>setOpexBasis(e.target.value as OpexBasis)}><option value="percent">% of total BESS CAPEX per year</option><option value="energy">EUR per MWh per year</option></select></label>
              <NumberField label={opexBasis === 'percent' ? 'Battery OPEX (% of CAPEX/year)' : 'Battery OPEX (EUR/MWh/year)'} max={opexBasis === 'percent' ? 100 : undefined} value={costs[opexKey] ?? ''} onChange={v=>setCosts({...costs,[opexKey]:v})}/>
            </div>
            <p className="text-xs text-muted-foreground">Percentage OPEX follows the candidate’s total battery power and energy CAPEX. Investment is annualized over the entered lives and discount rate; wear is an additional economic allowance.</p>
            <label className="block text-sm font-bold">Equipment sizes<select name="sizing-mode" className={field} value={sizingMode} onChange={e=>chooseSizing(e.target.value as typeof sizingMode)}><option value="automatic">Find sizes automatically</option><option value="manual">Use my equipment sizes</option></select></label>
            {automatic && <div className="space-y-4 rounded-lg bg-muted p-4"><h3 className="font-bold">Automatic size comparison</h3><p className="max-w-[75ch] text-sm">No candidate sizes to enter. Search ranges follow your consumption and the saved PV yield. The app tests larger and smaller systems, refines promising sizes, and compares both projects against keeping grid supply.</p>
              <label className="block text-sm font-medium"><input type="checkbox" checked={physicalLimits} onChange={e=>setPhysicalLimits(e.target.checked)} /> Set physical size limits</label>
              {physicalLimits && <><p className="text-xs text-muted-foreground">Replace these starting values with your roof, connection and usable storage limits. Smaller systems are still tested inside them.</p><div className="grid gap-4 md:grid-cols-3"><NumberField label="Maximum PV capacity (MWp)" min={.000001} max={1000} value={bounds?.maxPvMWp ?? ''} onChange={v=>updateBound('maxPvMWp',v)}/><NumberField label="Maximum battery power (MW)" min={.000001} max={1000} value={bounds?.maxBatteryMW ?? ''} onChange={v=>updateBound('maxBatteryMW',v)}/><NumberField label="Maximum usable battery energy (MWh)" min={.000001} max={10000} value={bounds?.maxBatteryMWh ?? ''} onChange={v=>updateBound('maxBatteryMWh',v)}/></div></>}
              <p className="text-xs text-muted-foreground">Ranked by median net annual savings across all weather years. Automatic ranges are screening assumptions, not verified site constraints. Results show the tested range and any reached limits; this bounded search does not prove a global optimum.</p>
            </div>}
          </div>}
        </details>
        <div className="flex flex-wrap items-center justify-between gap-4 xl:col-span-2"><span className="text-sm text-muted-foreground">{catalog.years.length} complete weather years · one site profile</span><Button type="submit" size="lg" className="min-h-12 px-6 font-bold" disabled={!catalog.years.length || (!custom && !preset?.available)} aria-busy={job.busy}>{job.busy ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}{job.busy ? (automatic ? 'Searching sizes…' : 'Calculating…') : automatic ? 'Find best sizes' : 'Compare PV and storage'}</Button></div>
      </fieldset>
    </form>
    <ErrorMessage error={error || job.error} /><JobProgress busy={job.busy} state={job.state} unit={automatic ? 'design × weather evaluations' : 'weather years'} />
    {job.result && <><SizingSummary result={job.result}/><SizingSavingsChart key={`sizing-${job.id}`} result={job.result}/><BtmResults key={job.id} result={job.result} id={job.id} mode={job.result.setup.mode ?? 'manual'} /><Evidence result={job.result} /></>}
  </div>;
}
