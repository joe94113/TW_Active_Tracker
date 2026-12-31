import { capitalPortfolioUrl, fetchCapitalPortfolio } from './capital-etf.mjs';
import { parseFhWorkbook } from './fh-etf.mjs';
import { parseTaishinEtfHtml } from './etf-provider-sources.mjs';
import { normalizeSnapshotDate } from './etf-snapshot-policy.mjs';

const sources = {};
function register(codes, provider, providerLabel, url, dated = false) {
  for (const code of codes) {
    sources[code] = { code, provider, providerLabel, sourceUrl: url(code), dated };
  }
}
register(['00919', '00927', '00946'], 'capital', '群益投信', capitalPortfolioUrl, true);
register(['0056', '00713', '00940'], 'yuanta', '元大投信', c => 'https://www.yuantaetfs.com/tradeInfo/pcf/' + c, true);
register(['00944', '00999A'], 'nomura', '野村投信', c => 'https://www.nomurafunds.com.tw/ETFWEB/product-description?fundNo=' + c, true);
register(['00731'], 'fh', '復華投信', () => 'https://www.fhtrust.com.tw/ETF/etf_detail/ETF08', true);
register(['00915'], 'kgi', '凱基投信', () => 'https://www.kgifund.com.tw/Fund/RedemptionList?fundNo=J015', true);
register(['00936'], 'taishin', '台新投信', c => 'https://www.tsit.com.tw/ETF/Home/ETFSeriesDetail/' + c, true);
register(['00930'], 'sinopac', '永豐投信', c => 'https://sitc.sinopac.com/SinopacEtfs/Etfs/Pcf/' + c, true);
register(['00961'], 'ftft', '富蘭克林華美投信', () => 'https://www.ftft.com.tw/etf/product/details/?id=162&tab=holdings', true);
register(['00900', '00730'], 'fubon', '富邦投信', c => 'https://websys.fsit.com.tw/FubonETF/Fund/Assets.aspx?stkId=' + c);
register(['00934', '00406A'], 'ctbc', '中國信託投信', c => 'https://www.ctbcinvestments.com.tw/CTWEB/Content/ETF/pcd.aspx?ETF_ID=' + c);
register(['00943', '00932'], 'mega', '兆豐投信', c => 'https://www.megafunds.com.tw/MEGA/etf/etf_product.aspx?id=' + (c === '00943' ? '20' : '19'));
register(['00939'], 'unity', '統一投信', () => 'https://www.ezmoney.com.tw/ETF/Fund/Info?FundCode=46YTW');
const cathayCodes = { '00878': 'CN', '00400A': 'EA' };
register(Object.keys(cathayCodes), 'cathayStocks', '國泰投信',
  code => 'https://www.cathaysite.com.tw/ETF/detail/E' + cathayCodes[code] + '?tab=etf3', true);

export function dividendCategory({ code, name }) {
  if (/[BD]$/.test(code) || /債券|債/.test(name)) return '債券型';
  if (/REIT/i.test(name)) return '不動產';
  if (/中國|美國|亞太|全球|日本|日經|歐洲|標普|US|海外|亞洲|印度|香港|新興/.test(name)) return '海外';
  if (sources[code] || ['00984A', '00401A', '00996A'].includes(code)) return '台股';
  return '待分類';
}

const number = value => Number(String(value ?? '').replaceAll(',', '').replace(/%$/, '').trim() || NaN);
const dateText = value => normalizeSnapshotDate(String(value ?? '').replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3'));
const daily = value => value.replaceAll('-', '');

// A PCF is often published for the next trading session. Its report date
// identifies the file, while the dated NAV identifies the holdings being compared.
function portfolio(disclosureDate, reportDate, holdings) {
  return { disclosureDate: dateText(disclosureDate), reportDate: dateText(reportDate), holdings };
}

export function parseYuantaDividend(payload, code, day) {
  const pcf = payload?.PCF;
  if (!pcf && !payload?.FundWeights?.StockWeights?.length) return null;
  if (pcf?.markcd !== code || dateText(pcf.anndate) !== day || !Array.isArray(payload.FundWeights?.StockWeights)) {
    throw new Error('元大基金代號或公告日不符');
  }
  return portfolio(pcf.trandate, day, payload.FundWeights.StockWeights.map(row => ({
    code: row.code, name: row.name, shares: row.qty, weight: row.weights,
  })));
}

export function parseNomuraDividend(payload, code, day) {
  const { FundID, Data } = payload?.Entries ?? {};
  if (!Data?.FundAsset && payload?.StatusCode === 5) return null;
  const table = Data?.Table?.find(row => row.TableTitle === '股票');
  if (FundID !== code || dateText(Data?.FundAsset?.NavDate) !== day || !Array.isArray(table?.Rows)) {
    throw new Error('野村基金代號、股票表或淨值日不符');
  }
  return portfolio(day, day, table.Rows.map(([code, name, qty, weight]) => ({
    code, name, shares: number(qty), weight: number(weight),
  })));
}

export function parseFtftDividend(data, code, day) {
  // AssetDate is midnight in Taipei expressed as the previous UTC day at 16:00.
  const date = new Date(data.AssetDate);
  const taipeiDate = new Date(date.getTime() + 8 * 3600000).toISOString().slice(0, 10);
  const stocks = data.Categories?.find(item => item.AssetCategory === '股票');
  if (data.StockCode !== code || data.FundID !== '162' || taipeiDate !== day ||
      !Array.isArray(data.Secs) || !data.Secs.every(row => row.StockCode === code && row.AssetDate === data.AssetDate) ||
      data.Secs.reduce((n, row) => n + row.MarketValue, 0) !== stocks?.AssetValue) {
    throw new Error('富蘭克林華美代號、明細日期或股票市值合計不符');
  }
  return portfolio(day, day, data.Secs.map(row => ({
    code: row.SecuritiesCode, name: row.SecuritiesName, shares: row.Shares, weight: number(row.WeightingPercentage),
  })));
}

export async function fetchCathayDividend(code, day, get) {
  const fundCode = cathayCodes[code];
  if (!fundCode) throw new Error('國泰基金代號未知');
  const root = 'https://cwapi.cathaysite.com.tw/api/ETF/';
  const query = date => '?' + new URLSearchParams({ FundCode: fundCode, SearchDate: date });
  // GetETFAssets rolls back on holidays. Stock rows carry no date, so always
  // query the exact date confirmed by the issuer, never the original input.
  const assets = await get(root + 'GetETFAssets' + query(day));
  const date = dateText(assets?.result?.preDate);
  if (!assets?.success || !date || date > day || !(number(assets.result.fundNav) > 0)) {
    throw new Error('國泰淨值日或規模異常');
  }
  const stocks = await get(root + 'GetETFDetailStockList' + query(date));
  if (!stocks?.success || !Array.isArray(stocks.result)) throw new Error('國泰持股明細未取得');
  return portfolio(date, date, stocks.result.map(row => ({
    code: row.stockCode, name: row.stockName, shares: number(row.volumn), weight: number(row.weights),
  })));
}

function parseSinopac(html, code, day) {
  const header = html.match(/證[券劵]代碼：(\d+)）\s*([\d/]+)/);
  const navDate = html.match(/([\d/]+)&nbsp;基金淨資產價值/)?.[1];
  const table = html.match(/>證券代碼<\/th>[\s\S]+?<\/table>/)?.[0];
  if (header?.[1] !== code || dateText(header?.[2]) !== day || !table?.includes('股數')) {
    throw new Error('永豐基金代號、股票表或公告日不符');
  }
  const holdings = Array.from(table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g), row => {
    const [code, name, qty, weight] = Array.from(row[1].matchAll(/<td[^>]*>([^<]*)<\/td>/g), cell => cell[1].trim());
    return { code, name, shares: number(qty), weight: number(weight) };
  });
  return portfolio(navDate, day, holdings);
}

async function datedSource(etf, day, { request, parseKgi }) {
  const { code, provider, sourceUrl } = etf;
  const get = (url, options, type = 'json') => request(url, options, type, sourceUrl);
  const post = (url, payload) => get(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  if (provider === 'cathayStocks') return fetchCathayDividend(code, day, get);
  if (provider === 'capital') {
    const result = await fetchCapitalPortfolio(etf, day, post);
    return portfolio(result.valuationDate, result.disclosureDate, result.holdings);
  }
  if (provider === 'yuanta') {
    const query = new URLSearchParams({
      APIType: 'ETFAPI', CompanyName: 'YUANTAFUNDS', PageName: '/tradeInfo/pcf/' + code,
      DeviceId: 'null', FuncId: 'PCF/Daily', ticker: code, date: daily(day),
    });
    return parseYuantaDividend(await get('https://etfapi.yuantaetfs.com/ectranslation/api/bridge?' + query), code, day);
  }
  if (provider === 'nomura') {
    return parseNomuraDividend(await post('https://www.nomurafunds.com.tw/API/ETFAPI/api/Fund/GetFundAssets', {
      FundID: code, SearchDate: day,
    }), code, day);
  }
  if (provider === 'ftft') {
    const text = await get('https://www.ftft.com.tw/official/api/etf/shares/162?date=' + daily(day), {}, 'text');
    return text.trim() ? parseFtftDividend(JSON.parse(text), code, day) : null;
  }
  if (provider === 'fh') {
    const bytes = await get('https://www.fhtrust.com.tw/api/assetsExcel/ETF08/' + daily(day), {}, 'array-buffer');
    const data = parseFhWorkbook(bytes, day, code);
    return data && portfolio(day, day, data.holdings);
  }
  if (provider === 'taishin') {
    const html = await get('https://www.tsit.com.tw/ETF/Home/Pcf/' + code + '?FundType=ALL&DataDate=' + day, {}, 'text');
    const data = parseTaishinEtfHtml(html, { expectedCode: code });
    if (data.disclosureDate !== day) throw new Error('台新公告日不符');
    return portfolio(html.match(/([\d/]+)每基數實際申購總價金/)?.[1], day, data.holdings);
  }
  if (provider === 'kgi') {
    const html = await get('https://www.kgifund.com.tw/Fund/RedemptionVC', {
      method: 'POST', body: new URLSearchParams({ fundID: 'J015', queryDate: day }),
    }, 'text');
    if (!html.includes('(' + code + ')') || dateText(html.match(/id="DataDate"[^>]*value="([^"]+)"/)?.[1]) !== day) {
      throw new Error('凱基基金代號或公告日不符');
    }
    return portfolio(html.match(/<span>\(([\d/]+)\)/)?.[1], day, parseKgi(html));
  }
  const html = await get(sourceUrl, { method: 'POST', body: new URLSearchParams({ hDate: day }) }, 'text');
  return parseSinopac(html, code, day);
}

export function validDividendPortfolio(value, today, weightsOnly = false) {
  const { holdings, disclosureDate, reportDate = disclosureDate } = value ?? {};
  if (!disclosureDate || dateText(disclosureDate) !== disclosureDate || dateText(reportDate) !== reportDate
    || disclosureDate > reportDate || reportDate > today || !Array.isArray(holdings) || holdings.length < 15) return false;
  if (new Set(holdings.map(row => row?.code)).size !== holdings.length || !holdings.every(row =>
    /^[1-9]\d{3}$/.test(row?.code) && row.name && (weightsOnly ? row.shares === null : Number.isSafeInteger(row.shares) && row.shares > 0)
    && Number.isFinite(row.weight) && row.weight >= 0 && row.weight <= 100)) return false;
  const sum = holdings.reduce((n, row) => n + row.weight, 0);
  return sum >= 70 && sum <= 101;
}

function earlierDate(day) {
  const date = new Date(day + 'T00:00:00Z');
  do { date.setUTCDate(date.getUTCDate() - 1); } while ([0, 6].includes(date.getUTCDay()));
  return date.toISOString().slice(0, 10);
}

async function loadFund(etf, history, today, io) {
  const dates = new Map();
  const add = value => {
    if (!validDividendPortfolio(value, today)) return false;
    const { disclosureDate, reportDate = disclosureDate, holdings } = value;
    dates.set(disclosureDate, { disclosureDate, reportDate, holdings });
    return true;
  };
  for (const row of history) if (row?.code === etf.code) add(row);
  let fresh = null;
  try {
    if (etf.dated) {
      let day = [0, 6].includes(new Date(today).getUTCDay()) ? earlierDate(today) : today;
      for (let i = 0; i < 7; i++) {
        const result = await datedSource(etf, day, io);
        if (!result) {
          day = earlierDate(day);
          continue;
        }
        if (!add(result)) throw new Error('投資組合日期、股數或權重不完整');
        day = earlierDate(result.reportDate);
        fresh ??= result.disclosureDate;
        if ([...dates.values()].some(row => row.disclosureDate < fresh && row.reportDate >= day)) break;
      }
    } else {
      const result = await io.fetchLatest(etf);
      if (result.code !== etf.code) throw new Error('基金代號不符');
      const value = { ...result, holdings: result.holdings.filter(row => /^[1-9]\d{3}$/.test(row.code)) };
      if (!add(value)) throw new Error('投資組合日期、股數或權重不完整');
      fresh = result.disclosureDate;
    }
  } catch (error) {
    console.warn('[高股息持股] ' + etf.code + ' ' + error.message);
  }
  const [snapshot, previous] = [...dates.values()].sort((a, b) => b.disclosureDate.localeCompare(a.disclosureDate));
  return { etf, snapshot, previous, stale: !fresh || fresh !== snapshot?.disclosureDate };
}

export async function loadDividendPortfolios({ universe, today, caches = [], ...io }) {
  const queue = universe.filter(row => sources[row.code]);
  const results = [];
  async function worker() {
    while (queue.length) {
      const { code, name } = queue.shift();
      const etf = { ...sources[code], name, sourceName: sources[code].providerLabel + '持股資料' };
      const history = caches.flatMap(cache => cache?.funds?.[code] ?? []);
      results.push(await loadFund(etf, history, today, io));
    }
  }
  await Promise.all(Array.from({ length: 5 }, worker));
  const funds = {};
  for (const { etf, snapshot, previous } of results) {
    if (snapshot) funds[etf.code] = [snapshot, previous].filter(Boolean).map(row => ({ code: etf.code, ...row }));
  }
  return { results, cache: { universe, funds } };
}
