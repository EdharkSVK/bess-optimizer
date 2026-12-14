import {chartColors} from './format';
import { request } from './api';
import type { Market } from '../types';

export type Technology = 'residential' | 'industrial' | 'fixed' | 'tracking';
type Source = { name: string; url: string; license: string; version?: string; notes?: string };

export interface Catalog {
  years: number[];
  targetYears: [number, number];
  technologies: { id: Technology; label: string }[];
  pvSource: Source;
  loadSource: Source;
  loadSites: string[];
}

export interface PvProfile {
  technology: Technology;
  year: number;
  start: string;
  fullLoadHours: number;
  capacityFactors: number[];
}

export interface Job<T> {
  runId: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  total: number;
  completed: number;
  current?: string;
  error: string | null;
  result?: T;
}

export interface Stats { mean: number; median: number; min: number; max: number }

export const btmMetrics = {
  baselineBill: 'Baseline bill', importCost: 'Import cost', exportReceipts: 'Export receipts',
  wear: 'Wear allowance', annualizedCapex: 'Annualized CAPEX', fixedOpex: 'Annual OPEX',
  netSavings: 'Net annual savings', peakImportMW: 'Peak import (MW)', peakExportMW: 'Peak export (MW)',
  importedMWh: 'Grid imports (MWh)', exportedMWh: 'Grid exports (MWh)', pvMWh: 'PV generation (MWh)',
  batteryBenefit:'Battery benefit', directMWh:'Direct PV use (MWh)', batteryToLoadMWh:'Battery to load (MWh)', pvChargeMWh:'PV charging (MWh)',
  curtailedMWh: 'Curtailed PV (MWh)', cycles: 'Equivalent full cycles',
};
export type BtmMetric = keyof typeof btmMetrics;
export interface Size { pvMWp: string; batteryMW: string; batteryMWh: string }
export interface BtmEnergyFlows {
  loadMW: number;
  pvToLoadMW: number;
  pvChargeMW: number;
  batteryToLoadMW: number;
  exportMW: number;
}
type EarningsRange = Pick<Stats, 'min' | 'median' | 'max'>;
export interface BtmEarnings {
  daily: (EarningsRange & { date: string })[];
  yearly: (EarningsRange & { year: number })[];
}
export interface BtmResult {
  years: number[];
  sites: string[];
  scenarioCount: number;
  costsIncluded: boolean;
  ranking: number[];
  setup: { technology: 'industrial' | 'residential'; annualLoadMWh: number; importTariff: number;
    exportTariff: number; exportLimitMW: number | null };
  candidates: {
    label: string;
    size: { [K in keyof Size]: number } | null;
    summary: Record<BtmMetric, Stats>;
    earnings: BtmEarnings;
    averageDay: BtmEnergyFlows[];
    scenarios: (Record<BtmMetric, number> & { year: number; site: string })[];
  }[];
}

export interface HybridYear {
  daily:({date:string; margin:number; pvMWh:number; gross:number; wear:number; marketRevenue:Partial<Record<Market,number>>})[];
  typical:PlotRow[]; capitalCharge?:number; fixedOpex?:number; net?:number;
  year: number;
  dates: string[];
  marketRevenue: Record<Market, number>;
  gross: number;
  wear: number;
  margin: number;
  pvMWh: number;
  pvChargeMWh: number;
  pvExportMWh: number;
  gridChargeMWh: number;
  dischargeMWh: number;
  exportMWh: number;
  curtailMWh: number;
}

export interface HybridResult {
  years: HybridYear[];
  coverage: { year: number; modelledDays: number; expectedDays: number; excludedMarketDays: number;
    excludedPvDays: number; firstDate: string; lastDate: string }[];
  mode: 'historical' | 'weather';
  priceYear: number | null;
  setup: { technology: 'fixed' | 'tracking'; pvMWp: number; charging: 'pv' | 'pv_grid';
    importLimitMW: number; exportLimitMW: number };
  margin: Stats;
}

export type PlotRow = { datetime: string } & Record<string, string | number>;
export interface Detail { rows: PlotRow[] }
export interface BtmDetail { rows: (PlotRow & BtmEnergyFlows)[] }
export interface Series { key: string; label: string; color: string }

export const getCatalog = (signal: AbortSignal) => request<Catalog>('/api/profiles', { signal });
export const profileUrl = (technology: Technology, year: number) => `/api/profiles/pv/${technology}/${year}`;
export const getProfile = (technology: Technology, year: number, signal: AbortSignal) =>
  request<PvProfile>(profileUrl(technology, year), { signal });
export const getJob = <T,>(id: string, signal: AbortSignal) => request<Job<T>>(`/api/runs/${id}`, { signal });
export const queueJob = (endpoint: string, body: object) => request<{ runId: string }>(endpoint, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

export type SolarKind = 'hybrid'|'btm';
export interface ProfileInfo {
  id:string; filename:string; kind:'pv'|'load'; minutes:number; total:number;
  intervals:number; years:number[]; fullYears:number[]; start:string; end:string; typical:(number|null)[];
}
export type Overrides=Partial<Record<'pv'|'load',ProfileInfo>>;
export type ProjectCosts = {
  existingPV?:boolean; connection?:number; fixed?:number;
  pvCapexPerMWp:number; batteryCapexPerMW:number; batteryCapexPerMWh:number;
  pvOpexPerMWpYear:number; batteryOpexPerMWhYear:number;
  pvLifeYears:number; batteryLifeYears:number; discountRate:number;
};
export interface SolarSettings {
  search?:SolarSearch|null;
  technology:Technology; battery:import('../types').BessParameters; costs?:ProjectCosts|null;
  pvMWp?:number; importLimitMW?:number; exportLimitMW?:number|null; charging?:'pv'|'pv_grid';
  studyMode?:'historical'|'weather'; priceYear?:number|null;
  mode?:'manual'|'sizing'; annualLoadMWh?:number; importTariff?:number; exportTariff?:number;
  rescaleLoad?:boolean; years?:number[]|null; sites?:string[]|null;
  sizes?:{pvMWp:number;batteryMW:number;batteryMWh:number}[];
}
export interface SolarSnapshot {
  kind:SolarKind; name:string; study?:import('../types').StudyPreview|null;
  settings:SolarSettings; profiles:Overrides; run:Job<BtmResult|HybridResult|SolarSearchResult>;
}
export type SaveSolar = {pricing?:Pricing; runId:string; name:string; saved:(name:string)=>void};
export const solarNames={hybrid:'PV + BESS',btm:'BtM'};

export function projectCapital(costs:ProjectCosts,pv:number,mw:number,mwh:number){
  return (costs.existingPV?0:pv*costs.pvCapexPerMWp)+batteryCapital(costs,mw,mwh);
}
export function batteryCapital(costs:ProjectCosts,mw:number,mwh:number){
  return mw*costs.batteryCapexPerMW+mwh*costs.batteryCapexPerMWh+(mw||mwh?costs.connection??0:0);
}

export interface SolarSearch {
  unit:'MW'|'%'; limit:number; step:number; durations:number[]; budget:number|null; refine:boolean;
}
export interface SolarCell {
  id:number; mw:number; mwh:number; hours:number; tested:boolean; eligible:boolean;
  capex:number; projectCapex:number; opex:number; capitalCharge:number;
  operating?:number; wear?:number; discharge?:number; curtail?:number;
  increment?:number; net?:number; projectNet?:number; irrPercent?:number|null; paybackYears?:number|null;
}
export interface SolarRanking {
  cells:SolarCell[]; top:number[]; frontier:number[]; winner:number; untested:number;
  basis:'site'|'historical'|'weather'; annualYears:number; period:number; pv:number; cached:number; evaluations:number;
}
export interface SolarSearchResult {
  search:SolarRanking; sites?:string[]; years:number[]|{year:number;dates:string[]}[];
  coverage?:HybridResult['coverage']; scenarioCount?:number; gridBill?:number;
}
export type Pricing={costs:ProjectCosts;budget:number|null};

export const hybridFlows=[
  {key:'pvMW',label:'PV generation',color:chartColors.pv},{key:'pvExportMW',label:'Direct export',color:'#137a73'},
  {key:'pvChargeMW',label:'PV charging',color:chartColors.purple},{key:'gridChargeMW',label:'Grid charging',color:chartColors.blue},
  {key:'dischargeMW',label:'Discharge',color:chartColors.pink},{key:'curtailMW',label:'Curtailment',color:'#627489'}
];

export const btmFlows = [
  { key: 'loadMW', label: 'Site load', color: chartColors.navy }, { key: 'pvMW', label: 'PV generation', color: chartColors.pv },
  { key: 'pvChargeMW', label: 'PV charging', color: chartColors.purple }, { key: 'batteryToLoadMW', label: 'Battery to load', color: chartColors.teal },
  { key: 'importMW', label: 'Grid import', color: chartColors.blue }, { key: 'exportMW', label: 'Grid export', color: chartColors.pink },
];
