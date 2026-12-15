import {UploadedData} from './Datasets';
import { lazy, Suspense, useEffect, useState } from 'react';
import type { StudyPreview, JointInfo } from '../types';
import type { ReactNode, RefObject } from 'react';
import { BatteryCharging, Database, LayoutDashboard, Plus, ChevronDown, Sun, Factory } from 'lucide-react';
import { getCatalog } from '../lib/solar';
import type { Catalog } from '../lib/solar';
import MarketPreview from './MarketPreview';
import { secondary } from '../lib/solarUi';
import { ErrorMessage } from './SolarUi';

const OpportunityScreen = lazy(() => import('./OpportunityScreen'));
const PvProfiles = lazy(() => import('./PvProfiles'));
const SolarStudy = lazy(() => import('./SolarStudy'));
import {solarNames,type SolarSnapshot,type SolarKind,type SaveSolar} from '../lib/solar';

export type Workspace='standalone'|'btm'|'hybrid'|'screen'|'data';
export default function SolarWorkspaces({ children, study, reserves, workspace, go, library, create, sessions, fresh, guards, solarSave }: {
  sessions:Partial<Record<SolarKind,{id:number; value?:SolarSnapshot}>>;
  fresh:(kind:SolarKind)=>void;
  guards:RefObject<Partial<Record<SolarKind,()=>boolean>>>;
  solarSave:RefObject<((value:SaveSolar)=>void)|null>;
  children:ReactNode;reserves?:JointInfo;study?:StudyPreview|null;workspace:Workspace;go:(v:Workspace)=>void;library:ReactNode;create:()=>void
}) {
  const [menu,toggle]=useState(false);
  const [openedScreen, setOpenedScreen] = useState(false);
  const [openedHybrid, setOpenedHybrid] = useState(false);
  const [openedBtm, setOpenedBtm] = useState(false);
  const [catalog, setCatalog] = useState<Catalog>();
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void getCatalog(controller.signal).then(setCatalog).catch((err: unknown) => {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : String(err));
    });
    return () => controller.abort();
  }, [attempt]);
  const standalone=workspace==='standalone';
  const profiles=workspace==='data';
  function switchTo(key:Workspace){
    toggle(false);
    if(key==='hybrid')setOpenedHybrid(true);
    if(key==='btm')setOpenedBtm(true);
    go(key);window.scrollTo({top:0});
  }
  function select(key:Workspace){
    toggle(false);
    if(key==='standalone'){create();return;}
    if(key==='hybrid'||key==='btm'){fresh(key);return;}

    if(key==='screen')setOpenedScreen(true);
    go(key);
  }
  return <div data-sizing="true" data-screen-active={workspace==='screen'} className="min-h-screen">
    <header className="appbar">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-6">
        <h1 className="flex items-center gap-3 text-xl font-semibold"><BatteryCharging/>FlexOptima</h1>
        <nav aria-label="Workspace">
          <div className="workspace-links">
            <button aria-pressed={standalone} onClick={()=>switchTo('standalone')}><LayoutDashboard/>Standalone BESS</button>
            <button aria-pressed={workspace==='hybrid'} onClick={()=>switchTo('hybrid')}><Sun/>Existing PV + BESS</button>
            <button aria-pressed={workspace==='btm'} onClick={()=>switchTo('btm')} title="Behind the meter"><Factory/>BtM / New PV + BESS</button>
          </div>
          <div className="relative" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))toggle(false);}}
            onKeyDown={e=>{if(e.key==='Escape')toggle(false);}}>
            <button aria-pressed={workspace==='screen'} aria-expanded={menu} onClick={()=>toggle(!menu)}><Plus/>New study<ChevronDown/></button>
            {menu&&<div className="workspace-picker">
              <strong>Detailed analysis</strong>
              <button onClick={()=>select('standalone')}>Standalone BESS</button>
              <button onClick={()=>select('hybrid')}>Existing PV + BESS</button>
              <button onClick={()=>select('btm')}>BtM / New PV + BESS</button>
              <strong>Other tools</strong>
              <button onClick={()=>select('screen')}>Opportunity screening</button>
            </div>}
          </div>
          {library}
          <button aria-pressed={profiles} onClick={()=>select('data')}><Database/>Data library</button>
        </nav>
      </div>
    </header>
    <div hidden={!standalone}>{children}</div>
    <main hidden={standalone} className="flex-study other-space mx-auto max-w-[1440px] px-6 py-6">
      {profiles&&<section className="space-y-4 mb-5"><h1>Data library</h1><UploadedData/>
        {study?<MarketPreview key={study.studyId} study={study} info={reserves} compact={false}/>:<p>Preview prices in Standalone BESS to inspect market coverage.</p>}
      </section>}
      {profiles&&!catalog&&<div className="mb-4 space-y-2">
        {error?<><ErrorMessage error={error}/><button className={secondary} onClick={()=>{setError('');setAttempt(attempt+1);}}>Reload profile catalog</button></>:<p role="status">Loading profile catalog…</p>}
      </div>}
      <Suspense fallback={<p role="status">Loading workspace…</p>}>
        {openedScreen&&<div hidden={workspace!=='screen'}><OpportunityScreen study={study}/></div>}
        {(['hybrid','btm'] as const).map(kind=>{
          const session=sessions[kind];
          if(!(kind==='btm'?openedBtm:openedHybrid)&&!session)return null;
          return <div key={kind} hidden={workspace!==kind} aria-label={solarNames[kind]}>
            <SolarStudy key={session?.id??0} kind={kind} catalog={catalog} initial={session?.value}
              guards={guards} solarSave={solarSave} catalogError={error}/>
          </div>;
        })}
        {catalog&&profiles&&<PvProfiles catalog={catalog}/>}

      </Suspense>
    </main>
  </div>;
}
