// Only cache complete exchange reports. Recheck the counts and every tuple
// on read so that a truncated file can never become a complete trading day.
function validDay(day, date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date ||
      day?.date !== date || !Array.isArray(day.rows) ||
      !Number.isSafeInteger(day.twse) || day.twse < 800 || !Number.isSafeInteger(day.tpex) || day.tpex < 650 ||
      day.rows.length !== day.twse + day.tpex) return false;
  const codes = new Set();
  let listed = 0;
  for (const row of day.rows) {
    if (!Array.isArray(row) || row.length !== 7) return false;
    const [code, name, foreign, trust, dealer, total, source] = row;
    if (typeof code !== 'string' || !/^[1-9]\d{3}$/.test(code) || codes.has(code) ||
        typeof name !== 'string' || !name.trim() || ![foreign, trust, dealer, total].every(Number.isSafeInteger) ||
        (source !== 'TWSE' && source !== 'TPEx')) return false;
    codes.add(code);
    if (source === 'TWSE') listed++;
  }
  return listed === day.twse && codes.size - listed === day.tpex;
}

export function makeInstitutionalCache(days) {
  const cache = { version: 1, days: {} };
  for (const day of Array.isArray(days) ? days : []) {
    if (day?.完整性 !== 'complete' || day.缺少市場?.length || !Array.isArray(day.資料)) continue;
    const entry = {
      date: day.日期, twse: day.來源統計?.上市, tpex: day.來源統計?.上櫃,
      rows: day.資料.map(r => [r?.代號, r?.名稱, r?.外資買賣超, r?.投信買賣超, r?.自營商買賣超, r?.三大法人買賣超, r?.來源]),
    };
    if (validDay(entry, day.日期)) cache.days[day.日期] = entry;
  }
  const dates = Object.keys(cache.days).sort().reverse().slice(0, 20);
  cache.days = Object.fromEntries(dates.map(date => [date, cache.days[date]]));
  return cache;
}

export function readInstitutionalDay(cache, isoDate, 個股索引) {
  const day = cache?.days?.[isoDate];
  if (cache?.version !== 1 || !validDay(day, isoDate)) return null;
  const 資料 = day.rows.map(([代號, 名稱, 外資買賣超, 投信買賣超, 自營商買賣超, 三大法人買賣超, 來源]) => {
    const item = 個股索引?.get?.(代號);
    const quote = item?.日期 === isoDate ? item : {};
    return {
      代號, 名稱, 外資買賣超, 投信買賣超, 自營商買賣超, 三大法人買賣超,
      收盤價: quote.收盤價 ?? null, 漲跌幅: quote.漲跌幅 ?? null,
      成交值: quote.成交值 ?? null, 成交量: quote.成交量 ?? null,
      來源, 市場: 來源 === 'TWSE' ? '上市' : '上櫃',
    };
  });
  return {
    日期: isoDate, 資料, 索引: new Map(資料.map(item => [item.代號, item])),
    完整性: 'complete', 缺少市場: [], 來源統計: { 上市: day.twse, 上櫃: day.tpex },
  };
}
