import type { SizingTrial } from './solar';

export const baseCostRates = {
  pvCapexPerMWp: '1000000', pvOpexPerMWpYear: '15000', batteryCapexPerMW: '0',
  batteryCapexPerMWh: '250000', batteryOpexPercentCapex: '3',
};
export type OpexBasis = 'percent' | 'energy';
export type SearchInputs = {maxPvMWp: string; maxBatteryMW: string; maxBatteryMWh: string};

function value(raw: string | undefined, message: string, minimum = 0, maximum = Infinity) {
  const parsed = Number(raw);
  if (raw === undefined || raw.trim() === '' || !Number.isFinite(parsed) || parsed < minimum || parsed > maximum) throw new Error(message);
  return parsed;
}
export function serializeCosts(values: Record<string, string>, basis: OpexBasis) {
  const keys = ['pvCapexPerMWp', 'pvOpexPerMWpYear', 'batteryCapexPerMW', 'batteryCapexPerMWh',
    'pvLifeYears', 'batteryLifeYears', 'discountRate', basis === 'percent' ? 'batteryOpexPercentCapex' : 'batteryOpexPerMWhYear'];
  const costs = Object.fromEntries(keys.map(k => [k, value(values[k], 'Complete all cost assumptions, or choose Use base cost assumptions.')]));
  for (const k of ['pvLifeYears', 'batteryLifeYears']) if (!Number.isInteger(costs[k]) || costs[k] < 1 || costs[k] > 100) throw new Error('Equipment lives must be whole years from 1 to 100.');
  if (costs.discountRate > 1 || (basis === 'percent' && costs.batteryOpexPercentCapex > 100)) throw new Error('Use a discount fraction from 0 to 1 and battery OPEX from 0 to 100%.');
  return costs;
}
export function serializeSearch(values: SearchInputs) {
  return {maxPvMWp: value(values.maxPvMWp, 'Enter a positive PV search limit, up to 1,000 MWp.', .000001, 1000),
    maxBatteryMW: value(values.maxBatteryMW, 'Enter a positive battery power limit, up to 1,000 MW.', .000001, 1000),
    maxBatteryMWh: value(values.maxBatteryMWh, 'Enter a positive usable energy limit, up to 10,000 MWh.', .000001, 10000)};
}

export function sizingPlots(trials: SizingTrial[], pvWinner: number,
  bessWinner: {pvMWp: number; batteryMW: number; batteryMWh: number}) {
  type Point = {pvMWp: number; pvOnly: number | null; pvBess: number | null};
  const pvRows = new Map<number, Point>();
  const battery = trials.flatMap(t => t.size?.batteryMW ? [{...t.size,
    savings:t.medianNetSavings, fixedCost:t.annualFixedCost, phase:t.phase,
    selected:Object.entries(bessWinner).every(([key,v])=>t.size?.[key as keyof typeof bessWinner]===v)}] : []);
  for (const t of trials) {
    const pvMWp = t.size?.pvMWp ?? 0;
    const row = pvRows.get(pvMWp) ?? {pvMWp,pvOnly:null,pvBess:null};
    if (t.size?.batteryMW) row.pvBess = Math.max(row.pvBess ?? -Infinity,t.medianNetSavings);
    else row.pvOnly = t.medianNetSavings;
    pvRows.set(pvMWp,row);
  }
  const pv = [...pvRows.values()].sort((a,b)=>a.pvMWp-b.pvMWp);
  battery.sort((a,b)=>a.batteryMWh-b.batteryMWh||a.pvMWp-b.pvMWp||a.batteryMW-b.batteryMW);
  return {pv,battery,focusPV:Math.min(Math.max(...pv.map(p=>p.pvMWp),0),Math.max(pvWinner,bessWinner.pvMWp)*2),
    focusBattery:Math.min(Math.max(...battery.map(p=>p.batteryMWh),0),bessWinner.batteryMWh*2)};
}
