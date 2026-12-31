import test from 'node:test';
import assert from 'node:assert/strict';
import { splitPotentialSeries, potentialSeriesPlugin } from './potential-series.mjs';

const row = code => [code, 20, 22, 18, 21, 300, 6300];

test('分組包含兩市場，按日期排序並排除未來、重複、缺價及非股票代號', () => {
  const groups = splitPotentialSeries({
    marketDate: '2026-12-30',
    days: {
      '2026-12-31': { twse: [row('1101')] },
      '2026-12-30': { twse: [row('2330'), row('0050'), ['2345', 10, 12, 9, null]], tpex: [row('2330'), row('5420')] },
      '2026-12-29': { twse: [row('2330'), row('2303')] },
    },
  });
  assert.deepEqual(Object.keys(groups), ['23', '54']);
  assert.equal(groups['54'].marketDate, '2026-12-30');
  assert.deepEqual(Object.keys(groups['23'].byCode), ['2303', '2330']);
  assert.deepEqual(groups['23'].byCode['2330'], ['2026-12-29', '2026-12-30'].map(date => [date, ...row().slice(1)]));
  assert.equal(potentialSeriesPlugin().apply, 'build');
});

test('只保留最近 120 個交易日', () => {
  const dates = Array.from({ length: 121 }, (_, i) => new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10));
  const days = Object.fromEntries(dates.map(date => [date, { twse: [row('2330')] }]));
  const groups = splitPotentialSeries({ days, marketDate: dates.at(-1) });
  assert.deepEqual(groups['23'].byCode['2330'].map(r => r[0]), dates.slice(1));
});
