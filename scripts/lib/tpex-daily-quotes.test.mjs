import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveTpexDailyQuotes } from './tpex-daily-quotes.mjs';

const date = '2026-12-30';
const codes = Array.from({ length: 700 }, (_, i) => String(3105 + i));
const report = {
  date: '20261230',
  tables: [{
    fields: ['代號', '名稱', '收盤', '漲跌', '最高', '開盤', '最低', '成交筆數', '成交股數', '成交金額(元)'],
    data: codes.map(code => [code, '穩懋', '566.00', '-11.00 ', '576', '573', '547', '28,296', '27,715,180', '15,528,854,634']),
  }],
};
const defaults = {
  date, openApi: [], normalizeDate: value => value === '1151230' ? date : value,
  fetchJson: async () => report,
  readCache: () => [{ days: { [date]: { tpex: codes.map(code => [code, 573, 576, 547, 566, 27715180, 15528854634]) } } },
    [{ code: '3105', name: '穩懋', priceDate: '2026-12-31', close: 595, volume: 123 }]],
};

test('同日上櫃 OpenAPI 完整時不需備援', async () => {
  const openApi = codes.map(SecuritiesCompanyCode => ({ SecuritiesCompanyCode, CompanyName: '測試', Date: '1151230', Close: '56' }));
  const { health, rows } = await resolveTpexDailyQuotes({ ...defaults, openApi });
  assert.equal(health.source, 'tpex_mainboard_daily_close_quotes');
  assert.equal(rows.length, 700);
});

test('OpenAPI 無資料、日期錯誤或回傳截短時改用指定收盤日的上櫃日報', async () => {
  const openApi = codes.map(SecuritiesCompanyCode => ({ SecuritiesCompanyCode, CompanyName: '測試', Date: '2026-12-29', Close: '56' }));
  for (const input of [null, [], openApi, [{ ...openApi[0], Date: date }]]) {
    let requested;
    const { health, rows } = await resolveTpexDailyQuotes({
      ...defaults, openApi: input, fetchJson: async url => { requested = url; return report; },
    });
    assert.equal(new URL(requested).searchParams.get('date'), '115/12/30');
    assert.equal(health.source, 'tpex-dailyQuotes');
    assert.equal(health.dataDate, date);
    assert.deepEqual(rows[0], {
      Date: date, SecuritiesCompanyCode: '3105', CompanyName: '穩懋', Open: '573', High: '576', Low: '547',
      Close: '566.00', Change: '-11.00 ', TradingShares: '27,715,180', TransactionAmount: '15,528,854,634', TransactionNumber: '28,296',
    });
  }
});

test('日報日期不符改讀同日快取，搜尋檔只取名稱，沒有同日行情則標記缺漏', async () => {
  const options = { ...defaults, fetchJson: async () => ({ ...report, date: '20261229' }) };
  const { rows, health } = await resolveTpexDailyQuotes(options);
  assert.equal(health.source, 'potential-sources.tpex');
  assert.deepEqual([rows[0].CompanyName, rows[0].Date, rows[0].Close, rows[0].TradingShares, rows[0].Change],
    ['穩懋', date, 566, 27715180, null]);
  const missing = await resolveTpexDailyQuotes({ ...options, date: '2026-12-31' });
  assert.equal(missing.health.status, 'partial');
  assert.equal(missing.health.dataDate, null);
  assert.deepEqual(missing.rows, []);
});
