import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

// Exercise the actual view-calculation module with Node's built-in test runner.
// Its only imports are types, so no browser or extra test dependency is needed.
const source = await readFile(new URL('../src/lib/resultViews.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const views = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
const typeModule = ts.transpileModule(await readFile(new URL('../src/types/index.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText;
const typeUrl = `data:text/javascript;base64,${Buffer.from(typeModule).toString('base64')}`;
const exportSource = await readFile(new URL('../src/lib/exports.ts', import.meta.url), 'utf8');
const exportModule = ts.transpileModule(exportSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText
  .replace("'../types'", JSON.stringify(typeUrl)).replace("'papaparse'", JSON.stringify(import.meta.resolve('papaparse')));
const exportRows = await import(`data:text/javascript;base64,${Buffer.from(exportModule).toString('base64')}`);

function day(date, cash) {
  let soc = 0;
  const schedule = Array.from({ length: 96 }, (_, q) => {
    const chargeMW = q < 4 ? 1 : 0, dischargeMW = q >= 4 && q < 8 ? 1 : 0;
    const start = soc; soc += .25 * (chargeMW-dischargeMW);
    const price = q < 4 ? [10, 20, 30, 40][q] : 100;
    return { datetime: `${date}T${String(Math.floor(q/4)).padStart(2, '0')}:${String((q%4)*15).padStart(2, '0')}:00+01:00`,
      chargeMW, dischargeMW, socStartMWh: start, socEndMWh: soc,
      trades: { daa: { price }, idc: { price: price+5 } }, revenue: cash*1.5/96,
      internalDischargedMWh: dischargeMW*.25, cycles: dischargeMW*.25,
      wearCost: dischargeMW*.25*20, wearAdjustedMargin: cash*1.5/96-dischargeMW*.25*20 };
  });
  return { date, marketRevenue: { daa: cash, ida: null, idc: cash/2 }, totalRevenue: cash*1.5,
    cycles: 1, averageCyclesPerDay: 1, internalDischargedMWh: 1, wearCost: 20,
    wearAdjustedMargin: cash*1.5-20, schedule };
}
const daily = [day('2024-12-30', 20), day('2025-01-01', 40), day('2025-01-05', -10), day('2025-02-01', 80), day('2026-01-01', 100)];
const excludedDates = [{ date: '2025-01-02', reasons: ['Missing IDC'] }, { date: '2025-03-30', reasons: ['Clock-change day'] }];
const result = { daily, marketRevenue: { daa: 230, ida: null, idc: 115 }, totalRevenue: 345, cycles: 5,
  internalDischargedMWh: 5, averageCyclesPerDay: 1, wearCost: 100, wearAdjustedMargin: 245,
  coverage: { includedDates: daily.map(d => d.date), excludedDates, markets: ['daa', 'idc'], modelledDays: 5, excludedDays: 2, canRun: true } };

function tradingDay(date, events) {
  const value = day(date, 0);
  const enabled = [...new Set(events.map(event => event.market))];
  value.marketRevenue = { daa: null, ida: null, idc: null };
  for (const market of enabled) value.marketRevenue[market] = 0;
  value.schedule.forEach((point, q) => {
    point.trades = Object.fromEntries(enabled.map(market => [market,
      { price: 0, buyMW: 0, sellMW: 0, buyToCloseMW: 0, sellToCloseMW: 0, revenue: 0 }]));
    for (const event of events.filter(event => event.q === q)) {
      Object.assign(point.trades[event.market], event);
    }
    point.revenue = 0;
    point.chargeMW = point.dischargeMW = 0;
    for (const [market, trade] of Object.entries(point.trades)) {
      trade.revenue = .25 * trade.price * (trade.sellMW + trade.sellToCloseMW - trade.buyMW - trade.buyToCloseMW);
      point.revenue += trade.revenue;
      value.marketRevenue[market] += trade.revenue;
      point.chargeMW += trade.buyMW - trade.sellToCloseMW;
      point.dischargeMW += trade.sellMW - trade.buyToCloseMW;
    }
    point.wearCost = Math.max(point.dischargeMW, 0) * .25 * 20;
  });
  value.totalRevenue = value.schedule.reduce((sum, point) => sum + point.revenue, 0);
  return value;
}

test('financial closures retain both market cash legs without inventing physical wear', () => {
  const source = tradingDay('2025-01-01', [
    { q: 0, market: 'daa', price: 50, buyMW: 4 },
    { q: 0, market: 'ida', price: 80, sellToCloseMW: 2 },
    { q: 0, market: 'idc', price: 100, sellToCloseMW: 2 },
    { q: 1, market: 'daa', price: 100, sellMW: 4 },
    { q: 1, market: 'ida', price: 60, buyToCloseMW: 4 },
  ]);
  const rows = views.tradeCashflowSeries([source], 'day');
  assert.equal(rows.length, 96);
  assert.equal(rows[0].cashByMarket.daa.buy.payments, -50);
  assert.equal(rows[0].cashByMarket.ida.sellToClose.receipts, 40);
  assert.equal(rows[0].cashByMarket.idc.sellToClose.receipts, 50);
  assert.equal(rows[1].cashByMarket.ida.buyToClose.payments, -60);
  assert.equal(rows[0].net, 40);
  assert.equal(rows[1].net, 40);
  assert.equal(rows.reduce((sum, row) => sum + row.net, 0), 80);
  assert.equal(rows.reduce((sum, row) => sum + row.wearCost, 0), 0);
  assert.equal(rows.reduce((sum, row) => sum + row.wearAdjustedMargin, 0), 80);
  assert.ok(source.schedule.every(point => point.chargeMW === 0 && point.dischargeMW === 0));
});

test('negative-price purchases and sales keep receipts and payments separate when aggregated', () => {
  const source = tradingDay('2025-01-01', [
    { q: 0, market: 'daa', price: 40, buyMW: 4 },
    { q: 1, market: 'daa', price: -20, buyMW: 4 },
    { q: 2, market: 'daa', price: -10, sellMW: 4 },
    { q: 3, market: 'daa', price: 100, sellMW: 4 },
  ]);
  const row = views.tradeCashflowSeries([source], 'week').find(row => row.key === '2025-01-01T00');
  assert.deepEqual(row.cashByMarket.daa.buy, { receipts: 20, payments: -40, energyMWh: 2 });
  assert.deepEqual(row.cashByMarket.daa.sell, { receipts: 100, payments: -10, energyMWh: 2 });
  assert.equal(row.net, 70);
  assert.equal(row.wearCost, 40);
  assert.equal(row.wearAdjustedMargin, 30);
  assert.equal(row.cashByMarket.ida, undefined);
});

test('cash flow sums reconcile to market cash flows at every detail resolution and preserve gaps', () => {
  const source = tradingDay('2025-01-01', [
    { q: 0, market: 'daa', price: 50, buyMW: 4 },
    { q: 4, market: 'daa', price: 100, sellMW: 4 },
    { q: 4, market: 'ida', price: 90, buyToCloseMW: 2 },
  ]);
  for (const grain of views.grains) {
    const rows = views.tradeCashflowSeries([source], grain);
    assert.equal(rows.reduce((sum, row) => sum + (row.net ?? 0), 0), source.totalRevenue);
    assert.equal(rows.reduce((sum, row) => sum + (row.wearCost ?? 0), 0), 10);
    assert.equal(rows.reduce((sum, row) => sum + (row.wearAdjustedMargin ?? 0), 0), source.totalRevenue - 10);
    for (const market of ['daa', 'ida']) {
      const cash = rows.reduce((sum, row) => sum + Object.values(row.cashByMarket[market] ?? {})
        .reduce((s, leg) => s + leg.receipts + leg.payments, 0), 0);
      assert.equal(cash, source.marketRevenue[market]);
    }
    assert.deepEqual(rows.map(row => row.key), views.detailSeries([source], grain).rows.map(row => row.key));
    if (grain !== 'day') {
      const missing = rows.find(row => row.net === null);
      assert.ok(missing);
      assert.equal(missing.wearCost, null);
      assert.deepEqual(missing.cashByMarket, {});
    }
  }
  assert.deepEqual(views.tradeCashflowSeries([], 'day'), []);
});

test('validation export preserves source locations, unknown dates and exact missing intervals', () => {
  const base = { market: 'ida', filename: 'prices.csv', row: null, endRow: null, relatedRow: null,
    date: '2025-01-01', datetime: null, price: null, scope: 'day', missingTimestamps: [] };
  const issues = [
    { ...base, row: 1438, endRow: 1438, datetime: '2025-01-01T12:00', price: '', code: 'price', message: 'Missing price' },
    { ...base, code: 'missing_intervals', message: 'Missing 2 intervals', missingTimestamps: ['2025-01-01T13:00', '2025-01-01T13:15'] },
    { ...base, scope: 'row', date: null, row: 2000, datetime: 'broken', code: 'datetime', message: 'Invalid datetime' },
    { ...base, scope: 'file', code: 'headers', message: 'Invalid headers' },
  ];
  const rows = exportRows.validationRows({ issues });
  assert.equal(rows.length, 4);
  assert.equal(rows[0].csv_line, 1438);
  assert.equal(rows[0].supplied_price, '');
  assert.equal(rows[1].missing_delivery_starts, '2025-01-01T13:00\n2025-01-01T13:15');
  assert.equal(rows[2].delivery_date, null);
  assert.match(rows[2].action, /date unknown/);
  assert.match(rows[3].action, /Correct or remove file/);
});

test('year/month filters reconcile independent source rows and preserve omitted markets', () => {
  const january = views.filterResult(result, { year: '2025', month: '01' });
  assert.deepEqual(january.daily.map(d => d.date), ['2025-01-01', '2025-01-05']);
  assert.deepEqual(january.marketRevenue, { daa: 30, ida: null, idc: 15 });
  assert.equal(january.totalRevenue, 45);
  assert.equal(january.cycles, 2);
  assert.equal(january.coverage.excludedDays, 1);
  assert.deepEqual(views.filterResult(result, views.allDates).daily, daily);
  assert.equal(result.totalRevenue, 345);
});

test('wear and cycles reconcile at every grouping and through filtered exports', () => {
  const selected = views.filterResult(result, { year: '2025', month: '01' });
  assert.equal(selected.wearCost, 40);
  assert.equal(selected.wearAdjustedMargin, 5);
  assert.equal(selected.internalDischargedMWh, 2);
  assert.equal(selected.averageCyclesPerDay, 1);
  for (const grain of views.grains) {
    const buckets = views.revenueBuckets(selected, grain);
    const rows = exportRows.revenueRows(buckets);
    assert.equal(rows.reduce((s, r) => s+(r.wear_cost_eur ?? 0), 0), 40);
    assert.equal(rows.reduce((s, r) => s+(r.wear_adjusted_margin_eur ?? 0), 0), 5);
    assert.equal(rows.reduce((s, r) => s+(r.physical_cycles ?? 0), 0), 2);
    assert.ok(buckets.filter(r => r.modelledDays).every(r => r.averageCyclesPerDay === r.cycles/r.modelledDays));
  }
  const intervals = exportRows.scheduleRows(selected);
  assert.equal(intervals.reduce((s, r) => s+r.physical_cycles, 0), 2);
  assert.equal(intervals.reduce((s, r) => s+r.wear_cost_eur, 0), 40);
  assert.ok(Math.abs(intervals.reduce((s, r) => s+r.wear_adjusted_margin_eur, 0)-5) < 1e-8);
});

test('cycle averages are weighted by modelled days including zeros, never missing dates', () => {
  const varied = { ...result, daily: [
    { ...day('2025-01-01', 10), cycles: 0 },
    { ...day('2025-01-02', 20), cycles: 2 },
    { ...day('2025-02-01', 30), cycles: 4 },
  ] };
  const selected = views.filterResult(varied, { year: '2025', month: 'all' });
  assert.equal(selected.cycles, 6);
  assert.equal(selected.averageCyclesPerDay, 2);
  const months = views.revenueBuckets(selected, 'month');
  assert.equal(months.find(r => r.key === '2025-01').averageCyclesPerDay, 1);
  assert.equal(months.find(r => r.key === '2025-02').averageCyclesPerDay, 4);
  assert.equal(months.find(r => r.key === '2025-03').averageCyclesPerDay, null);
  const empty = views.filterResult(varied, { year: '2025', month: '03' });
  assert.equal(empty.averageCyclesPerDay, null);
  assert.equal(empty.wearCost, 0);
  assert.equal(exportRows.dailyRows(empty)[0].average_cycles_per_modelled_day, null);
});

test('selecting a month across all years includes every matching year', () => {
  const january = views.filterResult(result, { year: 'all', month: '01' });
  assert.equal(january.totalRevenue, 195);
  assert.equal(january.daily.length, 3);
  assert.equal(views.filterLabel({ year: 'all', month: '01' }), 'January · all years');
  assert.deepEqual(views.availableYears(result.coverage), ['2024', '2025', '2026']);
});

test('focusing one day selects that date rather than a year of daily buckets', () => {
  const selected = views.focusResult(result, 'day', '2025-01-05');
  assert.deepEqual(selected.daily.map(d => d.date), ['2025-01-05']);
  assert.equal(selected.totalRevenue, -15);
  assert.equal(selected.cycles, 1);
  assert.equal(selected.wearAdjustedMargin, -35);
  assert.equal(views.revenueBuckets(selected, 'day').length, 1);
  assert.ok(exportRows.scheduleRows(selected).every(r => r.datetime.startsWith('2025-01-05')));
});

test('focus ranges cover the selected week/month/year and preserve existing filters', () => {
  const week = views.focusResult(result, 'week', '2025-01-01');
  assert.deepEqual(week.daily.map(d => d.date), ['2024-12-30', '2025-01-01', '2025-01-05']);
  assert.equal(week.cycles, 3);
  const month = views.focusResult(result, 'month', '2025-01-20');
  assert.equal(month.daily.length, 2);
  assert.equal(month.coverage.excludedDays, 1);
  const year = views.focusResult(result, 'year', '2025-08-01');
  assert.equal(year.daily.length, 3);
  assert.equal(year.totalRevenue, 165);
  const january = views.filterResult(result, { year: '2025', month: '01' });
  const clippedWeek = views.focusResult(january, 'week', '2025-01-01');
  assert.deepEqual(clippedWeek.daily.map(d => d.date), ['2025-01-01', '2025-01-05']);
});

test('period selectors include missing dates without replacing them with modelled days', () => {
  const options = views.overviewPeriods(result.coverage, 'day');
  assert.ok(options.some(p => p.key === '2025-01-02'));
  const missing = views.focusResult(result, 'day', '2025-01-02');
  assert.equal(missing.daily.length, 0);
  assert.equal(missing.coverage.excludedDays, 1);
  assert.equal(missing.averageCyclesPerDay, null);
  const buckets = views.revenueBuckets(missing, 'day');
  assert.equal(buckets.length, 1);
  assert.equal(buckets[0].cycles, null);
  assert.deepEqual(views.overviewPeriods(result.coverage, 'year').map(p => p.key), ['2024', '2025', '2026']);
});

test('each revenue grouping preserves cash flow; negative and missing values stay distinct', () => {
  for (const grain of views.grains) {
    const rows = views.revenueBuckets(result, grain);
    assert.equal(rows.reduce((sum, r) => sum+(r.totalRevenue ?? 0), 0), 345);
    assert.equal(rows.reduce((sum, r) => sum+r.modelledDays, 0), 5);
    assert.equal(rows.reduce((sum, r) => sum+r.excludedDays, 0), 2);
    assert.ok(rows.every(r => r.marketRevenue.ida === null));
  }
  const rows = views.revenueBuckets(result, 'month');
  assert.equal(rows.find(r => r.key === '2025-01').totalRevenue, 45);
  assert.equal(rows.find(r => r.key === '2025-03').totalRevenue, null);
  assert.equal(rows.find(r => r.key === '2025-03').modelledDays, 0);
});

test('weeks start on Monday and cross the calendar year without splitting or duplication', () => {
  assert.equal(views.periodKey('2025-01-01', 'week'), '2024-12-30');
  assert.equal(views.periodEnd('2025-01-01', 'week'), '2025-01-05');
  assert.equal(views.periodKey('2025-01-05', 'week'), '2024-12-30');
  assert.equal(views.periodKey('2025-01-06', 'week'), '2025-01-06');
  const rows = views.revenueBuckets(result, 'week');
  assert.equal(rows.find(r => r.key === '2024-12-30').totalRevenue, 75);
  assert.equal(rows.find(r => r.key === '2024-12-30').calendarDays, 7);
});

test('calendar periods handle leap years independently of the computer timezone', () => {
  for (const zone of ['Pacific/Honolulu', 'Asia/Tokyo', 'Europe/Prague']) {
    process.env.TZ = zone;
    assert.equal(views.periodEnd('2024-02-10', 'month'), '2024-02-29');
    assert.equal(views.periodEnd('2025-02-10', 'month'), '2025-02-28');
    assert.equal(views.periodKey('2025-01-01', 'week'), '2024-12-30');
  }
});

test('day detail keeps 96 physical power intervals and the terminal SOC boundary', () => {
  const data = views.detailSeries([daily[1]], 'day');
  assert.equal(data.rows.length, 96);
  assert.equal(data.socRows.length, 97);
  assert.equal(data.powerUnit, 'MW');
  assert.equal(data.rows[0].charge, -1);
  assert.equal(data.socRows.at(-1).soc, 0);
  assert.equal(data.socRows.at(-1).label, '24:00');
});

test('week summaries convert MW to MWh, average prices and report SOC ranges', () => {
  const data = views.detailSeries(daily.slice(0, 3), 'week');
  assert.equal(data.rows.length, 168);
  assert.equal(data.powerUnit, 'MWh');
  const hour = data.rows.find(r => r.key === '2025-01-01T00');
  assert.equal(hour.charge, -1);
  assert.equal(hour.discharge, 0);
  assert.equal(hour.daa, 25);
  assert.equal(hour.idc, 30);
  assert.equal(hour.ida, null);
  assert.deepEqual(hour.socRange, [0, 1]);
  const gap = data.rows.find(r => r.key === '2025-01-02T00');
  assert.equal(gap.charge, null);
  assert.equal(gap.daa, null);
  assert.equal(gap.socRange, null);
});

test('month/year detail stays bounded and preserves exact energy totals with missing dates', () => {
  const days = daily.slice(1, 3);
  for (const grain of ['month', 'year']) {
    const data = views.detailSeries(days, grain);
    assert.equal(data.rows.length, grain === 'month' ? 31 : 365);
    assert.equal(data.rows.reduce((sum, r) => sum-(r.charge ?? 0), 0), 2);
    assert.equal(data.rows.reduce((sum, r) => sum+(r.discharge ?? 0), 0), 2);
    assert.deepEqual(data.rows[0].socRange, [0, 1]);
  }
});

test('excluded-only and outside-coverage selections remain explicit empty views', () => {
  const missing = views.filterResult(result, { year: '2025', month: '03' });
  assert.equal(missing.daily.length, 0);
  assert.equal(missing.coverage.excludedDays, 1);
  assert.equal(views.revenueBuckets(missing, 'month')[0].totalRevenue, null);
  assert.deepEqual(views.detailPeriods(missing.daily, 'day'), []);
  const empty = views.filterResult(result, { year: '2025', month: '04' });
  assert.equal(empty.coverage.modelledDays, 0);
  assert.deepEqual(views.revenueBuckets(empty, 'month'), []);
});

test('daily and quarter-hour exports contain exactly the selected population and reconcile cash flows', () => {
  const selected = views.filterResult(result, { year: '2025', month: '01' });
  const intervals = exportRows.scheduleRows(selected), days = exportRows.dailyRows(selected);
  assert.equal(intervals.length, 192);
  assert.ok(intervals.every(r => r.datetime.startsWith('2025-01')));
  assert.ok(Math.abs(intervals.reduce((sum, r) => sum+r.revenue_eur, 0)-45) < 1e-9);
  assert.equal(days.length, 3);
  assert.equal(days.filter(r => r.status === 'excluded').length, 1);
  assert.equal(days.reduce((sum, r) => sum+(r.total_revenue_eur ?? 0), 0), 45);
  assert.ok(days.every(r => r.date.startsWith('2025-01')));
});

const insightSource = await readFile(new URL('../src/lib/insights.ts', import.meta.url), 'utf8');
const insightJs = ts.transpileModule(insightSource, {compilerOptions: {target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.ESNext}}).outputText;
const {drivers,statistics} = await import('data:text/javascript;base64,'+Buffer.from(insightJs).toString('base64'));

test('incremental drivers match common dates, reconcile cash and identify the best date',()=>{
  const small = {daily:[{date:'2025-01-03',sales:10,negativeSales:0,negativeBuys:5,purchases:-2,wearCost:3,wearAdjustedMargin:10},
    {date:'2025-05-11',sales:35,negativeSales:0,negativeBuys:10,purchases:0,wearCost:5,wearAdjustedMargin:40}]};
  const large = {daily:[{...small.daily[1],sales:60,negativeBuys:20,wearCost:10,wearAdjustedMargin:70},small.daily[0]]};
  const rows=drivers(large,small);
  const x=statistics(rows);
  assert.equal(x.total,30);
  assert.equal(x.topTen,null);
  assert.equal(x.summer,1);
  assert.equal(x.flat,1);
  assert.equal(x.ranked[0].date,'2025-05-11');
  assert.equal(x.ranked[0].wearCost,-5);
  assert.equal(x.ranked[0].negativeBuys,10);
  assert.throws(()=>drivers(large,{daily:[]}));
});

test('concentration is undefined on flat studies and excludes unmodelled days',()=>{
  const rows=Array.from({length:11},(_,i)=>({date:'2025-05-'+String(i+1).padStart(2,'0'),margin:10}));
  assert.equal(statistics(rows).topTen,10/11);
  assert.equal(statistics(rows).summer,null);
  assert.equal(statistics(rows.map(d=>({...d,margin:0}))).topTen,null);
});

const screeningSource = await readFile(new URL('../src/lib/screen.ts',import.meta.url),'utf8');
const screeningJS = ts.transpileModule(screeningSource, {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
const screen = await import('data:text/javascript;base64,'+Buffer.from(screeningJS).toString('base64'));
test('missing project charges differ from zero and invalid assumptions block export',()=>{
  assert.equal(screen.blank.energy,null);
  assert.equal(screen.validCosts(screen.example),true);
  assert.equal(screen.validCosts({...screen.blank,discount:0,energy:0}),true);
  for(const entry of [{life:0},{life:1.5},{discount:-1},{availability:101},{realisation:null}]){
    assert.equal(screen.validCosts({...screen.example,...entry}),false);
  }
});
test('concentration ranks added margin by date and separates negative days from cash income',()=>{
  const row=(date,wearAdjustedMargin,negativeBuys=0)=>({date,wearAdjustedMargin,negativeBuys});
  const large={daily:[row('a',100,11),row('b',60),row('c',40)]};
  const small={daily:[row('c',20),row('b',20),row('a',90,4)]};
  const risk=screen.exposure(large,small,{a:[-5,10],b:[0],c:[80]},1);
  assert.equal(risk.total,70);
  assert.equal(risk.remaining,30);
  assert.equal(risk.share,1/7);
  assert.equal(risk.direct,.1);
  assert.equal(screen.exposure(large,undefined,{},3).remaining,null);
  assert.equal(screen.exposure(large,large,{},1).share,null);
});

const workspaceSource=await readFile(new URL('../src/lib/workspace.ts',import.meta.url),'utf8');
const workspaceJs=ts.transpileModule(workspaceSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
const workspace=await import('data:text/javascript;base64,'+Buffer.from(workspaceJs).toString('base64'));

test('worst shortcut follows the selected battery, including when a different case wins at 4h',()=>{
  const tests=[[10,20,1],[9,4,50],[8,7,30]].map((values,id)=>({id,scenarios:values.map(wearAdjustedMargin=>({wearAdjustedMargin}))}));
  assert.equal(workspace.worstCase(tests,1).id,1);
  assert.equal(workspace.worstCase(tests,2).id,0);
  assert.equal(workspace.worstCase([],0),undefined);
});
test('scope includes only matching dates and recalculates adjacent increments',()=>{
  const sizes=[1,2].map(n=>({battery:{capacityMWh:n,maxPowerMW:1},addedMWh:n-1,
    daily:['2025-03-31','2025-05-01','2025-05-02'].map(date=>({date,wearCost:n,totalRevenue:51*n,wearAdjustedMargin:50*n,cycles:1}))}));
  const may=workspace.inPeriod(sizes,'2025-05');
  assert.equal(may[1].daily.length,2);
  assert.equal(may[1].incremental,100);
  assert.equal(may[1].cycles,2);
  assert.equal(may[1].perMWh,100);
  assert.equal(sizes[1].daily.length,3);
  assert.equal(workspace.inPeriod(sizes,''),sizes);
});
test('history thresholds count calendar years and show clock-change exclusions',()=>{
  const coverage={includedDates:Array.from({length:363},(_,i)=>new Date(Date.UTC(2024,0,i+1)).toISOString().slice(0,10)),
    excludedDates:[{date:'2024-12-30',reasons:['Clock-change day']},{date:'2024-12-31',reasons:['gap']}]};
  assert.equal(workspace.history(coverage).years,1);
  assert.equal(workspace.history(coverage).other,1);
  assert.equal(workspace.history(coverage,'2024-05').label,'Exploratory');
  coverage.includedDates.pop();
  assert.equal(workspace.history(coverage).years,0);
});
test('concentration handles losses, rounded-up 5%, ties and zero net',()=>{
  const c=workspace.concentration([3,5,5,-3].map((margin,i)=>({margin,date:String(i)})));
  assert.equal(c.half,1);
  assert.equal(c.share,50);
  assert.equal(c.points[1].date,'1');
  assert.equal(c.points[3].share,130);
  assert.equal(c.points.at(-1).share,100);
  assert.equal(workspace.concentration([{date:'x',margin:0}]),null);
});
test('heatmap averages local intervals, retaining zero and negative values separately from gaps',()=>{
  const days=[{date:'2025-05-02',schedule:[0,1].map(n=>({datetime:'2025-05-02T03:'+(n?'15':'00')+':00+02:00',chargeMW:n,dischargeMW:0,socStartMWh:n*2,trades:{daa:{price:-2*n}}}))}];
  for(const [metric,expected] of Object.entries({chargeMW:.5,dischargeMW:0,socStartMWh:1,price:-1})){
    const map=workspace.profile(days,metric);
    assert.equal(map[4][3],expected);
    assert.equal(map[3][3],null);
    assert.equal(map[4][4],null);
  }
});

test('duration sweeps include endpoints and reject truncated or excessive ranges',()=>{
  assert.equal(workspace.durationRange(.5,8,.5).length,16);
  assert.deepEqual(workspace.durationRange(.1,.3,.1),[.1,.2,.3]);
  for(const args of [[0,2,1],[1,8,2],[1,25,1],[1,3,0],[1,NaN,1]])assert.deepEqual(workspace.durationRange(...args),[]);
});
test('historical statistics use only provided years and suppress single-year volatility',()=>{
  assert.equal(workspace.annualStats([]),null);
  assert.equal(workspace.annualStats([3]).deviation,null);
  assert.deepEqual(workspace.annualStats([5,1]),{min:1,max:5,count:2,median:3,deviation:2});
});
test('filtered trade prices use signed cash and traded volume, with no price on an idle side',()=>{
  const sizes=[{battery:{capacityMWh:1,maxPowerMW:1},daily:[
    {date:'2025-01-31',buyMWh:10,buyEUR:1000},
    {date:'2025-02-01',buyMWh:1,buyEUR:-5,sellMWh:0,sellEUR:0},
    {date:'2025-02-02',buyMWh:3,buyEUR:45,sellMWh:0,sellEUR:0}
  ]}];
  const [row]=workspace.inPeriod(sizes,'2025-02');
  assert.equal(row.buyPrice,10);
  assert.equal(row.sellPrice,null);
});

test('joint fees and signed activation survive period grouping and exports', () => {
  const d=day('2025-12-05',100);
  Object.assign(d,{upFee:12,downFee:2,fcrFee:4,activationEUR:-3,totalRevenue:115});
  d.schedule[0].reserve={upMW:1,downMW:0,fcrMW:0,activationEUR:-3};
  const result={daily:[d],coverage:{excludedDates:[]}};
  const buckets=views.revenueBuckets(result,'month');
  assert.equal(buckets[0].upFee,12);
  assert.equal(buckets[0].totalRevenue,115);
  assert.equal(exportRows.revenueRows(buckets)[0].activation_eur,-3);
  assert.equal(exportRows.dailyRows(result)[0].fcr_fee_eur,4);
  assert.equal(exportRows.scheduleRows(result)[0].upMW,1);
});

async function studyModule(name, dependency, url) {
  const input = await readFile(new URL('../src/lib/'+name+'.ts',import.meta.url),'utf8');
  const js = ts.transpileModule(input,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText
    .replace("'"+dependency+"'", JSON.stringify(url));
  return import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
}

test('auto sizing counts affordable cells including the exact grid limit',async()=>{
  const {previewSearch}=await studyModule('autoSize','./screen','data:text/javascript;base64,'+Buffer.from(screeningJS).toString('base64'));
  const config={stepMW:1,budget:376000,costs:{...screen.example,energy:100,power:50,connection:1000}};
  assert.deepEqual(previewSearch(config,2.5,[1,2],true),{total:6,tested:4,error:''});
  assert.equal(previewSearch({...config,stepMW:.5},2.5,[1,2],true).tested,0);
  assert.equal(previewSearch({...config,budget:1},2.5,[1,2],false).tested,0);
});

test('weekday patterns weight native prices by time and skip unavailable blocks',async()=>{
  const {marketPatterns}=await studyModule('patterns','../types',typeUrl);
  const date='2025-12-05';
  const [da,fcr]=marketPatterns({[date]:Array(24).fill(-1)},[date],
    {config:{services:['fcr']},prices:[{date,fcr:[null,0,9,null,null,null]}]});
  assert.equal(da.hours,24);
  assert.equal(da.profile[4][14],-1);
  assert.equal(fcr.hours,8);
  assert.equal(fcr.profile[4][0],null);
  assert.equal(fcr.profile[4][4],0);
  assert.equal(fcr.p90,9);
});

test('cash bridge reconciles signed calls, wear, availability and capital recovery',async()=>{
  const {cashBridge}=await studyModule('cashBridge','../types',typeUrl);
  const study={totalRevenue:100,wearCost:20,wearAdjustedMargin:80,
    daily:[{upFee:12,downFee:20,fcrFee:8,activationEUR:-5}]};
  const fin={operating:60,fixed:4,capitalCharge:80,net:-24};
  const series=cashBridge(study,fin,['up','down','fcr']);
  assert.equal(series[0].value,65);
  assert.deepEqual(series.map(x=>x.value),[65,12,20,8,-5,-20,-20,-4,-80,-24]);
  assert.equal(series.at(-1).to,fin.net);
  assert.equal(series.at(-2).to,fin.net);
  assert.equal(cashBridge(study,undefined,[]).at(-1).to,80);
});

test('draft settings keep empty numeric inputs and can be forgotten',async()=>{
  const {saveSetup,readSetup,draftKey}=await studyModule('setup','../types',typeUrl);
  const store=new Map();
  const prior=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  try{
    Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
      setItem:(k,v)=>store.set(k,v),getItem:k=>store.get(k),removeItem:k=>store.delete(k)}});
    const draft={linked:false,search:{budget:NaN},required:['daa','up']};
    assert.equal(saveSetup(draftKey,draft),true);
    assert.deepEqual(readSetup(draftKey),draft);
    saveSetup(draftKey);
    assert.equal(readSetup(draftKey),undefined);
  }finally{
    if(prior)Object.defineProperty(globalThis,'localStorage',prior);
    else delete globalThis.localStorage;
  }
});

test('solar power steps, units and pre-dispatch battery budget',async()=>{
  const moduleUrl=async(name,deps={})=>{
    const input=await readFile(new URL('../src/lib/'+name+'.ts',import.meta.url),'utf8');
    let js=ts.transpileModule(input,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
    for(const [key,url] of Object.entries(deps))js=js.replace("'"+key+"'",JSON.stringify(url));
    return 'data:text/javascript;base64,'+Buffer.from(js).toString('base64');
  };
  const solar=await moduleUrl('solar',{'./format':await moduleUrl('format'),'./api':await moduleUrl('api')});
  const {previewGrid,defaultSearch,costScale,validProject}=await studyModule('solarSizing','./solar',solar);
  const {projectCapital}=await import(solar);
  const q={...defaultSearch,step:30,limit:75,durations:[1,2],budget:100000};
  const costs={pvCapexPerMWp:700000,batteryCapexPerMW:50000,batteryCapexPerMWh:100000,
    pvOpexPerMWpYear:1000,batteryOpexPerMWhYear:100,connection:10000,pvLifeYears:25,batteryLifeYears:10,discountRate:.08};
  assert.ok(validProject(costs));
  assert.equal(costScale('pvCapexPerMWp'),1000);
  assert.equal(costScale('batteryCapexPerMW'),1000);
  assert.equal(costScale('batteryOpexPerMWhYear'),1);
  assert.deepEqual(previewGrid(q,2,costs).levels,[.6,1.2,1.5]);
  assert.equal(previewGrid(q,2,costs).eligible,1);
  assert.equal(previewGrid({...q,unit:'MW',step:.6,limit:1.5},2,costs).eligible,1);
  assert.equal(projectCapital(costs,2,0,0),1400000);
  assert.equal(projectCapital({...costs,existingPV:true},2,.6,.6),100000);
  assert.equal(previewGrid({...q,budget:0},2,costs).tests,0);
  assert.ok(previewGrid({...q,step:.1},2,costs).error);
});

test('Prague dispatch days include both clock changes and UTC year boundaries',async()=>{
  const {siteDays}=await studyModule('solarDays');
  const rows=Array.from({length:8784},(_,i)=>({
    datetime:new Date(Date.UTC(2024,0,1,i)).toISOString(),loadMW:2,pvMW:4,pvToLoadMW:2,importMW:0,
    batteryToLoadMW:0,pvChargeMW:0,exportMW:.5,curtailMW:1.5
  }));
  const days=siteDays(rows,175,45,.5,false);
  assert.equal(days[0].hours,23);
  assert.equal(days.find(d=>d.datetime==='2024-03-31').hours,23);
  assert.equal(days.find(d=>d.datetime==='2024-10-27').hours,25);
  assert.equal(days.at(-1).datetime,'2025-01-01');
  assert.equal(days.at(-1).hours,1);
  let count=0;
  for(const d of days){
    assert.equal(d.offset,count);
    assert.equal(d.solarBill,d.after);
    assert.equal(d.benefit,372.5*d.hours);
    count+=d.hours;
  }
  assert.equal(count,rows.length);
  assert.ok(siteDays(rows,175,45,.5,true).every(d=>d.hours===24));
});
