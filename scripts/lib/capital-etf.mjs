// The HTML portfolio initially renders only ten rows. The dated request used
// by the date picker includes every stock and a non-zero stock-weight total.
const endpoint = 'https://www.capitalfund.com.tw/CFWeb/api/etf/buyback';
const transport = 'capital-dated-portfolio';
const funds = {
  '00919': ['195', '台灣精選高息'],
  '00927': ['366', '台灣半導體收益'],
  '00946': ['388', '台灣科技高息成長'],
  '00982A': ['399', '台灣精選強棒'],
  '00992A': ['500', '台灣科技創新'],
  '00997A': ['502', '美國增長'],
};

function complete(holdings, total) {
  return Array.isArray(holdings) && holdings.length > 10
    && new Set(holdings.map(row => row?.code)).size === holdings.length
    && holdings.every(row => row?.name && /^[A-Z0-9][A-Z0-9./-]*(?: [A-Z]{2,3})?$/.test(row.code)
      && Number.isSafeInteger(row.shares) && row.shares > 0
      && Number.isFinite(row.weight) && row.weight >= 0 && row.weight <= 100)
    && Number.isFinite(total) && total > 0
    && Math.abs(holdings.reduce((sum, row) => sum + row.weight, 0) - total) < 0.0001;
}

export function isCapitalPortfolio(snapshot) {
  return snapshot?.retrievalTransport === transport
    && snapshot.holdingsCount === snapshot.holdings?.length
    && complete(snapshot.holdings, snapshot.stockWeight);
}

export function parseCapitalPortfolio(payload, code, date) {
  if (payload?.code === 400 && payload.data === null && payload.message === '沒有查詢到該條件的數據') return null;
  const { pcf, stocks } = payload?.data ?? {};
  if (payload?.code !== 200 || !funds[code] || !pcf?.fundName?.includes(funds[code][1])
    || pcf.date1 !== date || !Array.isArray(stocks)) {
    throw new Error('群益投資組合基金或揭露日期不符');
  }
  const { nav: aum, pUnit: nav, totUnit: units, date2: valuationDate } = pcf;
  if (![aum, nav, units].every(n => Number.isFinite(n) && n > 0)
    || Math.abs(aum / units - nav) > 0.011 || !/^\d{4}-\d{2}-\d{2}$/.test(valuationDate) || valuationDate > date) {
    throw new Error('群益投資組合淨值資料異常');
  }
  const holdings = stocks.map(row => {
    if (String(row?.date1).split(' ')[0].replaceAll('/', '-') !== date) throw new Error('群益股票明細日期不符');
    return { code: row.stocNo?.trim(), name: row.stocName?.trim(), shares: row.share, weight: row.weight };
  });
  const stockWeight = Number(pcf.totStock);
  if (!complete(holdings, stockWeight)) throw new Error('群益股票明細不完整或權重加總不符');
  return { disclosureDate: date, valuationDate, aum, nav, units, holdings, stockWeight, retrievalTransport: transport };
}

export function capitalPortfolioUrl(code) {
  const id = funds[code]?.[0];
  return id ? 'https://www.capitalfund.com.tw/etf/product/detail/' + id + '/portfolio' : null;
}

export async function fetchCapitalPortfolio(etf, referenceDate, post, previous = false) {
  const fundId = funds[etf.code]?.[0];
  if (!fundId) throw new Error('缺少群益基金編號');
  const day = new Date(referenceDate + 'T00:00:00Z');
  if (previous) day.setUTCDate(day.getUTCDate() - 1);
  for (let i = 0; i < 15; i++, day.setUTCDate(day.getUTCDate() - 1)) {
    if ([0, 6].includes(day.getUTCDay())) continue;
    const date = day.toISOString().slice(0, 10);
    const payload = await post(endpoint, { fundId, date }, etf.sourceUrl);
    const result = parseCapitalPortfolio(payload, etf.code, date);
    if (result) return result;
  }
  throw new Error('群益近期無可驗證的投資組合');
}
