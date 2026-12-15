export const markets = ['daa', 'ida', 'idc'] as const;
export type Market = typeof markets[number];
export type MarketRevenue = Record<Market, number | null>;
export interface BessParameters {
  capacityMWh: number; maxPowerMW: number;
  roundtripEfficiency: number; wearCostPerMWh: number; maxCyclesPerDay: number | null;
}
export interface ValidationIssue {
  market: Market; filename: string; code: string; message: string;
  date: string | null; row: number | null; endRow: number | null;
  datetime: string | null; price: string | null; relatedRow: number | null;
  scope: 'day' | 'row' | 'file'; missingTimestamps: string[];
}
export interface DeskWindow { zone: string; start: string; end: string }
export interface Coverage {
  desk?: DeskWindow & { completePriceDays: number; revision: number; snapshotHash: string };
  timezone: string; dayAheadProduct: string; markets: Market[];
  files: { market: Market; filename: string; rowCount: number; validRowCount: number;
    firstDate: string | null; lastDate: string | null; intervalsMinutes: number[]; sha256: string;
    status: 'ready' | 'needs_attention' | 'unreadable'; issueCount: number }[];
  includedDates: string[]; excludedDates: { date: string; reasons: string[] }[];
  modelledDays: number; excludedDays: number; canRun: boolean;
  issues: ValidationIssue[]; issueCount: number; blockingFiles: Market[];
}
export interface StudyPreview { intraday?:Partial<Record<Market,Record<string,number[]>>>; studyId: string; preview: Coverage; prices: Record<string, number[]> }
export interface Trade {
  price: number; buyMW: number; sellMW: number;
  buyToCloseMW: number; sellToCloseMW: number; revenue: number;
}
export const serviceLabels = {up:'aFRR+',down:'aFRR−',fcr:'FCR'};
export const marketLabels={daa:'Day-ahead auction',ida:'Intraday auction',idc:'Intraday continuous (ID1)',...serviceLabels};
export const marketColors={daa:'#155cb4',ida:'#286b85',idc:'#92662b',up:'#09816d',down:'#b65b18',fcr:'#8052b5',activation:'#bb465e'};
export interface ReserveOptions { source:'cz'|'csv'; services:Service[]; blockMinutes:number; calls:boolean }
export interface Operation {minimum:number;maximum:number;target:number;carry:boolean}
export type ReserveDay = {date:string} & Partial<Record<Service,(number|null)[]>>;
export interface ReserveCoverage {blocks:number;coverage:Partial<Record<Service,number|null>>;adequate:boolean}
export interface JointInfo { prices?:ReserveDay[]; config:ReserveOptions; coverage:Partial<Record<Service,number>>; blocks:number; sources:string[] }
export interface Settlement {comparison?:Record<string,number|null>;upFee?:number; downFee?:number; fcrFee?:number; activationEUR?:number}
export interface SchedulePoint {
  reserve?:Record<string,number|string|null>;
  datetime: string; chargeMW: number; dischargeMW: number;
  socStartMWh: number; socEndMWh: number; revenue: number;
  internalDischargedMWh: number; cycles: number; wearCost: number; wearAdjustedMargin: number;
  trades: Partial<Record<Market, Trade>>;
}
export interface DayResult extends Settlement {
  date: string; marketRevenue: MarketRevenue; totalRevenue: number; cycles: number;
  internalDischargedMWh: number; wearCost: number; wearAdjustedMargin: number; averageCyclesPerDay: number;
  schedule: SchedulePoint[]; dayAheadProductMinutes: number | null;
  stages: Partial<Record<Market, { socBoundariesMWh: number[]; solverStatus: string }>>;
}
export interface OptimizationResult {
  marketRevenue: MarketRevenue; totalRevenue: number; cycles: number;
  internalDischargedMWh: number; wearCost: number; wearAdjustedMargin: number; averageCyclesPerDay: number | null;
  daily: DayResult[]; coverage: Coverage;
  metadata: {
    source: string; sha256: string; wrapperVersion: string;
    solver: { name: string; version: string; sourceSha256: string };
    battery: BessParameters; timezone: string; assumptions: string[];
    adaptations: { efficiency: boolean; quarterHourlyDayAhead: boolean; physicalExclusivity: boolean; sameStageTradeExclusivity: boolean };
  };
}
export interface RunState {
  runId: string; status: 'queued' | 'running' | 'completed' | 'failed';
  completedDays: number; totalDays: number; currentDate: string | null;
  currentMarket: Market | null; error: string | null; result?: OptimizationResult;
}

export interface Scenario {
  index: number; battery: BessParameters; error?: string;
  totalRevenue: number; wearCost: number; wearAdjustedMargin: number; cycles: number;
  buyPrice: number | null; sellPrice: number | null; perMW: number; perMWh: number;
  delta: number | null; incremental: number | null; addedMWh: number | null;
  daily: (Pick<DayResult, 'date' | 'totalRevenue' | 'wearCost' | 'wearAdjustedMargin' | 'cycles'> &
    Settlement & {matchedDayAhead?:number; sales: number; purchases: number; negativeBuys: number; negativeSales: number; buyEUR?:number; buyMWh?:number; sellEUR?:number; sellMWh?:number})[];
}
export interface SizingState extends Omit<RunState, 'result'> {
  kind?:string; phase?:string; total: number; completed: number; scenario?: number;
  result?: { paused?:string; search?:SizeSearch; operation?:Operation; joint?:JointInfo; reserve?:ReserveResult; benchmark?:Benchmark; tests?:StressCase[]; cachedDays?:number; scenarios: Scenario[]; cancelled: boolean; requested: number; finished: string };
}

export interface Costs {
  mode?:'off'|'ceiling'|'parametric'|'quotes';offers?:Offer[];
  energy:number|null; power:number|null; connection:number|null; fixed:number|null; variable?:number;
  life:number|null; discount:number|null; availability:number|null; realisation:number|null; illustrative:boolean;
}
export interface SearchInputs {powerBlockKW?:number|null;energyBlockKWh?:number|null;adaptive?:boolean; screenMinutes?:number|null; stepMW:number; budget:number; costs:Costs}
export interface SearchConfig extends SearchInputs {limitMW:number; durations:number[]}
export interface Candidate {
  package?:boolean;
  mw:number; mwh:number; hours:number; capex:number; eligible:boolean;
  revenue:number|null; margin:number|null; cycles:number|null; net:number|null;
  irrPercent:number|null; paybackYears:number|null
}
export interface RankedCell extends Candidate {id:number; tested:boolean}
export interface SizingRecommendation {
  objective:string; baseline:string; boundaries:string[];
  peakMethod:'tested'|'continuous'; efficientMethod:'tested'|'continuous';
  peakId:number|null; efficientId:number|null; targetPercent:number;
  limitedCoverage:boolean; repriced:boolean;
}
export interface Ranking {recommendation?:SizingRecommendation; cells:RankedCell[]; top:number[]; frontier:number[]; untested:number; current:boolean; annualYears:number}
export interface SizeSearch extends SearchConfig {
  seedCount?:number; verified?:number[]; allDispatch?:boolean;
  grid:Candidate[]; tested:number; index:number; positive:boolean; annualYears:number
}
export interface EconomicRow {
  irrPercent:number|null; paybackYears:number|null;
  maxAdded:number|null;
  index:number; kWh:number; operating:number; capex:number|null; annual:number|null; capitalCharge:number|null;
  fixed:number|null; net:number|null; maxCapex:number|null; maxUnit:number|null;
  required:number|null; change:number|null; extra:number|null;
}
export interface Economics {years:number; annualYears:number; recovery:number|null; rows:EconomicRow[]}
export interface GridRow {price:number; cells:{rate:number;best:number|null;net:number[]}[]}
export interface Assessment {ranking?:Ranking;reserveCoverage?:ReserveCoverage;value:Usage[];offers:Bid[];history:HistorySeries[];markets?:HistorySeries[];grid:GridRow[];base:Economics; tests:Economics[]}
export type ShockKind = 'floor'|'cap'|'compress'|'wear'|'efficiency'|'cycles'|'upFee'|'downFee'|'fcrFee';
export interface Shock {kind:ShockKind; value:number}
export interface StressCase {id:string; shock:Shock; scenarios:Scenario[]; cachedDays:number; finished:string}

export interface Offer {
  supplier:string; mw:number; mwh:number; price:number; opex?:number|null; availability?:number|null;
  life?:number|null; warranty?:number|null; notes?:string
}
export interface Bid extends Offer {
  index:number; net:number|null; maxCapex:number|null; effectiveOpex:number|null; effectiveLife:number|null;
  effectiveAvailability:number; allIn:number; impliedLifetime:number|null; fromMWh:number|null;
  addedPrice:number|null; addedUnit:number|null; change:number|null; limit:number|null; headroom:number|null
}
export interface Usage {
  hours:number;internalMWh:number;gridMWh:number;gridHours:number;days:number;margin:number;addedMWh:number;
  addedMargin:number;marginal:number;throughput:number;extraThroughput:number;cycles:number;flatDays:number;
  soc25:number;soc50:number;soc75:number;soc100:number;chargeHours:number;dischargeHours:number;buy:number|null;sell:number|null
}
export interface Annual {
  year:number;days:number;calendar:number;gross:number;wear:number;margin:number;cycles:number;noTopTen:number|null;
  negativeHours:number|null;negativeDayMargin:number|null;compressed:number|null;extra:number|null;perMW:number;perMWh:number
}
export interface HistorySeries {
  zone:string;hours:number;mw:number;mwh:number;years:Annual[];rolling:{period:string;days:number;margin:number}[]
}
export interface MarketQuery {zones:string[];start:number;end:number;matched:boolean;compression:number}
export interface Benchmark {
  id:string;config:MarketQuery;coverage:{zone:string;year:number;available:number;calendar:number;days:number;revision:number;hash:string;split:boolean}[]
}

export type Service = 'up'|'down'|'fcr';
export interface ReserveTotals {
  marginEUR:number; baseEUR:number; opportunityEUR:number; callEffectEUR:number; upliftEUR:number;
  capacityEUR:number; activationEUR:number; upFee:number; downFee:number; fcrFee:number;
  dayAheadEUR:number; wearEUR:number; cycles:number; upMWh:number; downMWh:number;
}
export interface ReserveResult {
  id:string; created:string; config:{start:string;end:string;source:'cz'|'csv';index:number;blockMinutes:number;services:Service[];calls:boolean};
  battery:BessParameters; blocks:number; coverage:Partial<Record<Service,number>>; excludedDays:number;
  method:string[]; sources:string[]; totals:ReserveTotals; daily:(ReserveTotals & {date:string})[];
  rows:{datetime:string;scheduledMW:number;actualMW:number;socEnd:number;upMW:number;downMW:number;fcrMW:number}[];
}
