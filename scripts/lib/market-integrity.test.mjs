import assert from 'node:assert/strict';
import test from 'node:test';
import { buildStockInstitutionalDetail, fetchMisStockSnapshotsBatch, parseMisStockSnapshot, validDailyPrices } from '../update-data.mjs';

test('one unavailable MIS batch does not discard quotes from earlier and later batches', async () => {
  const codes = ['2330', '2345', '2454'];
  let i = 0;
  const map = await fetchMisStockSnapshotsBatch(codes, 1, async () => {
    const c = codes[i++];
    if (c === '2345') throw new Error('test timeout');
    return { msgArray: [{ c, z: '100', d: '20261231' }] };
  });
  assert.deepEqual([...map.keys()], ['2330', '2454']);
});

test('only a valid intraday trade is allowed to replace daily close', () => {
  const quote = { c: '2330', d: '20261231', o: '105', h: '107', l: '101', pz: '0', b: '102_100', a: '103', y: '99' };
  for (const z of ['-', '0', '100', '108', null]) assert.equal(parseMisStockSnapshot({ ...quote, z }), null);
  assert.equal(parseMisStockSnapshot({ ...quote, z: '104' }).lastPrice, 104);
  assert.equal(validDailyPrices({ open: 99, high: 103, low: 98, close: 100 }), true);
  for (const close of [0, null, 97, 104]) assert.equal(validDailyPrices({ open: 99, high: 103, low: 98, close }), false);
});

test('a missing institutional observation cannot slide the five-session window backwards', () => {
  const days = Array.from({ length: 6 }, (_, i) => ({
    日期: '2026-12-' + (18 - i), 索引: new Map([['2330', { 外資買賣超: 2000, 投信買賣超: 0 }]]),
  }));
  let totals = buildStockInstitutionalDetail('2330', days).summary;
  assert.equal(totals.foreign5Day, 10000);
  assert.equal(totals.investmentTrust5Day, 0);
  assert.equal(totals.total5Day, null);
  days[2].索引.clear();
  totals = buildStockInstitutionalDetail('2330', days).summary;
  assert.equal(totals.foreign5Day, null);
  assert.equal(totals.investmentTrust5Day, null);
});
