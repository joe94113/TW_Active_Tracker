import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchCapitalPortfolio, isCapitalPortfolio, parseCapitalPortfolio } from './capital-etf.mjs';

function fixture(date = '2026-12-31', fundName = '群益台灣精選強棒主動式ETF基金') {
  const pcf = {
    date1: date, date2: '2026-12-29', fundName, totStock: '93.219400',
    nav: 9100965701, totUnit: 961877000, pUnit: 9.46,
  };
  const stocks = Array.from({ length: 13 }, (_, i) => ({
    date1: date.replaceAll('-', '/') + ' 上午 12:00:00',
    stocNo: ['META US', '009150 KS'][i] ?? String(2000 + i), stocName: '股票' + i,
    weight: i < 11 ? 8 : i === 11 ? 5.2194 : 0, share: 400 + i,
  }));
  return { code: 200, data: { pcf, stocks } };
}

test('群益投資組合保留跨市場代號、四位小數權重與最後一筆零權重，區分揭露日與評價日', () => {
  const payload = fixture('2026-12-31', '群益美國增長主動式ETF基金');
  const data = parseCapitalPortfolio(payload, '00997A', '2026-12-31');
  assert.deepEqual([data.disclosureDate, data.valuationDate], ['2026-12-31', '2026-12-29']);
  assert.deepEqual([data.nav, data.aum, data.units], [9.46, 9100965701, 961877000]);
  assert.deepEqual(data.holdings.slice(0, 2).map(v => v.code), ['META US', '009150 KS']);
  assert.deepEqual(data.holdings.slice(-2).map(v => v.weight), [5.2194, 0]);
  const snapshot = { ...data, holdingsCount: 13 };
  assert.ok(isCapitalPortfolio(snapshot));
  assert.ok(!isCapitalPortfolio({ ...snapshot, retrievalTransport: null }));
  assert.ok(!isCapitalPortfolio({ ...snapshot, holdings: snapshot.holdings.slice(0, 10), holdingsCount: 10 }));
});

test('群益拒絕錯基金、日期、權重、重複或缺值明細，不能把前十檔當成全持股', () => {
  for (const mutate of [
    ({ pcf }) => { pcf.fundName = '其他基金'; },
    ({ pcf }) => { pcf.date1 = '2027-01-01'; },
    ({ pcf }) => { pcf.totStock = '0.000000'; },
    ({ pcf }) => { pcf.pUnit = 8; },
    ({ stocks }) => { stocks[0].date1 = '2026/12/30'; },
    ({ stocks }) => { stocks[2].stocNo = stocks[0].stocNo; },
    ({ stocks }) => { stocks[1].weight = null; },
    ({ stocks }) => { stocks[1].share = null; },
    ({ stocks }) => { stocks.splice(11, 1); },
    ({ stocks, pcf }) => { stocks.splice(10); pcf.totStock = '80.000000'; },
  ]) {
    const payload = fixture();
    mutate(payload.data);
    assert.throws(() => parseCapitalPortfolio(payload, '00982A', '2026-12-31'), /群益/);
  }
});

test('群益依日期回查完整前期，跳過週末與明示無資料日，遇錯誤不跳過', async () => {
  const requests = [];
  const etf = { code: '00992A', sourceUrl: 'https://www.capitalfund.com.tw/etf/product/detail/500/portfolio' };
  const result = await fetchCapitalPortfolio(etf, '2027-01-04', async (url, body, referer) => {
    assert.equal(url, 'https://www.capitalfund.com.tw/CFWeb/api/etf/buyback');
    assert.equal(referer, etf.sourceUrl);
    requests.push(body);
    return requests.length === 1 ? { code: 400, data: null, message: '沒有查詢到該條件的數據' }
      : fixture('2026-12-31', '群益台灣科技創新主動式ETF基金');
  }, true);
  assert.deepEqual(requests, [{ fundId: '500', date: '2027-01-01' }, { fundId: '500', date: '2026-12-31' }]);
  assert.equal(result.disclosureDate, '2026-12-31');
  await assert.rejects(fetchCapitalPortfolio(etf, '2026-12-31', async () => ({ code: 500 })), /群益/);
});
