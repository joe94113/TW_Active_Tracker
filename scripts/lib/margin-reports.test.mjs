import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMarginTradingIndex, buildStockSearchIndex } from '../update-data.mjs';
import { buildOverheatWarnings, getMarginSurge } from '../../src/lib/stockHealth.js';
import { fetchMarginReports } from './margin-reports.mjs';
import { buildEntryRadar } from './entry-radar.mjs';

const twse = {
  fields: ['代號', '名稱', '買進', '賣出', '現金償還', '前日餘額', '今日餘額', '次一營業日限額',
    '買進', '賣出', '現券償還', '前日餘額', '今日餘額', '次一營業日限額', '資券互抵', '註記'],
  data: [['2330', '台積電', '186', '570', '10', '27,238', '26,844', '6,483,091',
    '3', '2', '8', '16', '7', '6,483,091', '0', ' ']],
};
const tpex = {
  fields: ['代號', '名稱', '前資餘額(張)', '資買', '資賣', '現償', '資餘額', '資屬證金', '資使用率(%)', '資限額',
    '前券餘額(張)', '券賣', '券買', '券償', '券餘額', '券屬證金', '券使用率(%)', '券限額', '資券相抵(張)', '備註'],
  data: [['6488', '環球晶', '8,025', '1,292', '681', '4', '8,632', '230', '6.53', '132,028',
    '133', '1,135', '38', '0', '1,230', '63', '0.93', '132,028', '498', '']],
};

test('reads duplicate TWSE columns and TPEx sell/buy ordering in lots from dated reports', async () => {
  const result = await fetchMarginReports({
    marketDate: '2026-12-30',
    fetchJson: async (url) => ({ date: '20261230', tables: [url.includes('twse') ? twse : tpex] }),
  });
  assert.equal(result.sourceHealth.status, 'healthy');
  const map = buildMarginTradingIndex(result.rows);
  const first = map.get('2330');
  assert.equal(first.date, '2026-12-30');
  assert.equal(first.unit, '張');
  assert.deepEqual([first.marginPrevious, first.marginToday, first.marginChange], [27238, 26844, -394]);
  assert.deepEqual([first.shortPrevious, first.shortToday, first.shortChange], [16, 7, -9]);
  const other = map.get('6488');
  assert.deepEqual([other.marginChange, other.shortBuy, other.shortSell, other.shortChange], [607, 38, 1135, 1097]);
  assert.equal(other.source, 'TPEx');
});

test('falls back independently per market, never applying the requested date to older data', async () => {
  const { rows, sourceHealth } = await fetchMarginReports({
    marketDate: '2026-12-31', sessions: ['2026-12-30', '2026-12-31', '2027-01-04'],
    fetchJson: async url => url.includes('twse')
      ? { date: '20261230', tables: [twse] }
      : { date: '20261231', tables: [tpex] },
  });
  assert.equal(sourceHealth.status, 'partial');
  assert.equal(sourceHealth.dataDate, '2026-12-30');
  const map = buildMarginTradingIndex(rows);
  assert.equal(map.get('2330').date, '2026-12-30');
  assert.equal(map.get('6488').date, '2026-12-31');
  assert.equal(sourceHealth.venues[0].errors.length, 1);
  assert.equal(sourceHealth.venues[1].errors.length, 0);
});

test('skips malformed reports, never fabricating zero balances from missing data', async () => {
  const data = await fetchMarginReports({
    marketDate: '2026-12-30',
    fetchJson: async () => ({ date: '20261230', tables: [{ fields: ['代號'], data: [['2330']] }] }),
  });
  assert.equal(data.sourceHealth.status, 'unavailable');
  assert.deepEqual(data.rows, []);
  const map = buildMarginTradingIndex([{ 股票代號: '2330', date: '2026-12-30', 融資今日餘額: '--', 融資限額: 333 }]);
  assert.equal(map.get('2330').marginChange, null);
  assert.equal(map.get('2330').marginUsage, null);
});

test('flags 800 lots or 40% usage and displays the original amount without dividing again', () => {
  assert.equal(getMarginSurge({ marginChange: 799, marginUsage: 39.99 }), false);
  assert.equal(getMarginSurge({ marginChange: 800 }), true);
  assert.equal(getMarginSurge({ marginChange: -900, marginUsage: 40 }), true);
  assert.equal(getMarginSurge(null), false);
  const warnings = buildOverheatWarnings({ 融資融券: { marginChange: 800 } });
  assert.match(warnings.find(row => row.key === 'margin-surge').note, /增加 800 張/);
});

test('search index and entry radar preserve real zero, negative and missing institutional totals', () => {
  const source = {
    code: '2330', close: 100, priceDate: '2026-12-30', institutionalDate: '2026-12-30',
    foreign5Day: -6500, investmentTrust5Day: 0, total5Day: 745, marginChange: -394,
    marginDate: '2026-12-29', foreignTargetPrice: 105, foreignTargetPricePremium: 5,
  };
  const stocks = buildStockSearchIndex({
    全部個股: [{ 代號: '2330' }, { 代號: '6488' }], 公司概況索引: new Map(), 評價索引: new Map(),
    個股摘要清單: [source],
  });
  for (const [field, expected] of Object.entries(source)) assert.equal(stocks[0][field], expected, field);
  assert.equal(stocks[1].foreign5Day, null);
  const { sections } = buildEntryRadar({
    stockMetaList: stocks,
    selectionRadar: { consolidationWatch: stocks.map(s => ({ code: s.code, distanceToHigh: 1 })) },
  });
  assert.deepEqual(sections.nearBreakouts.map(v => [v.foreign5Day, v.investmentTrust5Day]), [[-6500, 0], [null, null]]);
  assert.equal(sections.nearBreakouts[0].topWarningTitle, '目標價空間有限');
  assert.notEqual(sections.nearBreakouts[1].topWarningTitle, '目標價空間有限');
});
