import { createResilientRequester } from './resilient-request.mjs';

const markets = ['twse', 'tpex'];
const codePattern = /^[1-9]\d{3}$/;
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const monthPattern = /^\d{4}-(?:0[1-9]|1[012])$/;
const gate = { concurrency: 1, minIntervalMs: 450, jitterMs: 100 };
const request = createResilientRequester({
  hostPolicies: {
    'www.twse.com.tw': gate,
    'www.tpex.org.tw': gate,
    'mopsov.twse.com.tw': gate,
  },
});

function number(value) {
  if (value == null || String(value).trim() === '') return null;
  const numeric = Number(String(value).replaceAll(',', ''));
  return Number.isFinite(numeric) ? numeric : null;
}

function dayUrl(market, date) {
  if (market === 'twse') {
    return `https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=${date.replaceAll('-', '')}&type=ALLBUT0999&response=json`;
  }
  const [year, month, day] = date.split('-');
  const rocDate = encodeURIComponent(`${Number(year) - 1911}/${month}/${day}`);
  return `https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes?date=${rocDate}&id=&response=json`;
}

// A trading day is keyed by date and venue. Compact tuples keep the rolling
// cache small enough to retrieve from the previous static deployment.
export function parseDailyQuotes(payload, market, date) {
  if (String(payload?.date) !== date.replaceAll('-', '')) throw new Error('行情日期不符');
  const listed = market === 'twse';
  const columns = listed
    ? ['證券代號', '開盤價', '最高價', '最低價', '收盤價', '成交股數', '成交金額']
    : ['代號', '開盤', '最高', '最低', '收盤', '成交股數', '成交金額(元)'];
  const result = [];
  for (const table of payload.tables ?? []) {
    const indices = columns.map((name) => table.fields?.indexOf(name) ?? -1);
    if (indices.includes(-1)) continue;
    for (const row of table.data ?? []) {
      const code = String(row[indices[0]] ?? '').trim();
      if (!codePattern.test(code)) continue;
      const values = indices.slice(1).map((index) => number(row[index]));
      const [open, high, low, close] = values;
      if (values.some((v) => !(v > 0)) || high < Math.max(open, close) || low > Math.min(open, close)) continue;
      result.push([code, ...values]);
    }
  }
  return result;
}

// Use an already validated exchange closing report when the main refresh
// and the potential screen need the same session. Never use live quotes.
export function exchangeSessionRows(rows, market, date) {
  const output = [];
  const codes = new Set();
  for (const row of rows ?? []) {
    const code = row.代號;
    if (row.日期 !== date || !codePattern.test(code)) continue;
    const values = [row.開盤價,row.最高價,row.最低價,row.收盤價,row.成交量,row.成交值];
    const [open,high,low,close] = values;
    if (values.some(v=>!Number.isFinite(v) || v<=0) || high<Math.max(open,close) || low>Math.min(open,close)) continue;
    if (codes.has(code)) return null;
    output.push([code,...values]);
    codes.add(code);
  }
  return output.length >= (market === 'twse' ? 800 : 650) ? output : null;
}

async function fetchDay(market, date) {
  const payload = await request({
    url: dayUrl(market, date),
    responseType: 'json',
    timeoutMs: 8000,
    attempts: 2,
  });
  const rows = parseDailyQuotes(payload, market, date);
  if (rows.length < (market === 'twse' ? 800 : 650)) throw new Error('行情筆數不足');
  return rows;
}

function taipeiDate(timestamp) {
  return new Date(Date.parse(timestamp) + 8 * 3600_000).toISOString().slice(0, 10);
}

function previousMonth(date, offset) {
  const [year, month] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1 - offset, 1)).toISOString().slice(0, 7);
}

function rocDate(value) {
  const match = /^(\d{3})\/(\d{1,2})(?:\/(\d{1,2}))?$/.exec(value);
  if (!match) return null;
  return [Number(match[1]) + 1911, ...match.slice(2).filter(Boolean).map((v) => v.padStart(2, '0'))].join('-');
}

// MOPS t21 files are UTF-8. Remarks may contain quotes, commas and line breaks.
// Only consume the quoted prefix through the YoY column, ignoring the remarks.
export function parseRevenueCsv(csv, month) {
  const [header] = csv.trimStart().split(/\r?\n/, 1);
  const fields = header.split(',').map((v) => v.replaceAll('"', ''));
  if (fields[2] !== '公司代號' || fields[9] !== '營業收入-去年同月增減(%)') {
    throw new Error('月營收欄位不符');
  }
  const rows = [];
  for (const line of csv.split(/\r?\n/)) {
    if (!line.startsWith('"')) continue;
    const values = line.slice(1).split('","', 10);
    const code = values[2];
    const yoy = number(values[9]);
    const reportDate = rocDate(values[0]);
    if (codePattern.test(code) && rocDate(values[1]) === month && dayPattern.test(reportDate)
      && yoy !== null && number(values[7]) > 0) {
      rows.push({ code, month, reportDate, yoy, industry: values[4] });
    }
  }
  return rows;
}

async function fetchMonth(venue, month) {
  const [year, num] = month.split('-').map(Number);
  const url = `https://mopsov.twse.com.tw/nas/t21/${venue}/t21sc03_${year - 1911}_${num}.csv`;
  const text = await request({ url, responseType: 'text', timeoutMs: 7000, attempts: 2 });
  const rows = parseRevenueCsv(text, month);
  if (rows.length < (venue === 'sii' ? 800 : 650)) throw new Error('月營收筆數不足');
  return rows;
}

// Report dates on reissued historical files are NOT announcement dates.
// Freeze the first value we actually saw, never moving a correction back to
// the original release day or inferring availability from a filing deadline.
async function updateRevenues({ marketDate, existing, generatedAt, today, monthlyRevenueIndex, getMonth, errors }) {
  const observedDate = taipeiDate(generatedAt);
  const cutoff = previousMonth(marketDate, 12);
  const revenues = {};
  const imports = {};
  for (const [month, entries] of Object.entries(existing?.revenues ?? {})) {
    if (month < cutoff || month >= marketDate.slice(0, 7)) continue;
    revenues[month] = Object.fromEntries(Object.entries(entries).filter(([, row]) => row[1] <= marketDate));
  }
  for (const [key, importedOn] of Object.entries(existing?.imports ?? {})) {
    if (key.slice(0, 7) >= cutoff && importedOn <= marketDate) imports[key] = importedOn;
  }
  function add({ code, month, reportDate, yoy, industry }) {
    if (!codePattern.test(code) || !monthPattern.test(month) || !dayPattern.test(reportDate)
      || !Number.isFinite(yoy) || month < cutoff || month >= reportDate.slice(0, 7)
      || reportDate > observedDate || observedDate > marketDate) return;
    revenues[month] ??= {};
    revenues[month][code] ??= [yoy, observedDate, industry || null];
  }
  for (const [code, row] of monthlyRevenueIndex ?? []) {
    if (row?.去年同月營收 != null && !(number(row.去年同月營收) > 0)) continue;
    add({
      code, month: row?.資料年月, reportDate: row?.出表日期,
      yoy: number(row?.年增率), industry: row?.產業名稱,
    });
  }

  // Supplement the latest OpenAPI sample only when the market date is current.
  // Download each historical venue-month once, never on a historical replay.
  if (observedDate === marketDate && observedDate === today) {
    for (let offset = 1; offset <= 4; offset++) {
      if (offset === 1 && Number(marketDate.slice(8)) < 16) continue;
      const month = previousMonth(marketDate, offset);
      if (Object.keys(revenues[month] ?? {}).length >= 1900) continue;
      for (const venue of ['sii', 'otc']) {
        const key = `${month}/${venue}`;
        if (imports[key]) continue;
        try {
          const rows = await getMonth(venue, month);
          for (const row of rows) add(row);
          if (rows.some((row) => row.month === month && row.reportDate <= observedDate)) {
            imports[key] = observedDate;
          }
        } catch (error) {
          errors.push(`${key} ${error.message}`);
        }
      }
    }
  }
  return { revenues, imports };
}

export async function updatePotentialSources({
  marketDate, tradingDates = [], existing, generatedAt = new Date().toISOString(),
  closingReports, monthlyRevenueIndex, getDay = fetchDay, getMonth = fetchMonth, today = taipeiDate(new Date().toISOString()),
}) {
  if (!dayPattern.test(marketDate)) throw new Error('缺少行情基準日');
  const dates = [...new Set([...Object.keys(existing?.days ?? {}), ...tradingDates, marketDate])]
    .filter((date) => dayPattern.test(date) && date <= marketDate).sort().slice(-120);
  const days = Object.fromEntries(dates.map((date) => [date, { ...existing?.days?.[date] }]));
  const errors = [];
  await Promise.all(markets.map(async (market) => {
    let failures = 0;
    for (const date of dates.toReversed()) {
      if (days[date][market]?.length) continue;
      try {
        const received = date === marketDate ? exchangeSessionRows(closingReports?.[market], market, date) : null;
        const rows = received ?? await getDay(market, date);
        if (received) console.log('[潛力股雷達] ' + market + ' 共用當日收盤 ' + date + ' ' + received.length + ' 筆');
        if (!rows?.length) throw new Error('行情缺漏');
        days[date][market] = rows;
        failures = 0;
      } catch (error) {
        errors.push(`${date} ${market} ${error.message}`);
        if (++failures === 3) break;
      }
    }
  }));
  const { revenues, imports } = await updateRevenues({
    marketDate, existing, generatedAt, today, monthlyRevenueIndex, getMonth, errors,
  });
  const latest = days[marketDate];
  const completeDays = dates.filter((date) => markets.every((market) => days[date][market]?.length)).length;
  const health = {
    status: errors.length || completeDays !== dates.length || Object.keys(revenues).length < 3 ? 'partial' : 'healthy',
    marketDate, completeDays, tradingDays: dates.length,
    twseCount: latest.twse?.length ?? 0, tpexCount: latest.tpex?.length ?? 0,
    revenueMonths: Object.fromEntries(Object.keys(revenues).sort().map((m) => [m, Object.keys(revenues[m]).length])),
    errors,
  };
  return { version: 1, marketDate, generatedAt, days, revenues, imports, health, seed: existing?.seed };
}

export function unpackPotentialSources(cache) {
  const barsByCode = new Map();
  const revenuesByCode = new Map();
  const industryByCode = new Map();
  for (const date of Object.keys(cache?.days ?? {}).sort()) {
    if (date > cache.marketDate) continue;
    for (const venue of markets) {
      for (const [code, open, high, low, close, volume, turnover] of cache.days[date][venue] ?? []) {
        if (!barsByCode.has(code)) barsByCode.set(code, []);
        barsByCode.get(code).push({ date, open, high, low, close, volume, turnover });
      }
    }
  }
  for (const month of Object.keys(cache?.revenues ?? {}).sort()) {
    for (const [code, [yoy, availableDate, industry]] of Object.entries(cache.revenues[month])) {
      if (!Number.isFinite(yoy) || !dayPattern.test(availableDate)
        || availableDate > cache.marketDate || month >= availableDate.slice(0, 7)) continue;
      if (!revenuesByCode.has(code)) revenuesByCode.set(code, []);
      revenuesByCode.get(code).push({ month, yoy, availableDate, industry });
      if (industry) industryByCode.set(code, industry);
    }
  }
  return { barsByCode, revenuesByCode, industryByCode, health: cache?.health };
}
