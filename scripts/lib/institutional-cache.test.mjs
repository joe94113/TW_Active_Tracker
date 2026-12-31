import assert from 'node:assert/strict';
import test from 'node:test';
import { makeInstitutionalCache, readInstitutionalDay } from './institutional-cache.mjs';

const date = '2026-12-30';
function report(上市 = 800, 上櫃 = 650) {
  return {
    日期: date, 完整性: 'complete', 缺少市場: [], 來源統計: { 上市, 上櫃 },
    資料: Array.from({ length: 上市 + 上櫃 }, (_, i) => ({
      代號: String(i + 1000), 名稱: '股票' + i, 來源: i < 上市 ? 'TWSE' : 'TPEx',
      外資買賣超: -500, 投信買賣超: 0, 自營商買賣超: 100, 三大法人買賣超: -400, 收盤價: 999,
    })),
  };
}

test('round trips compact shares without prices and joins quotes strictly by date', () => {
  const cache = JSON.parse(JSON.stringify(makeInstitutionalCache([report()])));
  assert.deepEqual(cache.days[date].rows[0], ['1000', '股票0', -500, 0, 100, -400, 'TWSE']);
  const day = readInstitutionalDay(cache, date, new Map([
    ['1000', { 日期: '2026-12-31', 收盤價: 70 }],
    ['1800', { 日期: date, 收盤價: 80, 漲跌幅: 0 }],
  ]));
  assert.equal(day.日期, date);
  assert.deepEqual(day.來源統計, { 上市: 800, 上櫃: 650 });
  assert.equal(day.完整性, 'complete');
  assert.equal(day.索引.get('1000'), day.資料[0]);
  assert.equal(day.索引.get('1000').收盤價, null);
  assert.equal(day.索引.get('1800').市場, '上櫃');
  assert.equal(day.索引.get('1800').收盤價, 80);
  assert.equal(day.索引.get('1800').漲跌幅, 0);
  assert.deepEqual(makeInstitutionalCache([day]), cache);
});

test('retains newest twenty unique complete sessions regardless of input order', () => {
  const good = report();
  const dates = Array.from({ length: 30 }, (_, i) => new Date(Date.UTC(2026, 11, 1 + i)))
    .filter(d => ![0, 6].includes(d.getUTCDay())).map(d => d.toISOString().slice(0, 10));
  const cache = makeInstitutionalCache([
    ...dates.map(日期 => ({ ...good, 日期 })), good,
    { ...good, 日期: '2026-12-31', 完整性: 'partial' },
  ]);
  assert.deepEqual(Object.keys(cache.days), dates.reverse().slice(0, 20));
});

test('rejects partial, thin, duplicate, undated and malformed sessions on write or read', () => {
  const good = report();
  const duplicate = report();
  duplicate.資料[0].代號 = duplicate.資料[1].代號;
  assert.deepEqual(makeInstitutionalCache([
    report(799, 700), report(900, 649), duplicate,
    { ...good, 日期: '2026-02-30' }, { ...good, 缺少市場: ['上櫃'] },
  ]).days, {});
  const cache = makeInstitutionalCache([good]);
  assert.equal(readInstitutionalDay(cache, '2026-12-31'), null);
  assert.equal(readInstitutionalDay(null, date), null);
  const valid = cache.days[date];
  for (const patch of [{ date: '2026-12-31' }, { twse: '800' }, { twse: 801 }, { rows: valid.rows.slice(1) }]) {
    assert.equal(readInstitutionalDay({ version: 1, days: { [date]: { ...valid, ...patch } } }, date), null);
  }
  for (const [i, value] of [[0, 1000], [0, '1001'], [1, ' '], [2, null], [3, '5'], [4, NaN], [5, 1.1], [6, 'TPEx'], [6, 'OTC']]) {
    const row = valid.rows[0];
    const original = row[i];
    row[i] = value;
    assert.equal(readInstitutionalDay(cache, date), null);
    row[i] = original;
  }
});

test('requests the target date again but reuses two verified historical markets together', async () => {
  const { fetchRecentInstitutionalTrading } = await import('../update-data.mjs');
  const cache = makeInstitutionalCache([report(),{...report(),日期:'2026-12-31'}]);
  const requests=[];
  const days=await fetchRecentInstitutionalTrading(new Map(),1,'2026-12-31',async url=>{
    requests.push(new URL(url).searchParams.get('date'));
    return null;
  },[cache]);
  assert.deepEqual(requests.sort(),['115/12/31','20261231']);
  assert.deepEqual(days.map(day=>day.日期),[date]);
  assert.equal(days[0].索引.size,1450);
});
