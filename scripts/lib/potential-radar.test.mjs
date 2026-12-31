import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPotentialRadar, revenueSignal } from './potential-radar.mjs';
import { scoreFactors, validEvidence, reviewFactors } from '../../src/lib/potentialScore.js';
import { summarizeFlows, updatePotentialContext } from './potential-context.mjs';
import { backfillFlows, closedBenchmark, refreshPotentialRadar } from './potential-pipeline.mjs';

test('benchmark keeps completed sessions, preferring the official close and skipping intraday prices', () => {
  const market = {
    資料日期: '2026-06-16', 盤後資料日期: '2026-06-15',
    技術面資料: { 歷史資料: [{ date: '2026-06-12', close: 100 }, { date: '2026-06-15', close: null },
      { date: '2026-06-16', close: 150 }] },
    近五日節奏: [{ 日期: '2026-06-15', 指數: 105 }],
  };
  const cached = [{ date: '2026-06-11', close: 99 }, { date: '2026-06-15', close: 103 }];
  assert.deepEqual(closedBenchmark(market, cached), [
    { date: '2026-06-11', close: 99 }, { date: '2026-06-12', close: 100 },
    { date: '2026-06-15', close: 105 },
  ]);
});

const date = '2026-06-15';
const revenue = [
  { month: '2026-03', availableDate: '2026-04-12', yoy: -10, industry: '光電業' },
  { month: '2026-04', availableDate: '2026-05-12', yoy: 0, industry: '光電業' },
  { month: '2026-05', availableDate: '2026-06-10', yoy: 5, industry: '光電業' },
];
const evidence = { key: 'orders', date: '2026-06-11', supported: true, url: 'https://example.com/announcement', detail: '公司公告' };
function fixture() {
  const benchmark = Array.from({ length: 41 }, (_, i) => ({
    date: new Date(Date.parse(date) - (40 - i) * 86400000).toISOString().slice(0, 10),
    close: i % 2 ? 101 : 100,
  }));
  const stocks = ['1101', '1102', '1103', '1104'].map(code => ({
    code, name: code, industryName: '光電業', revenues: revenue,
    bars: benchmark.map(({ date }, i) => ({
      date, open: 100, close: i === 40 ? 110 : 100, low: 99,
      high: i < 20 ? 130 : i === 40 ? 111 : 101, volume: i === 40 ? 200001 : 100000,
      turnover: 11000000,
    })),
  }));
  const context = { marketDate: date, institutionalDate: date, flows: { '1101': [30000, 5, -150, 0] } };
  return { stocks, benchmark, marketDate: date, generatedAt: date + 'T14:50:00+08:00', context };
}
const first = data => buildPotentialRadar(data).radar.items[0];

test('nine factors total 100, excludes target from peer count, distinguishes pending and failed evidence', () => {
  const data = fixture();
  const item = first(data);
  assert.equal(item.score, 60);
  assert.equal(item.pendingPoints, 40);
  assert.equal(item.grade, '待補資料');
  assert.equal(item.factors.length, 9);
  assert.equal(item.factors.reduce((n, f) => n + f.max, 0), 100);
  assert.equal(item.early, true);
  assert.equal(item.confirmed, true);
  assert.equal(item.peerCount, 3);
  assert.equal(item.priorHigh, 101);
  assert.equal(item.timeline.length, 3);
  assert.equal(item.volumeRatio, 2.00001);
  data.stocks[3].industryName = '紡織纖維';
  assert.equal(first(data).confirmed, false);
  const edited = reviewFactors(item, [evidence, { ...evidence, key: 'trend' }, { ...evidence, key: 'outlook', supported: false }], date);
  assert.deepEqual([edited.score, edited.pendingPoints, edited.grade], [95, 0, '優先研究']);
  assert.equal(item.score, 60);
  assert.equal(first({ ...data, evidence: [{ ...evidence, code: '1102' }] }).score, 50);
});

test('score ranges, unsafe links, future and expired claims', () => {
  for (const [score, grade] of [[64, '暫時跳過'], [65, '持續觀察'], [74, '持續觀察'], [75, '等待量價確認'], [84, '等待量價確認'], [85, '優先研究']]) {
    assert.equal(scoreFactors([{ max: 100, points: score }]).grade, grade);
  }
  for (const override of [
    { date: '2026-06-16' }, { date: '2026-02-30' }, { date: '2025-12-01' },
    { url: 'javascript:void(0)' }, { supported: null }, { key: 'flow' }, { detail: ' ' },
  ]) assert.equal(validEvidence({ ...evidence, ...override }, date), false);
});

test('strict volume, high, turnover and distance cutoffs, no skipping through a suspension', () => {
  const data = fixture();
  const bars = data.stocks[0].bars;
  const today = bars.at(-1);
  today.volume = 200000;
  assert.equal(first(data).breakout, false);
  today.volume++;
  today.close = 101;
  assert.equal(first(data).breakout, false);
  today.close = 114;
  today.high = 120;
  assert.equal(first(data).earlyChecks[3].passed, false);
  bars.forEach(b => b.turnover = 10000000);
  assert.equal(first(data).earlyChecks[0].passed, false);
  bars.splice(30, 1);
  assert.equal(buildPotentialRadar(data).radar.coverage.scanned, 3);
  data.benchmark.pop();
  assert.throws(() => first(data), /加權指數/);
});

test('dated revenue requires three adjacent months and respects the 15th cutoff', () => {
  assert.equal(revenueSignal(revenue.toReversed(), date).accelerating, true);
  assert.equal(revenueSignal([revenue[0], revenue[2]], date).accelerating, null);
  assert.equal(revenueSignal([...revenue, { ...revenue[2], yoy: -1, availableDate: '2026-06-16' }], date).accelerating, true);
  const older = [{ month: '2026-02', availableDate: '2026-03-15', yoy: -20 }, ...revenue.slice(0, 2)];
  assert.equal(revenueSignal(older, '2026-06-14').accelerating, true);
  assert.equal(revenueSignal(older, '2026-06-15').accelerating, null);
  assert.equal(revenueSignal([...revenue.slice(0, 2), { ...revenue[2], yoy: 0 }], date).accelerating, false);
});

test('breakout and overheating coexist, lagged flow and valuations never look current', () => {
  const data = fixture();
  Object.assign(data.stocks[0].bars.at(-1), { close: 141, high: 144, open: 141, low: 139 });
  Object.assign(data.context, { pe: { 1101: 13 }, priorPe: { 1101: 10 }, margin: { 1101: [1000, 1100] } });
  const item = first(data);
  assert.equal(item.breakout, true);
  assert.equal(item.risks.length, 4);
  data.context.marketDate = '2026-06-12';
  const stale = first(data);
  assert.equal(stale.risks.length, 2);
  assert.equal(stale.earlyChecks.at(-1).passed, null);
  assert.equal(stale.early, false);
});

test('ten reports required, zero net is a valid value and missing data is not a zero', () => {
  const dates = fixture().benchmark.slice(-10).map(r => r.date);
  const days = dates.map(日期 => ({ 日期, 索引: new Map([['1101', { 外資買賣超: 0, 投信買賣超: 2 }]]) }));
  assert.deepEqual(summarizeFlows(days, dates)['1101'], [0, 0, 20, 10]);
  assert.deepEqual(summarizeFlows(days.slice(1), dates), {});
  days[0].索引.get('1101').投信買賣超 = null;
  assert.deepEqual(summarizeFlows(days, dates)['1101'], [0, 0, null, null]);
});

test('date-aware report parsing separates TWSE margin totals from stocks and TPEx columns', async () => {
  const dates = fixture().benchmark.map(b => b.date);
  const context = await updatePotentialContext({ dates, days: [], fetcher: async url => {
    const otc = url.includes('tpex');
    const margin = url.includes('margin');
    const date = url.includes('20260615') || url.includes('06%2F15') ? '20260615' : '19991231';
    const table = margin ?
      { fields: ['代號', otc ? '前資餘額(張)' : '前日餘額', otc ? '資餘額' : '今日餘額'], data: [[otc ? '1102' : '1101', '1,100', '1,300']] } :
      { fields: ['代號', '本益比'], data: [[otc ? '1102' : '1101', '20']] };
    return { date, tables: [{ fields: ['項目', '前日餘額'], data: [['合計', 15]] }, table] };
  } });
  assert.deepEqual(context.margin, { 1101: [1100, 1300], 1102: [1100, 1300] });
  assert.deepEqual(context.priorPe, {});
  assert.deepEqual(context.pe, { 1101: 20, 1102: 20 });
});

test('intraday deployment restores the whole prior bundle and never saves a live bar as closing data', async () => {
  const files = {};
  const result = await refreshPotentialRadar({
    ...fixture(), generatedAt: date + 'T13:59:00+08:00',
    read: async () => ({ marketDate: '2026-06-12', snapshots: [{ date: '2026-06-12' }] }),
    write: (name, value) => { files[name] = value; },
  });
  assert.equal(result, '2026-06-12');
  assert.equal(Object.keys(files).length, 4);
});

test('a partial deployment cache cannot replace a newer history file', async () => {
  const options = {
    ...fixture(), generatedAt: date + 'T13:59:00+08:00',
    read: async () => ({ marketDate: '2026-06-12', snapshots: [{ date }] }),
    write: () => assert.fail('should not write'),
  };
  await assert.rejects(refreshPotentialRadar(options), /盤後日期不一致/);
});

test('historical confirmation uses only the industry and three months available at that close', () => {
  const data = fixture();
  data.benchmark.push({ date: '2026-06-16', close: 100 });
  data.marketDate = '2026-06-16';
  data.context = { marketDate: data.marketDate, flowHistory: { [date]: ['1101'] } };
  for (const s of data.stocks) {
    s.bars.push({ ...s.bars.at(-1), date: data.marketDate });
    s.industryName = 'different ' + s.code;
  }
  const groups = () => buildPotentialRadar(data).radar.backtest.groups;
  assert.equal(groups().find(g => g.key === 'early').reconstructedCount, 1);
  assert.equal(groups().find(g => g.key === 'confirmed').reconstructedCount, 4);
  data.stocks[0].revenues = revenue.map(r => ({ ...r, availableDate: '2026-06-16' }));
  assert.equal(groups().find(g => g.key === 'confirmed').reconstructedCount, 0);
  data.benchmark[20].close = null;
  assert.equal(groups().find(g => g.key === 'early').reconstructedCount, 0);
});

test('first refresh after a long gap backfills older sessions without refetching a pending daily report', async () => {
  const dates = fixture().benchmark.map(b => b.date);
  const reports = dates.slice(-11, -1).map(日期 => ({ 日期 }));
  const combined = await backfillFlows(dates, reports, null, async (n, end) => {
    assert.equal(end, dates[29]);
    assert.equal(n, 19);
    return [{ 日期: end, 完整性: 'complete' }, { 日期: dates[27], 完整性: 'partial' }];
  });
  assert.equal(combined.length, 11);
  assert.equal(combined[0].日期, dates[29]);
});

test('a later run on a non-trading day preserves an existing official snapshot', async () => {
  const files = {};
  const radar = { marketDate: date, items: ['original'] };
  const result = await refreshPotentialRadar({
    ...fixture(), generatedAt: '2026-06-16T10:00:00+08:00',
    read: async path => path.endsWith('potential.json') ? radar : { marketDate: date, snapshots: [{ date }] },
    write: (name, value) => { files[name] = value; },
  });
  assert.equal(result, date);
  assert.equal(files['potential.json'], radar);
});
