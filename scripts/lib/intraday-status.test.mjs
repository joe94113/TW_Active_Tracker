import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchMisStockSnapshotsBatch } from '../update-data.mjs';
import { intradayStatusIndex, zeroVolumeStatus } from './intraday-status.mjs';
import { resolveIntradayStatus } from '../../src/lib/intradayStatus.js';

const marketDate = '2026-12-31';
const market = { 即時狀態: { marketDate }, 盤後資料日期: '2026-12-30' };
const detail = { code: '8482', priceDate: '2026-12-30', 最新摘要: { close: 46.35, volume: 2000 } };
const mis = { c: '8482', d: '20261231', t: '13:30:00', z: '-', y: '46.35', v: '0', o: '-', h: '-', l: '-' };
const report = intradayStatusIndex({ marketDate, misRows: [mis] });

test('MIS keeps zero trades separate from the usable quote map and previous close', async () => {
  const rows = [];
  const map = await fetchMisStockSnapshotsBatch(['7722', '8482'], 12, async () => ({
    msgArray: [mis, { c: '7722', z: '202', d: '20261231', v: '15' }],
  }), rows);
  assert.deepEqual([...map.keys()], ['7722']);
  assert.equal(rows.length, 2);
  const status = resolveIntradayStatus({ market, detail, report: intradayStatusIndex({ marketDate, misRows: rows }) });
  assert.equal(status.state, 'noTrades');
  assert.match(status.message, /13:30/);
  assert.equal(detail.priceDate, '2026-12-30');
});

test('404, missing values, stale dates and stale chart points do not imply a halt or zero volume', () => {
  for (const change of [{ v: null }, { v: '-' }, { v: '10' }, { d: '20261230' }, { z: '45' }, { trade: { z: '45' } }]) {
    assert.equal(zeroVolumeStatus({ ...mis, ...change }, marketDate), null);
  }
  const stale = { ...detail, 盤中走勢: { message: 'HTTP 404', marketDate: '2026-12-30', points: [{ price: 46.35, timestamp: 1798608600 }] } };
  assert.equal(resolveIntradayStatus({ market, detail: stale }).state, 'unavailable');
  assert.equal(resolveIntradayStatus({ market, detail, report: { ...report, marketDate: '2026-12-30' } }).state, 'unavailable');
  assert.equal(resolveIntradayStatus({ market, detail: { ...detail, limitedCoverage: true } }).state, 'limited');
});

test('TWSE and TPEx use explicit notices and exclude the resumption date, stale trading modes and non-halt restrictions', () => {
  const input = {
    marketDate,
    misRows: [mis],
    twse: [{ Code: '8482', TradingHaltDate: '1151231', TradingResumptionDate: '1160104' }],
    tpex: [{ SecuritiesCompanyCode: '2345', DateOfSuspendedTrading: '1151230' },
      { SecuritiesCompanyCode: '2345', DateOfResumedTrading: '1151231' },
      { SecuritiesCompanyCode: '2346', DateOfSuspendedTrading: '1151231' }],
    tpexMode: [{ SecuritiesCompanyCode: '4804', Date: '1151231', SuspensionOfTrading: 'Ｙ' },
      { SecuritiesCompanyCode: '2067', Date: '1151231', AlteredTrading: 'Ｙ' },
      { SecuritiesCompanyCode: '8084', Date: '1151230', SuspensionOfTrading: 'Ｙ' }],
  };
  const other = intradayStatusIndex(input);
  assert.deepEqual(Object.keys(other.byCode).sort(), ['2346', '4804', '8482']);
  const halt = resolveIntradayStatus({ market, detail, report: other });
  assert.equal(halt.state, 'halt');
  assert.match(halt.message, /2027-01-04/);
  assert.equal(intradayStatusIndex({ ...input, marketDate: '2027-01-04' }).byCode['8482'], undefined);
});

test('later confirmed trades override an earlier zero snapshot, and valid points must belong to the session', () => {
  const live = { marketDate, code: '8482', lastPrice: 46.35 };
  assert.equal(resolveIntradayStatus({ market, detail, report, snapshot: live }).state, 'unavailable');
  const series = { marketDate, points: [{ timestamp: 1798608600, price: 46.35 }, { timestamp: 1798695000, price: 46.35, volume: 0 }] };
  const status = resolveIntradayStatus({ market, detail: { ...detail, 盤中走勢: series }, report });
  assert.equal(status.state, 'ready');
  assert.equal(status.series.points.length, 1);
});
