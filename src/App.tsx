import { useRef, useEffect, useState } from 'react';
import { BatteryCharging, ChartColumn, Play, X, AlertCircle, Save, SlidersHorizontal } from 'lucide-react';
import { ApiError, request, validateStudy } from './lib/api';
import { activeKey, useAnalysis } from './lib/useAnalysis';
import { durationRange } from './lib/workspace';
import { blank } from './lib/screen';
import {previewSearch} from './lib/autoSize';
import {SearchSetup} from './components/AutoSizing';
import type {SearchConfig, SearchInputs} from './types';
import StudyLibrary from './components/StudyLibrary';
import type { Snapshot } from './components/StudyLibrary';
import SizingResults from './components/SizingResults';
import SolarWorkspaces, {type Workspace} from './components/SolarWorkspaces';
import MarketPreview from './components/MarketPreview';
import ReserveSetup from './components/ReserveSetup';
import {ChargeLimits, ReservePrices} from './components/ReserveInsights';
import { markets, serviceLabels, type ReserveOptions, type Operation, type JointInfo } from './types';
import type { BessParameters, Market, SizingState, StudyPreview, DeskWindow } from './types';

const labels: Record<Market, string> = { daa: 'Day-ahead auction', ida: 'Intraday auction', idc: 'Intraday continuous (ID1)' };
const colors: Record<Market, string> = { daa: '#60a5fa', ida: '#2dd4bf', idc: '#fbbf24' };
const inputClass = 'w-full bg-slate-950 border border-white/15 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500';
const zones = { CZ: 'Czechia', 'DE-LU': 'Germany–Luxembourg', AT: 'Austria', PL: 'Poland', SK: 'Slovakia' };
const [year, month] = new Intl.DateTimeFormat('sv-SE', { timeZone:'Europe/Prague' }).format(new Date()).split('-').map(Number);
const iso = (m: number, d: number) => new Date(Date.UTC(year,m,d)).toISOString().slice(0,10);
const presets = [
  ['Last month', iso(month-2,1), iso(month-1,0)],
  ['Last 12 months', iso(month-13,1), iso(month-1,0)],
  [String(year-1), iso(-12,1), iso(0,0)]
];
const original:BessParameters={capacityMWh:4,maxPowerMW:1,roundtripEfficiency:.85,wearCostPerMWh:20,maxCyclesPerDay:null};
const initialSearch:SearchInputs={stepMW:1,budget:NaN,costs:{...blank,mode:'parametric'}};
const initial = {zone:'CZ', start:presets[0][1], end:presets[0][2]};

const defaults:Operation={minimum:0,maximum:100,target:50,carry:false};
const emptyOptions:ReserveOptions={services:[],source:'cz',calls:false,blockMinutes:240};

function App() {
  const [operation,operate]=useState(defaults);
  const [preview,showPreview]=useState<{id:string;info:JointInfo}>();
  const [options,setOptions]=useState(emptyOptions);
  const [uploads,setUploads]=useState<File[]>([]);
  const [replaceInputs,replace]=useState(false);
  function restoreOptions(config=emptyOptions){
    showPreview(undefined);setOptions(config);setUploads([]);replace(false);
  }
  const [workspace,go]=useState<Workspace>('standalone');
  const saveRef=useRef<(alternative?:typeof blank)=>void>(null);
  const [savedVersion,markSaved]=useState('');
  const [draft,setDraft]=useState(false);
  const [completed,setCompleted]=useState<StudyPreview|null>(null);
  const [pending,setPending]=useState<SizingState|null>(null);
  const [setup, setSetup] = useState(false);
  const [savedName, setSavedName] = useState('');
  const [frozen, setFrozen] = useState(false);
  const [linked, setLinked] = useState(true);
  const [period, setPeriod] = useState<DeskWindow>(initial);
  const [compare, setCompare] = useState(true);
  const [automatic,auto]=useState(false);
  const [search,configure]=useState<SearchInputs>(initialSearch);
  const [range,setRange]=useState([.5,8,.5]);
  const [sizes, setSizes] = useState('1, 2, 4');
  const [stopping, setStopping] = useState(false);
  const [files, setFiles] = useState<Partial<Record<Market, File>>>({});
  const [timezone, setTimezone] = useState('Europe/Prague');
  const [product, setProduct] = useState('auto');
  const [params, setParams] = useState<BessParameters>({ capacityMWh: 4, maxPowerMW: 1, roundtripEfficiency: .85, wearCostPerMWh: 20, maxCyclesPerDay: null });
  const [study, setStudy] = useState<StudyPreview | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [run, setRun] = useState<SizingState | null>(null);
  const analysis=useAnalysis(run,setRun,savedName);
  const [working, setWorking] = useState(true);
  const [error, setError] = useState('');
  const [pollError, setPollError] = useState('');
  const busy=working||runId!==null;
  const result = run?.status === 'completed' ? run.result : undefined;
  const joint=options.services.length>0;
  const reuse=!!(joint&&!replaceInputs&&study&&study.studyId===completed?.studyId&&result?.joint&&
    JSON.stringify(result.joint.config)===JSON.stringify(options));
  const inputs=preview?.info??(reuse?result?.joint:undefined);
  const unavailable=inputs&&inputs.config.services.some(k=>!inputs.coverage[k]);
  const standalone=study?study.preview.markets.join()==='daa':!files.ida&&!files.idc;
  const validOperation=!standalone||(operation.minimum>=0&&operation.maximum<=100&&operation.minimum<operation.maximum&&
    operation.target>=operation.minimum&&operation.target<=operation.maximum);
  const eligible=study?.preview.includedDates;
  const issue=!joint?'':params.maxPowerMW<1?'Reserve bids require at least 1 MW.':
    (study?study.preview.markets.join()!=='daa':files.ida||files.idc)?'Use day-ahead prices without intraday files.':
    eligible?.length&&Date.parse(eligible.at(-1)!)-Date.parse(eligible[0])>=366*86400000?'Choose up to 366 calendar days.':
    options.source==='cz'&&((linked?period.zone!=='CZ':timezone!=='Europe/Prague')||(eligible?.[0]??'9999')<'2025-09-04')?
      'Use Czech prices on the Prague calendar from 4 Sep 2025 or upload reserve CSVs.':
    options.source==='csv'&&!reuse&&!uploads.length?'Attach reserve CSV files.':'';
  const durations = compare ? sizes.split(',').map(Number).sort((a,b) => a-b) : [params.capacityMWh / params.maxPowerMW];
  const sweep=durationRange(range[0],range[1],range[2]);
  const plan=automatic?previewSearch(search,params.maxPowerMW,durations,joint):undefined;
  const count=plan?.tested??durations.length;
  const workload=count*(study?.preview.modelledDays??0);
  const validSizes = durations.length <= 24 && durations.every((h,i) => Number.isFinite(h) && h > 0 && (!i || h - durations[i-1] >= 1e-6));
  const validBattery = workload<=9500 && validSizes && (compare || (Number.isFinite(params.capacityMWh) && params.capacityMWh >= .01)) &&
    Number.isFinite(params.maxPowerMW) && params.maxPowerMW >= .01 &&
    Number.isFinite(params.roundtripEfficiency) && params.roundtripEfficiency >= .0001 && params.roundtripEfficiency <= 1 &&
    Number.isFinite(params.wearCostPerMWh) && params.wearCostPerMWh >= 0 &&
    (params.maxCyclesPerDay === null || (Number.isFinite(params.maxCyclesPerDay) && params.maxCyclesPerDay >= 0));

  const version=JSON.stringify([analysis.costs,result?.benchmark?.id,result?.reserve?.id,result?.tests?.map(t=>t.id)??[]]);
  const dirty=!!result&&(!savedName||version!==savedVersion);
  const protect=dirty||draft;
  function allowOpen(){
    return !protect||window.confirm('Replace this working study and discard unsaved changes? Cancel to return and save a copy.');
  }
  useEffect(()=>{
    if(!protect||busy||analysis.actions.running)return;
    const before=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue=true;};
    window.addEventListener('beforeunload',before);
    return ()=>window.removeEventListener('beforeunload',before);
  },[protect,busy,analysis.actions.running]);
  function create(){
    if(busy||analysis.actions.running){go('standalone');return;}
    if(!allowOpen())return;
    operate(defaults);restoreOptions();setCompleted(null);setRun(null);setPending(null);setSavedName('');setDraft(false);
    auto(false);configure(initialSearch);setSetup(false);setParams(original);setCompare(true);setSizes('1, 2, 4');
    setFiles({});setLinked(true);setPeriod(initial);setTimezone('Europe/Prague');setProduct('auto');
    go('standalone');analysis.reset();invalidate();setDraft(false);setWorking(true);
    request<{configured:boolean}>('/api/desk').then(async status=>{
      if(!status.configured){setLinked(false);return;}
      setStudy(await validateStudy({},'Europe/Prague','auto',initial));
    }).catch(e=>setError(e.message)).finally(()=>setWorking(false));
    window.scrollTo({top:0});
  }
  useEffect(() => {
    let disposed = false;
    const resume=sessionStorage.getItem(activeKey);
    if(resume){
      const {id,stress,costs,name}=JSON.parse(resume);
      request<Snapshot>('/api/sizing/'+id+'/resume').then(snapshot=>{
        if(disposed)return;
        restore({...snapshot,costs,name:name??''});
        if(stress){analysis.track(stress);markSaved('');}
        else setRunId(id);
      }).catch(e=>{if(!disposed){sessionStorage.removeItem(activeKey);setError(e.message);}})
        .finally(()=>{if(!disposed)setWorking(false);});
      return ()=>{disposed=true;};
    }
    request<{configured: boolean}>('/api/desk').then(async status => {
      if (disposed) return;
      if (!status.configured) { setLinked(false); return; }
      const preview = await validateStudy({}, 'Europe/Prague', 'auto', initial);
      if (!disposed) setStudy(preview);
    }).catch(e => { if (!disposed) setError(e.message); }).finally(() => { if (!disposed) setWorking(false); });
    return () => { disposed = true; };
  // Only resume the job that was active on page load.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  function restoreSizes(batteries:BessParameters[],config?:SearchConfig){
    auto(!!config);
    if(config){
      configure({stepMW:config.stepMW,budget:config.budget,costs:config.costs});
      setParams({...batteries[0],maxPowerMW:config.limitMW,capacityMWh:config.limitMW*config.durations[0]});
      setCompare(true);
      setSizes(config.durations.join(', '));
    }else{
      configure(initialSearch);
      setParams(batteries[0]);setCompare(batteries.length>1);
      setSizes(batteries.map(b=>b.capacityMWh/b.maxPowerMW).join(', '));
    }
  }
  function editInputs(){
    if(!draft&&automatic&&analysis.costs.mode==='parametric')
      configure({...search,costs:{...analysis.costs,offers:[]}});
    setSetup(true);window.scrollTo({top:0});
  }
  function restore(snapshot:Snapshot) {
    const {study,batteries,run,name} = snapshot;
    operate(run.result?.operation??snapshot.operation??(run.result?.joint?defaults:{...defaults,target:0}));
    restoreOptions(run.result?.joint?.config??snapshot.options);
    go('standalone');setDraft(false);setCompleted(study);
    markSaved(JSON.stringify([snapshot.costs??blank,run.result?.benchmark?.id,run.result?.reserve?.id,run.result?.tests?.map(t=>t.id)??[]]));
    setError('');setPollError('');setStopping(false);setPending(null);analysis.reset();analysis.change(snapshot.costs??blank);setFrozen(true);setSetup(false);setSavedName(name);
    setStudy(study); setRun(run); setFiles({});
    const desk=study.preview.desk;
    setLinked(!!desk);
    if (desk) setPeriod({zone:desk.zone,start:desk.start,end:desk.end});
    setTimezone(study.preview.timezone);setProduct(study.preview.dayAheadProduct);
    restoreSizes(batteries,run.result?.search??snapshot.search);
    window.scrollTo({top:0});
  }
  function invalidate() { showPreview(undefined);setFrozen(false); setStudy(null); resetRun(); }
  function resetRun() {
    analysis.dismiss();setStopping(false);setPollError('');setError('');
    if(result)setDraft(true);
  }
  function revert(){
    if(!completed||!result)return;
    const batteries=result.scenarios.map(s=>s.battery);
    if(!batteries.length)return;
    operate(result.operation??(result.joint?defaults:{...defaults,target:0}));
    restoreOptions(result.joint?.config);setStudy(completed);setLinked(!!completed.preview.desk);
    if(completed.preview.desk)setPeriod(completed.preview.desk);
    setFrozen(true);setFiles({});restoreSizes(batteries,result.search);
    setTimezone(completed.preview.timezone);setProduct(completed.preview.dayAheadProduct);
    setDraft(false);setError('');setSetup(false);
  }
  function changeFile(market: Market, file?: File) {
    invalidate(); setFiles(old => { const next = { ...old }; if (file) next[market] = file; else delete next[market]; return next; });
  }
  function changeBattery(key: keyof BessParameters, value: number | null) { resetRun(); setParams(old => ({ ...old, [key]: value })); }
  async function validate() {
    invalidate(); setWorking(true);
    try { setStudy(await (linked ? validateStudy(files, 'Europe/Prague', 'auto', period) : validateStudy(files, timezone, product))); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setWorking(false); }
  }
  async function calculate(checkOnly=false) {
    if (!study || !validBattery || (!checkOnly&&plan?.error)) return;
    if(!checkOnly&&dirty&&!window.confirm('A successful run will replace the current unsaved results. Continue?'))return;
    setPending(null);setError('');setPollError('');setStopping(false);setWorking(true);
    try {
      const body={studyId:study.studyId,durations,search:automatic&&!checkOnly?search:undefined,operation:standalone?operation:undefined,battery:compare?{...params,capacityMWh:durations[0]*params.maxPowerMW}:params};
      const form=new FormData();
      if(joint){
        const reuseRun=checkOnly?undefined:preview?.id??(reuse?run?.runId:undefined);
        form.append('config',JSON.stringify({...body,options,reuseRun}));
        if(!reuseRun&&options.source==='csv') uploads.forEach(f=>form.append('files',f));
      }
      const response=await request<{runId:string}>(joint?'/api/sizing/reserves'+(checkOnly?'?preview=true':''):'/api/sizing',joint?
        {method:'POST',body:form}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      if(!checkOnly)sessionStorage.setItem(activeKey,JSON.stringify({id:response.runId,costs:automatic?search.costs:analysis.costs}));
      setRunId(response.runId);
    }
    catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      if (e instanceof ApiError && e.status === 404) {
        if(preview)showPreview(undefined); else setStudy(null);
      }
    } finally { setWorking(false); }
  }
  useEffect(() => {
    if (!runId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let disposed = false;
    async function poll() {
      try {
        const state = await request<SizingState>('/api/runs/' + runId, {signal:controller.signal});
        if (disposed) return;
        if(state.status==='completed'||state.status==='failed')sessionStorage.removeItem(activeKey);
        setPending(state); setPollError('');
        if(state.status==='completed'||state.status==='failed')setRunId(null);
        if(state.status==='completed'&&state.kind==='reserve-preview'){
          if(state.result?.joint)showPreview({id:state.runId,info:state.result.joint});
          return;
        }
        if(state.status==='completed'){
          if(result&&(state.result?.cancelled||state.result?.scenarios.some(s=>s.error))){
            setError('The replacement was incomplete. Your previous results are still available. '+(state.result.scenarios.find(s=>s.error)?.error??''));return;
          }
          if(state.result?.cancelled&&!state.result.scenarios.length){setSetup(true);setError('Stopped before a complete comparison was available.');return;}
          if(state.result?.search)analysis.change(state.result.search.costs);
          else if(analysis.costs.offers?.length)analysis.change({...analysis.costs,offers:[]});
          if(state.result?.joint)restoreOptions(state.result.joint.config);
          setRun(state);setCompleted(study);analysis.changeMonth('');setSavedName('');setDraft(false);
        }
        if (state.status === 'completed') { setSetup(false); window.scrollTo({top:0}); }
        if (state.status === 'failed') setError(state.error || 'Calculation failed.');
        if (state.status === 'queued' || state.status === 'running') timer = setTimeout(poll, 600);
      } catch (e) {
        if (disposed) return;
        const message = e instanceof Error ? e.message : String(e);
        if (e instanceof ApiError && e.status === 404) {
          sessionStorage.removeItem(activeKey);setError(message); setStudy(null);setRunId(null);setPending(null);
        } else {
          setPollError(`${message} Retrying status in 5 seconds.`);
          timer = setTimeout(poll, 5000);
        }
      }
    }
    void poll();
    return () => { disposed = true; controller.abort(); clearTimeout(timer); };
  // Submitted inputs are frozen until this job finishes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId]);

  const showResults=!!(result && !setup && completed);
  const hasData=!!result?.scenarios.some(s=>!s.error);
  const visibleStudy=showResults?completed:study;
  const coverage=visibleStudy?.preview;
  const dates=coverage ? [...coverage.includedDates,...coverage.excludedDates.map(d=>d.date)].sort() : [];
  const title=coverage?.desk ? zones[coverage.desk.zone as keyof typeof zones] : 'CSV';
  const dateRange=dates.length ? dates[0]+' – '+dates[dates.length-1] : '';
  return <SolarWorkspaces study={visibleStudy} workspace={workspace} go={go} create={create}
    library={<StudyLibrary disabled={busy||analysis.actions.running} canSave={analysis.valid} costs={analysis.costs} saveRef={saveRef}
      allowOpen={allowOpen} runId={showResults&&hasData?run?.runId:undefined} name={savedName||title+' '+dateRange}
      onOpen={restore} onSave={name=>{setSavedName(name);markSaved(version);}}/>}>
    <main className="flex-study max-w-[1440px] mx-auto px-4 sm:px-7 py-5">
      <div className="study-heading">
        <div>
          <h1>{showResults ? savedName || title+' · Battery sizing' : 'Battery sizing'}</h1>
          {showResults && coverage ? <p className="sub">{title} · {dateRange} · {[...coverage.markets.map(m=>labels[m]),...(result?.joint?.config.services.map(k=>serviceLabels[k])??[])].join(' · ')} · {coverage.modelledDays}/{dates.length} days · Historical simulation</p> :
          <p className="sub">Find a size within budget, compare durations or model a single battery.</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {showResults&&!hasData&&<button className="outline-action" onClick={()=>setSetup(true)}>Edit inputs</button>}
          {showResults&&hasData&&<>
            <span className="save-state">{dirty?'Unsaved changes':'Saved'}{draft?' · Inputs edited':''}</span>
            <button className="outline-action" disabled={analysis.actions.running||!analysis.valid} onClick={()=>saveRef.current?.()}><Save size={15}/>Save copy</button>
            <button className="outline-action" disabled={analysis.actions.running} onClick={editInputs}><SlidersHorizontal size={15}/>{draft?'Review draft':'Edit inputs'}</button>
          </>}
          {result&&setup&&<button className="primary-action" disabled={busy} onClick={()=>setSetup(false)}>Back to results</button>}
        </div>
      </div>
      {showResults && (analysis.message||analysis.error||!analysis.valid) && <div className="analysis-status row-line" role="status">
        <span>{!analysis.valid?'Correct project inputs in Investment to save or export.':analysis.error||analysis.message}</span>
        {analysis.actions.running?<button className="text-action" onClick={analysis.cancel}>Stop calculation</button>:
          analysis.valid&&<button aria-label="Dismiss update" onClick={analysis.dismiss}><X size={15}/></button>}
      </div>}
      {showResults&&draft&&<div className="notice">Showing the last completed run. Draft technical inputs have not been calculated.</div>}
      {result&&run&&completed&&<div hidden={!showResults}><SizingResults key={run.runId} run={run} study={completed} analysis={analysis} alternative={v=>saveRef.current?.(v)}/></div>}
      <div hidden={showResults}>
      {result && setup && <div className="notice row-line">Working draft · The last result stays available until a replacement succeeds.
        {draft&&<button className="outline-action" disabled={busy} onClick={revert}>Discard draft</button>}</div>}
      <div className="grid gap-5 lg:grid-cols-[330px_minmax(0,1fr)] xl:grid-cols-[360px_minmax(0,1fr)]">
        <aside className="space-y-4 min-w-0">
          <section className="size-panel">
            <h2 className="font-semibold flex items-center gap-2 mb-4"><ChartColumn size={18} className="text-sky-300"/>Market prices</h2>
            <ReserveSetup options={options} change={v=>{resetRun();showPreview(undefined);setOptions(v);}} files={uploads}
              upload={v=>{resetRun();showPreview(undefined);setUploads(v);replace(true);}} busy={busy} reuse={reuse}
              refresh={()=>{resetRun();replace(true);}} issue={issue}/>
            {frozen && study ? <div className="space-y-3">
              <strong>{title} · Saved prices</strong><p className="sub">{dateRange} · {study.preview.markets.join(' + ').toUpperCase()}</p>
              <p className="sub">Recalculate with these frozen inputs, or select new prices. Reattach any optional CSV files when changing prices.</p>
              <button className="outline-action" disabled={busy} onClick={invalidate}>Change price source</button>
            </div> : <fieldset disabled={busy} className="space-y-3 disabled:opacity-60 min-w-0">
              <div className="flex gap-2">{[true,false].map(desk => <button key={String(desk)} className="size-chip" aria-pressed={desk===linked} onClick={() => {
                if (desk===linked) return;
                invalidate(); setLinked(desk); setFiles({});
              }}>{desk ? 'Market Desk' : 'Upload CSV'}</button>)}</div>
              {linked && <>
                <label className="block text-sm text-slate-300">Day-ahead bidding zone
                  <select className={inputClass+' mt-1.5'} value={period.zone} onChange={e => { invalidate(); setPeriod({...period,zone:e.target.value}); }}>
                    {Object.entries(zones).map(([key,name]) => <option value={key} key={key}>{name} · {key}</option>)}
                  </select>
                </label>
                <div className="grid grid-cols-2 gap-2">{(['start','end'] as const).map(key => <label className="text-sm text-slate-300 min-w-0" key={key}>{key === 'start' ? 'From' : 'Through'}
                  <input type="date" min="2016-01-01" className="size-date mt-1.5 w-full text-sm" value={period[key]} onChange={e => {
                    invalidate(); setPeriod({...period, [key]:e.target.value});
                  }}/>
                </label>)}</div>
                <div className="flex flex-wrap gap-1">{presets.map(([label,start,end]) => <button key={label} className="size-chip" aria-pressed={period.start===start && period.end===end} onClick={() => {
                  invalidate(); setPeriod({...period,start,end});
                }}>{label}</button>)}</div>
              </>}
              <details open={!linked}>
                <summary className="text-sm text-sky-300 cursor-pointer">{linked ? 'Optional intraday CSV' : 'Market files'}</summary>
                <div className="space-y-3 mt-3">
                  <p className="text-xs text-slate-400">Use the same zone and EUR/MWh. Columns <code>datetime,price</code>. Intraday requires 15-minute products. Only common days qualify.</p>
            {markets.filter(m => !linked || m !== 'daa').map(m => <div key={m} className="rounded-lg border border-white/15 bg-black/20 p-3">
              <div className="flex items-center justify-between gap-2 mb-2"><label htmlFor={`file-${m}`} className="text-sm font-medium" style={{ color: colors[m] }}>{labels[m]}</label>
                {files[m] && <button type="button" aria-label={`Remove ${labels[m]} file`} title="Remove file" onClick={() => changeFile(m)} className="text-slate-400 hover:text-white"><X size={16} /></button>}
              </div>
              <input key={files[m]?.name ?? 'empty'} id={`file-${m}`} type="file" accept=".csv,text/csv" className="w-full text-xs text-slate-400 file:mr-2 file:rounded file:border-0 file:bg-white/10 file:px-2 file:py-1.5 file:text-slate-200"
                onChange={e => { const f = e.target.files?.[0]; if (f) changeFile(m, f); }} />
              {files[m] && <p className="text-xs text-emerald-300 mt-2 break-all">{files[m]!.name}</p>}
              <a href={`/examples/${m}.csv`} download className="text-xs text-blue-300 hover:underline mt-2 inline-block">Download {m.toUpperCase()} example / template</a>
            </div>)}
            {!linked && <label className="block text-sm text-slate-300">Study timezone
              <input className={`${inputClass} mt-1.5`} list="timezones" value={timezone} onChange={e => { invalidate(); setTimezone(e.target.value); }} />
              <datalist id="timezones">{['Europe/Prague', 'Europe/Berlin', 'Europe/Paris', 'Europe/London', 'UTC'].map(z => <option key={z} value={z} />)}</datalist>
            </label>}
            {!linked && files.daa && <label className="block text-sm text-slate-300">Day-ahead delivery product
              <select className={`${inputClass} mt-1.5`} value={product} onChange={e => { invalidate(); setProduct(e.target.value); }}>
                <option value="auto">Auto: use each day’s file cadence</option><option value="60">Hourly (including repeated quarters)</option><option value="15">15 minutes</option>
              </select>
            </label>}
                </div>
              </details>
              <button onClick={() => void validate()} disabled={linked ? !period.start || !period.end || period.start > period.end : !Object.keys(files).length}
                className="w-full rounded-md bg-white/10 hover:bg-white/15 py-2.5 text-sm disabled:opacity-40">{working && !study ? 'Loading…' : study ? 'Refresh price preview' : 'Preview prices & coverage'}</button>
            </fieldset>}
          </section>
          <section className="size-panel">
            <h2 className="font-semibold flex gap-2 items-center mb-4"><BatteryCharging size={19} className="text-sky-300"/>Battery settings</h2>
          <fieldset disabled={busy} className="space-y-4 disabled:opacity-60">
            <div className="flex flex-wrap gap-2">
              <button className="size-chip" aria-pressed={compare&&!automatic} onClick={()=>{resetRun();auto(false);setCompare(true);}}>Compare sizes</button>
              <button className="size-chip" aria-pressed={!compare} onClick={()=>{resetRun();auto(false);setCompare(false);}}>Single battery</button>
              <button className="size-chip" aria-pressed={automatic} onClick={()=>{
                if(automatic)return;
                resetRun();setCompare(true);auto(true);
                if(sizes==='1, 2, 4')setSizes('1, 2, 3, 4');
                if(search===initialSearch)configure({...search,
                  stepMW:joint?1:Math.max(.01,Math.min(1,params.maxPowerMW/4)),
                  costs:analysis.costs.mode==='parametric'?{...analysis.costs,offers:[]}:initialSearch.costs});
              }}>Auto size</button>
            </div>
            {compare&&<details className="range-form"><summary>Generate a duration range</summary>
              <div className="grid grid-cols-3 gap-2 my-3">{['From h','To h','Step h'].map((label,i)=><label key={label}>{label}
                <input className="w-full mt-1" type="number" step="any" min={0} value={Number.isFinite(range[i])?range[i]:''}
                  onChange={e=>setRange(range.map((v,j)=>i===j?e.target.valueAsNumber:v))}/></label>)}</div>
              <button className="outline-action" disabled={!sweep.length} onClick={()=>{resetRun();setSizes(sweep.join(', '));}}>
                {sweep.length?'Use '+sweep.length+' sizes':'Use an exact step and up to 24 sizes'}</button>
            </details>}
            {compare && <label className="block text-sm text-slate-300">Durations in hours
              <input className={inputClass + ' mt-1.5'} value={sizes} onChange={e => { resetRun(); setSizes(e.target.value); }}/>
              <span className="block mt-1 text-xs text-slate-400">{validSizes && Number.isFinite(params.maxPowerMW) ? durations.map(h => Number((h * params.maxPowerMW).toFixed(4))).join(' / ') + (automatic?' MWh at the grid limit':' MWh at common power') : 'Enter 1–24 distinct positive hours separated by commas.'}</span>
            </label>}
            {([
              ['capacityMWh', 'Usable capacity (MWh)', .01, undefined, .1],
              ['maxPowerMW', automatic?'Grid limit (MW)':'Grid-side power (MW)', .01, undefined, .1],
              ['roundtripEfficiency', 'Round-trip efficiency (%)', .01, 100, 1],
              ['wearCostPerMWh', 'Wear cost (EUR / internal discharged MWh)', 0, undefined, 1],
            ] as const).filter(([key]) => !compare || key !== 'capacityMWh').map(([key, label, min, max, step]) => <label key={key} className="block text-sm text-slate-300">
              {label}<input className={`${inputClass} mt-1.5`} type="number" min={min} max={max} step={step}
                value={Number.isNaN(params[key]) ? '' : key === 'roundtripEfficiency' ? Number((params[key] * 100).toPrecision(12)) : params[key]}
                onChange={e => changeBattery(key, e.target.valueAsNumber / (key === 'roundtripEfficiency' ? 100 : 1))} />
              {(!Number.isFinite(params[key])||params[key]<min/(key==='roundtripEfficiency'?100:1)||(max&&params[key]>1))&&<span role="alert" className="block text-xs mt-1">{key==='roundtripEfficiency'?'Enter an efficiency above 0 and up to 100%.':key==='wearCostPerMWh'?'Enter a wear cost of zero or more.':'Enter a positive value.'}</span>}
            </label>)}
            {automatic&&<SearchSetup value={search} change={next=>{resetRun();configure(next);}}/>}
            {plan&&(plan.error?<p role="alert">{plan.error}</p>:<p className="sub">{count} of {plan.total} sizes within budget. {plan.total===durations.length&&'Only one power level. Increase the grid limit or reduce the step for a wider search.'}</p>)}
            <p className="sub">Duration uses internal usable MWh ÷ grid MW. AC delivery uses the charge window and discharge efficiency.</p>
            {validSizes&&study&&<p className="sub" role={workload>9500?'alert':undefined}>{workload.toLocaleString()} of 9,500 battery-days. {workload>9500?'Reduce sizes or shorten the detailed study. Use Market history for longer runs.':''}</p>}
            {analysis.costs.offers?.length?<p className="notice">A new physical calculation clears supplier offers. Save a copy first.</p>:null}
            <p className="text-xs text-slate-400 leading-relaxed">The selected wear cost influences dispatch and applies per internal discharged MWh. Calibrate it to the battery; zero disables the wear penalty.</p>
            <details className="text-sm text-slate-300"><summary className="cursor-pointer">Optional contractual cycle limit</summary>
              <label className="block mt-3">Maximum equivalent full cycles / day
                <input aria-label="Optional maximum cycles per day" className={`${inputClass} mt-1.5`} type="number" min={0} step={.1} placeholder="No additional cap"
                  value={params.maxCyclesPerDay === null || Number.isNaN(params.maxCyclesPerDay) ? '' : params.maxCyclesPerDay}
                  onChange={e => changeBattery('maxCyclesPerDay', e.target.value === '' ? null : e.target.valueAsNumber)} />
              </label><p className="text-xs text-slate-400 mt-2">Leave blank unless a warranty or agreement requires a daily limit. Capacity, power and energy-balance limits always apply.</p>
            </details>
          </fieldset>
          {standalone?<ChargeLimits value={operation} disabled={busy} valid={validOperation} change={v=>{resetRun();operate(v);}}/>:
            <p className="sub mt-3">Sequential intraday studies start and end each day empty.</p>}
          {params.maxCyclesPerDay!==null&&params.maxCyclesPerDay<0&&<p role="alert">Daily cycle limit must be zero or more.</p>}
          </section>
        </aside>
        <div className="min-w-0 space-y-4">
          {error && <div role="alert" className="rounded-xl p-4 flex gap-2 text-rose-200 bg-rose-500/10"><AlertCircle size={19}/>{error}</div>}
          {study?.preview.canRun && <section className="size-panel">
            <div className="flex gap-3 justify-between items-center flex-wrap">
              <div><h2 className="font-semibold">{validBattery ? (automatic?'Up to ':'')+params.maxPowerMW + ' MW · ' + durations.map(h => +h.toFixed(4) + ' h').join(' / ') : 'Check battery settings'}</h2>
                <p className="text-sm text-slate-400 mt-1">{study.preview.desk && study.preview.desk.zone + " · "}{study.preview.modelledDays} eligible {study.preview.modelledDays===1?'day':'days'}{validBattery&&<> · {+(params.roundtripEfficiency*100).toFixed(2)}% efficiency · €{params.wearCostPerMWh}/MWh wear</>}</p>
              </div>
              <div className="flex flex-wrap gap-2">
              {joint&&!reuse&&<button className="outline-action" disabled={busy||!validBattery||!validOperation||!!issue}
                onClick={()=>void calculate(true)}>{preview?'Refresh reserve prices':'Preview reserve prices'}</button>}
              <button onClick={() => void calculate()} disabled={busy || !validBattery || !validOperation || !!issue || unavailable || !!plan?.error} className="primary-action">
                <Play size={16}/>{busy ? 'Calculating…' : automatic ? 'Find best size' : compare ? 'Run comparison' : 'Run optimization'}
              </button>
              </div>
            </div>
            {plan&&<p className="sub mt-2">{plan.error||count+' affordable sizes · '+(search.costs.illustrative?'illustrative costs':'user costs')}</p>}
            {joint&&<p className="sub mt-2">Day-ahead + {options.services.map(k=>serviceLabels[k]).join(' · ')} · {options.calls&&options.services.some(k=>k!=='fcr')?'With activation':'Capacity only'}</p>}
            {study.preview.excludedDays > 0 && <p className="text-sm text-amber-200 mt-2">{study.preview.excludedDays} excluded days · see coverage below</p>}
            {busy && runId && <div aria-live="polite" className="mt-4 text-sm">
              <progress className="w-full accent-sky-400" max={pending?.total || 1} value={pending?.completed || 0}/>
              <span>{pending?.scenario ? 'Size ' + pending.scenario + ' of ' + count + ' · ' + pending.currentDate + ' · ' + pending.completed + ' / ' + pending.total + ' scenario-days' : pending?.currentDate || 'Starting…'}</span>
              <button className="ml-3 text-sky-300" disabled={stopping} onClick={() => {
                setStopping(true); request('/api/sizing/' + runId + '/cancel',{method:'POST'}).catch(e => { setError(e.message); setStopping(false); });
              }}>{stopping ? 'Stopping…' : 'Cancel'}</button>
              {pollError && <p className="text-amber-200">{pollError}</p>}
            </div>}
          </section>}
          {inputs&&<ReservePrices key={preview?.id??run?.runId} info={inputs}/>}
          {study && <MarketPreview key={study.studyId} study={study} compact={!!result}/>}

          {!study && !error && <div className="size-panel text-slate-400">{working ? 'Checking available market data…' : 'Preview prices to check eligible days, then run one battery or compare durations.'}</div>}
          <p className="text-xs text-slate-500">Adapted <a href="https://github.com/FlexPwr/bess-optimizer" className="text-sky-300">FlexPwr optimizer</a></p>
        </div>
      </div>
      </div>
      <footer className="study-note">Perfect foresight · The separate Reserves backtest uses a daily 50% target. Margins exclude trading fees and capital costs. The Investment tab uses your project assumptions. Save a copy before leaving. Unsaved runs expire after one hour.</footer>
    </main>
  </SolarWorkspaces>;
}
export default App;
