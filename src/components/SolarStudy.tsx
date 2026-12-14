import {useContext,useEffect,useState,type RefObject} from 'react';
import {ArrowRight,Check,ChevronLeft,Play,Save,SlidersHorizontal} from 'lucide-react';
import {request,validateStudy} from '../lib/api';
import {Sources} from '../lib/sources';
import {markets,marketLabels,type Market} from '../types';
import {solarNames,type SolarSnapshot,type SolarSettings,type SolarKind,type SaveSolar,type Catalog,
  type SolarCell,type SolarSearchResult,type Overrides,type HybridResult,type BtmResult,type Technology} from '../lib/solar';
import {defaultBattery,number,useSolarJob} from '../lib/solarUi';
import {estimate,readSetup,saveSetup} from '../lib/setup';
import {NumberField,BatteryFields,JobProgress} from './SolarUi';
import {ProfileRow,ProfilePreview} from './SolarProfiles';
import {DatasetRow} from './ReserveSetup';
import MarketPreview from './MarketPreview';
import UtilityHybrid from './UtilityHybrid';
import BehindMeter from './BehindMeter';

import {blankCosts,defaultSearch,previewGrid,validProject} from '../lib/solarSizing';
import {SolarGridFields,ProjectFields} from './SolarSizingSetup';
import SolarSearchResults from './SolarSearchResults';

const steps=['Data','System','Investment','Calculate'];
const size={pvMWp:1,batteryMW:1,batteryMWh:4};
function defaults(btm:boolean):SolarSettings{
  return btm?{technology:'industrial',battery:defaultBattery,annualLoadMWh:NaN,importTariff:NaN,exportTariff:NaN,
    mode:'manual',sizes:[size],exportLimitMW:null}:{technology:'fixed',battery:defaultBattery,
    studyMode:'historical',pvMWp:1,importLimitMW:1,exportLimitMW:1,charging:'pv'};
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
    years:initial.profiles.pv?undefined:initial.settings.years,
    sites:initial.profiles.load?undefined:initial.settings.sites}:defaults(btm));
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
  const auto=s.search;
  const sizing=btm&&s.mode==='sizing'&&!auto;
  const sizes=s.sizes??[];
  const hasBattery=!!auto||!btm||sizes.some(o=>o.batteryMW>0);
  const years=profiles.pv?.years??s.years??catalog?.years??[];
  const sites=profiles.load?['Uploaded load']:s.sites??catalog?.loadSites??[];
  const annual=profiles.load&&!s.rescaleLoad?profiles.load.total:s.annualLoadMWh;
  const weather=s.studyMode==='weather';
  const priceYears=[...new Set(study?.preview.includedDates.map(d=>+d.slice(0,4)))];
  const priceYear=priceYears.includes(s.priceYear??0)?s.priceYear:priceYears.at(-1);
  const battery=s.battery;
  const costs=s.costs;

  const pv=btm?sizes[0]?.pvMWp:s.pvMWp;
  const grid=auto?previewGrid(auto,pv!,costs):undefined;
  const workload=(1+(grid?.tests??0))*(btm?years.length*sites.length:
    (study?.preview.includedDates.filter(d=>!weather||+d.slice(0,4)===priceYear).length??0)*(weather?years.length:1));
  const tooLarge=grid?.known&&workload>(btm?6000:50000);
  const dataIssue=missing.length?'Reattach missing CSVs or use defaults.':
    !years.length?'Select a PV profile.':
    (btm||weather)&&profiles.pv&&profiles.pv.fullYears.length!==years.length?'Complete UTC PV years required.':
    btm?(!sites.length?'Select a consumption profile.':!positive(annual)?'Enter annual consumption.':
      !valid(s.importTariff)||!valid(s.exportTariff)?'Enter both tariffs.':''):
    !study?.preview.canRun?'Preview valid day-ahead prices.':
    !weather&&!priceYears.some(y=>years.includes(y)||years.includes(y-1)&&profiles.pv)?'Choose matching PV years or use weather sensitivity.':'';
  const systemIssue=grid?.error||(!positive(pv)||btm&&!auto&&sizes.some(o=>!positive(o.pvMWp)||!valid(o.batteryMW)||!valid(o.batteryMWh)||!!o.batteryMW!==!!o.batteryMWh)?
    'Check PV and battery sizes.':!btm&&(!auto&&(!positive(battery.capacityMWh)||!positive(battery.maxPowerMW))||!valid(s.importLimitMW)||!valid(s.exportLimitMW))||
      btm&&s.exportLimitMW!=null&&!valid(s.exportLimitMW)?'Check system dimensions and limits.':
      hasBattery&&(!positive(battery.roundtripEfficiency)||battery.roundtripEfficiency>1||!valid(battery.wearCostPerMWh)||battery.maxCyclesPerDay!=null&&!valid(battery.maxCyclesPerDay))?'Check battery assumptions.':'');
  const costIssue=((sizing||auto)&&!costs)||costs&&!validProject(costs,hasBattery)?'Complete the investment assumptions.':
    tooLarge?'Reduce the search range or scenarios, or try coarse search.':'';
  const issues=[dataIssue,systemIssue,costIssue];
  const problem=issues.find(Boolean);
  function invalidate(){preview(undefined);freeze(false);update({});}
  async function validate(){
    work(true);warn('');
    try{preview(await validateStudy(files,'Europe/Prague',linked?'auto':product,linked?{...period,zone:'CZ'}:undefined));}
    catch(e){warn((e as Error).message);preview(undefined);}
    finally{work(false);}
  }
  function adoptDesign(cell:SolarCell){
    if(!last||edited)return;
    const base=last.settings;
    const config={...base,search:null,...(btm?{sizes:[{pvMWp:base.sizes![0].pvMWp,batteryMW:cell.mw,batteryMWh:cell.mwh}],
      years:last.profiles.pv?undefined:base.years,sites:last.profiles.load?undefined:base.sites}:
      {battery:{...base.battery,maxPowerMW:cell.mw,capacityMWh:cell.mwh}})};
    update(config);
    edit(true);go(1);
  }
  function calculate(){
    if(problem||busy)return;
    if(last&&!last.name&&!window.confirm('A successful run will replace the previous unsaved results. Continue?'))return;
    const settings={...s,...(btm&&auto?{mode:'manual' as const,sizes:[{pvMWp:pv!,batteryMW:0,batteryMWh:0}]}:{}),costs:costs&&!hasBattery?{...costs,connection:0,fixed:0,batteryCapexPerMW:0,batteryCapexPerMWh:0,batteryOpexPerMWhYear:0,batteryLifeYears:costs.batteryLifeYears||15}:costs,
      battery:auto?{...battery,maxPowerMW:1,capacityMWh:1}:hasBattery?battery:defaultBattery,
      ...(btm?{annualLoadMWh:annual,years:profiles.pv?years:s.years,sites:profiles.load?undefined:s.sites}:
        {priceYear:weather?priceYear:null})};
    const body={...settings,pvProfileId:profiles.pv?.id,loadProfileId:profiles.load?.id,studyId:study?.studyId};
    startClock(Date.now());warn('');
    void job.start('/api/'+kind+'/runs',body,run=>{
      complete({kind,name:'',run,profiles,settings,study});
      mark(false);setDraft(undefined);saveSetup(storage);edit(false);go(0);
    });
  }
  const summary=[
    ['PV generation',profiles.pv?.filename??technologies[s.technology]],
    [btm?'Load profile':'Markets',btm?profiles.load?.filename??sites.length+' site shapes':study?.preview.markets.map(k=>marketLabels[k]).join(' + ')??'Preview required'],
    ['System',auto?(visible(pv)||'—')+' MWp · Auto size BESS':sizing?sizes.length+' configurations':(visible(pv)||'—')+' MWp · '+(btm?sizes[0]?.batteryMW:battery.maxPowerMW)+' MW / '+(btm?sizes[0]?.batteryMWh:battery.capacityMWh)+' MWh'],
    [btm?'Scenarios':'Delivery',btm?years.length*sites.length+' site / year pair'+(years.length*sites.length===1?'':'s'):(study?.preview.modelledDays??0)+' eligible price days'],
    ['Investment',costs?(costs.existingPV?'Existing PV · Sunk CAPEX excluded':'New PV · Project costs included'):'Operating results only']
  ];
  const review=<section className="size-panel setup-summary"><h2>Study summary</h2>{summary.map(([key,v])=>
    <div key={key}><span className="sub">{key}</span><p><strong>{v}</strong></p></div>)}
    {auto&&grid?.levels&&positive(pv)&&<div className="space-y-2">
      <strong>{number(grid.levels[0],5)}–{number(grid.levels.at(-1)!,5)} MW · {grid.total} sizes</strong>
      <p>{grid.known&&auto.budget!=null?grid.eligible+' within budget · ':''}Up to {grid.tests} battery tests + PV only</p>
      <p className="sub">Up to {number(workload,0)} {btm?'site-year simulations':'delivery-day simulations'}. {auto.durations.join(' / ')} h.</p>
      {grid.known&&!grid.eligible&&<p className="notice">No battery fits this budget. Only PV will be evaluated.</p>}
    </div>}
    {btm?<p className="sub">Hourly · Solar-only charging · Annual energy balance</p>:<p className="sub">15-minute dispatch · Prague delivery time · Daily empty start and finish</p>}
  </section>;
  const previewPower=positive(pv)?pv!:1;
  return <div className="solar-space">
    <div className="study-heading">
      <div><h1>{!editing&&last?.name|| (btm?'Behind the meter':'PV + BESS')}</h1>
        <p className="sub">{btm?'Compare site bills, solar self-consumption and storage savings.':'Co-optimise solar generation and battery storage at a shared grid connection.'}</p></div>
      <div className="flex flex-wrap gap-2">{last&&(editing?
        <button className="outline-action" disabled={busy} onClick={()=>edit(false)}>Back to results</button>:<>
          <span className="save-state">{last.name?'Saved':'Unsaved results'}{edited?' · Inputs edited':''}</span>
          <button className="outline-action" onClick={()=>solarSave.current?.({runId:last.run.runId,pricing:last.settings.search?{costs:last.settings.costs!,budget:last.settings.search.budget}:undefined,name:last.name||title+' '+new Date().toISOString().slice(0,10),saved:name=>complete({...last,name})})}><Save size={16}/>Save copy</button>
          <button className="outline-action" onClick={()=>{edit(true);go(0);}}><SlidersHorizontal size={16}/>Edit inputs</button>
        </>)}</div>
    </div>
    {last&&<div hidden={editing}>
      {edited&&<p className="notice">Showing the last completed study. Your draft has not been calculated.</p>}
      {last.run.result&&'search' in last.run.result?<SolarSearchResults key={last.run.runId} snapshot={last} result={last.run.result} adoptDesign={edited?undefined:adoptDesign}
        apply={(pricing,search)=>{
          const settings={...last.settings,costs:pricing.costs,search:{...last.settings.search!,budget:pricing.budget}};
          complete({...last,name:'',settings,run:{...last.run,result:{...last.run.result as SolarSearchResult,search}}});
          if(!edited)set({...s,costs:pricing.costs,search:settings.search});
        }}/>:btm?<BehindMeter key={last.run.runId} snapshot={last} result={last.run.result as BtmResult}/>:
        <UtilityHybrid key={last.run.runId} snapshot={last} result={last.run.result as HybridResult}/>}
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
            {missing.length>0&&<div className="notice row-line">Reattach {missing.join(', ')}.
              <button className="text-action" onClick={()=>require([])}>Use defaults for missing files</button></div>}
            {!btm&&<section className="size-panel space-y-3">
              <div className="row-line"><h2>Market prices</h2>
                {frozen?<button className="text-action" onClick={()=>{invalidate();link(sources.configured);}}>Change prices</button>:
                sources.configured&&!linked&&<button className="text-action" onClick={()=>{invalidate();link(true);upload(Object.fromEntries(Object.entries(files).filter(([k])=>k!=='daa')));}}>Use built-in day-ahead</button>}
              </div>
              <p className="sub">Czech delivery · Day-ahead required. Add either or both intraday stages.</p>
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
              <div className="row-line"><label>Study mode <select value={s.studyMode} onChange={e=>update({studyMode:e.target.value as SolarSettings['studyMode']})}>
                <option value="historical">Historical backtest</option><option value="weather">Weather sensitivity</option>
              </select></label>
              {weather&&priceYears.length>0&&<label>Price year <select value={priceYear??''} onChange={e=>update({priceYear:+e.target.value})}>
                {priceYears.map(y=><option key={y}>{y}</option>)}</select></label>}</div>
              <p className="sub">{weather?'Replay one price year across PV weather years on identical eligible days.':'Match generation and prices by actual delivery date.'}</p>
            </section>}
            <section className="size-panel space-y-4"><h2>{btm?'Site profiles':'PV profile'}</h2>
              {catalogError&&<p className="notice">Built-in profiles are unavailable. Upload CSVs to continue.</p>}
              <div className="dataset-list">{(btm?['pv','load'] as const:['pv'] as const).map(k=>
                <ProfileRow key={k} kind={k} info={profiles[k]} required={missing.includes(k)} working={work}
                  source={k==='pv'?catalog?.years.length?'Czech PV · '+catalog.years.length+' years':'':sites.length?'German examples':''}
                  onChange={v=>{const next={...profiles};if(v)next[k]=v;else delete next[k];attach(next);require(needed.filter(n=>n!==k));update(k==='load'?{rescaleLoad:false}:{});}}/>)}</div>
              {!profiles.pv&&<label className="block">PV technology <select value={s.technology} onChange={e=>update({technology:e.target.value as Technology})}>
                {(btm?['industrial','residential'] as const:['fixed','tracking'] as const).map(k=><option key={k} value={k}>{technologies[k]}</option>)}
              </select></label>}
              {btm&&<details className="form-extra"><summary>Scenario selection · {years.length} {years.length===1?'year':'years'} × {sites.length} {sites.length===1?'profile':'profiles'}</summary>
                {(['years','sites'] as const).map(k=>(k==='years'?!profiles.pv:!profiles.load)&&<div key={k} className="space-y-2">
                  <div className="row-line"><b>{k==='years'?'Czech weather years':'German industrial load shapes'}</b>
                    <button className="text-action" onClick={()=>update({[k]:undefined})}>Select all</button></div>
                  <div className="flex gap-1 flex-wrap">{(k==='years'?catalog?.years:catalog?.loadSites)?.map(val=>{
                    const active=(k==='years'?years:sites as (string|number)[]) as (string|number)[];
                    return <button key={val} className="size-chip" aria-pressed={active.includes(val)} onClick={()=>{
                      const next=s[k]==null?[val]:active.includes(val)?active.filter(v=>v!==val):[...active,val];
                      update({[k]:next});
                    }}>{val}</button>;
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
            <div className="mode-buttons">
              <button className="size-chip" aria-pressed={!auto&&!sizing} onClick={()=>update(btm?
                {search:null,mode:'manual',sizes:[sizes[0]]}:{search:null})}>Single system</button>
              {btm&&<button className="size-chip" aria-pressed={sizing} onClick={()=>update({mode:'sizing',search:null,
                sizes:sizes.length>1?sizes:[{...sizes[0],batteryMW:0,batteryMWh:0},sizes[0]],costs:costs??blankCosts})}>Compare sizes</button>}
              <button className="size-chip" aria-pressed={!!auto} onClick={()=>update({search:auto??defaultSearch,costs:costs??blankCosts})}>Auto size BESS</button>
            </div>
            {btm&&auto&&<NumberField label="PV capacity (MWp)" min={.000001} value={visible(pv)}
              onChange={v=>update({sizes:[{...sizes[0],pvMWp:numeric(v)},...sizes.slice(1)]})}/>}
            {btm&&!auto&&<>
              <p className="sub">{sizing?'Compare up to 12 configurations against grid only.':'Includes grid-only and PV-only benchmarks.'} Set both battery fields to zero for PV only.</p>
              {sizes.map((item,i)=><div key={i} className="space-y-2">
                {sizing&&<div className="row-line"><b>Candidate {i+1}</b><button className="text-action" disabled={sizes.length===1} onClick={()=>update({sizes:sizes.filter((_,j)=>i!==j)})}>Remove</button></div>}
                <div className="grid gap-3 sm:grid-cols-3">{(['pvMWp','batteryMW','batteryMWh'] as const).map((k,n)=>
                  <NumberField key={k} label={['PV capacity (MWp)','Battery power (MW)','Usable energy (MWh)'][n]} value={visible(item[k])}
                    onChange={v=>update({sizes:sizes.map((x,j)=>j===i?{...x,[k]:numeric(v)}:x)})}/>)}</div></div>)}
              {sizing&&<button className="outline-action" disabled={sizes.length>=12} onClick={()=>update({sizes:[...sizes,{...sizes.at(-1)!}]})}>Add configuration</button>}
            </>}
            <div className="battery-fields">
              {!btm&&<><NumberField label="PV capacity (MWp)" min={.000001} value={visible(s.pvMWp)} onChange={v=>update({pvMWp:numeric(v)})}/>
                <label>Charging source<select className="block mt-1 w-full" value={s.charging} onChange={e=>update({charging:e.target.value as SolarSettings['charging']})}>
                  <option value="pv">PV only</option><option value="pv_grid">PV and grid</option></select></label>
                <NumberField label="Import limit (MW)" value={visible(s.importLimitMW)} onChange={v=>update({importLimitMW:numeric(v)})}/></>}
              <NumberField label={btm?'Export limit (MW) · optional':'Export limit (MW)'} required={!btm} value={visible(s.exportLimitMW)} onChange={v=>update({exportLimitMW:btm&&!v?null:numeric(v)})}/>
            </div>
            {auto&&<SolarGridFields q={auto} pv={previewPower} change={search=>update({search})}/>}
            {hasBattery&&<><h3>Battery settings</h3><div className="battery-fields">
              <BatteryFields dimensions={!btm&&!auto} value={battery} setValue={battery=>update({battery})}/>
            </div></>}
            <p className="sub">{btm?'Charge from surplus PV and discharge to site demand. Energy carries overnight. Blank export limit allows unlimited export.':'PV and battery share a connection. Negative prices can lead to curtailment.'}</p>
          </section>}
          {step===2&&<section className="size-panel space-y-4"><h2>Project investment</h2>
            {!sizing&&!auto&&<label><input type="checkbox" checked={!!costs} onChange={e=>update({costs:e.target.checked?blankCosts:null})}/> Include investment costs</label>}
            <p className="sub">{auto?'Rank incremental net versus the same PV without storage. ':sizing?'Costs are required to rank configurations. ':''}Fixed costs and capital recovery apply to modelled days. Wear is included in operating margin.</p>
            {costs&&<ProjectFields costs={costs} change={costs=>update({costs})} battery={hasBattery}/>}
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
          {step<2&&<ProfilePreview tech={s.technology} year={years.at(-1)} site={btm?sites[0]:undefined}
            profiles={profiles} btm={btm} power={previewPower} annual={annual||0}/>}
          {step!==0&&review}
        </aside>
      </div>
      <div className="run-bar">
        {job.busy?<div className="run-progress"><b>{estimate(started,job.state?.completed??0,job.state?.total??1)}</b><JobProgress busy state={job.state} unit={btm?'scenarios':'days'}/>
            {auto&&job.id&&<button className="outline-action" onClick={()=>void request('/api/solar/'+job.id+'/cancel',{method:'POST'}).catch(e=>warn(e.message))}>Cancel search</button>}</div>:<>
          <div className="run-status"><strong>{working?'Checking inputs…':problem||'Ready to calculate'}</strong>
            <small>{edited?stored?'Settings saved locally · Reattach CSVs after reload':'Browser storage unavailable':title+' · Historical simulation'}</small></div>
          <div className="run-actions">
            {step>0&&<button disabled={busy} className="outline-action" onClick={()=>go(step-1)}><ChevronLeft size={16}/>Back</button>}
            {!btm&&!step&&!frozen&&<button className={study?'outline-action':'primary-action'} disabled={busy||(!files.daa&&!linked)||linked&&(!period.start||!period.end||period.start>period.end)} onClick={()=>void validate()}>{study?'Refresh prices':'Preview prices & coverage'}</button>}
            {step<3&&<button className="primary-action" disabled={busy||!!issues[step]} onClick={()=>go(step+1)}>{step===2?'Review':steps[step+1]}<ArrowRight size={16}/></button>}
            {(step>0||!problem)&&<button className={step===3?'primary-action':'outline-action'} disabled={busy||!!problem} onClick={calculate}><Play size={15}/>Run {title}</button>}
          </div>
        </>}
      </div>
    </div>}
  </div>;
}
