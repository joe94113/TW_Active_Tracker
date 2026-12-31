import { isoROC } from './official-research.mjs';

export const haltFeeds = {
  twse: 'https://openapi.twse.com.tw/v1/exchangeReport/TWTAWU',
  tpex: 'https://www.tpex.org.tw/openapi/v1/tpex_spendi_history',
  tpexMode: 'https://www.tpex.org.tw/openapi/v1/tpex_cmode',
};

// A quote with a blank last trade is not enough. MIS reports cumulative
// regular-lot volume separately from the last tick and odd-lot trading.
export function zeroVolumeStatus(row, marketDate) {
  if (!marketDate || isoROC(row?.d) !== marketDate || !/^\d{4}$/.test(row.c)) return null;
  if (!/^0(?:\.0+)?$/.test(String(row.v ?? '').trim())) return null;
  if ([row.z, row.trade?.z, row.o, row.h, row.l].some(value => Number(value) > 0)) return null;
  const time = /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(row.t) ? row.t.slice(0, 5) : null;
  return { state: 'noTrades', source: 'mis', time };
}

export function intradayStatusIndex({ marketDate, misRows = [], twse = [], tpex = [], tpexMode = [] }) {
  const byCode = {};
  if (!marketDate) return { marketDate: null, byCode };
  for (const row of misRows) {
    const status = zeroVolumeStatus(row, marketDate);
    if (status) byCode[row.c] = status;
  }

  // TPEx publishes suspensions and resumptions on separate rows. An old
  // open-ended announcement alone cannot establish today's trading status.
  const actions = new Map();
  for (const [rows, source] of [[twse, 'twse'], [tpex, 'tpex']]) {
    for (const row of rows) {
      const code = String(row.Code ?? row.SecuritiesCompanyCode ?? '').trim();
      if (!/^\d{4}$/.test(code)) continue;
      const key = source + code;
      if (!actions.has(key)) actions.set(key, { code, source, starts: [], ends: [] });
      const start = isoROC(row.TradingHaltDate ?? row.DateOfSuspendedTrading);
      const end = isoROC(row.TradingResumptionDate ?? row.DateOfResumedTrading);
      if (start && start <= marketDate) actions.get(key).starts.push(start);
      if (end) actions.get(key).ends.push(end);
    }
  }
  for (const { code, source, starts, ends } of actions.values()) {
    const start = starts.sort().at(-1);
    if (!start) continue;
    const end = ends.filter(day => day >= start).sort()[0];
    if (end ? marketDate >= end : start !== marketDate) continue;
    byCode[code] = { state: 'halt', source, start, end: end ?? null };
  }
  for (const row of tpexMode) {
    const code = row.SecuritiesCompanyCode;
    if (isoROC(row.Date) === marketDate && /^\d{4}$/.test(code) && row.SuspensionOfTrading?.normalize('NFKC') === 'Y') {
      byCode[code] = { state: 'halt', source: 'tpexMode' };
    }
  }
  return { marketDate, byCode };
}

export async function fetchIntradayStatus({ marketDate, misRows, fetchJson }) {
  const feeds = await Promise.all(Object.entries(haltFeeds).map(async ([key, url]) => {
    try {
      const rows = await fetchJson(url, { 標籤: key + ' 停復牌', 逾時毫秒: 4500, 重試次數: 1 });
      return [key, Array.isArray(rows) ? rows : []];
    } catch (error) {
      console.warn('[停復牌資料未取得]', key, error.message);
      return [key, []];
    }
  }));
  return intradayStatusIndex({ marketDate, misRows, ...Object.fromEntries(feeds) });
}
