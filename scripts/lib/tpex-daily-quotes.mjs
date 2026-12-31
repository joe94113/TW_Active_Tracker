const columns = {
  SecuritiesCompanyCode: '代號', CompanyName: '名稱', Close: '收盤', Change: '漲跌',
  Open: '開盤', High: '最高', Low: '最低', TradingShares: '成交股數',
  TransactionAmount: '成交金額(元)', TransactionNumber: '成交筆數',
};

function fromReport(payload, date) {
  if (String(payload?.date) !== date.replaceAll('-', '')) throw new Error('上櫃日報日期不符');
  const table = payload.tables?.find(t => Object.values(columns).every(name => t.fields?.includes(name)));
  if (!table?.data?.length) throw new Error('上櫃日報缺少行情');
  const indices = Object.entries(columns).map(([field, name]) => [field, table.fields.indexOf(name)]);
  return table.data.filter(row => /^[1-9]\d{3}$/.test(row[indices[0][1]])).map(row => ({
    Date: date, ...Object.fromEntries(indices.map(([field, i]) => [field, row[i]])),
  }));
}

function fromCache([cache, search], date) {
  // Search prices can already be intraday. Only read security names from it.
  const names = new Map((search ?? []).map(row => [row.code, row.name]));
  return (cache?.days?.[date]?.tpex ?? []).map(
    ([code, Open, High, Low, Close, TradingShares, TransactionAmount]) => ({
      Date: date, SecuritiesCompanyCode: code, CompanyName: names.get(code) || code,
      Open, High, Low, Close, TradingShares, TransactionAmount, Change: null, TransactionNumber: null,
    }),
  );
}

export async function resolveTpexDailyQuotes({ date, openApi, normalizeDate, fetchJson, readCache }) {
  const errors = [];
  const result = (rows, source) => ({
    rows, health: {
      source, status: rows.length ? 'healthy' : 'partial', dataDate: rows.length ? date : null,
      count: rows.length, ...(errors.length ? { fallbackErrors: [...errors] } : {}),
    },
  });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return result([], 'unavailable');
  const roc = encodeURIComponent((Number(date.slice(0, 4)) - 1911) + date.slice(4).replaceAll('-', '/'));
  const url = 'https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes?date=' + roc + '&id=&response=json';
  for (const [source, load] of [
    ['tpex_mainboard_daily_close_quotes', () => openApi],
    ['tpex-dailyQuotes', async () => fromReport(await fetchJson(url), date)],
    ['potential-sources.tpex', async () => fromCache(await readCache(), date)],
  ]) {
    try {
      const rows = (await load()).filter(row => /^[1-9]\d{3}$/.test(row?.SecuritiesCompanyCode)
        && row.CompanyName && normalizeDate(row.Date) === date);
      const traded = rows.filter(row => Number(String(row.Close).replaceAll(',', '')) > 0);
      if (new Set(traded.map(row => row.SecuritiesCompanyCode)).size < 650) throw new Error('同日行情筆數不足');
      return result(rows, source);
    } catch (error) {
      errors.push(source + ' ' + error.message);
    }
  }
  return result([], 'unavailable');
}
