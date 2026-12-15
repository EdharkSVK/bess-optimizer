import {ReuseFile} from './Datasets';
import {rememberFile} from '../lib/datasets';
import { useState } from 'react';
import type { StudyPreview } from '../types';
import type { FormEvent } from 'react';
import { validateStudy } from '../lib/api';
import { action, field, money, panel, secondary, useSolarJob } from '../lib/solarUi';
import { ErrorMessage, JobProgress, NumberField } from './SolarUi';

const kinds = ['BtM', 'PV + BESS', 'Standalone BESS'] as const;
type Kind = typeof kinds[number];
type Point = { label: string; value: number };
type Result = { rows: Point[]; drivers: Point[]; nextFact: string; strength: string; passing: number; minDaysPerYear?: number | null };
type Brief = { id: string; name: string; kind: Kind; confidence: string; basis: string; hurdle: number; result: Result };
const storageKey = 'flexoptima.opportunityScreens.v1';
const unit = (kind: Kind) => kind === 'BtM' ? '€/year' : '€/modelled day';

function Report({ brief }: { brief: Brief }) {
  const { result, kind } = brief;
  const limitedHistory = result.minDaysPerYear != null && result.minDaysPerYear < 300;
  const values = result.rows.map(row => row.value);
  const max = Math.max(...result.drivers.map(row => Math.abs(row.value)), 1);
  return <article className={panel + ' space-y-4'} id="screen-report">
    <div><p className="text-sm text-sky-300">{kind} · Opportunity screen</p><h2 className="text-2xl font-semibold">{brief.name}</h2></div>
    <p><strong>{result.strength}</strong> · {result.passing} of {values.length} tested {kind === 'BtM' ? 'site/year combinations' : 'price years'} clear the {money(brief.hurdle)} hurdle per {kind === 'BtM' ? 'year' : 'modelled day'}.</p>
    <p>{limitedHistory ? 'Extend the price history before deciding whether to shortlist this site.' : result.passing === 0 ? (kind === 'Standalone BESS' ? 'Deprioritize the tested duration at this hurdle.' : 'Explore PV alone before adding storage.') :
      result.passing === values.length ? 'Shortlist this battery configuration for feasibility review.' : 'Resolve the sensitive inputs before shortlisting.'}</p>
    <p className="text-sm text-slate-300">Input confidence · {brief.confidence}{limitedHistory && ' · partial history (fewer than 300 matched days in a tested year)'}</p>
    <h3 className="font-semibold">Value drivers · {unit(kind)}</h3>
    {result.drivers.map(row => <div key={row.label} className="text-sm"><div className="flex justify-between gap-4"><span>{row.label}</span><strong>{money(row.value)}</strong></div>
      <div className="mt-1 h-2 rounded bg-slate-800"><div className={'h-full rounded ' + (row.value < 0 ? 'bg-amber-400' : 'bg-teal-400')} style={{width: Math.abs(row.value)/max*100+'%'}} /></div></div>)}
    <p><strong>Tested range</strong> · {money(Math.min(...values))} to {money(Math.max(...values))} per {kind === 'BtM' ? 'year' : 'modelled day'}</p>
    <details><summary className="cursor-pointer">Scenario results</summary>{result.rows.map(row => <p key={row.label}>{row.label} · {money(row.value)}</p>)}</details>
    <div className="rounded-lg bg-sky-400/10 p-3"><h3 className="font-semibold">What to verify next</h3><p>{result.nextFact}</p></div>
    <p className="text-xs text-slate-400">{brief.basis}</p>
    <button className={secondary + ' print:hidden'} onClick={() => window.print()}>Print opportunity brief</button>
  </article>;
}

export default function OpportunityScreen({ study: currentStudy }: { study?: StudyPreview | null }) {
  const [upload, setUpload] = useState(false);
  const [kind, setKind] = useState<Kind>('Standalone BESS');
  const [name, setName] = useState('');
  const [numbers, setNumbers] = useState({load:'1000', pv:'1', power:'1', duration:'2', limit:'1', buy:'150', sell:'40', hurdle:'0'});
  const [source, setSource] = useState('Indicative assumptions');
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<Omit<Brief,'result'>>();
  const [selection, setSelection] = useState('');
  const [saved, setSaved] = useState<Brief[]>(() => {
    try { const data = JSON.parse(localStorage.getItem(storageKey) ?? '[]'); return Array.isArray(data) ? data.filter(b => b?.result?.drivers?.length && b.result.rows?.length) : []; } catch { return []; }
  });
  const job = useSolarJob<Result>();
  const current = job.result && pending ? {...pending, result:job.result} : undefined;
  const brief = saved.find(s => s.id === selection) ?? current;
  const btm = kind === 'BtM', hybrid = kind === 'PV + BESS';
  const linked = kind === 'Standalone BESS' && currentStudy?.preview.canRun &&
    currentStudy.preview.markets.length === 1 && currentStudy.preview.markets[0] === 'daa' &&
    currentStudy.preview.timezone === 'Europe/Prague' ? currentStudy : undefined;
  const sourceLabel = linked?.preview.desk ? [linked.preview.desk.zone, linked.preview.desk.start, '–', linked.preview.desk.end, '· revision', linked.preview.desk.revision].join(' ') : linked?.preview.files[0]?.filename;
  function input(key: keyof typeof numbers, label: string, min=0, max?: number) {
    return <NumberField label={label} value={numbers[key]} min={min} max={max} onChange={v => setNumbers({...numbers,[key]:v})} />;
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    setError('');
    if (!name.trim() || !Number.isInteger(Number(numbers.duration))) { setError('Enter an opportunity name and a whole number of storage hours.'); return; }
    setBusy(true);
    try {
      let studyId: string | undefined;
      let coverage = '';
      if (!btm) {
        const study = linked && !upload ? linked : file ? await validateStudy({daa:file}, 'Europe/Prague', 'auto') : null;
        if (!study) throw new Error('Choose a day-ahead price CSV.');
        if (!study.preview.canRun) throw new Error('Price validation found no usable complete days. Check the datetime and price columns.');
        studyId = study.studyId;
        coverage = (linked && !upload ? sourceLabel : file?.name) + ' · ' + study.preview.modelledDays + ' complete price days validated. ';
      }
      const basis = btm ? `Industrial rooftop PV · ${numbers.load} MWh/year · import/export tariffs ${numbers.buy}/${numbers.sell} €/MWh · three industrial proxy loads per weather year. Drivers are scenario medians.` :
        coverage + (hybrid ? 'Prague delivery days, hourly average day-ahead prices, known-price dispatch in energy steps of one eighth of rated MW × 1 h, empty battery at daily boundaries. Drivers are means over matched days. ' : 'Standalone sizing optimizer with native day-ahead products, perfect foresight, empty daily boundaries and no daily cycle cap. ') +
          (hybrid ? 'Fixed-tilt Czech PV, solar-only charging. Curtailment-only charging is valued first. Other export limits are separate comparisons.' : 'Bidirectional grid connection at rated battery power.');
      const snapshot = {id:crypto.randomUUID(), name:name.trim(), kind, hurdle:Number(numbers.hurdle),
        confidence:source + (btm ? ' · proxy load shapes' : hybrid ? ' · historical prices and proxy PV' : ' · historical price replay'),
        basis:basis + ` Battery ${numbers.power} MW × ${numbers.duration} h. ` + (btm || hybrid ? `PV ${numbers.pv} MWp, export limit ${numbers.limit} MW. ` : '') +
          '85% round-trip efficiency, €20/internal MWh discharged. Operating value before CAPEX and fixed OPEX.'};
      setPending(snapshot); setSelection('');
      await job.start('/api/screens', {kind, studyId, power:Number(numbers.power), duration:Number(numbers.duration), hurdle:Number(numbers.hurdle),
        ...((btm || hybrid) && {pv:Number(numbers.pv), limit:Number(numbers.limit)}),
        ...(btm && {load:Number(numbers.load), buy:Number(numbers.buy), sell:Number(numbers.sell)})});
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  function save() {
    if (!current) return;
    const updated = [...saved.filter(s => s.id !== current.id), current];
    try { localStorage.setItem(storageKey, JSON.stringify(updated)); setSaved(updated); setSelection(current.id); }
    catch { setError('Browser storage is unavailable. You can still print this brief.'); }
  }
  return <section className="space-y-5">
    <div><h2 className="text-2xl font-semibold">Opportunity screening</h2><p className="text-sm text-slate-400">Compare the operating value of storage against your minimum uplift.</p></div>
    <div className="grid gap-5 lg:grid-cols-2"><form onSubmit={submit} className={panel}><fieldset disabled={busy || job.busy} className="grid gap-3 sm:grid-cols-2">
      <label>Opportunity name<input className={field} required value={name} onChange={e=>setName(e.target.value)} /></label>
      <label>Project type<select className={field} value={kind} onChange={e=>{setKind(e.target.value as Kind);setNumbers({...numbers,hurdle:'0'});}}>{kinds.map(k=><option key={k}>{k}</option>)}</select></label>
      {input('power','Battery power (MW)',.001)}{input('duration','Storage duration (whole hours)',1,12)}
      {(btm || hybrid) && <>{input('pv','PV size (MWp)',.001)}{input('limit','Export limit (MW)')}</>}
      {btm ? <>{input('load','Annual site load (MWh)',.001)}{input('buy','Import tariff (€/MWh)')}{input('sell','Export tariff (€/MWh)')}</> :
        <>{linked && <label className="text-sm sm:col-span-2"><input type="checkbox" checked={!upload} onChange={e => setUpload(!e.target.checked)}/> Use standalone prices · {sourceLabel} · {linked.preview.modelledDays} days</label>}
        {(!linked || upload) && <div><label>Day-ahead CSV · datetime, price (€/MWh)<input className={field} required={!file} type="file" accept=".csv,text/csv" onChange={e=>{
          const f=e.target.files?.[0];if(f){setFile(f);void rememberFile('daa',f);}e.target.value='';
        }}/></label>{file&&<p>{file.name}</p>}<ReuseFile kind="daa" choose={setFile}/></div>}</>}
      {kind === 'Standalone BESS' && <p className="sm:col-span-2 text-sm text-slate-400">Uses the full day-ahead optimizer for this duration and one extra hour. Fixed 85% efficiency, €20/MWh wear, no daily cycle limit. Select a market and preview prices under Standalone BESS to reuse them here.</p>}
      {input('hurdle','Minimum battery uplift ('+unit(kind)+')')}
      <label>Basis of site inputs<select className={field} value={source} onChange={e=>setSource(e.target.value)}><option>Indicative assumptions</option><option>Client-confirmed inputs</option></select></label>
      <button className={action} type="submit">{busy || job.busy ? 'Screening…' : 'Screen opportunity'}</button>
    </fieldset><JobProgress state={job.state} busy={job.busy} unit="scenarios / days"/><ErrorMessage error={error || job.error}/></form>
    <div className="space-y-3">{brief && <Report brief={brief}/>}
      {current && brief?.id === current.id && !saved.some(s=>s.id===current.id) && <button className={action} onClick={save}>Save to portfolio</button>}
      {current && brief?.id !== current.id && <button className={secondary} onClick={()=>setSelection('')}>View latest run</button>}</div></div>
    <section className={panel}><h3 className="text-lg font-semibold">Portfolio shortlist</h3>
      {!saved.length && <p className="text-sm text-slate-400">Save completed screens to compare opportunities in this browser.</p>}
      {saved.slice().sort((a,b)=>a.kind.localeCompare(b.kind) || b.result.passing/b.result.rows.length-a.result.passing/a.result.rows.length).map(s=>
        <button key={s.id} onClick={()=>setSelection(s.id)} className="block w-full border-b border-white/10 py-3 text-left"><strong>{s.name}</strong> · {s.kind} · {s.result.strength}
        <span className="block text-xs text-slate-400">{s.result.passing}/{s.result.rows.length} above {money(s.hurdle)} per {s.kind==='BtM'?'year':'modelled day'} · {s.confidence}{s.result.minDaysPerYear != null && s.result.minDaysPerYear < 300 && ' · partial price history'}</span></button>)}</section>
  </section>;
}
