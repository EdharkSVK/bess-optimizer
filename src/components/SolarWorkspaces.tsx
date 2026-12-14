import { lazy, Suspense, useEffect, useState } from 'react';
import type { StudyPreview, JointInfo } from '../types';
import type { ReactNode } from 'react';
import { BatteryCharging, Database, LayoutDashboard, Plus, ChevronDown } from 'lucide-react';
import { getCatalog } from '../lib/solar';
import type { Catalog } from '../lib/solar';
import MarketPreview from './MarketPreview';
import { secondary } from '../lib/solarUi';
import { ErrorMessage } from './SolarUi';

const OpportunityScreen = lazy(() => import('./OpportunityScreen'));
const BehindMeter = lazy(() => import('./BehindMeter'));
const PvProfiles = lazy(() => import('./PvProfiles'));
const UtilityHybrid = lazy(() => import('./UtilityHybrid'));

export type Workspace='standalone'|'btm'|'hybrid'|'screen'|'data';
export default function SolarWorkspaces({ children, study, reserves, workspace, go, library, create }: {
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
  function select(key:Workspace){
    toggle(false);
    if(key==='standalone'){create();return;}
    if(key==='hybrid')setOpenedHybrid(true);
    if(key==='btm')setOpenedBtm(true);
    if(key==='screen')setOpenedScreen(true);
    go(key);
  }
  return <div data-sizing="true" data-screen-active={workspace==='screen'} className="min-h-screen">
    <header className="appbar">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-6">
        <h1 className="flex items-center gap-3 text-xl font-semibold"><BatteryCharging/>FlexOptima</h1>
        <nav aria-label="Workspace">
          <button aria-pressed={standalone} onClick={()=>{toggle(false);go('standalone');}}><LayoutDashboard/>Standalone BESS</button>
          <div className="relative" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))toggle(false);}}
            onKeyDown={e=>{if(e.key==='Escape')toggle(false);}}>
            <button aria-pressed={!standalone&&!profiles} aria-expanded={menu} onClick={()=>toggle(!menu)}><Plus/>New study<ChevronDown/></button>
            {menu&&<div className="workspace-picker">
              <strong>Detailed analysis</strong>
              <button onClick={()=>select('standalone')}>Standalone BESS</button>
              <button onClick={()=>select('hybrid')}>Solar + BESS</button>
              <button onClick={()=>select('btm')}>Behind the meter</button>
              <strong>Quick assessment</strong>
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
      {profiles&&<section className="space-y-4 mb-5"><h1>Data library</h1>
        {study?<MarketPreview key={study.studyId} study={study} info={reserves} compact={false}/>:<p>Preview prices in Standalone BESS to inspect market coverage.</p>}
      </section>}
      {workspace!=='screen'&&!catalog&&<div className="mb-4 space-y-2">
        {error?<><ErrorMessage error={error}/><button className={secondary} onClick={()=>{setError('');setAttempt(attempt+1);}}>Reload profile catalog</button></>:<p role="status">Loading profile catalog…</p>}
      </div>}
      <Suspense fallback={<p role="status">Loading workspace…</p>}>
        {openedScreen&&<div hidden={workspace!=='screen'}><OpportunityScreen study={study}/></div>}
        {catalog&&openedHybrid&&<div hidden={workspace!=='hybrid'}><UtilityHybrid catalog={catalog}/></div>}
        {catalog&&profiles&&<PvProfiles catalog={catalog}/>}
        {catalog&&openedBtm&&<div hidden={workspace!=='btm'}><BehindMeter catalog={catalog}/></div>}
      </Suspense>
    </main>
  </div>;
}
