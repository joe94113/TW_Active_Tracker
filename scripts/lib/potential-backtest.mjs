const PERIODS = [20, 60];
const HISTORY_LIMIT = 120;
const LOOKBACK = 20;
const RECENT_LIMIT = 80;
const GROUPS = [
  {
    key: 'breakout',
    label: '放量突破',
    description: '按歷史日線回算。收盤高於前 20 日最高價，成交量超過前 20 日均量兩倍，兩者都排除當天。',
  },
  {
    key: 'early',
    label: '提前布局',
    description: '按當時已知的量價、指數及法人買賣重建提前布局名單。缺少歷史法人資料的股票無法判定。',
  },
  {
    key: 'confirmed',
    label: '突破確認',
    description: '依當時可得的量價、族群與已公告營收重建突破確認名單。早期營收若不足三期，可能沒有可用樣本。',
  },
  {
    key: 'priority',
    label: '優先研究',
    description: '盤後快照中已取得至少 85 分的股票。待查項目不加分，也不納入個人後來補充的資料。',
  },
];
const SNAPSHOT_GROUPS = GROUPS.slice(1);
const canReconstruct = (key) => key === 'early' || key === 'confirmed';

function validDate(date) {
  return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date);
}

function closedBy(date, marketDate, recordToday) {
  return validDate(date) && (date < marketDate || (recordToday && date === marketDate));
}

function positive(value) {
  return Number.isFinite(value) && value > 0;
}

function round(value) {
  return Number.isFinite(value) ? Number(value.toFixed(2)) || 0 : null;
}

function isPriority(item) {
  return Number.isFinite(item.score) && item.score >= 85 && item.score <= 100;
}

function snapshotItems(items, marketDate, recordToday) {
  const picks = new Map();
  for (const item of items ?? []) {
    const code = String(item?.code ?? '').trim();
    if (!code || !(item.early || item.breakout || item.confirmed || isPriority(item))) continue;
    const performance = {};
    if (marketDate && item.performance) {
      for (const days of PERIODS) {
        const result = item.performance[days];
        if (closedBy(result?.exitDate, marketDate, recordToday)) performance[days] = result;
      }
    }
    picks.set(code, {
      code,
      name: item.name || code,
      early: Boolean(item.early),
      breakout: Boolean(item.breakout),
      confirmed: Boolean(item.confirmed),
      score: Number.isFinite(item.score) ? item.score : null,
      pendingPoints: Number.isFinite(item.pendingPoints) ? item.pendingPoints : null,
      risks: Array.isArray(item.risks) ? [...item.risks] : [],
      ...(Object.keys(performance).length ? { performance } : {}),
    });
  }
  return [...picks.values()];
}

function mergeSnapshots(previous, marketDate, recordToday, items) {
  const byDate = new Map();
  for (const snapshot of previous?.snapshots ?? []) {
    if (validDate(snapshot?.date) && snapshot.date <= marketDate) {
      byDate.set(snapshot.date, snapshotItems(snapshot.items, marketDate, recordToday));
    }
  }
  if (recordToday && validDate(marketDate)) byDate.set(marketDate, snapshotItems(items));
  return [...byDate.keys()].sort().slice(-HISTORY_LIMIT).map((date) => ({ date, items: byDate.get(date) }));
}

// A recorded session owns the entire date, even when it had no qualifying picks.
// Strip scores and cached returns from reconstruction input. Only the two dated
// signal flags are eligible for replay and neither can update the official log.
function rebuildSelections(reconstructed, recorded, dateIndex) {
  const recordedDates = new Set(recorded.map((snapshot) => snapshot.date));
  const byDate = new Map();
  for (const { date, items } of reconstructed ?? []) {
    if (recordedDates.has(date) || !dateIndex.has(date)) continue;
    const picks = byDate.get(date) ?? new Map();
    for (const item of items ?? []) {
      const code = String(item?.code ?? '').trim();
      if (!code || !(item.early || item.confirmed)) continue;
      const pick = picks.get(code) ?? { code, name: item.name || code, early: false, confirmed: false };
      pick.early ||= Boolean(item.early);
      pick.confirmed ||= Boolean(item.confirmed);
      picks.set(code, pick);
    }
    byDate.set(date, picks);
  }
  return [...byDate].map(([date, picks]) => ({ date, items: [...picks.values()], reconstructed: true }));
}

// Keep the benchmark's sessions aligned. A missing stock quote must never shift
// the lookback or postpone the exit to the next available trading day.
function isBreakout(bars, index) {
  const current = bars[index];
  if (!positive(current?.close) || !positive(current?.volume)) return false;
  let totalVolume = 0;
  for (let i = index - LOOKBACK; i < index; i++) {
    const bar = bars[i];
    if (!positive(bar?.high) || !positive(bar?.volume) || current.close <= bar.high) return false;
    totalVolume += bar.volume;
  }
  return current.volume * LOOKBACK > totalVolume * 2;
}

function evaluate(bars, calendar, index, days, factors) {
  const entry = index + 1;
  const exit = entry + days;
  const base = bars?.[entry]?.close;
  const marketBase = calendar[entry].close;
  const marketEnd = calendar[exit].close;
  if (!positive(base) || !positive(marketBase) || !positive(marketEnd)) return null;

  let peak = base;
  let scale = 1;
  let maxDrawdown = 0;
  for (let i = entry; i <= exit; i++) {
    const bar = bars[i];
    if (!positive(bar?.close) || bar.volume === 0) return null;
    if (i > entry && factors) scale *= factors.get(calendar[i].date) ?? 1;
    const price = bar.close * scale;
    peak = Math.max(peak, price);
    maxDrawdown = Math.min(maxDrawdown, (price / peak - 1) * 100);
  }
  const change = (bars[exit].close * scale / base - 1) * 100;
  return {
    entryDate: calendar[entry].date,
    exitDate: calendar[exit].date,
    change,
    excess: change - (marketEnd / marketBase - 1) * 100,
    maxDrawdown,
  };
}

function summarize(events, days) {
  const declines = [];
  let count = 0;
  let pending = 0;
  let wins = 0;
  let total = 0;
  let excess = 0;
  let maxDrawdown = 0;
  for (const event of events) {
    const result = event[days];
    if (result === undefined) pending++;
    if (!result) continue;
    count++;
    declines.push(result.maxDrawdown);
    if (result.change > 0) wins++;
    total += result.change;
    excess += result.excess;
    maxDrawdown = Math.min(maxDrawdown, result.maxDrawdown);
  }
  declines.sort((a, b) => a - b);
  const middle = Math.floor(count / 2);
  return {
    medianDrawdown: count ? round((declines[middle] + declines[Math.floor((count - 1) / 2)]) / 2) : null,
    days,
    count,
    pending,
    missing: events.length - count - pending,
    meanReturn: count ? round(total / count) : null,
    excessReturn: count ? round(excess / count) : null,
    winRate: count ? round((wins / count) * 100) : null,
    maxDrawdown: count ? round(maxDrawdown) : null,
  };
}

// Include all signal types and both mature and pending examples. Picking the
// newest 80 directly would generally show only rows without any returns.
function recentEvents(groups, groupsByKey) {
  const newest = (a, b) => b.date.localeCompare(a.date) || a.code.localeCompare(b.code);
  const buckets = groups.flatMap(({ key }) => {
    const byPeriod = [[], [], []];
    for (const event of groupsByKey.get(key)) {
      byPeriod[event[60] ? 0 : event[20] ? 1 : 2].push(event);
    }
    return byPeriod.map((bucket) => bucket.sort(newest));
  });
  const result = [];
  for (let i = 0; result.length < RECENT_LIMIT; i++) {
    const batch = buckets.map((bucket) => bucket[i]).filter(Boolean);
    if (!batch.length) break;
    result.push(...batch.slice(0, RECENT_LIMIT - result.length));
  }
  return result.sort(newest).map((event) => ({
    date: event.date,
    code: event.code,
    name: event.name,
    key: event.key,
    label: event.label,
    ...(event.source ? { source: event.source } : {}),
    return20: round(event[20]?.change),
    return60: round(event[60]?.change),
    maxDrawdown: round((event[60] ?? event[20])?.maxDrawdown),
  }));
}

export function buildPotentialBacktest({
  marketDate,
  benchmark = [],
  stocks = [],
  items = [],
  reconstructed = [],
  previous = null,
  recordToday = true,
  adjustments,
} = {}) {
  const snapshots = mergeSnapshots(previous, marketDate, recordToday, items);
  const sessions = new Map();
  for (const row of benchmark) {
    if (closedBy(row?.date, marketDate, recordToday)) sessions.set(row.date, row);
  }
  const calendar = [...sessions.keys()].sort().slice(-(HISTORY_LIMIT + LOOKBACK)).map((date) => sessions.get(date));
  const dateIndex = new Map(calendar.map((bar, i) => [bar.date, i]));
  const aligned = new Map();
  for (const stock of stocks) {
    const code = String(stock?.code ?? '').trim();
    if (!code) continue;
    const bars = new Array(calendar.length);
    for (const bar of stock.bars ?? []) {
      const i = dateIndex.get(bar.date);
      if (i !== undefined) bars[i] = bar;
    }
    aligned.set(code, { code, name: stock.name || code, bars });
  }

  const adjusted = adjustments?.start <= calendar[0]?.date && adjustments.end === calendar.at(-1)?.date && adjustments.rows?.length;
  const factors = new Map();
  if (adjusted) for (const [code,date,scale] of adjustments.rows) {
    if (!positive(scale)) continue;
    if (!factors.has(code)) factors.set(code, new Map());
    factors.get(code).set(date, scale);
  }
  const groupsByKey = new Map(GROUPS.map(({ key }) => [key, []]));
  function addEvent(group, index, item, bars, saveOutcome = false) {
    const event = { date: calendar[index].date, code: item.code, name: item.name, key: group.key, label: group.label };
    if (adjusted) event.adjusted = {};
    if (canReconstruct(group.key)) event.source = saveOutcome ? 'snapshot' : 'reconstructed';
    for (const days of PERIODS) {
      const exit = index + 1 + days;
      if (exit >= calendar.length) continue; // undefined = not yet due, null = missing quotes
      const saved = item.performance?.[days];
      const usable = saved?.entryDate === calendar[index + 1].date && saved?.exitDate === calendar[exit].date &&
        [saved.change, saved.excess, saved.maxDrawdown].every(Number.isFinite);
      event[days] = usable ? saved : evaluate(bars, calendar, index, days);
      if (adjusted) event.adjusted[days] = !event[days] || !factors.has(item.code)
        ? event[days] : evaluate(bars, calendar, index, days, factors.get(item.code));
      // Keep known results if the stock later falls out of the coverage universe.
      if (saveOutcome && event[days]) {
        item.performance ??= {};
        item.performance[days] = event[days];
      }
    }
    groupsByKey.get(group.key).push(event);
  }

  for (const stock of aligned.values()) {
    for (let i = LOOKBACK; i < calendar.length; i++) {
      if (isBreakout(stock.bars, i)) addEvent(GROUPS[0], i, stock, stock.bars);
    }
  }
  const available = snapshots.filter(({ date }) => dateIndex.has(date));
  const rebuilt = rebuildSelections(reconstructed, available, dateIndex);
  for (const snapshot of [...available, ...rebuilt]) {
    for (const item of snapshot.items) {
      for (const group of SNAPSHOT_GROUPS) {
        if (snapshot.reconstructed && !canReconstruct(group.key)) continue;
        const matches = group.key === 'priority' ? isPriority(item) : item[group.key];
        if (matches) addEvent(group, dateIndex.get(snapshot.date), item, aligned.get(item.code)?.bars, !snapshot.reconstructed);
      }
    }
  }
  const groups = GROUPS.map((group) => {
    const events = groupsByKey.get(group.key);
    const result = {
      ...group,
      startDate: (group.key === 'breakout' ? calendar[LOOKBACK]?.date : available[0]?.date) ?? null,
      stats: PERIODS.map((days) => summarize(events, days)),
    };
    if (adjusted) result.adjustedStats = PERIODS.map(days => summarize(events.map(e => e.adjusted), days));
    if (canReconstruct(group.key)) {
      const historical = events.filter((event) => event.source === 'reconstructed');
      result.reconstructedCount = historical.length;
      result.snapshotCount = events.length - historical.length;
      result.description += ` 訊號共含歷史重建 ${result.reconstructedCount} 筆、實際盤後紀錄 ${result.snapshotCount} 筆。`;
      for (const event of historical) {
        if (!result.startDate || event.date < result.startDate) result.startDate = event.date;
      }
    }
    return result;
  });
  const firstDates = groups.map((group) => group.startDate).filter(Boolean).sort();
  return {
    history: { snapshots },
    backtest: {
      startDate: firstDates[0] ?? null,
      endDate: calendar.at(-1)?.date ?? null,
      notes: [
        '訊號在收盤後確定，以次一交易日收盤為基準，再過 20 或 60 個交易日計算報酬。超額報酬扣除同期加權指數漲跌幅，勝率為正報酬占比。',
        '最大回撤取每日收盤價從前高至後續低點的最大跌幅。各組列單筆最深回撤，明細列最長已滿期區間。',
        '同一檔連日入選會分次計算。未滿期或缺報價者不納入平均，明細依訊號及到期狀態抽樣。',
        '原始價格受除權息及分割影響。還原模式依兩交易所除權息前收盤價及參考價調整持有期，未涵蓋另行分割或減資。訊號、明細與大盤基準維持原值，未扣稅費及滑價。歷史資料涵蓋有限，可能有存續偏誤。',
        '提前布局與突破確認優先採用實際盤後紀錄，缺少整日紀錄才依當時資料重建。歷史法人或營收資料不足時，涵蓋範圍可能較小。優先研究只看實際留存的分數。',
      ],
      groups,
      recent: recentEvents(groups, groupsByKey),
    },
  };
}
