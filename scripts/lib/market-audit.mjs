export function mergeStored(local, deployed) {
  const byDate = new Map();
  for (const row of [...(local?.snapshots ?? []), ...(deployed?.snapshots ?? [])]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.marketDate)) continue;
    const old = byDate.get(row.marketDate);
    if (!old || (row.generatedAt || '') >= (old.generatedAt || '')) byDate.set(row.marketDate, row);
  }
  return { ...local, ...deployed, snapshots: [...byDate.values()].sort((a,b) => a.marketDate.localeCompare(b.marketDate)) };
}

// Missing sessions cannot be reconstructed from today's scores or holdings.
export function markGaps(history, benchmark) {
  const days = new Set(history.snapshots.map(s => s.marketDate));
  const end = history.snapshots.at(-1)?.marketDate;
  const missing = benchmark.map(b => b.date)
    .filter(date => date >= history.snapshots[0]?.marketDate && date <= end && !days.has(date));
  const contiguous = history.snapshots.filter(s => !missing.length || s.marketDate > missing.at(-1));
  history.gaps = { missing, consecutiveFrom: contiguous[0]?.marketDate, total: history.snapshots.length };
  return history;
}

export function compactSearch(search) {
  return search.map(({code, name, close, hasLocalDetail, return20, topSelectionSignalTitle, selectionSignalTone,
    topSignalTitle, topSignalTone, industryName, isUnderDisposition, hasAttentionWarning, hasChangedTrading, hasMarginSurge}) => ({
    code, name, close, ...(hasLocalDetail && { hasLocalDetail, return20, topSelectionSignalTitle, selectionSignalTone,
      topSignalTitle, topSignalTone, industryName, isUnderDisposition, hasAttentionWarning, hasChangedTrading, hasMarginSurge }),
  }));
}

export function scanSummary(radar) {
  return {
    marketDate: radar?.marketDate,
    scanned: radar?.coverage?.scanned,
    confirmed: radar?.items?.filter(item => item.confirmed).length,
    risk: radar?.items?.filter(item => item.risks?.length).length,
  };
}

export async function recoverMarketDays(histories, readMonth, normalizeDate) {
  const required = new Set(histories.flatMap(h => h.gaps?.missing ?? []));
  const recovered = new Map(histories.flatMap(h => h.marketSessions ?? []).filter(r =>
    required.has(r.date) && r.index > 0 && r.shares > 0 && r.turnover > 0).map(r => [r.date,r]));
  const number = value => Number(String(value ?? '').replaceAll(',', ''));
  for (const month of new Set([...required].filter(d => !recovered.has(d)).map(d => d.slice(0,7)))) {
    try {
      const rows = await readMonth(month.replace('-', '') + '01');
      for (const row of rows) {
        const date = normalizeDate(row.Date);
        if (!required.has(date)) continue;
        const index = number(row.TAIEX);
        const shares = number(row.TradeVolume);
        const turnover = number(row.TradeValue);
        if (index > 0 && shares > 0 && turnover > 0) recovered.set(date,{date,index,shares,turnover});
      }
    } catch (error) {
      console.warn('[歷史行情] ' + month + ' ' + error.message);
    }
  }
  for (const h of histories) {
    h.marketSessions = h.gaps.missing.map(d => recovered.get(d)).filter(Boolean);
  }
}
