function toNumber(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function priceLabel(priceDate, closedDate) {
  if (!priceDate || !closedDate) return '參考價';
  return priceDate > closedDate ? '盤中價' : '收盤價';
}

export function buildFavoriteWatchboard(favorites = [], snapshotMap = new Map(), closedDate) {
  const rows = favorites.map((item) => {
    const candidate = snapshotMap.get(String(item?.code ?? '').trim().toUpperCase());
    const snapshot = candidate?.lastPrice > 0 && candidate.marketDate && candidate.marketDate >= (item.priceDate ?? '')
      && (!closedDate || candidate.marketDate > closedDate) ? candidate : null;
    const priceDate = snapshot?.marketDate ?? item.priceDate;
    const close = snapshot ? snapshot.lastPrice : item.close;
    const change = snapshot ? snapshot.change : item.change;
    const changePercent = snapshot ? snapshot.changePercent : item.changePercent;
    const volume = snapshot ? snapshot.volumeShares : item.volume;
    const dualBuy = (toNumber(item?.foreign5Day) ?? 0) > 0 && (toNumber(item?.investmentTrust5Day) ?? 0) > 0;
    const riskCount = [
      item?.isUnderDisposition,
      item?.hasAttentionWarning,
      item?.hasChangedTrading,
      item?.hasMarginSurge,
      (toNumber(item?.healthScore) ?? 100) < 45,
    ].filter(Boolean).length;
    const watchPriority =
      (toNumber(item?.healthScore) ?? 0) +
      (dualBuy ? 12 : 0) +
      ((item?.topSignalTone === 'up' ? 9 : 0)) +
      (Math.max(0, toNumber(item?.return20) ?? 0) * 0.3) -
      riskCount * 8;

    return {
      ...item,
      snapshot,
      priceDate,
      priceLabel: priceLabel(priceDate, closedDate),
      return20: snapshot ? null : item.return20,
      dailyTradeValue: snapshot ? null : item.dailyTradeValue,
      close,
      change,
      changePercent,
      volume,
      dualBuy,
      riskCount,
      watchPriority,
      tone:
        (changePercent ?? 0) > 0
          ? 'up'
          : (changePercent ?? 0) < 0
            ? 'down'
            : item?.topSignalTone ?? 'normal',
    };
  });

  const sortedRows = [...rows].sort((left, right) => (right.watchPriority ?? 0) - (left.watchPriority ?? 0));

  return {
    rows: sortedRows,
    summary: {
      count: rows.length,
      risingCount: rows.filter((row) => (row.changePercent ?? 0) > 0).length,
      dualBuyCount: rows.filter((row) => row.dualBuy).length,
      riskCount: rows.filter((row) => row.riskCount > 0).length,
      topIdea: sortedRows[0] ?? null,
    },
  };
}
