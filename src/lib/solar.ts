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
  presets: { id: string; label: string; kind: string; description: string; available: boolean; source: Record<string, unknown> }[];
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
  selfConsumedMWh: 'PV used onsite (MWh)', selfConsumptionPct: 'PV self-consumption (%)', selfSufficiencyPct: 'Load supplied onsite (%)',
  baselineBill: 'Baseline bill', importCost: 'Import cost', exportReceipts: 'Export receipts',
  wear: 'Wear allowance', annualizedCapex: 'Annualized CAPEX', fixedOpex: 'Annual OPEX',
  netSavings: 'Net annual savings', peakImportMW: 'Peak import (MW)', peakExportMW: 'Peak export (MW)',
  importedMWh: 'Grid imports (MWh)', exportedMWh: 'Grid exports (MWh)', pvMWh: 'PV generation (MWh)',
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
export interface SizingTrial {
  size: {[K in keyof Size]: number} | null;
  medianNetSavings: number;
  annualFixedCost: number;
  phase: string;
}
export interface BtmResult {
  search?: {
    bounds: {maxPvMWp: number; maxBatteryMW: number; maxBatteryMWh: number};
    algorithm: string; limitation: string; testedDesignCount: number; evaluationCount: number;
    tested: SizingTrial[];
    boundsSource?: 'automatic' | 'physical-limits';
    demandBounds?: {maxPvMWp: number; maxBatteryMW: number; maxBatteryMWh: number};
    rangeAssumption?: string;
    pvOnlyStepMWp: number; localSteps: Record<keyof Size, number>;
    pvOnlyCandidate: number; pvBessCandidate: number; noBuildRecommended: boolean;
    independentBenefit: Stats; elapsedSeconds: number;
    boundaryWarnings: {candidate: number; dimension: keyof Size; maximum: number}[];
  };
  comparisons?: { candidate: number; baseline: number; benefit: Stats }[];
  provenance?: unknown;
  assumptions?: unknown;
  years: number[];
  sites: string[];
  scenarioCount: number;
  costsIncluded: boolean;
  ranking: number[];
  setup: { mode?: 'manual' | 'sizing' | 'automatic'; costs?: Record<string, number | null> | null;
    technology: 'industrial' | 'residential'; annualLoadMWh: number; importTariff: number;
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
  cases: { label: string; years: HybridYear[]; margin: Stats; netMargin: Stats }[];
  costsIncluded: boolean;
  incrementalBatteryNet: Stats;
  incrementalBattery: { years: { year: number; margin: number }[]; margin: Stats };
  assumptions: { horizonHours: number; foresight: string; boundary: string };
  provenance: unknown;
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
