import {rememberPeriod} from '../lib/datasets';
import {DatasetNotice,ReusePeriod} from './Datasets';
import {useContext,useEffect,useState,type RefObject} from 'react';
import {ArrowRight,Check,ChevronLeft,Play,Save,SlidersHorizontal} from 'lucide-react';
import {request,validateStudy} from '../lib/api';
import {Sources} from '../lib/sources';
import {markets,marketLabels,type Market} from '../types';
import {solarNames,type SolarSnapshot,type SolarSettings,type SolarKind,type SaveSolar,type Catalog,
  type SolarCell,type Pricing,type SolarSearchResult,type Overrides,type HybridResult,type BtmResult,type Technology} from '../lib/solar';
import {defaultBattery,number,useSolarJob} from '../lib/solarUi';
import {estimate,readSetup,saveSetup} from '../lib/setup';
import {NumberField,BatteryFields,JobProgress} from './SolarUi';
import {LoadPreview} from './LoadPreview';
import {ProfileRow,ProfilePreview} from './SolarProfiles';
import {DatasetRow} from './ReserveSetup';
import MarketPreview from './MarketPreview';
import UtilityHybrid from './UtilityHybrid';
import BehindMeter from './BehindMeter';

import {blankCosts,defaultSearch,previewGrid,validProject} from '../lib/solarSizing';
import {SolarGridFields,ProjectFields,BudgetField} from './SolarSizingSetup';
import SolarSearchResults from './SolarSearchResults';

const steps=['Data','System','Investment','Calculate'];
const size={pvMWp:1,batteryMW:1,batteryMWh:4};
const automatic={...defaultSearch,adaptive:true,targetPercent:95};
const newPlant={goal:'joint' as const,limit:1.5,step:.25};
const retrofit={...blankCosts,existingPV:true,pvCapexPerMWp:0};
function defaults(btm:boolean):SolarSettings{
  return btm?{technology:'industrial',battery:defaultBattery,annualLoadMWh:NaN,importTariff:NaN,exportTariff:NaN,
    mode:'manual',sizes:[size],exportLimitMW:null,pvPlan:newPlant,search:automatic,costs:blankCosts}:{technology:'fixed',battery:defaultBattery,
    studyMode:'historical',pvMWp:1,importLimitMW:1,exportLimitMW:1,charging:'compare',search:automatic,costs:retrofit};
}
interface Draft {settings:SolarSettings;required:string[];linked:boolean;period:{start:string;end:string};product:string}
interface Props {
  kind:SolarKind;catalog?:Catalog;catalogError:string;initial?:SolarSnapshot;
  solarSave:RefObject<((value:SaveSolar)=>void)|null>;
  guards:RefObject<Partial<Record<SolarKind,()=>boolean>>>;
}
const visible=(v?:number|null)=>v==null||!Number.isFinite(v)?'':v;
const numeric=(v:string)=>v===''?NaN:Number(v);
const positive=(v?:number|null)=>Number.isFinite(v)&&v!>0;
const valid=(v?:number|null)=>Number.isFinite(v)&&v!>=0;
const technologies={fixed:'Utility fixed-tilt',tracking:'Utility tracking',industrial:'Industrial rooftop',residential:'Residential rooftop'};

export default function SolarStudy({kind,catalog,catalogError,initial,guards,solarSave}:Props){
  const btm=kind==='btm';
  const sources=useContext(Sources);
  const title=solarNames[kind];
  const storage='flexoptima.v16.'+kind;
  const [draft,setDraft]=useState(()=>initial?undefined:readSetup<Draft>(storage));
  const [edited,mark]=useState(false);
  const [stored,storageOK]=useState(true);
  const [step,move]=useState(0);
  const [s,set]=useState<SolarSettings>(()=>initial?{...initial.settings,
    years:initial.profiles.pv?undefined:initial.settings.years??(btm?(initial.run.result as BtmResult)?.years:undefined),
    sites:initial.profiles.load?undefined:initial.settings.sites??(btm?(initial.run.result as BtmResult)?.sites:undefined)}:defaults(btm));
  const [profiles,attach]=useState<Overrides>(initial?.profiles??{});
  const [study,preview]=useState(initial?.study);
  const [frozen,freeze]=useState(!!initial?.study);
  const [linked,link]=useState(!btm&&(initial?!!initial.study?.preview.desk:sources.configured));
  const [product,chooseProduct]=useState('auto');
  const [files,upload]=useState<Partial<Record<Market,File>>>({});
  const [needed,require]=useState<string[]>([]);
  const latest=catalog?.years.at(-1)??2025;
  const [period,dates]=useState({start:initial?.study?.preview.desk?.start??latest+'-01-01',end:initial?.study?.preview.desk?.end??latest+'-01-31'});
  const [working,work]=useState(false);
  const [error,warn]=useState('');
  const [started,startClock]=useState(0);
  const [last,complete]=useState(initial);
  const [editing,edit]=useState(!initial);
  const job=useSolarJob<HybridResult|BtmResult|SolarSearchResult>();
  const busy=working||job.busy;
  const dirty=edited||!!last&&!last.name;
  const update=(patch:Partial<SolarSettings>)=>{set({...s,...patch});mark(true);warn('');setDraft(undefined);};
  const go=(i:number)=>{move(i);window.scrollTo({top:0});};
  const missing=needed.filter(k=>!(k in profiles)&&!files[k as Market]&&!(k==='daa'&&linked));
  useEffect(()=>{
    const current=guards.current;
    current[kind]=()=>{
      if(busy){window.alert('Wait for this study to finish.');return false;}
      return !dirty||window.confirm('Replace this '+title+' study and discard unsaved changes?');
    };
    const leave=(e:BeforeUnloadEvent)=>{if(dirty){e.preventDefault();e.returnValue=true;}};
    window.addEventListener('beforeunload',leave);
    return ()=>{delete current[kind];window.removeEventListener('beforeunload',leave);};
  },[guards,kind,busy,dirty,title]);
  useEffect(()=>{
    if(!edited)return;
    const required=[...new Set([...needed,...Object.keys(files),...Object.keys(profiles),...(frozen?study?.preview.markets??[]:[])])];
    if(!saveSetup(storage,{settings:s,required,linked,period,product}))queueMicrotask(()=>storageOK(false));
  },[edited,s,profiles,files,linked,period,product,storage,needed,frozen,study]);
  const [small,units]=useState(btm);
  const factor=small?1000:1;
  const unit=small?'kW':'MW';
  const display=(v?:number|null)=>v==null||!Number.isFinite(v)?'':+(v*factor).toPrecision(12);
  const input=(v:string)=>numeric(v)/factor;
  const auto=s.search;
  const same=s.charging==='compare'&&auto?.unit==='MW'&&auto.durations.length===1&&!auto.adaptive&&
    (auto.step===auto.limit||!Number.isFinite(auto.limit));
  const [pairEnergy,setPairEnergy]=useState<number>();
  const plan=btm?s.pvPlan:null;
  const solarOnly=plan?.goal==='solar';
  const [view,setView]=useState(initial?.view??undefined);
  const [estimateState,rememberEstimate]=useState<{key:string;total?:number;error?:string}>();
  const sizing=btm&&s.mode==='sizing'&&!auto;
  const sizes=s.sizes??[];
  const hasBattery=!solarOnly&&(!!auto||!btm||sizes.some(o=>o.batteryMW>0));
  const years=profiles.pv?.years??s.years??(btm&&!initial?catalog?.years.slice(-1):catalog?.years)??[];
  const presets=catalog?.presets?.filter(p=>p.available)??[];
  const primary=presets[0]?.id??catalog?.loadSites[0];
  const sites=profiles.load?['Uploaded load']:s.sites??(primary?[primary]:[]);
  const siteName=(id:string)=>presets.find(p=>p.id===id)?.label??(id.startsWith('LG ')?id+' (2017)':id);
  const studyChoice=plan?.goal==='solar'?'solar':plan?'joint':auto?'retrofit':'manual';
  function chooseProject(choice:'solar'|'joint'|'retrofit'){
    if(choice===studyChoice&&plan?.goal!=='staged')return;
    const existing=choice==='retrofit';
    update({mode:'manual',sizes:[sizes[0]],pvPlan:existing?null:{...(plan??newPlant),goal:choice==='solar'?'solar':'joint'},
      search:{...(auto??automatic),budget:existing===!plan?auto?.budget??null:null,adaptive:true,refine:false},
      costs:existing?{...(costs??retrofit),existingPV:true,pvCapexPerMWp:0}:{...(costs??blankCosts),existingPV:false,
        pvCapexPerMWp:costs?.existingPV?NaN:costs?.pvCapexPerMWp??NaN}});
  }
  const annual=profiles.load&&!s.rescaleLoad?profiles.load.total:s.annualLoadMWh;
  const weather=s.studyMode==='weather';
  const priceYears=[...new Set(study?.preview.includedDates.map(d=>+d.slice(0,4)))];
  const priceYear=priceYears.includes(s.priceYear??0)?s.priceYear:priceYears.at(-1);
  const battery=s.battery;
  const costs=s.costs;

  const pv=plan?.limit??(btm?sizes[0]?.pvMWp:s.pvMWp);
  const search=auto&&solarOnly?{...defaultSearch,budget:auto.budget,targetPercent:auto.targetPercent}:auto;
  const grid=search?previewGrid(search,pv!,costs&&s.charging==='pv_grid'?{...costs,connection:(costs.connection??0)+(s.gridConnection??0)}:costs):undefined;

  const dataIssue=missing.length?'Reattach missing CSVs or use defaults.':
    !years.length?'Select a PV profile.':
    (btm||weather)&&profiles.pv&&profiles.pv.fullYears.length!==years.length?'Complete UTC PV years required.':
    btm?(!sites.length?'Select a consumption profile.':!positive(annual)?'Enter annual consumption.':
      !valid(s.importTariff)||!valid(s.exportTariff)?'Enter both tariffs.':''):
    !study?.preview.canRun?'Preview valid day-ahead prices.':
    !weather&&!priceYears.some(y=>years.includes(y)||years.includes(y-1)&&profiles.pv)?'Choose matching PV years or use weather sensitivity.':'';
  const systemIssue=search&&(search.powerBlockKW!=null||search.energyBlockKWh!=null)&&![search.powerBlockKW,search.energyBlockKWh].every(v=>v!=null&&v>=.001&&v<=1e9)?'Enter both commercial block sizes or leave both blank.':
    search&&search.targetPercent!=null&&!(search.targetPercent>=1&&search.targetPercent<=100)?'Choose a savings target between 1% and 100%.':
    plan&&!(plan.step>0&&plan.limit>=plan.step&&plan.limit/plan.step<=24+1e-10)?'Choose up to 24 PV levels within the site limit.':
    !btm&&s.charging==='compare'&&!positive(s.importLimitMW)?'Comparing grid access requires a positive import limit.':
    !btm&&s.charging!=='pv'&&(!valid(s.gridConnection??0)||!valid(s.importFee??0))?'Check import fees and grid costs.':
    same&&!(auto.durations[0]>=.01&&auto.durations[0]<=168)?'Enter physical dimensions between 0.01 and 168 hours.':
    grid?.error||(!positive(pv)&&!(pv===0&&!btm&&!auto&&s.charging==='pv_grid'&&positive(s.importLimitMW))||btm&&!auto&&sizes.some(o=>!positive(o.pvMWp)||!valid(o.batteryMW)||!valid(o.batteryMWh)||!!o.batteryMW!==!!o.batteryMWh)?
    'Check PV and battery sizes.':!btm&&(!auto&&(!positive(battery.capacityMWh)||!positive(battery.maxPowerMW))||s.charging!=='pv'&&!valid(s.importLimitMW)||!valid(s.exportLimitMW))||
      btm&&s.exportLimitMW!=null&&!valid(s.exportLimitMW)?'Check system dimensions and limits.':
      hasBattery&&(!positive(battery.roundtripEfficiency)||battery.roundtripEfficiency>1||!valid(battery.wearCostPerMWh)||battery.maxCyclesPerDay!=null&&!valid(battery.maxCyclesPerDay))?'Check battery assumptions.':'');
  const invalidCost=((sizing||auto)&&!costs)||costs&&!validProject(costs,hasBattery);
  const settings={...s,search,...(btm&&auto?{mode:'manual' as const,sizes:[{pvMWp:pv!,batteryMW:0,batteryMWh:0}]}:{}),
    costs:costs&&!hasBattery?{...costs,connection:0,fixed:0,batteryCapexPerMW:0,batteryCapexPerMWh:0,batteryOpexPerMWhYear:0,batteryLifeYears:15}:costs,
    battery:!hasBattery?defaultBattery:auto?{...battery,maxPowerMW:same?auto.limit:1,capacityMWh:same?auto.limit*auto.durations[0]:1}:battery,
    ...(!btm&&s.charging==='pv'?{importLimitMW:valid(s.importLimitMW)?s.importLimitMW:0,importFee:null,gridConnection:0}:{}),
    ...(btm?{annualLoadMWh:annual,years,sites:profiles.load?undefined:sites}:
      {priceYear:weather?priceYear:null})};
  const payload=JSON.stringify({...settings,pvProfileId:profiles.pv?.id,loadProfileId:profiles.load?.id,studyId:study?.studyId});
  const estimateKey=auto&&editing&&!dataIssue&&!systemIssue&&!invalidCost?payload:'';
  useEffect(()=>{
    if(!estimateKey)return;
    const controller=new AbortController();
    const timer=setTimeout(()=>void request<{total:number}>('/api/'+kind+'/runs?estimate=true',{
      method:'POST',headers:{'Content-Type':'application/json'},body:estimateKey,signal:controller.signal
    }).then(res=>rememberEstimate({key:estimateKey,total:res.total})).catch(e=>{
      if(!controller.signal.aborted)rememberEstimate({key:estimateKey,error:e.message});
    }),260);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[estimateKey,kind]);
  const estimateNow=estimateState?.key===estimateKey?estimateState:undefined;
  const costIssue=invalidCost?'Complete the investment assumptions.':estimateKey&&!estimateNow?'Checking search size…':estimateNow?.error||'';
  const issues=[dataIssue,systemIssue,costIssue];
  const problem=issues.find(Boolean);
  function invalidate(){preview(undefined);freeze(false);update({});}
  async function validate(){
    work(true);warn('');
    try{preview(await validateStudy(files,'Europe/Prague',linked?'auto':product,linked?{...period,zone:'CZ'}:undefined));if(linked)rememberPeriod(period);}
    catch(e){warn((e as Error).message);preview(undefined);}
    finally{work(false);}
  }
  function adoptDesign(cell:SolarCell){
    if(!last||edited)return;
    const base=last.settings;
    const config={...base,search:null,...(btm?{pvPlan:null,sizes:[{pvMWp:cell.pv??base.sizes![0].pvMWp,batteryMW:cell.mw,batteryMWh:cell.mwh}],
      years:last.profiles.pv?undefined:base.years,sites:last.profiles.load?undefined:base.sites}:
      {charging:cell.policy??base.charging,battery:{...base.battery,maxPowerMW:cell.mw,capacityMWh:cell.mwh}})};
    update(config);
    edit(true);go(1);
  }
  function rerun(terms:Pricing){
    if(!last||busy||edited||!last.settings.search)return;
    if(!last.name&&!window.confirm('Replace unsaved results after a successful search?'))return;
    const revised={...last.settings,costs:terms.costs,search:{...last.settings.search,budget:terms.budget}};
    const body={...revised,pvProfileId:last.profiles.pv?.id,loadProfileId:last.profiles.load?.id,studyId:last.study?.studyId};
    set({...s,costs:terms.costs,search:revised.search});edit(true);go(3);startClock(Date.now());warn('');
    void job.start('/api/'+kind+'/runs',body,run=>{
      complete({...last,legacyReplay:false,settings:revised,run,name:'',view:undefined});setView(undefined);
      mark(false);setDraft(undefined);saveSetup(storage);edit(false);go(0);
    });
  }
  function calculate(){
    if(problem||busy)return;
    if(last&&!last.name&&!window.confirm('A successful run will replace the previous unsaved results. Continue?'))return;
    const body=JSON.parse(payload);
    startClock(Date.now());warn('');
    void job.start('/api/'+kind+'/runs',body,run=>{
      setView(undefined);complete({kind,name:'',run,profiles,settings,study});
      mark(false);setDraft(undefined);saveSetup(storage);edit(false);go(0);
    });
  }
  const summary=[
    ['PV generation',profiles.pv?.filename??technologies[s.technology]],
    [btm?'Load profile':'Markets',btm?profiles.load?.filename??(sites.length===1?siteName(sites[0]):sites.length+' consumption profiles'):study?.preview.markets.map(k=>marketLabels[k]).join(' + ')??'Preview required'],
    ['System',plan?({solar:'Find PV alone',staged:'PV first, then BESS',joint:'Combined PV + BESS'})[plan.goal]+' · up to '+pv+' MWp':s.charging==='compare'?'Green vs gray · '+pv+' MWp'+(same?' · same battery':' · each size'):auto?(visible(pv)||'—')+' MWp · Auto size BESS':sizing?sizes.length+' configurations':(visible(pv)||'—')+' MWp · '+(btm?sizes[0]?.batteryMW:battery.maxPowerMW)+' MW / '+(btm?sizes[0]?.batteryMWh:battery.capacityMWh)+' MWh'],
    [btm?'Scenarios':'Delivery',btm?years.length*sites.length+' site / year pair'+(years.length*sites.length===1?'':'s'):(study?.preview.modelledDays??0)+' eligible price days'],
    ['Investment',costs?(costs.existingPV?'Existing PV · Sunk CAPEX excluded':'New PV · Project costs included'):'Operating results only']
  ];
  const review=<section className="size-panel setup-summary"><h2>Study summary</h2>{summary.map(([key,v])=>
    <div key={key}><span className="sub">{key}</span><p><strong>{v}</strong></p></div>)}
    {auto&&grid?.levels&&positive(pv)&&<div className="space-y-2">
      {!solarOnly&&<strong>Up to {number(grid.levels.at(-1)!,5)} MW · {auto.durations.map(h=>number(h,4)).join(' / ')} h</strong>}
      <p className="sub">{estimateNow?.total?'Up to '+number(estimateNow.total,0)+(btm?' site-year':' delivery-day')+' evaluations incl. checks':estimateNow?.error||'Complete inputs for a workload estimate.'}</p>
      <p>{plan?'Baseline · Grid only. Includes PV without storage.':'Baseline · PV only at the same capacity.'}</p>
      {!btm&&s.charging!=='pv'&&<p>Grid access · {s.importFee==null?'fees unknown':s.importFee+' €/MWh'} · €{s.gridConnection??0} extra CAPEX</p>}
      {!plan&&grid.known&&!grid.eligible&&<p className="notice">No starting size fits this budget. PV alone remains available.</p>}
    </div>}
    {btm?<p className="sub">Hourly · Solar-only charging · Annual energy balance</p>:<p className="sub">15-minute dispatch · Prague delivery time · Daily empty start and finish</p>}
  </section>;
  const previewPower=positive(pv)?pv!:1;
  return <div className="solar-space">
    <div className="study-heading">
      <div><h1>{!editing&&last?.name|| (btm?'Behind the meter':s.costs?.existingPV?'Existing PV + BESS':'PV + BESS')}</h1>
        <p className="sub">{btm?'Compare site bills, solar self-consumption and storage savings.':'Size storage against the same solar plant without a battery.'}</p></div>
      <div className="flex flex-wrap gap-2">{last&&(editing?
        <button className="outline-action" disabled={busy} onClick={()=>edit(false)}>Back to results</button>:<>
          <span className="save-state">{last.name?'Saved':'Unsaved results'}{edited?' · Inputs edited':''}</span>
          <button className="outline-action" onClick={()=>solarSave.current?.({view,runId:last.run.runId,pricing:last.settings.search?{costs:last.settings.costs!,budget:last.settings.search.budget}:undefined,name:last.name||title+' '+new Date().toISOString().slice(0,10),saved:name=>complete({...last,name})})}><Save size={16}/>Save copy</button>
          <button className="outline-action" onClick={()=>{edit(true);go(0);}}><SlidersHorizontal size={16}/>Edit inputs</button>
        </>)}</div>
    </div>
    {last&&<div hidden={editing}>
      {last.legacyReplay&&<div className="notice row-line">Original calendar retained. A fresh run uses local weekdays and clock changes.
        <button className="outline-action" disabled={busy} onClick={()=>{
          edit(true);
          if(problem||edited){go(0);return;}
          go(3);calculate();
        }}>Recalculate with updated methodology</button></div>}
      {edited&&<p className="notice">Showing the last completed study. Your draft has not been calculated.</p>}
      {last.run.result&&'search' in last.run.result?<SolarSearchResults key={last.run.runId} snapshot={last} view={view} setView={setView} result={last.run.result} adoptDesign={edited?undefined:adoptDesign} rerun={edited?undefined:rerun}
        apply={(pricing,search)=>{
          const settings={...last.settings,costs:pricing.costs,search:{...last.settings.search!,budget:pricing.budget}};
          complete({...last,name:'',settings,run:{...last.run,result:{...last.run.result as SolarSearchResult,search}}});
          if(!edited)set({...s,costs:pricing.costs,search:settings.search});
        }}/>:btm?<BehindMeter key={last.run.runId} snapshot={last} setSelection={setView} result={last.run.result as BtmResult}/>:
        <UtilityHybrid onSize={edited?undefined:()=>{update({search:automatic,costs:costs??retrofit});edit(true);go(1);}} key={last.run.runId} snapshot={last} setSelection={setView} result={last.run.result as HybridResult}/>}
    </div>}
    {editing&&<div className="setup-shell">
      {draft&&<div className="notice row-line">Unfinished setup saved on this browser.
        <button className="outline-action" onClick={()=>{
          set(draft.settings);dates(draft.period);chooseProduct(draft.product);link(!btm&&draft.linked&&sources.configured);
          require(draft.required);mark(true);setDraft(undefined);go(0);
        }}>Restore draft</button><button className="text-action" onClick={()=>{saveSetup(storage);setDraft(undefined);}}>Discard</button>
      </div>}
      <nav aria-label="Calculation steps" className="setup-steps">{steps.map((label,i)=><button key={label} disabled={busy}
        aria-current={step===i?'step':undefined} onClick={()=>go(i)}><span>{i<step&&!issues[i]?<Check size={16}/>:i+1}</span>{label}</button>)}</nav>
      {(error||job.error)&&<p role="alert" className="notice">{error||job.error}</p>}
      <div className={'setup-layout '+(step===0?'markets-step':'')}>
        <fieldset className="space-y-4" disabled={busy}>
          {step===0&&<>
            {btm&&<section className="size-panel space-y-3">
              <h2>What are you planning?</h2>
              <div className="project-choice">{([['joint','New PV + battery','Size both together'],['retrofit','Existing PV','Size the battery'],['solar','New PV only','Find the solar capacity']] as const).map(([id,title,sub])=>
                <button key={id} aria-pressed={studyChoice===id} onClick={()=>chooseProject(id)}><b>{title}</b><span>{sub}</span></button>)}</div>
              {studyChoice==='manual'&&<p>Manual configuration · Edit in System</p>}
            </section>}
            <DatasetNotice/>
            {missing.length>0&&<div className="notice row-line">Reattach {missing.join(', ')}.
              <button className="text-action" onClick={()=>require([])}>Use defaults for missing files</button></div>}
            {!btm&&<section className="size-panel space-y-3">
              <div className="row-line"><h2>Market prices</h2>
                {frozen?<button className="text-action" onClick={()=>{invalidate();link(sources.configured);}}>Change prices</button>:
                sources.configured&&!linked&&<button className="text-action" onClick={()=>{invalidate();link(true);upload(Object.fromEntries(Object.entries(files).filter(([k])=>k!=='daa')));}}>Use built-in day-ahead</button>}
              </div>
              <p className="sub">Czech delivery · Day-ahead required. Add either or both intraday stages.</p>
              {sources.configured&&!frozen&&<ReusePeriod current={linked?period:undefined} choose={range=>{
                const next={...files};delete next.daa;upload(next);link(true);dates(range);invalidate();
              }}/>}
              {linked&&!frozen&&<div className="battery-fields">{(['start','end'] as const).map(k=><label key={k}>{k==='start'?'From':'Through'}
                <input type="date" min="2016-01-01" value={period[k]} onChange={e=>{dates({...period,[k]:e.target.value});invalidate();}}/></label>)}</div>}
              <div className="dataset-list">{markets.map(m=>frozen?
                study?.preview.markets.includes(m)&&<DatasetRow key={m} market={m} source="Saved prices" included locked/>:
                <DatasetRow key={m} prefix="hybrid-" market={m} file={files[m]} included={!!files[m]||m==='daa'&&linked}
                  source={m==='daa'?linked?'Built-in · CZ':'Required CSV':undefined} choose={f=>{
                    const next={...files};if(f)next[m]=f;else delete next[m];
                    if(m==='daa')link(false);upload(next);invalidate();
                  }}/>)}</div>
              {!linked&&!frozen&&<details className="form-extra"><summary>CSV options · Europe/Prague</summary>
                <p>Use datetime,price in €/MWh. Intraday prices require quarter-hour delivery.</p>
                <label>Day-ahead product <select value={product} onChange={e=>{chooseProduct(e.target.value);invalidate();}}>
                  <option value="auto">Auto</option><option value="60">Hourly</option><option value="15">15 minutes</option>
                </select></label></details>}
              <details className="form-extra"><summary>Advanced · {weather?'Weather sensitivity':'Historical delivery'}</summary>
              <div className="row-line"><label>Study mode <select value={s.studyMode} onChange={e=>update({studyMode:e.target.value as SolarSettings['studyMode']})}>
                <option value="historical">Historical backtest</option><option value="weather">Weather sensitivity</option>
              </select></label>
              {weather&&priceYears.length>0&&<label>Price year <select value={priceYear??''} onChange={e=>update({priceYear:+e.target.value})}>
                {priceYears.map(y=><option key={y}>{y}</option>)}</select></label>}</div>
              <p className="sub">{weather?'Replay one price year across PV weather years on identical eligible days.':'Match generation and prices by actual delivery date.'}</p></details>
            </section>}
            <section className="size-panel space-y-4"><h2>{btm?'Site profiles':'PV profile'}</h2>
              {catalogError&&<p className="notice">Built-in profiles are unavailable. Upload CSVs to continue.</p>}
              <div className="dataset-list">{(btm?['pv','load'] as const:['pv'] as const).map(k=>
                <ProfileRow key={k} kind={k} info={profiles[k]} required={missing.includes(k)} working={work}
                  source={k==='pv'?catalog?.years.length?'Czech PV · '+catalog.years.length+' years':'':sites.length?siteName(sites[0]):''}
                  onChange={v=>{const next={...profiles};if(v)next[k]=v;else delete next[k];attach(next);require(needed.filter(n=>n!==k));update(k==='load'?{rescaleLoad:false}:{});}}/>)}</div>
              {!profiles.pv&&<label className="block">PV technology <select value={s.technology} onChange={e=>update({technology:e.target.value as Technology})}>
                {(btm?['industrial','residential'] as const:['fixed','tracking'] as const).map(k=><option key={k} value={k}>{technologies[k]}</option>)}
              </select></label>}
              {btm&&!profiles.load&&<label className="block">Consumption profile
                <select className="w-full" value={sites.length===1?sites[0]:''} onChange={e=>update({sites:[e.target.value]})}>
                  <option disabled value="">Choose one profile</option>
                  {presets.map(p=><option key={p.id} value={p.id}>{p.label}</option>)}
                  {sites.length===1&&!presets.some(p=>p.id===sites[0])&&<option value={sites[0]}>{siteName(sites[0])}</option>}
                </select>
              </label>}
              {btm&&!profiles.pv&&<label className="block">Weather year <select value={years.length===1?years[0]:''} onChange={e=>update({years:[+e.target.value]})}>
                <option disabled value="">Choose one year</option>{catalog?.years.map(y=><option key={y}>{y}</option>)}</select></label>}
              {btm&&<p className="sub">{sites.length===1?siteName(sites[0]):sites.length+' profiles'} · {years.join(', ')} · Hourly dispatch. Quarter-hour data is averaged. Built-in load profiles are examples.</p>}
              {btm&&<details className="form-extra"><summary>Advanced · Scenarios · {years.length} {years.length===1?'year':'years'} × {sites.length} {sites.length===1?'profile':'profiles'}</summary>
                {(['years','sites'] as const).map(k=>(k==='years'?!profiles.pv:!profiles.load)&&<div key={k} className="space-y-2">
                  <div className="row-line"><b>{k==='years'?'Czech weather years':'Load profiles · LG 01–30 are 2017 examples'}</b>
                    <button className="text-action" onClick={()=>update({[k]:k==='years'?catalog?.years:presets.length?presets.map(p=>p.id):catalog?.loadSites})}>{k==='years'?'Select all':'Select presets'}</button></div>
                  <div className="flex gap-1 flex-wrap">{(k==='years'?catalog?.years:[...presets.map(p=>p.id),...catalog?.loadSites??[]])?.map(val=>{
                    const active=(k==='years'?years:sites as (string|number)[]) as (string|number)[];
                    return <button key={val} className="size-chip" aria-pressed={active.includes(val)} onClick={()=>{
                      const next=active.includes(val)?active.filter(v=>v!==val):[...active,val];
                      update({[k]:next});
                    }}>{typeof val==='string'?siteName(val):val}</button>;
                  })}</div>
                </div>)}
              </details>}
              <details className="form-extra"><summary>Profile CSV format</summary>
                <p>Use datetime,capacity_factor for PV{btm?' and datetime,load_mw for consumption':''}. Interval starts in UTC or with an offset, every 15 or 60 minutes. Templates contain illustrative data.</p>
                <p>{btm?'Use complete UTC calendar years. Consumption uses one year. Quarter-hour values are averaged to hourly MW.':'Weather sensitivity uses complete UTC years. Historical studies match timestamps. Hourly PV is held constant for each quarter.'}</p>
              </details>
            </section>
            {btm&&<section className="size-panel space-y-3"><h2>Consumption and tariffs</h2>
              {profiles.load&&<label><input type="checkbox" checked={!!s.rescaleLoad} onChange={e=>update({rescaleLoad:e.target.checked})}/> Rescale annual consumption</label>}
              <div className="battery-fields">
                {profiles.load&&!s.rescaleLoad?<b>{number(profiles.load.total)} MWh/year · Uploaded total</b>:<NumberField label="Annual site consumption (MWh)" min={.000001} value={visible(s.annualLoadMWh)} onChange={v=>update({annualLoadMWh:numeric(v)})}/>}
                <NumberField label="Import tariff (€/MWh)" value={visible(s.importTariff)} onChange={v=>update({importTariff:numeric(v)})}/>
                <NumberField label="Export tariff (€/MWh)" value={visible(s.exportTariff)} onChange={v=>update({exportTariff:numeric(v)})}/>
              </div>
            </section>}
          </>}
          {step===1&&<section className="size-panel space-y-4">
            <h2>System configuration</h2>
            <div className="row-line">
              <strong>{!auto?sizing?'Manual comparison':'Single system':plan?solarOnly?'PV only':plan.goal==='joint'?'Size PV and storage together':'PV first, then storage':'Size storage for a fixed PV plant'}</strong>
              {btm&&<button className="text-action" onClick={()=>go(0)}>Change project</button>}
            </div>
            <details className="form-extra"><summary>Advanced · {auto?'Manual sizing and comparisons':'Manual mode active'}</summary>
              <div className="mode-buttons">
                <button className="size-chip" aria-pressed={!auto&&!sizing} onClick={()=>update(btm?
                  {pvPlan:null,search:null,mode:'manual',sizes:[sizes[0]]}:{charging:s.charging==='compare'?'pv_grid':s.charging,search:null})}>Single system</button>
                {btm&&<button className="size-chip" aria-pressed={sizing} onClick={()=>update({mode:'sizing',pvPlan:null,search:null,
                  sizes:sizes.length>1?sizes:[{...sizes[0],batteryMW:0,batteryMWh:0},sizes[0]],costs:costs??blankCosts})}>Compare sizes</button>}
                {!btm&&<button className="size-chip" aria-pressed={!!auto} onClick={()=>update({search:auto??automatic,costs:costs??retrofit})}>Auto size BESS</button>}
                {plan&&!solarOnly&&<button className="size-chip" aria-pressed={plan.goal==='staged'}
                  onClick={()=>update({pvPlan:{...plan,goal:plan.goal==='staged'?'joint':'staged'}})}>PV first, then BESS</button>}
              </div>
            </details>
            <div className="row-line"><h3>Capacity units</h3><div className="mode-buttons">{['kW / kWh','MW / MWh'].map((label,i)=>
              <button key={label} className="size-chip" aria-pressed={small===!i} onClick={()=>units(!i)}>{label}</button>)}</div></div>
            {plan&&<div className="space-y-3">
              <h3>New PV installation</h3>
              <p className="sub">{solarOnly?'Find the PV size with the highest savings against grid only.':plan.goal==='joint'?'Compare PV alone, storage at the leading PV size and the best combined design.':'Choose PV first, then size storage at that fixed capacity.'}</p>
              <NumberField label={"PV site limit ("+unit+"p)"} value={display(plan.limit)} onChange={v=>update({pvPlan:{...plan,limit:input(v),step:input(v)/6}})}/>
              <details className="form-extra"><summary>Advanced · PV comparison points</summary>
                <NumberField label={"Starting PV step ("+unit+"p)"} value={display(plan.step)} onChange={v=>update({pvPlan:{...plan,step:input(v)}})}/>
                <p className="sub">Up to 24 comparison points. Continuous sizing can select values between them.</p>
              </details>
              {solarOnly&&auto&&<BudgetField project value={auto.budget} change={budget=>update({search:{...auto,budget}})}/>}
            </div>}
            {btm&&auto&&!plan&&<NumberField label={"PV capacity ("+unit+"p)"} min={.000001} value={display(pv)}
              onChange={v=>update({sizes:[{...sizes[0],pvMWp:input(v)},...sizes.slice(1)]})}/>}
            {btm&&!auto&&<>
              <p className="sub">{sizing?'Compare up to 12 configurations against grid only.':'Includes grid-only and PV-only benchmarks.'} Set both battery fields to zero for PV only.</p>
              {sizes.map((item,i)=><div key={i} className="space-y-2">
                {sizing&&<div className="row-line"><b>Candidate {i+1}</b><button className="text-action" disabled={sizes.length===1} onClick={()=>update({sizes:sizes.filter((_,j)=>i!==j)})}>Remove</button></div>}
                <div className="grid gap-3 sm:grid-cols-3">{(['pvMWp','batteryMW','batteryMWh'] as const).map((k,n)=>
                  <NumberField key={k} label={['PV capacity ('+unit+'p)','Battery power ('+unit+')','Usable energy ('+unit+'h)'][n]} value={display(item[k])}
                    onChange={v=>update({sizes:sizes.map((x,j)=>j===i?{...x,[k]:input(v)}:x)})}/>)}</div></div>)}
              {sizing&&<button className="outline-action" disabled={sizes.length>=12} onClick={()=>update({sizes:[...sizes,{...sizes.at(-1)!}]})}>Add configuration</button>}
            </>}
            <div className="battery-fields">
              {!btm&&<><NumberField label={"PV capacity ("+unit+"p)"} min={!auto&&s.charging==='pv_grid'?0:.000001} value={display(s.pvMWp)} onChange={v=>update({pvMWp:input(v)})}/>
                <label>Charging source<select className="block mt-1 w-full" value={s.charging} onChange={e=>{setPairEnergy(undefined);update({charging:e.target.value as SolarSettings['charging'],
                  ...(e.target.value==='compare'&&!auto?{search:automatic,costs:costs??retrofit}:{}),
                  ...(e.target.value==='compare'&&auto?.refine?{search:{...auto,refine:false,adaptive:true}}:{})});}}>
                  <option value="pv">Green · PV only</option><option value="pv_grid">Gray · PV and grid</option><option value="compare">Compare both</option></select></label>
                {s.charging!=='pv'&&<>
                  <NumberField label={"Import limit ("+unit+")"} value={display(s.importLimitMW)} onChange={v=>update({importLimitMW:input(v)})}/>
                  <NumberField label="Grid import fee (€/MWh)" required={false} value={s.importFee??''} onChange={v=>update({importFee:v===''?null:+v})}/>
                  <NumberField label="Extra grid access CAPEX (€)" value={visible(s.gridConnection??0)} onChange={v=>update({gridConnection:numeric(v)})}/>
                </>}</>}
              <NumberField label={'Export limit ('+unit+')'+(btm?' · optional':'')} required={!btm} value={display(s.exportLimitMW)} onChange={v=>update({exportLimitMW:btm&&!v?null:input(v)})}/>
            </div>
            {!btm&&s.charging==='pv_grid'&&<p className="sub">Grid charging follows the standalone market sequence, with shared import and export limits. For a matched comparison, set standalone charge to 0–100% with daily empty boundaries.{!auto&&' Set PV to 0 MWp for a grid-only check.'}</p>}
            {!btm&&s.charging!=='pv'&&s.importFee==null&&<p className="notice">Import fees are unknown and excluded. Enter 0 for confirmed free access.</p>}
            {s.charging==='compare'&&auto&&<details className="form-extra"><summary>Advanced · {same?'Same battery':'Optimise green and gray'}</summary>
              <p className="sub">Both rules use identical prices, solar and site limits. Each size is evaluated twice.</p>
              <div className="mode-buttons"><button className="size-chip" aria-pressed={same}
                onClick={()=>{
                  if(same)return;
                  const power=positive(battery.maxPowerMW)?battery.maxPowerMW:1;
                  const energy=positive(battery.capacityMWh)?battery.capacityMWh:4;
                  setPairEnergy(energy);
                  update({search:{unit:'MW',step:power,limit:power,durations:[energy/power],budget:auto.budget,refine:false}});
                }}>Same battery</button>
                <button className="size-chip" aria-pressed={!!auto.adaptive} onClick={()=>update({search:{...defaultSearch,budget:auto.budget,adaptive:true}})}>Optimise each</button></div></details>}
            {same&&<div className="battery-fields">
              <NumberField label={'Battery power ('+unit+')'} value={display(auto.limit)} onChange={v=>{
                const energy=pairEnergy??auto.limit*auto.durations[0];
                setPairEnergy(energy);
                update({search:{...auto,limit:input(v),step:input(v),durations:[energy/input(v)]}});
              }}/>
              <NumberField label={'Usable energy ('+unit+'h)'} value={display(pairEnergy??auto.limit*auto.durations[0])} onChange={v=>{
                setPairEnergy(input(v));update({search:{...auto,durations:[input(v)/auto.limit]}});
              }}/>
              <BudgetField value={auto.budget} change={budget=>update({search:{...auto,budget}})}/>
            </div>}
            {auto&&!same&&<details className="form-extra"><summary>Advanced · Retain {visible(auto.targetPercent??95)}% of peak net benefit</summary>
              <NumberField label="Minimum share of peak net savings (%)" min={1} max={100} value={visible(auto.targetPercent??95)}
                onChange={v=>update({search:{...auto,targetPercent:numeric(v)}})}/>
              <p className="sub">Compare maximum net savings and lowest upfront cost at this target. {btm&&years.length*sites.length===1&&(plan?plan.goal!=='staged':auto.adaptive)?'One site-year allows continuous sizing with hourly verification.':'The comparison uses tested designs.'}</p>
            </details>}
            {auto&&!solarOnly&&!same&&<SolarGridFields small={small} paired={s.charging==='compare'} project={!!plan} singleSite={!!plan&&years.length*sites.length===1} q={auto} pv={previewPower} change={search=>update({search})}/>}
            {hasBattery&&<details className="form-extra" open={!auto}><summary>{auto?'Advanced · ':''}Battery settings · {number(battery.roundtripEfficiency*100)}% efficiency · €{battery.wearCostPerMWh}/MWh wear · {battery.maxCyclesPerDay??'Unlimited'} cycles/day</summary><div className="battery-fields">
              <BatteryFields small={small} dimensions={!btm&&!auto} value={battery} setValue={battery=>update({battery})}/>
            </div></details>}
            <p className="sub">{btm?'Charge from surplus PV and discharge to site demand. Energy carries overnight. Blank export limit allows unlimited export.':'PV and battery share a connection. Negative prices can lead to curtailment.'}</p>
          </section>}
          {step===2&&<section className="size-panel space-y-4"><h2>Project investment</h2>
            {!sizing&&!auto&&<label><input type="checkbox" checked={!!costs} onChange={e=>update({costs:e.target.checked?blankCosts:null})}/> Include investment costs</label>}
            <p className="sub">{plan?'Rank total net savings against grid only. ':auto?'Rank incremental net versus the same PV without storage. ':sizing?'Costs are required to rank configurations. ':''}Fixed costs and capital recovery apply to modelled days. Wear is included in operating margin.</p>
            {costs&&<ProjectFields newBuild={!!plan} costs={costs} change={costs=>update({costs})} battery={hasBattery}/>}
          </section>}
          {step===3&&<section className="size-panel space-y-4"><h2>Review inputs</h2>
            {steps.slice(0,3).map((label,i)=><div className="review-row" key={label}>
              <b>{label}</b><span>{issues[i]||[btm?number(annual!)+' MWh/year · '+s.importTariff+' / '+s.exportTariff+' €/MWh':summary[1][1],
                summary[2][1],summary[4][1]][i]}</span><button className="text-action" onClick={()=>go(i)}>Edit</button></div>)}
            <p className="sub">Historical simulation with perfect foresight. Check the scenarios and exclusions before comparing returns.</p>
          </section>}
        </fieldset>
        <aside className="space-y-4">
          {step===0&&study&&<MarketPreview key={study.studyId} study={study} compact={false}/>}
          {step<2&&btm&&sites.length>0&&years.length>0&&<LoadPreview site={sites[0]} year={years.at(-1)!} profiles={profiles}
            tech={s.technology} power={positive(pv)?pv!:0} annual={annual||0} limit={!!plan}/>}
          {step<2&&!btm&&<ProfilePreview tech={s.technology} year={!weather&&priceYear&&years.includes(priceYear)?priceYear:years.at(-1)}
            profile={profiles.pv} power={previewPower}/>}
          {step!==0&&review}
        </aside>
      </div>
      <div className="run-bar">
        {job.busy?<div className="run-progress"><b>{job.state?.paused?'Paused between evaluations · keep this page open':estimate(started,job.state?.completed??0,job.state?.total??1)}</b><JobProgress busy state={job.state} unit={btm?'scenarios':'days'}/>
            {auto&&job.id&&<button className="outline-action" onClick={()=>void request('/api/solar/'+job.id+'/pause?paused='+!job.state?.paused,{method:'POST'}).catch(e=>warn(e.message))}>
              {job.state?.paused?'Resume search':'Pause search'}</button>}
            {auto&&job.id&&<button className="outline-action" onClick={()=>void request('/api/solar/'+job.id+'/cancel',{method:'POST'}).catch(e=>warn(e.message))}>Cancel search</button>}</div>:<>
          <div className="run-status"><strong>{working?'Checking inputs…':issues[step]||(step===3?problem:null)||('Ready for '+(steps[step+1]??'calculation'))}</strong>
            <small>{edited?stored?'Draft saved · Reuse CSVs after reload':'Browser storage unavailable':title+' · Historical simulation'}</small></div>
          <div className="run-actions">
            {step>0&&<button disabled={busy} className="outline-action" onClick={()=>go(step-1)}><ChevronLeft size={16}/>Back</button>}
            {!btm&&!step&&!frozen&&<button className={study?'outline-action':'primary-action'} disabled={busy||(!files.daa&&!linked)||linked&&(!period.start||!period.end||period.start>period.end)} onClick={()=>void validate()}>{study?'Refresh prices':'Preview prices & coverage'}</button>}
            {step<3&&<button className="primary-action" disabled={busy||!!issues[step]} onClick={()=>go(step+1)}>{step===2?'Review':steps[step+1]}<ArrowRight size={16}/></button>}
            {step===3&&<button className={'primary-action'} disabled={busy||!!problem} onClick={calculate}><Play size={15}/>Run {title}</button>}
          </div>
        </>}
      </div>
    </div>}
  </div>;
}
