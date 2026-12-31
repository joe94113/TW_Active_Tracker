import assert from 'node:assert/strict';
import test from 'node:test';
import { radarStockDetail } from '../../src/lib/radarStockDetail.js';

const row = { code: '1234', priceDate: '2026-12-30', close: 13, name: '股票', peRatio: 10 };
const series = { marketDate: row.priceDate, byCode: { '1234': [
  ['2026-12-29', 10, 12, 10, 12, 100, 1200], ['2026-12-30', 12, 13, 12, 13, 200, 2550],
] } };

test('supplemental stock pages show only matching daily prices and supplied fields', () => {
  const detail = radarStockDetail(row, series);
  assert.equal(detail.priceDate, row.priceDate);
  assert.equal(detail.歷史資料.length, 2);
  assert.equal(detail.最新摘要.change, 1);
  assert.equal(detail.最新摘要.close, 13);
  assert.equal(detail.評價面.本益比, 10);
  assert.equal(detail.法人買賣, undefined);
  assert.equal(detail.limitedCoverage, true);
});

test('a different or absent price history leaves the quote accessible without old indicators', () => {
  for (const history of [null, { ...series, marketDate: '2026-12-29' }, { ...series, byCode: {} }]) {
    const detail = radarStockDetail(row, history);
    assert.deepEqual(detail.歷史資料, []);
    assert.equal(detail.最新摘要.close, row.close);
    assert.equal(detail.最新摘要.return20, null);
  }
});
