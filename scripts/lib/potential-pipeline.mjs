import { loadAdjustments } from './official-research.mjs';
import { readFile } from 'node:fs/promises';
import { updatePotentialContext } from './potential-context.mjs';
import { buildPotentialRadar } from './potential-radar.mjs';
import { unpackPotentialSources, updatePotentialSources } from './potential-sources.mjs';

export function closedBenchmark(market, cached = []) {
  // Yahoo can have a null/partial last candle while TWSE has a completed close.
  const closes = new Map();
  const asOf = market.盤後資料日期 ?? market.資料日期;
  const recent = (market.近五日節奏 ?? []).map(row => ({ date: row.日期, close: row.指數 }));
  for (const row of [...(market.技術面資料?.歷史資料 ?? []), ...cached, ...recent]) {
    if (row?.date <= asOf && Number.isFinite(row.close) && row.close > 0) closes.set(row.date, row.close);
  }
  return [...closes.keys()].sort().slice(-120).map(date => ({ date, close: closes.get(date) }));
}

export async function assemblePotentialRadar({
  cache, context, history, benchmark, stockList, newsList = [], generatedAt, research = [],
}) {
  const marketDate = cache.marketDate;
  if (history?.snapshots?.at(-1)?.date > marketDate || context?.marketDate > marketDate) {
    throw new Error('已有較新的潛力股快照，略過較舊日期');
  }
  const { barsByCode, revenuesByCode, industryByCode } = unpackPotentialSources(cache);
  const search = new Map(stockList.map(s => [s.code, s]));
  const news = new Map(newsList.map(s => [s.code, s.items]));
  const stocks = [...new Set([...search.keys(), ...barsByCode.keys()])].map(code => {
    const meta = search.get(code);
    const bars = barsByCode.get(code) ?? [];
    return {
      code, name: meta?.name ?? code,
      listed: !!meta || bars.at(-1)?.date === marketDate,
      industryName: meta?.industryName || industryByCode.get(code) || null,
      isUnderDisposition: meta?.isUnderDisposition,
      hasChangedTrading: meta?.hasChangedTrading,
      hasAttentionWarning: meta?.hasAttentionWarning,
      revenues: revenuesByCode.get(code),
      news: news.get(code), bars,
    };
  });
  const candidates = new Map();
  for (const row of research) {
    if (row.date > marketDate) continue;
    const perCode = candidates.get(row.code) ?? {};
    perCode[row.key] ??= row;
    candidates.set(row.code, perCode);
  }
  for (const stock of stocks) stock.releases = candidates.get(stock.code);
  const evidence = JSON.parse(await readFile(new URL('../../config/potential-evidence.json', import.meta.url), 'utf8'));
  const result = buildPotentialRadar({
    stocks, benchmark, marketDate, generatedAt, context, previous: history, evidence, adjustments: cache.adjustments,
  });
  if (!result.radar.items.length || result.radar.coverage.scanned < result.radar.coverage.total * 0.7) {
    throw new Error('日線不足，暫不覆蓋上次盤後名單');
  }
  return result;
}

const paths = {
  cache: 'potential-sources.json', context: 'potential-context.json',
  history: 'potential-history.json', radar: 'potential.json',
};

// Following a gap between deployments restore at most one month per run.
// Group by consecutive dates so each ten-day sum uses overlapping daily reports.
export async function backfillFlows(dates, days, context, loadFlows) {
  if (!loadFlows || !days?.length || dates.length < 22) return days;
  const supplied = new Set(days.map(d => d.日期));
  const oldest = dates.findIndex(date => supplied.has(date));
  if (oldest <= 20) return days;
  const missing = dates.findLastIndex((date, i) =>
    i >= 20 && i < oldest && !context?.flowHistory?.[date]);
  if (missing < 0) return days;
  const start = Math.max(11, missing - 28);
  try {
    const archive = await loadFlows(missing - start + 1, dates[missing]);
    return [...archive.filter(d => d.完整性 === 'complete' && !supplied.has(d.日期)), ...days];
  } catch (error) {
    console.warn('[潛力股雷達] 歷史法人資料待補 ' + error.message);
    return days;
  }
}

// A fresh GitHub Actions checkout carries only the initial seed. Restore the
// deployed rolling files even on intraday runs so a deploy cannot reset them.
export async function refreshPotentialRadar({
  read, write, marketDate, market, benchmark, monthlyRevenueIndex, days, stockList, newsList, generatedAt, loadFlows, research, fetchJson,
}) {
  const readPart = key => read('data/radar/' + paths[key], { remoteTimeoutMs: 18000, remoteAttempts: 1 });
  const previous = {};
  const partDate = key => key === 'history' ? previous.history?.snapshots?.at(-1)?.date : previous[key]?.marketDate;
  let pending = Object.keys(paths);
  for (let attempt = 0; attempt < 2 && pending.length; attempt++) {
    await Promise.all(pending.map(async key => { previous[key] = await readPart(key); }));
    const latest = Object.keys(paths).map(partDate).filter(Boolean).sort().at(-1);
    pending = Object.keys(paths).filter(key => partDate(key) !== latest);
  }
  if (pending.length) throw new Error('潛力股各檔案的盤後日期不一致，避免覆寫較新資料');
  const { cache, context, history } = previous;
  if (market) benchmark = closedBenchmark(market, cache?.benchmark);
  const taipeiTime = new Date(Date.parse(generatedAt) + 8 * 3600000).toISOString();
  const today = taipeiTime.slice(0, 10);
  const canUpdate = marketDate && benchmark.at(-1)?.date === marketDate &&
    (marketDate < today && (marketDate !== cache?.marketDate || !cache.adjustments || !previous.radar?.backtest?.groups?.[0]?.adjustedStats) ||
      marketDate === today && taipeiTime.slice(11, 16) >= '14:00') &&
    (!cache?.marketDate || cache.marketDate <= marketDate);
  let bundle;
  if (canUpdate) {
    try {
      const dates = benchmark.map(r => r.date);
      const updated = await updatePotentialSources({
        marketDate, tradingDates: dates, existing: cache, monthlyRevenueIndex, generatedAt,
      });
      updated.benchmark = benchmark;
      if (fetchJson) {
        try {
          updated.adjustments = await loadAdjustments(dates[0], marketDate, fetchJson);
        } catch (error) {
          if (cache?.adjustments?.start <= dates[0] && cache.adjustments.end === marketDate) updated.adjustments = cache.adjustments;
          console.warn('[除權息參考價] ' + error.message);
        }
      }
      if (!updated.health.twseCount || !updated.health.tpexCount) throw new Error('等待上市與上櫃收盤行情');
      const reports = await backfillFlows(dates, days, context, loadFlows);
      const updatedContext = await updatePotentialContext({ dates, days: reports, existing: context });
      const result = await assemblePotentialRadar({
        cache: updated, context: updatedContext, history, research, benchmark, stockList, newsList, generatedAt,
      });
      bundle = { cache: updated, context: updatedContext, ...result };
    } catch (error) {
      console.warn('[潛力股雷達] ' + error.message);
    }
  }
  if (!bundle) {
    bundle = previous;
    console.log('[潛力股雷達] 沿用最近完整盤後快照 ' + (bundle.radar?.marketDate ?? '待補'));
  }
  for (const [key, name] of Object.entries(paths)) {
    if (bundle[key]) await write(name, bundle[key]);
  }
  return bundle.radar?.marketDate ?? null;
}
