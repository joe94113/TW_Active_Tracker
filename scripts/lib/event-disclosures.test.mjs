import test from 'node:test';
import assert from 'node:assert/strict';
import { refreshDisclosures, buildDisclosures, parseDisclosure, todayReports } from './event-disclosures.mjs';
import { buildStockEventPerformance } from '../../src/lib/stockEventPerformance.js';
import { buildEventPerformanceOverview } from '../../src/lib/eventStats.js';
import { buildFavoriteWatchboard, priceLabel } from '../../src/lib/watchboard.js';

const revenue = ['2330', '台積電', '115/10/08', '13:54:04', '台積公司2026年9月營收報告'];
const finance = { code: '2330', date: '2026-11-10', time: '20:33:47', title: '本公司民國115年度第三季合併財務報告業經\r\n董事會決議通過' };

test('uses MOPS announcement timestamps and reporting period, including year transitions', () => {
  assert.deepEqual(parseDisclosure(revenue), { code: '2330', date: '2026-10-08', time: '13:54:04', kind: 'revenue', period: '2026-09', source: 't05st01' });
  assert.equal(parseDisclosure(finance).period, '2026-Q3');
  assert.equal(parseDisclosure({ ...finance, title: '董事會通過114年度財務報告', date: '2026-03-16' }).period, '2025-Q4');
  assert.equal(parseDisclosure({ ...finance, title: '公告本公司114年12月份自結合併營收', date: '2026-01-09' }).period, '2025-12');
});

test('omits corrections, subsidiaries, proposed meetings, unrelated titles, invalid dates and stale periods', () => {
  for (const title of ['代子公司公告115年第三季合併財務報告董事會通過', '更正本公司115年10月營收', '董事會通過115年第三季財務報告之召開日期',
    '本公司115年第三季法人說明會', '公告本公司115年8月營收', '公告本公司115年第2季營收']) {
    assert.equal(parseDisclosure({ ...finance, title }), null);
  }
  assert.equal(parseDisclosure({ ...finance, date: '2026-11-31' }), null);
});

test('daily reports require server date and valid time; merge preserves earliest release, ignores future dates', () => {
  const response = { code: 200, datetime: '115/10/08 13:55:00', result: { data: [
    { time: '13:53', companyId: '2330', subject: '11509-月營業收入資訊' },
    { time: '15:30', companyId: '2330', subject: '11503-IFRSs綜合損益表' },
  ] } };
  const today = '2026-10-08';
  assert.deepEqual(todayReports(response, '2026-10-09'), []);
  const previous = buildDisclosures({ today, rows: [revenue] });
  const merged = buildDisclosures({ today, rows: [...todayReports(response, today), finance], previous: [null, previous] });
  assert.equal(merged.byCode['2330'].length, 1);
  assert.equal(merged.byCode['2330'][0].source, 't51sb10');
  assert.equal(merged.byCode['2330'][0].time, '13:53');
});

const detail = {
  code: '2330',
  歷史資料: ['2026-10-07', '2026-10-08', '2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16', '2026-10-19']
    .map((date, i) => ({ date, close: 98 + i })),
  財務資料: { 月營收: { 資料年月: '2026-09', 出表日期: '2026-10-17' } },
};

test('event statistics use the next session, exclude intraday quotes, earlier events and overlapping estimates', () => {
  const options = { disclosures: [parseDisclosure(revenue), { kind: 'revenue', period: '2026-08', date: '2026-09-08' }], closedDate: '2026-10-16' };
  const events = buildStockEventPerformance(detail, options);
  assert.equal(events.length, 1);
  assert.equal(events[0].sampleCount, 1);
  assert.equal(events[0].samples[0].tradeDate, '2026-10-12');
  assert.ok(Math.abs(events[0].metrics[3].averageReturn - 3) < 1e-8);
  assert.equal(events[0].metrics[5].averageReturn, null);
  assert.equal(events[0].metrics[5].sampleCount, 0);
  assert.equal(buildEventPerformanceOverview(detail, options).length, 1);
  assert.deepEqual(buildStockEventPerformance(detail), []);
});

test('missing official date is a separate estimate, hidden from health statistics', () => {
  const options = { closedDate: '2026-10-19' };
  const [window] = buildStockEventPerformance(detail, options);
  assert.equal(window.estimated, true);
  assert.equal(window.samples[0].eventDate, '2026-10-10');
  assert.deepEqual(buildEventPerformanceOverview(detail, options), []);
});

test('watchboard pairs the selected price with its date and does not mix live and historical metrics', () => {
  const item = { code: '2330', priceDate: '2026-12-30', close: 50, change: 5 };
  const snapshot = { lastPrice: 48, volumeShares: 123, marketDate: '2026-12-31' };
  const quotes = new Map([['2330', snapshot]]);
  const row = buildFavoriteWatchboard([item], quotes, item.priceDate).rows[0];
  assert.equal(row.priceLabel, '盤中價');
  assert.equal(row.priceDate, snapshot.marketDate);
  assert.equal(row.change, undefined);
  assert.equal(row.volume, 123);
  assert.equal(priceLabel(item.priceDate, item.priceDate), '收盤價');
  assert.equal(priceLabel(item.priceDate), '參考價');
  assert.equal(buildFavoriteWatchboard([item], quotes, snapshot.marketDate).rows[0].close, 50);
});

test('archived announcements remain available when today’s MOPS response has an incorrect day', async () => {
  const result = await refreshDisclosures({
    today:'2026-10-09', previous:[buildDisclosures({today:'2026-10-08',rows:[revenue]})],
    request:async (_,opts)=>({ok:true,json:async()=>({code:200,result:{data:[]},
      datetime:JSON.parse(opts.body).marketKind==='sii'?'115/10/09 15:00:00':'115/10/08 09:00:00'})})
  });
  assert.deepEqual(result.missingDatasets,['上櫃公告']);
  assert.equal(result.byCode['2330'][0].date,'2026-10-08');
});
