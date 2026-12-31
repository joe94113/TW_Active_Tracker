import { buildStockEventPerformance } from './stockEventPerformance.js';
import { fetchOptionalJson } from './api.js';

export async function loadEventDetail(stock) {
  const code = stock?.code;
  if (!code) return null;
  const detail = stock.hasLocalDetail === false ? null : await fetchOptionalJson('data/stocks/' + code + '.json');
  if (detail?.歷史資料?.length) return detail;
  if (!/^\d{4}$/.test(code)) return null;
  const series = await fetchOptionalJson('data/radar/series/' + code.slice(0, 2) + '.json');
  const rows = series?.byCode?.[code];
  return rows?.length ? { code, 歷史資料: rows.map(([date, , , , close]) => ({ date, close })) } : null;
}

export function buildEventPerformanceOverview(detail, options) {
  const items = buildStockEventPerformance(detail, options).filter(entry => !entry.estimated);

  return items.map((entry) => ({
    key: entry.key,
    title: entry.title,
    note: entry.note,
    sampleCount: entry.sampleCount,
    metrics: entry.metrics,
    latestSample: entry.samples?.[0] ?? null,
  }));
}
