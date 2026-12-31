import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseTwseInstitutionalCsv, buildInstitutionalTracker, buildStockInstitutionalDetail, buildStockSearchIndex,
  fetchRecentInstitutionalTrading, resolveStockDailyReports,
} from '../update-data.mjs';
import {
  buildOverheatWarnings, buildStockHealthScore, buildSummaryHealthScore, getMarginSurge,
} from '../../src/lib/stockHealth.js';

const marketDate = '2026-12-31';
const previousDate = '2026-12-30';
const dates = ['30', '29', '28', '24', '23'];
const quotes = new Map([
  ['2330', { 日期: marketDate, 收盤價: 100 }],
  ['6488', { 日期: previousDate, 收盤價: 50 }],
]);
const listed = Array(19).fill('0');
listed[0] = '2330';
listed[4] = '1,000';
listed[18] = '1,000';
const otc = Array(24).fill('0');
otc[0] = '6488';
otc[10] = '2,000';
otc[23] = '2,000';

function reports(day) {
  const date = '202612' + day;
  return {
    TWSE: { stat: 'OK', date, data: [listed] },
    TPEx: { stat: 'ok', date, tables: [{ date: '115/12/' + day, data: [otc] }] },
  };
}

function fetchFixture(today) {
  return async url => {
    const day = new URL(url).searchParams.get('date').slice(-2);
    const payload = day === '31' ? today : dates.includes(day) ? reports(day) : {};
    return payload[url.includes('twse.com') ? 'TWSE' : 'TPEx'] ?? {};
  };
}

test('rejects mismatched or undated TWSE, TPEx outer and inner dates before joining markets', async () => {
  for (const [alter, missing] of [
    [data => { data.TWSE.date = '20261230'; }, '上市'],
    [data => { delete data.TWSE.date; }, '上市'],
    [data => { data.TPEx.date = '20261230'; }, '上櫃'],
    [data => { data.TPEx.tables[0].date = '115/12/30'; }, '上櫃'],
    [data => { delete data.TPEx.date; delete data.TPEx.tables[0].date; }, '上櫃'],
  ]) {
    const today = reports('31');
    alter(today);
    const days = await fetchRecentInstitutionalTrading(quotes, 1, marketDate, fetchFixture(today));
    assert.deepEqual(days.map(d => d.日期), [marketDate, previousDate]);
    assert.deepEqual(days[0].缺少市場, [missing]);
    assert.equal(days[0].資料.length, 1);
    assert.equal(days[1].完整性, 'complete');
  }
});

test('a delayed paired report keeps five verified sessions, never appending the next close', async () => {
  const days = await fetchRecentInstitutionalTrading(quotes, 5, marketDate, fetchFixture(reports('30')));
  assert.deepEqual(days.map(d => d.日期), dates.map(day => '2026-12-' + day));
  assert.equal(days[0].索引.get('2330').收盤價, null);
  assert.equal(days[0].索引.get('6488').收盤價, 50);
  const tracker = buildInstitutionalTracker(days, marketDate);
  assert.equal(tracker.sourceHealth.status, 'partial');
  assert.equal(tracker.sourceHealth.requestedMarketDate, marketDate);
  assert.equal(tracker.sourceHealth.dataDate, previousDate);
  assert.equal(buildInstitutionalTracker(days, previousDate).sourceHealth.status, 'healthy');
  const { 法人買賣, 融資融券 } = resolveStockDailyReports({
    requestedMarketDate: marketDate,
    institutional: buildStockInstitutionalDetail('2330', days),
    margin: { date: previousDate, source: 'TWSE', marginChange: 1200, marginUsage: 45 },
  });
  assert.equal(法人買賣.summary.foreign5Day, 5000);
  assert.equal(法人買賣.summary.investmentTrust5Day, 0);
  for (const data of [法人買賣, 融資融券]) {
    assert.equal(data.sourceHealth.status, 'partial');
    assert.equal(data.sourceHealth.dataDate, previousDate);
    assert.equal(data.sourceHealth.requestedMarketDate, marketDate);
  }
  const previous = { 法人買賣, 融資融券 };
  const cached = resolveStockDailyReports({ requestedMarketDate: marketDate, previous });
  assert.equal(cached.法人買賣.sourceHealth.status, 'stale');
  assert.equal(cached.法人買賣.summary.foreign5Day, 5000);
  assert.equal(cached.融資融券.sourceHealth.status, 'stale');
  assert.equal(cached.融資融券.marginChange, 1200);
  assert.equal(previous.融資融券.sourceHealth.status, 'partial');
  const historical = resolveStockDailyReports({ requestedMarketDate: '2026-12-29', previous });
  assert.equal(historical.法人買賣.sourceHealth.status, 'unavailable');
  assert.equal(historical.融資融券, null);
});

test('prior five-day figures remain visible in search but cannot influence current health or margin alerts', () => {
  const row = {
    code: '2330', priceDate: marketDate, institutionalDate: previousDate, institutionalStatus: 'partial',
    foreign5Day: 5000, total5Day: 5000, marginDate: previousDate, marginStatus: 'partial', marginChange: 1200,
  };
  const [result] = buildStockSearchIndex({
    全部個股: [], 公司概況索引: new Map(), 評價索引: new Map(), 個股摘要清單: [row],
  });
  for (const [field, value] of Object.entries(row)) assert.equal(result[field], value);
  assert.equal(getMarginSurge({ ...result, hasMarginSurge: true }), false);
  assert.equal(buildSummaryHealthScore(row).totalScore, buildSummaryHealthScore({ priceDate: marketDate }).totalScore);
  const detail = {
    priceDate: previousDate,  融資融券: { date: previousDate, marginChange: 1200, marginUsage: 45 },
    法人買賣: { days: [{ date: previousDate }], summary: { total5Day: 5000, foreign5Day: 5000 } },
  };
  assert.ok(buildOverheatWarnings(detail).some(item => item.key === 'margin-surge'));
  assert.ok(!buildOverheatWarnings(detail, { marketDate }).some(item => item.key.startsWith('margin-')));
  const chipScore = entry => entry.sections.find(section => section.key === 'chip').score;
  assert.equal(chipScore(buildStockHealthScore(detail, { marketDate })), chipScore(buildStockHealthScore({})));
  assert.notEqual(chipScore(buildStockHealthScore(detail)), chipScore(buildStockHealthScore({})));
});

test('T86 download requires dated, full ordinary-share rows and verified net columns', () => {
  const fields = Array(19).fill('其他');
  for (const [i,label] of [[0,'證券代號'],[1,'證券名稱'],[4,'外陸資買賣超股數(不含外資自營商)'],[10,'投信買賣超股數'],[11,'自營商買賣超股數'],[18,'三大法人買賣超股數']]) fields[i]=label;
  const rows = Array.from({length:800},(_,i)=>[1000+i,'公司',...Array(17).fill('0')].join(','));
  const csv=['"115年12月29日 三大法人買賣超日報"',fields.join(','),...rows].join('\n');
  assert.equal(parseTwseInstitutionalCsv(csv,'20261229').data.length,800);
  assert.throws(()=>parseTwseInstitutionalCsv(csv,'20261230'));
  assert.throws(()=>parseTwseInstitutionalCsv(csv.replace('投信','外資'),'20261229'));
  assert.throws(()=>parseTwseInstitutionalCsv(csv.replace('1000,','1001,'),'20261229'));
});
