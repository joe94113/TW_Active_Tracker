import { BROKER_BRANCH_WATCHLIST, createBrokerSourceClient, parseBranchStockRows } from './broker-branch-radar.mjs';

const source = 'histock-single-day';
const version = 'daily-close-v1';
const pageUrl = (bno, date) => {
  const day = date?.replaceAll('-', '');
  return `https://histock.tw/stock/brokerprofit.aspx?bno=${bno}` + (day ? `&from=${day}&to=${day}` : '');
};

function dateField(html, suffix) {
  const input = html.match(new RegExp('<input[^>]+id="CPHB1_bt1_tbx' + suffix + 'Date"[^>]*>', 'i'))?.[0];
  return input?.match(/value="(\d{4}\/\d{2}\/\d{2})"/)?.[1];
}

// HiStock's 現價 and return columns change after the requested trading day.
// Only the three whole-lot flow columns belong to the dated report.
export function parseBranchDay(html, branch, maxDate, fetchedAt) {
  const start = dateField(html, 'Start');
  const end = dateField(html, 'End');
  const title = html.match(/券商獲利排行\s*-\s*(\d{4}\/\d{2}\/\d{2})/)?.[1];
  const marketDate = title?.replaceAll('/', '-');
  if (!marketDate || start !== title || end !== title || marketDate > maxDate) throw new Error('分點交易日不符');
  const table = html.match(/<table[^>]+id="CPHB1_bt1_g"[^>]*>([\s\S]*?)<\/table>/i)?.[1];
  const fields = Array.from(table?.matchAll(/<th\b[^>]*>([^<]+)<\/th>/gi) ?? [], m => m[1].trim());
  if (fields.slice(5, 8).join() !== '買賣超,買張,賣張') throw new Error('分點買賣欄位不符');
  const rows = [];
  const seen = new Set();
  for (const { code, bno, name, buyLots, sellLots, netLots } of parseBranchStockRows(html)) {
    if (bno !== branch.bno || seen.has(code)) throw new Error('分點代號不符或股票重複');
    seen.add(code);
    // Each side and the net are independently rounded by the source.
    if (!name || ![buyLots, sellLots, netLots].every(Number.isSafeInteger)
      || buyLots < 0 || sellLots < 0 || Math.abs(buyLots - sellLots - netLots) > 1000) continue;
    rows.push({ code, name, buyLots, sellLots, netLots });
  }
  if (!rows.length) throw new Error('無可核實的單日買賣');
  return { ...branch, marketDate, fetchedAt, sourceUrl: pageUrl(branch.bno, marketDate), rows };
}

function dailyCloses(days, marketDate, marketRows) {
  const map = new Map();
  for (const venue of ['twse', 'tpex']) {
    for (const [code, , , , close] of days?.[marketDate]?.[venue] ?? []) {
      if (Number.isFinite(close) && close > 0) map.set(code, close);
    }
  }
  // Only the original exchange daily rows may supplement the daily cache.
  for (const row of marketRows) {
    if (row.日期 === marketDate && Number.isFinite(row.收盤價) && row.收盤價 > 0 && !map.has(row.代號)) {
      map.set(row.代號, row.收盤價);
    }
  }
  return map;
}

const ranked = (rows, sign, limit) => rows.filter(row => sign * row.netLots > 0)
  .sort((a, b) => sign * (b.netLots - a.netLots) || a.code.localeCompare(b.code)).slice(0, limit);

export function assembleBranchDay({ pages, marketDate: requested, days, marketRows = [], generatedAt, errors = [] }) {
  const marketDate = pages.map(p => p.marketDate).filter(date => date && date <= requested).sort().at(-1) ?? null;
  const closes = dailyCloses(days, marketDate, marketRows);
  const totals = new Map();
  const topBranches = [];
  let rowCount = 0;
  let matchedCount = 0;
  for (const page of pages) {
    if (!marketDate || page.marketDate !== marketDate) continue;
    const { rows, ...branch } = page;
    const recentRows = rows.map(row => {
      const currentPrice = closes.get(row.code) ?? null;
      if (currentPrice !== null) matchedCount++;
      rowCount++;
      const total = totals.get(row.code) ?? {
        code: row.code, name: row.name, currentPrice, marketDate, buyLots: 0, sellLots: 0, netLots: 0, branchNames: [],
      };
      total.buyLots += row.buyLots;
      total.sellLots += row.sellLots;
      total.netLots += row.netLots;
      total.branchNames.push(branch.name);
      totals.set(row.code, total);
      return { ...row, marketDate, currentPrice };
    });
    topBranches.push({
      ...branch, recentRows,
      latestBuys: ranked(recentRows, 1, 5), latestSells: ranked(recentRows, -1, 5),
    });
  }
  const aggregate = [...totals.values()];
  const recentBuyFocus = ranked(aggregate, 1, 20);
  const recentSellFocus = ranked(aggregate, -1, 20);
  const complete = topBranches.length === BROKER_BRANCH_WATCHLIST.length && matchedCount >= rowCount * 0.95;
  const stale = marketDate !== requested || !marketDate;
  const status = !marketDate ? 'unavailable' : stale ? 'stale' : complete ? 'healthy' : 'partial';
  const fetchedAt = topBranches.map(branch => branch.fetchedAt).filter(Boolean).sort().at(-1) ?? null;
  return {
    dailyVersion: version, generatedAt, marketDate, fetchedAt, stale, sourceName: 'HiStock 券商分點單日買賣超',
    sourceHealth: {
      status, source, dataDate: marketDate, requestedMarketDate: requested, fetchedAt,
      closeSource: 'TWSE / TPEx', errors,
    },
    coverage: {
      trackedBranches: BROKER_BRANCH_WATCHLIST.length, rowCount, matchedCloseCount: matchedCount,
      qualityGate: { shouldReplaceExisting: complete },
    },
    summary: {
      stockCoverageCount: totals.size, branchCount: topBranches.length,
      recentBuyCount: aggregate.filter(row => row.netLots > 0).length,
      recentSellCount: aggregate.filter(row => row.netLots < 0).length, recommendedCount: 0,
    },
    topBranches, recentBuyFocus, recentSellFocus, recommendedStocks: [],
  };
}

// A newer partial report is useful for the flow table. Never fill its missing
// branches with transactions from an earlier date or attribute them to today.
export async function refreshBrokerBranchDay({
  marketDate, days, marketRows = [], existing, generatedAt, force = false,
  client = createBrokerSourceClient(), now = () => new Date().toISOString(),
}) {
  const cached = existing?.dailyVersion === version && existing.marketDate && existing.marketDate <= marketDate
    ? existing : null;
  if (!force && cached?.marketDate === marketDate && cached?.sourceHealth?.status === 'healthy') {
    return { ...cached, sourceHealth: { ...cached.sourceHealth, cacheHit: true } };
  }
  const pages = new Map();
  for (const branch of cached?.topBranches ?? []) {
    if (branch.marketDate !== cached.marketDate || !branch.recentRows?.length) continue;
    const { bno, name, marketDate: date, sourceUrl, fetchedAt, recentRows } = branch;
    pages.set(bno, { bno, name, marketDate: date, sourceUrl, fetchedAt, rows: recentRows });
  }
  const errors = [];
  for (const branch of BROKER_BRANCH_WATCHLIST) {
    try {
      const html = await client.fetchHiStockHtml(pageUrl(branch.bno));
      const page = parseBranchDay(html, branch, marketDate, now());
      if (!pages.has(branch.bno) || pages.get(branch.bno).marketDate <= page.marketDate) pages.set(branch.bno, page);
    } catch (error) {
      errors.push({ bno: branch.bno, reason: error.code ?? error.message });
    }
  }
  if (!pages.size && existing?.topBranches?.length && existing.marketDate <= marketDate) {
    return {
      ...existing, stale: true,
      sourceHealth: { ...existing.sourceHealth, status: 'stale', source: 'deployed-cache', cacheHit: true,
        dataDate: existing.marketDate, requestedMarketDate: marketDate, errors },
    };
  }
  return assembleBranchDay({ pages: [...pages.values()], marketDate, days, marketRows, generatedAt, errors });
}
