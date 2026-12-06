import { lazy, Suspense, useEffect, useState } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { BatteryCharging, Building2, ChevronRight, Database, Moon, Sun, SunMedium } from 'lucide-react';
import { getCatalog } from '../lib/solar';
import type { Catalog } from '../lib/solar';
import { ErrorMessage } from './SolarUi';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
const ScreeningBtm = lazy(() => import('./ScreeningBtm'));
const UtilityHybrid = lazy(() => import('./UtilityHybrid'));
const PvProfiles = lazy(() => import('./PvProfiles'));
const workspaces = [
  { id: 'btm', label: 'Site self-consumption', short: 'Your site', icon: Building2 },
  { id: 'utility', label: 'Utility PV co-location', short: 'PV co-location', icon: SunMedium },
  { id: 'standalone', label: 'Standalone BESS', short: 'Standalone BESS', icon: BatteryCharging },
];
function currentWorkspace() {
  const value = new URLSearchParams(location.search).get('study');
  return workspaces.some(w => w.id === value) ? value! : 'btm';
}
function savedAppearance() {
  try { return localStorage.getItem('flexoptima-appearance') === 'dark'; } catch { return false; }
}
export default function SolarWorkspaces({ children }: { children: ReactNode }) {
  const [workspace, setWorkspace] = useState(currentWorkspace);
  const [dark, setDark] = useState(savedAppearance);
  const [catalog, setCatalog] = useState<Catalog>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void getCatalog(controller.signal).then(setCatalog).catch(e => { if (!controller.signal.aborted) setError(String(e)); });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#1A1A24' : '#F6F6FA');
    try { localStorage.setItem('flexoptima-appearance', dark ? 'dark' : 'light'); } catch { /* Appearance still works without storage. */ }
  }, [dark]);
  useEffect(() => {
    const update = () => setWorkspace(currentWorkspace());
    window.addEventListener('popstate', update);
    return () => window.removeEventListener('popstate', update);
  }, []);
  function navigate(event: MouseEvent<HTMLAnchorElement>, id: string) {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const url = new URL(location.href); url.searchParams.set('study', id); url.hash = '';
    history.pushState(null, '', url); setWorkspace(id);
  }
  const selected = workspaces.find(w => w.id === workspace)!;
  const nav = (mobile = false) => <nav aria-label={mobile ? 'Study type on mobile' : 'Study type'} className={mobile ? 'grid grid-cols-3 gap-1' : 'space-y-2'}>
    {workspaces.map(({ id, label, short, icon: Icon }) => <a key={id} href={`?study=${id}`} onClick={e => navigate(e, id)} aria-current={workspace === id ? 'page' : undefined}
      className={`${mobile ? 'flex-col gap-1 px-2 py-3 text-center text-xs' : 'gap-3 px-4 py-3.5 text-sm'} workspace-link ${workspace === id ? 'is-selected' : ''}`}>
      <Icon size={18} strokeWidth={1.7} aria-hidden="true" /><span>{mobile ? short : label}</span>
    </a>)}
  </nav>;
  return <div className="min-h-screen bg-background text-foreground lg:grid lg:grid-cols-[244px_minmax(0,1fr)]">
    <a className="skip-link" href={workspace === 'standalone' ? '#standalone-main' : '#main-content'}>Skip to content</a>
    <aside className="workspace-rail hidden lg:flex">
      <a href="?study=btm" onClick={e => navigate(e, 'btm')} aria-label="FlexOptima home" className="brand-link"><img src="/brand/ey-parthenon.png" width="200" height="96" alt="EY-Parthenon. Shape the future with confidence." /></a>
      <div className="mb-9 mt-5 px-4"><span className="text-[25px] font-bold tracking-tight" translate="no">FlexOptima</span><p className="mt-1 text-[13px] text-[#C4C4CD]">PV and battery modelling</p></div>
      {nav()}
      <div className="mt-auto px-4 pb-4 pt-12 text-xs leading-relaxed text-[#C4C4CD]"><Database size={17} className="mb-3" aria-hidden="true" /><p className="font-bold text-white">Local source catalogue</p><p className="mt-2">{catalog ? `${catalog.years.length} saved weather years` : 'Saved source profiles'}<br />Inspect assumptions with every result.</p></div>
    </aside>
    <div className="min-w-0">
      <header className="workspace-topbar"><div className="flex min-w-0 items-center gap-3"><span className="hidden text-sm text-muted-foreground sm:inline">Modelling workspace</span><ChevronRight size={14} className="hidden text-muted-foreground sm:block" aria-hidden="true" /><span className="truncate text-sm font-bold">{selected.label}</span></div>
        <div className="flex shrink-0 items-center gap-2 sm:gap-4"><Badge variant="outline" className="hidden bg-card text-muted-foreground sm:inline-flex">EUR</Badge><Button type="button" variant="ghost" size="icon" aria-label={`Switch to ${dark ? 'light' : 'dark'} appearance`} onClick={() => setDark(!dark)}>{dark ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}</Button></div>
      </header>
      <div className="mobile-brand lg:hidden"><span className="text-lg font-bold" translate="no">FlexOptima</span><img src="/brand/ey-parthenon-compact.png" width="158" height="67" alt="EY-Parthenon" /></div>
      <div className="mobile-navigation lg:hidden">{nav(true)}</div>
      <div hidden={workspace !== 'standalone'}>{children}</div>
      <main id="main-content" tabIndex={-1} hidden={workspace === 'standalone'} className="workspace-main">
        <ErrorMessage error={error} />{!catalog && !error && <p role="status" className="py-16 text-muted-foreground">Loading saved screening data…</p>}
        <Suspense fallback={<p role="status" className="py-16 text-muted-foreground">Loading study…</p>}>
          {catalog && <><div hidden={workspace !== 'btm'}><ScreeningBtm catalog={catalog} /></div><div hidden={workspace !== 'utility'}><UtilityHybrid catalog={catalog} /></div>
            <details id="source-data" className="source-library"><summary><Database size={17} aria-hidden="true" /> Source data and PV weather profiles</summary><div className="mt-6"><PvProfiles catalog={catalog} /></div></details></>}
        </Suspense>
      </main>
    </div>
  </div>;
}
