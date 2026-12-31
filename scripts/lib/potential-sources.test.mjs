import test from 'node:test';
import assert from 'node:assert/strict';
import { exchangeSessionRows, parseDailyQuotes, parseRevenueCsv, unpackPotentialSources, updatePotentialSources } from './potential-sources.mjs';

const day = '2026-06-15';
const tuple = ['2330', 100, 103, 99, 101, 4000, 404000];
const options = {
  marketDate: day,
  generatedAt: '2026-06-15T07:15:00Z',
  today: '2026-06-16',
  getDay: async (venue) => [venue === 'twse' ? tuple : ['6488', ...tuple.slice(1)]],
};

test('TWSE and TPEx column layouts produce shares and NTD, excluding funds and invalid bars', () => {
  const twse = { date: '20260615', tables: [{ fields: ['指數'] }, {
    fields: ['證券代號', '開盤價', '最高價', '最低價', '收盤價', '成交股數', '成交金額'],
    data: [
      ['2330', '100', '103', '99', '101', '4,000', '404,000'],
      ['0050', ...tuple.slice(1)], ['2330A', ...tuple.slice(1)],
      ['2331', 100, 98, 99, 101, 100, 10000], ['2332', '--', '--', '--', '--', '0', '0'],
    ],
  }] };
  assert.deepEqual(parseDailyQuotes(twse, 'twse', day), [tuple]);
  const tpex = { date: '20260615', tables: [{
    fields: ['代號', '收盤', '開盤', '最高', '最低', '成交股數', '成交金額(元)'],
    data: [['6488', '101', '100', '103', '99', '4,000', '404,000']],
  }] };
  assert.deepEqual(parseDailyQuotes(tpex, 'tpex', day), [['6488', ...tuple.slice(1)]]);
  assert.throws(() => parseDailyQuotes(tpex, 'tpex', '2026-06-16'), /日期/);
});

test('MOPS CSV parser validates month and year-on-year denominator, preserving a true zero', () => {
  const data = [
    '\uFEFF出表日期,資料年月,公司代號,公司名稱,產業別,當月營收,上月營收,前年同期,月增率,營業收入-去年同月增減(%),備註',
    '"115/6/14","115/5","2330","台積電","半導體業","200","199","200","0.5","0","跨行,',
    '備註"',
    '"115/6/14","115/4","1234","股票","半導體業","210","199","200","5","5","-"',
    '"115/6/14","115/5","1235","股票","半導體業","210","199","0","5","0","-"',
    '"115/6/14","115/5","1236","股票","半導體業","210","199","200","5","","-"',
  ].join('\r\n');
  assert.deepEqual(parseRevenueCsv(data, '2026-05'), [
    { code: '2330', month: '2026-05', reportDate: '2026-06-14', industry: '半導體業', yoy: 0 },
  ]);
  assert.throws(() => parseRevenueCsv('<html>error</html>', '2026-05'), /欄位/);
});

test('incremental refresh preserves one venue during an outage, filling only missing dates next time', async () => {
  const previous = '2026-06-12';
  const existing = { days: { [previous]: { twse: [tuple] }, '2026-06-16': { twse: [tuple] } } };
  const seen = [];
  const current = await updatePotentialSources({
    ...options, existing, tradingDates: [day, previous, day, '2026-06-16'],
    getDay: async (market, date) => {
      seen.push([market, date]);
      if (market === 'tpex' && date === day) throw new Error('timeout');
      return options.getDay(market);
    },
  });
  assert.equal(seen.length, 3);
  assert.equal(current.health.completeDays, 1);
  assert.equal(current.health.status, 'partial');
  assert.equal(current.health.errors.length, 1);
  assert.equal(existing.days[previous].tpex, undefined);
  assert.deepEqual(Object.keys(current.days), [previous, day]);
  const retry = [];
  const refreshed = await updatePotentialSources({
    ...options, existing: current,
    getDay: async (market, date) => { retry.push([market, date]); return options.getDay(market); },
  });
  assert.deepEqual(retry, [['tpex', day]]);
  const { barsByCode } = unpackPotentialSources(refreshed);
  assert.deepEqual(barsByCode.get('6488').map(row => row.date), [previous, day]);
  assert.deepEqual(barsByCode.get('2330')[1], {
    date: day, open: 100, high: 103, low: 99, close: 101, volume: 4000, turnover: 404000,
  });
});

test('no backdating on revisions, late reports or weekends, even when reusing a newer cache', async () => {
  const existing = { revenues: {
    '2026-04': { '2330': [10, '2026-05-14', '半導體業'] },
    '2026-05': { '6488': [20, '2026-06-16', '半導體業'] },
    '2025-03': { '2330': [1, '2025-04-01', null] },
  } };
  const rows = new Map([
    ['2330', { 資料年月: '2026-04', 出表日期: '2026-06-13', 年增率: 20 }],
    ['2331', { 資料年月: '2026-05', 出表日期: '2026-06-12', 年增率: 0 }],
    ['2332', { 資料年月: '2026-05', 出表日期: '2026-06-16', 年增率: 4 }],
    ['2333', { 資料年月: '2026-06', 出表日期: '2026-06-14', 年增率: 5 }],
    ['2334', { 資料年月: '2026-05', 出表日期: '2026-06-14', 年增率: null }],
  ]);
  const state = await updatePotentialSources({ ...options, existing, monthlyRevenueIndex: rows });
  const { revenuesByCode, industryByCode } = unpackPotentialSources(state);
  assert.equal(revenuesByCode.size, 2);
  assert.deepEqual(revenuesByCode.get('2330'), [{ month: '2026-04', yoy: 10, availableDate: '2026-05-14', industry: '半導體業' }]);
  assert.deepEqual(revenuesByCode.get('2331'), [{ month: '2026-05', yoy: 0, availableDate: day, industry: null }]);
  assert.equal(industryByCode.get('2330'), '半導體業');
  const weekend = await updatePotentialSources({
    ...options, monthlyRevenueIndex: rows, generatedAt: '2026-06-15T16:12:00Z',
  });
  assert.equal(unpackPotentialSources(weekend).revenuesByCode.size, 0);
});

test('current MOPS backfill records observation day, tolerates failures, and retries missing files only', async () => {
  const calls = [];
  const live = {
    ...options, today: day, getMonth: async (venue, month) => {
      calls.push([venue, month]);
      if (venue === 'otc' && month === '2026-03') throw new Error('invalid HTML');
      return [{ code: venue === 'sii' ? '2330' : '6488', month, reportDate: '2026-05-15', yoy: 7 }];
    },
  };
  const first = await updatePotentialSources(live);
  assert.equal(first.health.errors.length, 1);
  assert.equal(calls.length, 6);
  const rows = unpackPotentialSources(first).revenuesByCode.get('2330');
  assert.deepEqual(rows.map(r => r.month), ['2026-02', '2026-03', '2026-04']);
  assert.ok(rows.every(r => r.availableDate === day));
  calls.length = 0;
  await updatePotentialSources({ ...live, existing: first });
  assert.deepEqual(calls, [['otc', '2026-03']]);
});

test('reuse complete same-session closing rows instead of downloading both markets twice', async () => {
  const daily = (i) => ({代號:String(1000+i),日期:day,開盤價:100,最高價:103,最低價:99,收盤價:101,成交量:4000,成交值:404000});
  const twse=Array.from({length:800},(_,i)=>daily(i));
  const tpex=Array.from({length:650},(_,i)=>daily(i+2000));
  assert.equal(exchangeSessionRows(twse, 'twse', '2026-06-12'),null);
  assert.equal(exchangeSessionRows([...twse,twse[0]], 'twse', day),null);
  assert.equal(exchangeSessionRows([{...twse[0],日期:'2026-06-12'},...twse.slice(1)], 'twse', day),null);
  assert.equal(exchangeSessionRows([{...twse[0],最高價:99},...twse.slice(1)], 'twse', day),null);
  const requested=[];
  const cache=await updatePotentialSources({...options,closingReports:{twse,tpex},
    getDay:async venue=>{requested.push(venue);return []},getMonth:async()=>[]});
  assert.deepEqual(requested,[]);
  assert.equal(cache.days[day].twse.length,800);
  assert.deepEqual(cache.days[day].tpex[0],['3000',...tuple.slice(1)]);
});
