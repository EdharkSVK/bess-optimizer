import {rememberPeriod} from './lib/datasets';
import {DatasetNotice,ReusePeriod} from './components/Datasets';
import {Sources,offline} from './lib/sources';
import type {SaveSolar,SolarKind,SolarSnapshot} from './lib/solar';
import { useRef, useEffect, useState } from 'react';
import { BatteryCharging, Play, X, Save, SlidersHorizontal, ArrowRight, Check, ChevronLeft } from 'lucide-react';
import { ApiError, request, validateStudy } from './lib/api';
import { activeKey, useAnalysis } from './lib/useAnalysis';
import { durationRange } from './lib/workspace';
import {blank,fields,money,validCosts} from './lib/screen';
import {previewSearch} from './lib/autoSize';
import {draftKey,lastKey,estimate,readSetup,saveSetup,type SetupDraft,type Assumptions} from './lib/setup';
import {SearchSetup} from './components/AutoSizing';
import type {SearchConfig, SearchInputs} from './types';
import StudyLibrary from './components/StudyLibrary';
import type { Snapshot } from './components/StudyLibrary';
import SizingResults from './components/SizingResults';
import SolarWorkspaces, {type Workspace} from './components/SolarWorkspaces';
import MarketPreview from './components/MarketPreview';
import ReserveSetup,{DatasetRow,type ReserveFiles} from './components/ReserveSetup';
import {ChargeLimits} from './components/ReserveInsights';
import { markets, serviceLabels, marketLabels, marketColors, type ReserveOptions, type Operation, type JointInfo } from './types';
import type { BessParameters, Market, SizingState, StudyPreview, DeskWindow } from './types';

const steps=['Markets','Battery','Investment','Calculate'];
const labels=marketLabels;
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
const emptyOptions:ReserveOptions={services:[],source:'csv',calls:false,blockMinutes:240};

function App() {
  const [sources,connect]=useState(offline);
  const solarSave=useRef<((value:SaveSolar)=>void)|null>(null);
  const guards=useRef<Partial<Record<SolarKind,()=>boolean>>>({});
  const [sessions,setSessions]=useState<Partial<Record<SolarKind,{id:number;value?:SolarSnapshot}>>>({});
  function showSolar(kind:SolarKind,value?:SolarSnapshot){
    if(!value&&guards.current[kind]?.()===false)return;
    if(!value)saveSetup('flexoptima.v16.'+kind);
    setSessions(old=>({...old,[kind]:{id:(old[kind]?.id??0)+1,value}}));
    go(kind);window.scrollTo({top:0});
  }
  const [step,move]=useState(0);
  const [withCosts,includeCosts]=useState(false);
  const [priceFiles,setPriceFiles]=useState<ReserveFiles>({});
  const [savedDraft,remember]=useState(()=>readSetup<SetupDraft>(draftKey));
  const [last,rememberLast]=useState(()=>readSetup<Assumptions>(lastKey));
  const [missing,requireFiles]=useState<string[]>([]);
  const [restoredIntervals,setIntervals]=useState<SetupDraft['intervals']>();
  const [saving,setSaving]=useState(false);
  const [storageOK,enableStorage]=useState(true);
  const [started,startClock]=useState(0);
  const [operation,operate]=useState(defaults);
  const [preview,showPreview]=useState<{id:string;info:JointInfo}>();
  const [options,setOptions]=useState(emptyOptions);
  const [uploads,setUploads]=useState<File[]>([]);
  const [replaceInputs,replace]=useState(false);
  function restoreOptions(config=emptyOptions){
    showPreview(undefined);setOptions(config);setUploads([]);setPriceFiles({});replace(false);setIntervals(undefined);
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
    result.joint.config.source===options.source&&result.joint.config.calls===options.calls&&
    result.joint.config.blockMinutes===options.blockMinutes&&options.services.every(k=>result.joint!.config.services.includes(k)));
  const savedInput=reuse?result?.joint:undefined;
  const inputs=preview?.info??(savedInput?{...savedInput,config:options}:undefined);
  const unavailable=inputs&&inputs.config.services.some(k=>!inputs.coverage[k]);
  const standalone=study?study.preview.markets.join()==='daa':!files.ida&&!files.idc;
  const validOperation=!standalone||(operation.minimum>=0&&operation.maximum<=100&&operation.minimum<operation.maximum&&
    operation.target>=operation.minimum&&operation.target<=operation.maximum);
  const eligible=study?.preview.includedDates;
  const issue=!joint?'':
    (study?study.preview.markets.join()!=='daa':files.ida||files.idc)?'Use day-ahead prices without intraday files.':
    eligible?.length&&Date.parse(eligible.at(-1)!)-Date.parse(eligible[0])>=366*86400000?'Choose up to 366 calendar days.':
    options.source==='cz'&&((linked?period.zone!=='CZ':timezone!=='Europe/Prague')||(eligible?.[0]??'9999')<'2025-09-04')?
      'Use Czech prices on the Prague calendar from 4 Sep 2025 or upload reserve CSVs.':
    options.source==='csv'&&!reuse&&!uploads.length&&options.services.some(k=>!priceFiles[k])?'Attach the selected reserve files.':'';
  const durations = compare ? sizes.split(',').map(Number).sort((a,b) => a-b) : [params.capacityMWh / params.maxPowerMW];
  const sweep=durationRange(range[0],range[1],range[2]);
  const plan=automatic?previewSearch(search,params.maxPowerMW,durations,joint):undefined;
  const count=plan?.tested??durations.length;
  const adaptive=automatic&&search.adaptive;
  const workload=(count+(adaptive?(search.powerBlockKW?16:14):0))*(study?.preview.modelledDays??0);
  const validSizes = durations.length <= 24 && durations.every((h,i) => Number.isFinite(h) && h > 0 && (!i || h - durations[i-1] >= 1e-6));
  const validBattery = (adaptive?(study?.preview.modelledDays??0)<=4750:workload<=9500) && validSizes && (compare || (Number.isFinite(params.capacityMWh) && params.capacityMWh >= .01)) &&
    Number.isFinite(params.maxPowerMW) && params.maxPowerMW >= .01 &&
    Number.isFinite(params.roundtripEfficiency) && params.roundtripEfficiency >= .0001 && params.roundtripEfficiency <= 1 &&
    Number.isFinite(params.wearCostPerMWh) && params.wearCostPerMWh >= 0 &&
    (params.maxCyclesPerDay === null || (Number.isFinite(params.maxCyclesPerDay) && params.maxCyclesPerDay >= 0));

  const terms=automatic||withCosts?search.costs:blank;
  const validTerms=validCosts(terms)&&(!(automatic||withCosts)||fields.every(([k])=>k==='variable'||terms[k]!=null));
  const attached=[...Object.keys(files),...Object.keys(priceFiles),...(uploads.length?['combined']:[])];
  const needed=missing.filter(k=>!attached.includes(k));
  const assumptions={params,operation,search,sizes,automatic,compare,withCosts};
  const formDraft:SetupDraft={...assumptions,step,linked,period,timezone,product,options,
    intervals:{...restoredIntervals,...Object.fromEntries(Object.entries(priceFiles).map(([k,v])=>[k,v.minutes]))},
    required:[...new Set([...needed,...attached,...(frozen&&study&&!linked?study.preview.markets:[]),
      ...(reuse&&options.source==='csv'&&!uploads.length?options.services:[])])]};
  const serializedDraft=JSON.stringify(formDraft,(_,v)=>typeof v==='number'&&!Number.isFinite(v)?'__missing_number__':v);
  const showingForm=!result||setup;
  useEffect(()=>{
    if(!showingForm||!saving||busy)return;
    try{localStorage.setItem(draftKey,serializedDraft);}catch{queueMicrotask(()=>enableStorage(false));}
  },[serializedDraft,showingForm,saving,busy]);
  function navigate(i:number){move(i);window.scrollTo({top:0});}
  function applySettings(a:Assumptions){
    resetRun();setParams(a.params);operate(a.operation);setCompare(a.compare);auto(a.automatic);
    setSizes(a.sizes);includeCosts(a.withCosts);configure(a.search);
  }
  function restoreDraft(d:SetupDraft){
    invalidate();applySettings(d);restoreOptions(d.options.source==='csv'?{...d.options,services:[]}:d.options);setIntervals(d.intervals);
    setFiles({});requireFiles(d.required);setLinked(d.linked&&sources.configured);setPeriod(d.period);
    setTimezone(d.timezone);setProduct(d.product);remember(undefined);navigate(0);
  }
  function finishDraft(){
    setSaving(false);remember(undefined);saveSetup(draftKey);requireFiles([]);setIntervals(undefined);move(0);
  }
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
    finishDraft();includeCosts(false);operate(defaults);restoreOptions();setCompleted(null);setRun(null);setPending(null);setSavedName('');setDraft(false);
    auto(false);configure(initialSearch);setSetup(false);setParams(original);setCompare(true);setSizes('1, 2, 4');
    setFiles({});setLinked(true);setPeriod(initial);setTimezone('Europe/Prague');setProduct('auto');
    go('standalone');analysis.reset();invalidate();setSaving(false);setDraft(false);setWorking(true);
    request<typeof offline>('/api/desk').then(async status=>{
      connect(status);
      if(!status.configured){setLinked(false);setOptions({...emptyOptions,source:'csv'});return;}
      setStudy(await validateStudy({},'Europe/Prague','auto',initial));
    }).catch(e=>setError(e.message)).finally(()=>setWorking(false));
    window.scrollTo({top:0});
  }
  useEffect(() => {
    let disposed = false;
    const statusRequest=request<typeof offline>('/api/desk').catch(()=>offline);
    void statusRequest.then(status=>{if(!disposed)connect(status);});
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
    statusRequest.then(async status => {
      if (disposed) return;
      if (!status.configured) { setLinked(false);setOptions({...emptyOptions,source:'csv'}); return; }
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
      configure({powerBlockKW:config.powerBlockKW,energyBlockKWh:config.energyBlockKWh,adaptive:config.adaptive,screenMinutes:config.screenMinutes,stepMW:config.stepMW,budget:config.budget,costs:config.costs});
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
    if(!draft){
      move(0);includeCosts(analysis.costs.mode==='parametric');
      if(!automatic&&analysis.costs.mode==='parametric')configure({...search,costs:{...analysis.costs,offers:[]}});
    }
    if(!draft&&automatic&&analysis.costs.mode==='parametric')
      configure({...search,costs:{...analysis.costs,offers:[]}});
    setSetup(true);window.scrollTo({top:0});
  }
  function restore(snapshot:Snapshot) {
    const {study,batteries,run,name} = snapshot;
    setSaving(false);requireFiles([]);includeCosts(snapshot.costs?.mode==='parametric');
    operate(run.result?.operation??snapshot.operation??(run.result?.joint?defaults:{...defaults,target:0}));
    restoreOptions(run.result?.joint?.config??snapshot.options);
    go('standalone');setDraft(false);setCompleted(study);
    markSaved(JSON.stringify([snapshot.costs??blank,run.result?.benchmark?.id,run.result?.reserve?.id,run.result?.tests?.map(t=>t.id)??[]]));
    setError('');setPollError('');setStopping(false);setPending(null);analysis.reset();analysis.change(snapshot.costs??blank);setFrozen(true);setSetup(false);setSavedName(name);
    setStudy(study); setRun(run); setFiles({});
    const desk=study.preview.desk;
    setLinked(!!desk);
    if(!desk&&!run.result?.joint&&!snapshot.options)setOptions({...emptyOptions,source:'csv'});
    if (desk) setPeriod({zone:desk.zone,start:desk.start,end:desk.end});
    setTimezone(study.preview.timezone);setProduct(study.preview.dayAheadProduct);
    restoreSizes(batteries,run.result?.search??snapshot.search);
    window.scrollTo({top:0});
  }
  function invalidate() { showPreview(undefined);setFrozen(false); setStudy(null); resetRun(); }
  function resetRun() {
    setSaving(true);remember(undefined);analysis.dismiss();setStopping(false);setPollError('');setError('');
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
    finishDraft();setDraft(false);setError('');setSetup(false);
  }
  function changeFile(market: Market, file?: File) {
    if(market==='daa')setLinked(false);
    invalidate(); setFiles(old => { const next = { ...old }; if (file) next[market] = file; else delete next[market]; return next; });
  }
  function stepFor(limit:number){
    return Math.max(joint?1:.01,limit/3);
  }
  function changeBattery(key: keyof BessParameters, value: number | null) {
    resetRun();
    if(adaptive&&key==='maxPowerMW'&&value)configure({...search,stepMW:stepFor(value)});
    setParams(old => ({ ...old, [key]: value }));
  }
  async function validate(){
    resetRun();setWorking(true);showPreview(undefined);
    try{
      const data=frozen&&study?study:await (linked?validateStudy(files,'Europe/Prague','auto',period):validateStudy(files,timezone,product));
      if(!frozen&&linked&&period.zone==='CZ')rememberPeriod(period);
      setStudy(data);
      if(joint&&data.preview.canRun&&!issue&&!reuse)await calculate(true,data);
    }catch(e){setError((e as Error).message);}
    finally{setWorking(false);}
  }
  async function calculate(checkOnly=false, current=study){
    if (!current || (!checkOnly&&(!validBattery||!validTerms||plan?.error))) return;
    if(!checkOnly&&dirty&&!window.confirm('A successful run will replace the current unsaved results. Continue?'))return;
    startClock(Date.now());setPending(null);setError('');setPollError('');setStopping(false);setWorking(true);
    try {
      const body=checkOnly?{studyId:current.studyId,durations:[1],battery:original}:{studyId:current.studyId,durations,search:automatic&&!checkOnly?search:undefined,operation:standalone?operation:undefined,battery:compare?{...params,capacityMWh:durations[0]*params.maxPowerMW}:params};
      const form=new FormData();
      if(joint){
        const reuseRun=checkOnly?undefined:preview?.id??(reuse?run?.runId:undefined);
        const individual=!reuseRun&&options.source==='csv'&&!uploads.length;
        const descriptors=individual?options.services.map(service=>({service,minutes:priceFiles[service]!.minutes})):undefined;
        form.append('config',JSON.stringify({...body,options,reuseRun,priceFiles:descriptors}));
        if(individual)options.services.forEach(k=>form.append('files',priceFiles[k]!.file));
        else if(!reuseRun&&options.source==='csv')uploads.forEach(f=>form.append('files',f));
      }
      const response=await request<{runId:string}>(joint?'/api/sizing/reserves'+(checkOnly?'?preview=true':''):'/api/sizing',joint?
        {method:'POST',body:form}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      if(!checkOnly)sessionStorage.setItem(activeKey,JSON.stringify({id:response.runId,costs:terms}));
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
          if(state.result?.paused){setError(state.result.paused);setSetup(true);return;}
          if(result&&(state.result?.cancelled||state.result?.scenarios.some(s=>s.error))){
            setError('The replacement was incomplete. Your previous results are still available. '+(state.result.scenarios.find(s=>s.error)?.error??''));return;
          }
          if(state.result?.cancelled&&!state.result.scenarios.length){setSetup(true);setError('Stopped before a complete comparison was available.');return;}
          const applied=state.result?.search?.costs??(started?terms:analysis.costs);
          analysis.change(applied);
          if(started){saveSetup(lastKey,assumptions);rememberLast(assumptions);}
          finishDraft();
          if(state.result?.joint){
            showPreview(undefined);replace(false);setOptions(state.result.joint.config);
          }
          else restoreOptions({...emptyOptions,source:'csv'});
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

  const canLoad=linked?!!period.start&&!!period.end&&period.start<=period.end:!!(files.daa||files.ida||files.idc);
  const dayCount=study?.preview.modelledDays??0;
  const daysLabel=dayCount+' eligible '+(dayCount===1?'day':'days');
  const ready=!!study?.preview.canRun&&!issue&&!unavailable&&!needed.length&&(!joint||!!inputs);
  const problem=needed.length?'Reattach the missing datasets or remove them from this draft.':issue||
    (!study?.preview.canRun?'Preview valid price data first.':unavailable?'Each included service needs at least one complete block.':
    joint&&!inputs?'Preview the included reserve prices.':!validOperation?'Check charge limits.':
    joint&&params.maxPowerMW<1?'Reserve bids require at least 1 MW.':!validBattery?'Check the battery size and study length.':plan?.error||(!validTerms?'Complete the investment assumptions.':''));
  const showResults=!!(result && !setup && completed);
  const hasData=!!result?.scenarios.some(s=>!s.error);
  const visibleStudy=showResults?completed:study;
  const coverage=visibleStudy?.preview;
  const dates=coverage ? [...coverage.includedDates,...coverage.excludedDates.map(d=>d.date)].sort() : [];
  const title=coverage?.desk ? zones[coverage.desk.zone as keyof typeof zones] : 'CSV';
  const dateRange=dates.length ? dates[0]+' – '+dates[dates.length-1] : '';
  return <Sources.Provider value={sources}><SolarWorkspaces sessions={sessions} guards={guards} fresh={showSolar} solarSave={solarSave} study={visibleStudy} reserves={showResults?result?.joint:inputs} workspace={workspace} go={go} create={create}
    library={<StudyLibrary disabled={busy||analysis.actions.running} canSave={analysis.valid} costs={analysis.costs} saveRef={saveRef}
      solarSave={solarSave} openSolar={value=>showSolar(value.kind,value)}
      allowOpen={kind=>kind?(guards.current[kind]?.()??true):allowOpen()} runId={showResults&&hasData?run?.runId:undefined} name={savedName||title+' '+dateRange}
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
      <div hidden={showResults} className="setup-shell">
      {result && setup && <div className="notice row-line">Working draft · The last result stays available until a replacement succeeds.
        {draft&&<button className="outline-action" disabled={busy} onClick={revert}>Discard draft</button>}</div>}
      {savedDraft&&!result&&<div className="notice row-line">
        <span>Unfinished setup saved on this browser{savedDraft.required.length?' · Reattach CSV files':''}</span>
        <div className="flex gap-3"><button className="outline-action" disabled={busy} onClick={()=>restoreDraft(savedDraft)}>Restore draft</button>
        <button className="text-action" disabled={busy} onClick={finishDraft}>Discard</button></div></div>}
      <nav aria-label="Calculation steps" className="setup-steps">
        {steps.map((label,i)=><button key={i} disabled={busy} aria-current={step===i?'step':undefined} onClick={()=>navigate(i)}>
          <span>{step>i&&[ready,validBattery&&validOperation,validTerms&&!plan?.error][i]?<Check size={16}/>:i+1}</span>{label}
        </button>)}
      </nav>
      {error&&<div className="notice" role="alert">{error}</div>}
      <div className={'setup-layout '+(step===0?'markets-step':'')}>
        <div className="space-y-4 min-w-0">
        {step===0&&<section className="size-panel space-y-4">
          <div className="row-line"><h2>Market prices</h2>
            {!frozen&&sources.configured&&!linked&&<button className="text-action" disabled={busy} onClick={()=>{
              invalidate();setLinked(true);setFiles(({ida,idc})=>({...(ida?{ida}:{}),...(idc?{idc}:{})}));
            }}>Use built-in day-ahead</button>}
          </div>
          <p className="sub">Included datasets enter the calculation. Upload or reuse a CSV to include it.</p><DatasetNotice/>
          {needed.length>0&&<div className="notice">Reattach {needed.map(k=>marketLabels[k as keyof typeof marketLabels]??k).join(', ')}.
            <button className="text-action" onClick={()=>{requireFiles([]);if(options.source==='csv')setOptions({...options,services:options.services.filter(k=>!!priceFiles[k]||!!uploads.length)});}}>Skip missing files</button></div>}
          <fieldset disabled={busy} className="space-y-4 min-w-0">
          {frozen&&study?<div className="space-y-3">
            <div className="row-line"><strong>{title} · {dateRange}</strong>
              <button className="outline-action" onClick={()=>{invalidate();setLinked(linked&&sources.configured);}}>Change price source</button></div>
            <div className="dataset-list">{study.preview.markets.map(m=><DatasetRow key={m} market={m} included locked source="Saved prices"/>)}</div>
            <p className="sub">Changing the source requires reattaching uploaded prices.</p>
          </div>:<>
              {sources.configured&&<ReusePeriod current={linked&&period.zone==='CZ'?period:undefined} choose={range=>{
                changeFile('daa');setLinked(true);setPeriod({zone:'CZ',...range});
              }}/>}
              {linked && <div className="desk-fields">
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
              </div>}
            <div className="dataset-list">
              {markets.map(m=>linked&&m==='daa'?<DatasetRow key={m} market={m} included source="Built-in prices" choose={file=>changeFile(m,file)}/>:
                <DatasetRow key={m} market={m} included={!!files[m]} file={files[m]} choose={file=>changeFile(m,file)}/>)}
            </div>
            {!linked&&<details className="form-extra">
              <summary>CSV options · {timezone}</summary>
              <p>Use datetime,price in €/MWh. Intraday prices require quarter-hour delivery.</p>
              <div className="battery-fields"><label>Study timezone
                <input className="w-full" list="timezones" value={timezone} onChange={e=>{invalidate();setTimezone(e.target.value);}}/>
                <datalist id="timezones">{['Europe/Prague','Europe/Berlin','Europe/Paris','Europe/London','UTC'].map(z=><option key={z} value={z}/>)}</datalist>
              </label><label>Day-ahead delivery product
                <select className="w-full" value={product} onChange={e=>{invalidate();setProduct(e.target.value);}}>
                  <option value="auto">Auto</option><option value="60">Hourly</option><option value="15">15 minutes</option>
                </select>
              </label></div>
            </details>}
          </>}
          <ReserveSetup options={options} files={priceFiles} combined={uploads} reuse={reuse} restoredIntervals={restoredIntervals}
            info={inputs} issue={issue} saved={!replaceInputs&&study?.studyId===completed?.studyId?result?.joint?.config.services:undefined}
            change={(config,individual,bundle,replaceData)=>{
              resetRun();showPreview(undefined);setOptions(config);setPriceFiles(individual);setUploads(bundle);
              if(config.source!==options.source||bundle.length){
                requireFiles(missing.filter(k=>markets.includes(k as Market)));setIntervals(undefined);
              }
              if(replaceData)replace(true);
            }}/>
          <p className="sub">Reserves use day-ahead prices only, with at least 1 MW and up to 366 days. Intraday files use the sequential energy model.</p>
          </fieldset>
        </section>}
        {step===1&&<section className="size-panel">
            <h2 className="font-semibold flex gap-2 items-center mb-4"><BatteryCharging size={19} className="text-sky-300"/>Battery settings</h2>
          <fieldset disabled={busy} className="space-y-4 disabled:opacity-60">
            <div className="mode-buttons">
              <button className="size-chip" aria-pressed={compare&&!automatic} onClick={()=>{resetRun();auto(false);setCompare(true);}}>Compare sizes</button>
              <button className="size-chip" aria-pressed={!compare} onClick={()=>{resetRun();auto(false);setCompare(false);}}>Single battery</button>
              <button className="size-chip" aria-pressed={automatic} onClick={()=>{
                if(automatic)return;
                resetRun();setCompare(true);auto(true);
                if(sizes==='1, 2, 4')setSizes('1, 2, 3, 4');
                if(!Number.isFinite(search.budget))configure({...search,
                  stepMW:joint?1:Math.max(.01,Math.min(1,params.maxPowerMW/4)),
                  costs:search.costs});
              }}>Auto size</button>
            </div>
            {automatic&&<><label>Search method<select className="mt-1 w-full" value={adaptive?'adaptive':'grid'}
              onChange={e=>{resetRun();configure({...search,adaptive:e.target.value==='adaptive',powerBlockKW:null,energyBlockKWh:null,
                stepMW:e.target.value==='adaptive'&&!(search.stepMW<=params.maxPowerMW&&params.maxPowerMW/search.stepMW<=24&&search.stepMW>=(joint?1:.01))?stepFor(params.maxPowerMW):search.stepMW});}}>
              <option value="grid">Full grid</option><option value="adaptive">Find optimal size · adaptive</option></select></label>
              {adaptive&&<p className="sub">Test the starting grid, then refine MW and MWh around two leaders. Each test covers every eligible day. The shortest and longest durations set the bounds. Use two or more for a range.</p>}</>}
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
            <div className="battery-fields">{([
              ['capacityMWh', 'Usable capacity (MWh)', .01, undefined, .1],
              ['maxPowerMW', automatic?'Grid limit (MW)':'Grid-side power (MW)', .01, undefined, .1],
              ['roundtripEfficiency', 'Round-trip efficiency (%)', .01, 100, 1],
              ['wearCostPerMWh', 'Wear cost (EUR / internal discharged MWh)', 0, undefined, 1],
            ] as const).filter(([key]) => !compare || key !== 'capacityMWh').map(([key, label, min, max, step]) => <label key={key} className="block text-sm text-slate-300">
              {label}<input className={`${inputClass} mt-1.5`} type="number" min={min} max={max} step={step}
                value={Number.isNaN(params[key]) ? '' : key === 'roundtripEfficiency' ? Number((params[key] * 100).toPrecision(12)) : params[key]}
                onChange={e => changeBattery(key, e.target.valueAsNumber / (key === 'roundtripEfficiency' ? 100 : 1))} />
              {(!Number.isFinite(params[key])||params[key]<min/(key==='roundtripEfficiency'?100:1)||(max&&params[key]>1))&&<span role="alert" className="block text-xs mt-1">{key==='roundtripEfficiency'?'Enter an efficiency above 0 and up to 100%.':key==='wearCostPerMWh'?'Enter a wear cost of zero or more.':'Enter a positive value.'}</span>}
            </label>)}</div>
            <p className="sub">Duration uses internal usable MWh divided by grid power. Wear is charged once on internal discharge.</p>
            <p className="sub">{standalone?'Start and finish at '+operation.target+'% · '+(operation.carry?'48-hour rolling horizon, reset at gaps':'daily reset'):'Sequential markets · daily empty start and finish'}</p>
            {validSizes&&study&&<p className="sub">{automatic?'The budget will determine the final size count.':workload.toLocaleString()+' of 9,500 battery-days'}</p>}
            <details className="form-extra" open={params.maxCyclesPerDay!==null||operation.carry||operation.minimum!==0||operation.maximum!==100||operation.target!==50}>
              <summary>Advanced settings · Cycle limit and state of charge</summary>
              <label className="block mt-3">Maximum equivalent full cycles / day
                <input aria-label="Optional maximum cycles per day" className={`${inputClass} mt-1.5`} type="number" min={0} step={.1} placeholder="No additional cap"
                  value={params.maxCyclesPerDay === null || Number.isNaN(params.maxCyclesPerDay) ? '' : params.maxCyclesPerDay}
                  onChange={e => changeBattery('maxCyclesPerDay', e.target.value === '' ? null : e.target.valueAsNumber)} />
              </label><p className="text-xs text-slate-400 mt-2">Leave blank unless a warranty or agreement requires a daily limit. Capacity, power and energy-balance limits always apply.</p>

          {standalone&&<button className="text-action" onClick={()=>{resetRun();operate({minimum:0,maximum:100,target:0,carry:false});}}>Match PV + BESS · daily empty, 0–100%</button>}
          {standalone?<ChargeLimits value={operation} disabled={busy} valid={validOperation} change={v=>{resetRun();operate(v);}}/>:
            <p className="sub mt-3">Sequential intraday studies start and end each day empty.</p>}
          {params.maxCyclesPerDay!==null&&params.maxCyclesPerDay<0&&<p role="alert">Daily cycle limit must be zero or more.</p>}
            </details>
          </fieldset>
          </section>}

        {step===2&&<section className="size-panel space-y-4">
          <div className="row-line"><h2>{automatic?'Investment budget':'Investment assumptions'}</h2>
            {!automatic&&<div className="source-toggle">{['Skip costs','Include costs'].map((l,i)=><button key={l} disabled={busy} aria-pressed={withCosts===!!i}
              onClick={()=>{resetRun();includeCosts(!!i);}}>{l}</button>)}</div>}
          </div>
          {automatic||withCosts?<fieldset disabled={busy}><SearchSetup automatic={automatic} value={search} change={next=>{resetRun();configure(next);}}/></fieldset>:
            <p className="sub">Compare operating margins after wear. You can add CAPEX, supplier quotes or financing assumptions in Investment after calculation.</p>}
          {plan&&(plan.error?<p role="alert">{plan.error}</p>:<p className="case-tip">{count} of {plan.total} sizes within budget. {!adaptive&&plan.total===durations.length&&'Only one power level. Use a smaller step or higher limit for a wider search.'}</p>)}
          {!!analysis.costs.offers?.length&&<p className="notice">A new physical calculation clears supplier offers. Save a copy first.</p>}
        </section>}
        {step===3&&<section className="size-panel space-y-4">
          <h2>Review calculation</h2>
          {[
            [title+' · '+(dateRange||'Select dates'),[...(study?.preview.markets??[]).map(k=>labels[k]),...options.services.map(k=>serviceLabels[k])].join(' · ')||'Choose datasets'],
            [(automatic?'Up to ':'')+params.maxPowerMW+' MW · '+durations.map(h=>+h.toFixed(3)+' h').join(' / '),
              +(params.roundtripEfficiency*100).toFixed(2)+'% efficiency · €'+params.wearCostPerMWh+'/MWh wear · '+(standalone?operation.carry?'Overnight carry':operation.target+'% daily target':'Daily reset')],
            [automatic?money(search.budget)+' budget':withCosts?'Parametric costs':'Operating margin only',
              automatic||withCosts?money(terms.energy)+'/kWh · '+money(terms.power)+'/kW · '+money(terms.fixed)+'/year fixed'+(terms.variable?' · '+money(terms.variable)+'/MWh/year':'')+(terms.illustrative?' · Illustrative':''):'Costs can be added later']
          ].map(([label,detail],i)=><div key={i} className="review-row"><div><strong>{label}</strong><p className="sub">{detail}</p></div>
            <button className="text-action" disabled={busy} onClick={()=>navigate(i)}>Edit {steps[i]}</button></div>)}
          {joint&&<p className="sub">{options.blockMinutes} min commitments · {options.calls&&options.services.some(s=>s!=='fcr')?'With aFRR activation':'Capacity only'}</p>}
          {problem&&<p role="alert">{problem}</p>}
          {inputs?.config.services.some(k=>(inputs.coverage[k]??0)<.99*inputs.blocks)&&<p className="notice">Partial reserve coverage. Annual return metrics will be unavailable.</p>}
        </section>}
        {step!==0&&last&&step!==3&&<div className="row-line"><button className="text-action" disabled={busy} onClick={()=>applySettings(last)}>Reuse last battery and investment assumptions</button>
          <button className="text-action" disabled={busy} onClick={()=>{saveSetup(lastKey);rememberLast(undefined);}}>Forget assumptions</button></div>}
        </div>
        <aside className="min-w-0 space-y-4">
          {step===0?(study?<MarketPreview key={study.studyId} study={study} info={inputs} compact={false}/>:
            <div className="size-panel preview-empty"><h2>{working?'Checking prices…':'Price preview'}</h2>
              <p className="sub">Preview included datasets to check delivery dates, coverage and price history.</p></div>):
            <section className="size-panel setup-summary">
              <div className="row-line"><h2>Study summary</h2><button className="text-action" disabled={busy} onClick={()=>navigate(0)}>Markets</button></div>
              <p>{dateRange||'No prices selected'}</p><p className="sub">{daysLabel} · {study?.preview.excludedDays??0} excluded</p>
              <div className="flex flex-wrap gap-2">{[...(study?.preview.markets??[]),...options.services].map(k=><span className="product-badge" style={{color:marketColors[k]}} key={k}>{labels[k]}</span>)}</div>
              <hr/><strong>{automatic?'Auto size':compare?'Compare durations':'Single battery'}</strong>
              <p className="sub">{validBattery?count+(adaptive?' starting sizes · up to ':' sizes · ')+workload.toLocaleString()+' battery-days':'Check battery settings'}</p>
              {automatic&&Number.isFinite(search.budget)&&<p>{money(search.budget)} budget</p>}
              {adaptive&&workload>9500&&<p className="notice">{(study?.preview.modelledDays??0)>4750?'Use up to 4,750 days for two full replays.':'Runs pause at 9,500 battery-days. Run again to continue with completed scores in this session.'}</p>}
              {!adaptive&&workload>9500&&<p role="alert">Maximum 9,500 battery-days. Choose fewer sizes or a shorter window.</p>}
              <p className="sub">Historical perfect foresight. Missing reserve blocks are skipped.</p>
            </section>}
        </aside>
      </div>
      <div className="run-bar">
        {runId?<div className="run-progress" role="status">
          <div className="row-line"><strong>{pending?.scenario?(pending.phase?pending.phase+' · '+pending.scenario:'Size '+pending.scenario+' of '+count)+' · '+pending.completed+' / '+pending.total+' battery-days':pending?.currentDate||'Preparing data…'}</strong>
            <span>{pending?.scenario&&started?estimate(started,pending.completed,pending.total):''}</span>
            <button className="text-action" disabled={stopping} onClick={()=>{
              setStopping(true);request('/api/sizing/'+runId+'/cancel',{method:'POST'}).catch(e=>{setError(e.message);setStopping(false);});
            }}>{stopping?'Stopping…':'Cancel'}</button></div>
          <progress className="w-full" max={pending?.total||1} value={pending?.completed||0}/>
          {pollError&&<span role="alert">{pollError}</span>}
        </div>:<>
          <div className="run-status">
            <strong>{unavailable?'Missing reserve blocks · Check coverage':ready?daysLabel+' · '+(automatic?'Auto size':compare?'Compare sizes':'Single battery'):working?'Loading prices…':issue||'Check market inputs'}</strong>
            <small>{saving?storageOK?'Settings saved locally · Reattach CSVs after reload':'Browser storage unavailable':'Perfect foresight · Historical data'}</small>
          </div>
          <div className="run-actions">
            {step>0&&<button disabled={busy} className="outline-action back-step" onClick={()=>navigate(step-1)}><ChevronLeft size={16}/>Back</button>}
            {step===0&&(!ready||!reuse&&!frozen)&&<button disabled={busy||(!canLoad&&!frozen)||!!needed.length||!!issue}
              className={ready?'outline-action':'primary-action'} onClick={()=>void validate()}>{ready?'Refresh prices':'Preview prices & coverage'}</button>}
            {step<3&&(step>0||ready)&&<button className="primary-action" disabled={busy} onClick={()=>navigate(step+1)}>{step===2?'Review':steps[step+1]}<ArrowRight size={16}/></button>}
            {(step>0||ready)&&<button className={step===3?'primary-action':'outline-action'} disabled={busy||!!problem} title={problem}
              onClick={()=>void calculate()}><Play size={15}/>{adaptive&&error.startsWith('Paused after')?'Continue search':automatic?'Find best size':compare?'Run comparison':'Run optimization'}</button>}
          </div>
        </>}
      </div>
      </div>
      <footer className="study-note">Perfect foresight · The separate Reserves backtest uses a daily 50% target. Margins exclude trading fees and capital costs. The Investment tab uses your project assumptions. Save a copy before leaving. Unsaved runs expire after one hour.</footer>
    </main>
  </SolarWorkspaces></Sources.Provider>;
}
export default App;
