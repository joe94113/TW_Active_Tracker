import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHighDividendEtfFlowRadar } from '../update-data.mjs';
import {
  dividendCategory, fetchCathayDividend, loadDividendPortfolios, parseFtftDividend, parseNomuraDividend, parseYuantaDividend, validDividendPortfolio,
} from './high-dividend-etfs.mjs';

const date = '2026-12-30';
const before = '2026-12-29';
const snapshot = (disclosureDate, shares = 3000) => ({
  disclosureDate, holdings: Array.from({ length: 20 }, (_, i) => ({
    code: String(2000 + i), name: '台股' + i, shares: i ? 3000 : shares, weight: 4.9,
  })),
});

test('股債、海外、未確認範圍分開處理', () => {
  assert.equal(dividendCategory({ code: '00982D', name: '主動富邦動態入息' }), '債券型');
  assert.equal(dividendCategory({ code: '00771', name: '元大US高息特別股' }), '海外');
  assert.equal(dividendCategory({ code: '00908', name: '富邦入息REITs+' }), '不動產');
  assert.equal(dividendCategory({ code: '01234', name: '收益' }), '待分類');
});

test('元大以持股日比較，拒收錯檔、未來日與部分持股', () => {
  const source = {
    PCF: { markcd: '0056', anndate: '20261230', trandate: '20261229' },
    FundWeights: { StockWeights: snapshot(before).holdings.map(row => ({ ...row, qty: row.shares, weights: row.weight })) },
  };
  const value = parseYuantaDividend(source, '0056', date);
  assert.equal(value.reportDate, date);
  assert.equal(value.disclosureDate, before);
  assert.ok(validDividendPortfolio(value, date));
  assert.equal(validDividendPortfolio(value, before), false);
  assert.throws(() => parseYuantaDividend(source, '00940', date));
  assert.throws(() => parseYuantaDividend(source, '0056', before));
  assert.throws(() => parseNomuraDividend({ Entries: { FundID: '00944' } }, '00999A', date));
  assert.equal(validDividendPortfolio({ ...value, holdings: value.holdings.slice(0, 10) }, date), false);
  value.holdings[0].shares = null;
  assert.equal(validDividendPortfolio(value, date), false);
});

test('同日重抓維持上一期，不用相同日期湊兩期，快取不倒退', async () => {
  const universe = [{ code: '00900', name: '富邦特選高股息30' }];
  const update = (caches, day, shares) => loadDividendPortfolios({
    universe, today: date, caches, fetchLatest: async ({ code }) => ({ code, ...snapshot(day, shares) }),
  });
  const a = await update([], before);
  const b = await update([a.cache], before);
  assert.equal(b.results[0].previous, undefined);
  const c = await update([b.cache], date);
  const d = await update([c.cache], date, 5000);
  assert.equal(d.results[0].previous.disclosureDate, before);
  assert.equal(d.results[0].snapshot.holdings[0].shares, 5000);
  const e = await update([a.cache, d.cache], before);
  assert.equal(e.results[0].snapshot.disclosureDate, date);
  assert.equal(e.results[0].stale, true);
});

test('國泰採實際淨值日查詢完整股數，不將尚未公布日期當成持股日', async () => {
  for (const [code, fund] of [['00878', 'CN'], ['00400A', 'EA']]) {
    const calls = [];
    const value = await fetchCathayDividend(code, date, async url => {
      calls.push(url);
      if (url.includes('GetETFAssets')) return { success: true, result: { preDate: before, fundNav: '1,234,567' } };
      return { success: true, result: [{ stockCode: '2330', stockName: '台積電', volumn: '1,378,000', weights: '11.37' }] };
    });
    assert.ok(calls[1].endsWith('FundCode=' + fund + '&SearchDate=' + before));
    assert.equal(value.disclosureDate, before);
    assert.equal(value.holdings[0].shares, 1378000);
    await assert.rejects(fetchCathayDividend(code, before, async () => ({
      success: true, result: { preDate: date, fundNav: '1,234,567' },
    })));
  }
});

test('富蘭克林華美將 UTC 換為台北當地日，核對股票市值與明細日', () => {
  const AssetDate = before + 'T16:00:00Z';
  const source = {
    StockCode: '00961', FundID: '162', AssetDate, Categories: [{ AssetCategory: '股票', AssetValue: 5000 }],
    Secs: [{ StockCode: '00961', AssetDate, MarketValue: 5000, Shares: 1000, WeightingPercentage: '1.75%' }],
  };
  const result = parseFtftDividend(source, '00961', date);
  assert.equal(result.disclosureDate, date);
  assert.equal(result.holdings[0].weight, 1.75);
  assert.throws(() => parseFtftDividend(source, '00961', before));
  source.Secs[0].MarketValue = 4000;
  assert.throws(() => parseFtftDividend(source, '00961', date));
});

test('僅彙總同區間的股數變動，排除權重、債券與快取', () => {
  const results = ['0056', '00940', '00944', '00982D', '00878', '00919'].map((code, index) => ({
    etf: { code, provider: code === '00878' ? 'cathay' : 'example' },
    snapshot: snapshot(date, 5000),
    previous: snapshot(index === 2 ? '2026-12-23' : before),
    stale: index === 5,
  }));
  results[0].snapshot.holdings[1].weight = 5.3;
  for (const row of results[4].snapshot.holdings) row.shares = null;
  const data = buildHighDividendEtfFlowRadar({
    trackedEtfs: [], stockSummaries: [], generatedAt: date + 'T06:00:00Z', marketDate: date,
    portfolios: { results, universe: results.map(row => row.etf) },
  });
  assert.equal(data.domesticCount, 5);
  assert.equal(data.comparisonReadyCount, 4);
  assert.equal(data.aggregateCount, 2);
  assert.equal(data.aggregateBuys.length, 1);
  assert.equal(data.aggregateBuys[0].sharesDeltaTotal, 4000);
  assert.equal(data.aggregateBuys[0].weightDeltaTotal, 0);
  assert.equal(data.aggregateSells.length, 0);
});
