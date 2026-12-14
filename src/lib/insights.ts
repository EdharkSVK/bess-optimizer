import type { Scenario } from '../types';

export type Daily = Scenario['daily'][number];
export const legs = ['sales','purchases','negativeBuys','negativeSales','upFee','downFee','fcrFee','activationEUR','wearCost'] as const;
export type Leg = typeof legs[number];

export function drivers(size: Scenario, base?: Scenario) {
  const prior = new Map(base?.daily.map(row => [row.date, row]));
  return size.daily.map(row => {
    const other = prior.get(row.date);
    if (base && !other) throw new Error('Compared sizes require the same eligible dates.');
    const diff = (key: Leg | 'wearAdjustedMargin') => (row[key] ?? 0) - (other?.[key] ?? 0);
    return {date: row.date, margin: diff('wearAdjustedMargin'), wearCost: -diff('wearCost'),
      sales: diff('sales'), purchases: diff('purchases'), negativeBuys: diff('negativeBuys'),
      negativeSales: diff('negativeSales'), upFee:diff('upFee'), downFee:diff('downFee'),
      fcrFee:diff('fcrFee'), activationEUR:diff('activationEUR')};
  });
}
export type Driver = ReturnType<typeof drivers>[number];

export function statistics(rows: Driver[]) {
  const ranked = [...rows].sort((a,b) => b.margin - a.margin || a.date.localeCompare(b.date));
  const sum = (days: Driver[]) => days.reduce((t,d) => t+d.margin,0);
  const total = sum(rows);
  const share = (days: Driver[]) => total >= .005 ? sum(days)/total : null;
  const summer = rows.filter(r => r.date.slice(5,7) >= '04' && r.date.slice(5,7) <= '09');
  return {ranked, total, topTen: rows.length > 10 ? share(ranked.slice(0,10)) : null,
    summer: summer.length && summer.length < rows.length ? share(summer) : null,
    flat: rows.filter(d => Math.abs(d.margin)<.005).length,
    loss: rows.filter(d => d.margin<=-.005).length};
}
