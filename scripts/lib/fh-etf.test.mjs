import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { fetchFhWorkbook, isFhWorkbook, parseFhWorkbook } from './fh-etf.mjs';

function fixture({ date = '2026/12/30', code = '00991A', count = 50, duplicate = false, nav = 11.4 } = {}) {
  const rows = [
    ['基金資產（證劵代碼：' + code + '）'], ['日期: ' + date],
    ['基金資產淨值'], ['52,187,613,736'],
    ['基金在外流通單位數'], ['4,579,416,000'],
    ['基金每單位淨值'], [nav],
    ['證券代號', '證券名稱', '股數', '金額', '權重(%)'],
    ...Array.from({ length: count }, (_, i) => [
      String(2000 + (duplicate ? 0 : i)), '測試股', i ? 311 : '4,000,000', '10,092', i ? '0.000%' : '16.671%',
    ]),
    ['期貨代號', '期貨名稱', '口數', '金額', '權重(%)'],
    ['WTX202701', '116/01台股期貨', 150, '1,175,700,000', '2.250%'],
  ];
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'Sheet1');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}

test('復華資產表保留所有股票與零權重尾筆，另列期貨口數', () => {
  const data = parseFhWorkbook(fixture(), '2026-12-30');
  assert.deepEqual([data.nav, data.aum, data.units], [11.4, 52187613736, 4579416000]);
  assert.equal(data.holdings.length, 50);
  assert.equal(data.holdings[0].shares, 4000000);
  assert.equal(data.holdings[0].weight, 16.671);
  assert.equal(data.holdings[49].weight, 0);
  assert.deepEqual(data.derivatives, [
    { type: '期貨', code: 'WTX202701', name: '116/01台股期貨', contracts: 150, weight: 2.25 },
  ]);
  assert.ok(isFhWorkbook({ ...data, code: '00991A' }));
  assert.ok(!isFhWorkbook({ code: '00991A', holdings: data.holdings.slice(0, 10) }));
});

test('復華拒絕錯日、錯基金、重複持股、截短清單與不符規模的淨值', () => {
  for (const options of [{ date: '2026/12/29' }, { code: '00409A' }, { duplicate: true }, { count: 10 }, { nav: 14 }]) {
    assert.throws(() => parseFhWorkbook(fixture(options), '2026-12-30'), /復華/);
  }
});

test('復華略過尚未出表日與週末，前期工作簿必須早於本期，錯誤回應不得視為休市', async () => {
  const requested = [];
  const current = await fetchFhWorkbook('2026-12-31', async url => {
    requested.push(url.slice(-8));
    return requested.length === 1 ? Buffer.from('查無資料') : fixture();
  });
  assert.deepEqual(requested, ['20261231', '20261230']);
  assert.equal(current.disclosureDate, '2026-12-30');
  const previous = await fetchFhWorkbook('2026-12-28', async url => {
    assert.equal(url.slice(-8), '20261225');
    return fixture({ date: '2026/12/25' });
  }, true);
  assert.equal(previous.disclosureDate, '2026-12-25');
  await assert.rejects(fetchFhWorkbook('2026-12-30', async () => fixture(), true), /日期不符/);
  await assert.rejects(fetchFhWorkbook('2026-12-30', async () => Buffer.from('<html>')), /XLSX/);
});
