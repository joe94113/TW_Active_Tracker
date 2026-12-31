import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPotentialBacktest } from './potential-backtest.mjs';

const date = (i) => new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10);
const makeBar = (i) => ({ date: date(i), high: 100, close: 100, volume: 100 });
const pick = {
  code: '1234',
  name: '測試',
  early: true,
  breakout: false,
  confirmed: false,
  score: 55,
  pendingPoints: 40,
  risks: ['短線過熱'],
};

function fixture(n = 82) {
  const benchmark = Array.from({ length: n }, (_, i) => ({ date: date(i), close: i < 41 ? 1000 : 1100 }));
  const bars = Array.from({ length: n }, (_, i) => makeBar(i));
  // Breakout on day 20. Next close = 100, then 20/60 sessions later = 120/90.
  const patch = (i, values) => Object.assign(bars[i], values);
  patch(20, { high: 151, close: 150, volume: 201 });
  patch(22, { high: 125, close: 125 });
  patch(41, { high: 120, close: 120 });
  patch(50, { high: 80, close: 80 });
  patch(81, { high: 90, close: 90 });
  return { marketDate: date(n - 1), benchmark, stocks: [{ code: pick.code, name: pick.name, bars }] };
}

const group = (output, key = 'breakout') => output.backtest.groups.find((g) => g.key === key).stats;

test('回測從訊號次日收盤開始，按同一交易日計算相對報酬與區間峰谷回撤', () => {
  const output = buildPotentialBacktest(fixture());
  assert.deepEqual(group(output), [
    { days: 20, count: 1, pending: 0, missing: 0, meanReturn: 20, excessReturn: 10, winRate: 100, medianDrawdown: -20, maxDrawdown: -20 },
    { days: 60, count: 1, pending: 0, missing: 0, meanReturn: -10, excessReturn: -20, winRate: 0, medianDrawdown: -36, maxDrawdown: -36 },
  ]);
  assert.equal(output.backtest.startDate, date(20));
  assert.equal(output.backtest.endDate, date(81));
  assert.deepEqual(output.backtest.recent[0], {
    date: date(20), code: pick.code, name: pick.name, key: 'breakout', label: '放量突破',
    return20: 20, return60: -10, maxDrawdown: -36,
  });
});

test('嚴格大於前 20 日最高價及兩倍均量，缺日、零量或少一天都不算', () => {
  for (const update of [
    (bars) => { bars[20].close = 100; },
    (bars) => { bars[20].volume = 200; },
    (bars) => { bars[0].high = 150; },
    (bars) => { bars[0].volume = 110; },
    (bars) => { bars[1].volume = 0; },
    (bars) => { bars.splice(9, 1); },
    (bars) => { bars.shift(); },
  ]) {
    const data = fixture();
    update(data.stocks[0].bars);
    assert.equal(buildPotentialBacktest(data).backtest.recent.length, 0);
  }
});

test('以加權指數交易日對齊，無關日期和重複報價不擠掉前 20 日，均量門檻精確至一股', () => {
  const input = fixture();
  const bars = input.stocks[0].bars;
  // 19 * 100 + 117 = 2017. Prior mean * 2 is exactly 201.7.
  bars[0].volume = 117;
  bars.unshift({ ...makeBar(0), date: '2024-12-31', high: 9999, volume: 9999 });
  bars.push({ ...bars[1] });
  input.benchmark.push({ ...input.benchmark[0] });
  input.benchmark.reverse();
  assert.equal(group(buildPotentialBacktest(input))[0].count, 0);
  bars.find((bar) => bar.date === date(20)).volume = 202;
  bars.reverse();
  assert.equal(group(buildPotentialBacktest(input))[0].count, 1);
  // The strict threshold must also reject equality after changing the prior mean.
  for (const bar of bars.filter((bar) => bar.date === date(0))) bar.volume = 120;
  assert.equal(group(buildPotentialBacktest(input))[0].count, 0);
});

test('未滿期不採用未來價，盤中也不能把當日當作已收盤', () => {
  const data = fixture();
  const before = buildPotentialBacktest({ ...data, marketDate: date(41), recordToday: false, items: [pick] });
  assert.equal(before.history.snapshots.length, 0);
  assert.equal(before.backtest.endDate, date(40));
  assert.equal(group(before)[0].pending, 1);
  assert.equal(group(before)[0].meanReturn, null);
  assert.equal(group(before)[1].winRate, null);
  assert.equal(before.backtest.recent[0].maxDrawdown, null);
  const after = buildPotentialBacktest({ ...data, marketDate: date(41) });
  assert.equal(group(after)[0].meanReturn, 20);
  assert.equal(group(after)[1].pending, 1);
  assert.equal(after.backtest.recent[0].maxDrawdown, -20);
  assert.equal(after.backtest.recent[0].return60, null);
});

test('缺漏報價不以較晚收盤補齊，停牌與缺大盤報價也不列入分母', () => {
  for (const update of [
    ({ stocks }) => { stocks[0].bars.splice(35, 1); },
    ({ stocks }) => { stocks[0].bars[21].close = null; },
    ({ stocks }) => { stocks[0].bars[41].volume = 0; },
    ({ benchmark }) => { benchmark[41].close = null; },
  ]) {
    const data = fixture();
    update(data);
    const [short] = group(buildPotentialBacktest(data));
    assert.equal(short.count, 0);
    assert.equal(short.missing, 1);
    assert.equal(short.pending, 0);
    assert.equal(short.maxDrawdown, null);
    assert.equal(short.excessReturn, null);
  }
});

test('盤後名單同日重跑去重、跨日保留，已到期成績可跨代碼覆蓋變化沿用', () => {
  const input = fixture();
  const initial = buildPotentialBacktest({ ...input, marketDate: date(20), items: [pick, pick] });
  const updated = { ...pick, score: 60 };
  const refresh = buildPotentialBacktest({ ...input, marketDate: date(20), previous: initial.history, items: [updated] });
  assert.deepEqual(refresh.history.snapshots, [{ date: date(20), items: [updated] }]);

  const later = buildPotentialBacktest({
    ...input, previous: refresh.history,
    items: [{ ...pick, early: false, breakout: true, confirmed: true, score: 90, pendingPoints: 0 }],
  });
  assert.equal(group(later, 'early')[0].meanReturn, 20);
  assert.equal(group(later, 'confirmed')[0].count, 0);
  assert.equal(group(later, 'confirmed')[0].pending, 1);
  assert.equal(later.history.snapshots[0].items[0].score, 60);
  assert.deepEqual(refresh.history.snapshots, [{ date: date(20), items: [updated] }]);
  const dropped = buildPotentialBacktest({ ...input, stocks: [], previous: later.history });
  assert.equal(group(dropped, 'early')[1].meanReturn, -10);
  const earlier = buildPotentialBacktest({ ...input, marketDate: date(40), previous: later.history });
  assert.equal(group(earlier, 'early')[0].pending, 1);
  assert.equal(earlier.history.snapshots[0].items[0].performance, undefined);
});

test('優先採用當日實存名單，僅重建未留存的整天，不重複也不回寫', () => {
  const input = fixture();
  const previous = { snapshots: [
    { date: date(21), items: [pick] },
    { date: date(22), items: [] },
  ] };
  const confirmed = { ...pick, early: false, confirmed: true, score: 100 };
  const reconstructed = [
    { date: date(20), items: [pick, pick] },
    { date: date(20), items: [confirmed] },
    { date: date(21), items: [confirmed, { ...pick, code: '9999' }] },
    { date: date(22), items: [pick] },
    { date: date(81), items: [pick] },
    { date: date(82), items: [pick] },
  ];
  const data = { ...input, items: [{ ...confirmed, score: 60 }], previous };
  const baseline = buildPotentialBacktest(data);
  const originalRows = structuredClone(reconstructed);
  const output = buildPotentialBacktest({ ...data, reconstructed });
  assert.deepEqual(output.history, baseline.history);
  assert.deepEqual(reconstructed, originalRows);
  assert.deepEqual(group(output), group(baseline));
  assert.deepEqual(group(output, 'priority'), group(baseline, 'priority'));
  for (const key of ['early', 'confirmed']) {
    const result = output.backtest.groups.find((g) => g.key === key);
    assert.equal(result.startDate, date(20));
    assert.equal(result.reconstructedCount, 1);
    assert.equal(result.snapshotCount, 1);
    assert.equal(result.stats[1].count, 1);
    assert.equal(result.stats[1].meanReturn, -10);
    assert.equal(result.stats[1].pending, 1);
    const recent = output.backtest.recent.filter((r) => r.key === key);
    assert.deepEqual(recent.map((r) => r.source), ['snapshot', 'reconstructed']);
  }
  assert.equal(group(output, 'early')[0].count, 2);
  assert.equal(group(output, 'early')[0].meanReturn, 0);
  assert.equal(group(output, 'confirmed')[0].meanReturn, 20);
});

test('沒有正式快照仍可用歷史訊號回算，忽略當日盤中、未來資料及重建分數', () => {
  const data = fixture();
  const flags = { ...pick, confirmed: true, score: 97, performance: {
    20: { entryDate: date(21), exitDate: date(41), change: 777, excess: 88, maxDrawdown: 0 },
  } };
  const output = buildPotentialBacktest({
    ...data,
    marketDate: date(60),
    recordToday: false,
    reconstructed: [20, 60, 61].map((i) => ({ date: date(i), items: [flags] })),
  });
  assert.deepEqual(output.history.snapshots, []);
  assert.equal(group(output, 'priority')[0].count, 0);
  assert.equal(group(output, 'early')[0].meanReturn, 20);
  assert.equal(group(output, 'confirmed')[0].meanReturn, 20);
  assert.equal(group(output, 'early')[0].pending, 0);
  assert.equal(group(output, 'confirmed')[1].pending, 1);
});

test('優先研究只看當期已取得的 85 分，待查分數不補足門檻，無其他訊號仍可獨立入選', () => {
  const input = fixture();
  const scored = { ...pick, early: false, score: 85, pendingPoints: 15 };
  const items = [
    scored,
    { ...scored, code: '2345', score: 84, pendingPoints: 16 },
    { ...scored, code: '3456', score: 84, pendingPoints: 0 },
    { ...scored, code: '4567', score: null, pendingPoints: 100 },
  ];
  const initial = buildPotentialBacktest({ ...input, marketDate: date(20), items });
  assert.equal(initial.history.snapshots[0].items.length, 1);
  assert.equal(group(initial, 'priority')[0].pending, 1);
  assert.equal(group(initial, 'early')[0].pending, 0);

  const later = buildPotentialBacktest({
    ...input,
    previous: initial.history,
    items: [{ ...scored, score: 100, pendingPoints: 0, confirmed: true, breakout: true }],
  });
  const [short, long] = group(later, 'priority');
  assert.equal(short.meanReturn, 20);
  assert.equal(long.meanReturn, -10);
  assert.equal(long.count, 1);
  assert.equal(long.pending, 1);
  assert.equal(group(later, 'confirmed')[1].count, 0);
  assert.equal(later.backtest.groups.find((g) => g.key === 'priority').startDate, date(20));
  assert.equal(later.backtest.recent.filter((r) => r.key === 'priority').length, 2);
});

test('多筆統計取簡單平均與單筆最深回撤，同一時間未滿期不壓低勝率', () => {
  const input = fixture();
  const duplicate = structuredClone(input.stocks[0]);
  duplicate.code = '5678';
  duplicate.bars[41].close = 50;
  duplicate.bars[81].close = 100;
  input.stocks.push(duplicate);
  const output = buildPotentialBacktest(input);
  const [short, long] = group(output);
  assert.equal(short.winRate, 50);
  assert.equal(short.meanReturn, -15);
  assert.equal(short.maxDrawdown, -60);
  assert.equal(long.winRate, 0);
  assert.equal(long.meanReturn, -5);
});

test('穩定限制快照與明細數量，仍可看到到期及未到期樣本', () => {
  const input = fixture(150);
  const snapshots = Array.from({ length: 151 }, (_, i) => ({ date: date(i), items: [pick] }));
  const output = buildPotentialBacktest({ ...input, previous: { snapshots }, items: [pick] });
  assert.equal(output.history.snapshots.length, 120);
  assert.equal(output.history.snapshots[0].date, date(30));
  assert.equal(output.history.snapshots.at(-1).date, date(149));
  assert.equal(output.backtest.recent.length, 80);
  assert.ok(output.backtest.recent.some((r) => r.return60 !== null));
  assert.ok(output.backtest.recent.some((r) => r.return20 === null));
});

test('only ex dates inside the holding period adjust the price return and drawdown', () => {
  const data = fixture();
  data.adjustments = { start: date(0), end:date(81), rows:[[pick.code,date(21),4],[pick.code,date(41),2]] };
  const [group] = buildPotentialBacktest(data).backtest.groups;
  assert.equal(group.stats[0].meanReturn,20);
  assert.equal(group.adjustedStats[0].meanReturn,140);
  assert.equal(group.adjustedStats[1].meanReturn,80);
  data.adjustments.end = date(80);
  assert.equal(buildPotentialBacktest(data).backtest.groups[0].adjustedStats,undefined);
});
