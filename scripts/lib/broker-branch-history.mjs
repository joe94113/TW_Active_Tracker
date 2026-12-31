import { createHistoryRowsByCode } from './radar-replay.mjs';

const HORIZONS = [3, 5, 10];

function normalizeDate(value) {
  const text = String(value ?? '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

function normalizeNumber(value) {
  if (value == null || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function findEntryIndex(rows, marketDate) {
  return rows.findIndex((row) => row.date === marketDate);
}

function computeHorizonPerformance(rows, marketDate, entryClose, existingHorizons = {}) {
  const entryIndex = findEntryIndex(rows, marketDate);
  const resolvedEntryClose = normalizeNumber(entryClose) ?? (entryIndex >= 0 ? rows[entryIndex]?.close ?? null : null);
  const output = {};

  for (const horizon of HORIZONS) {
    const existing = existingHorizons?.[String(horizon)] ?? existingHorizons?.[horizon] ?? null;

    if (entryIndex < 0 || !(resolvedEntryClose > 0)) {
      output[horizon] = existing ?? null;
      continue;
    }

    const exitRow = rows[entryIndex + horizon];

    if (!exitRow?.close) {
      output[horizon] = existing ?? null;
      continue;
    }

    output[horizon] = {
      tradingDays: horizon,
      exitDate: exitRow.date,
      exitClose: exitRow.close,
      returnPercent: ((exitRow.close - resolvedEntryClose) / resolvedEntryClose) * 100,
    };
  }

  return output;
}

function summarizePicks(picks = []) {
  const summary = {
    count: picks.length,
    horizons: {},
  };

  for (const horizon of HORIZONS) {
    const values = picks
      .map((pick) => pick?.horizons?.[horizon]?.returnPercent)
      .map(normalizeNumber)
      .filter((value) => value !== null);

    summary.horizons[horizon] = values.length
      ? {
          sampleCount: values.length,
          averageReturn: values.reduce((sum, value) => sum + value, 0) / values.length,
          winRate: (values.filter((value) => value > 0).length / values.length) * 100,
        }
      : {
          sampleCount: 0,
          averageReturn: null,
          winRate: null,
        };
  }

  return summary;
}

function normalizePick(pick, marketDate) {
  return {
    code: String(pick?.code ?? '').trim(),
    name: pick?.stockName ?? pick?.name ?? String(pick?.code ?? '').trim(),
    entryClose: normalizeNumber(pick?.currentPrice),
    netLots: normalizeNumber(pick?.netLots),
    performance: normalizeNumber(pick?.performance),
    sourceType: pick?.sourceType ?? null,
    marketDate,
    horizons: pick?.horizons ?? {},
  };
}

function buildSnapshot(marketDate, generatedAt, brokerRadar) {
  return {
    marketDate,
    generatedAt: brokerRadar.fetchedAt ?? generatedAt,
    dailyVersion: brokerRadar.dailyVersion,
    branches: (brokerRadar?.topBranches ?? []).map((branch) => ({
      bno: String(branch?.bno ?? '').trim(),
      name: branch?.name ?? '',
      score: normalizeNumber(branch?.score),
      picks: (branch?.latestBuys ?? [])
        .map((pick) => normalizePick(pick, marketDate))
        .filter((pick) => pick.code && pick.entryClose > 0 && pick.netLots > 0)
        .slice(0, 5),
    })),
  };
}

function summarizeBranches(snapshots = [], pickLimit = 20) {
  const branchMap = new Map();

  for (const snapshot of [...snapshots].sort((left, right) => right.marketDate.localeCompare(left.marketDate))) {
    for (const branch of snapshot?.branches ?? []) {
      if (!branch?.bno) continue;

      const existing = branchMap.get(branch.bno) ?? {
        bno: branch.bno,
        name: branch.name ?? branch.bno,
        picks: [],
        marketDates: new Set(),
      };

      existing.marketDates.add(snapshot.marketDate);
      for (const pick of branch.picks ?? []) {
        existing.picks.push({
          ...pick,
          snapshotDate: snapshot.marketDate,
        });
      }
      branchMap.set(branch.bno, existing);
    }
  }

  return [...branchMap.values()]
    .map((branch) => {
      // Each horizon has its own last 20 matured observations. New picks
      // should not evict older measured returns before reaching their exit day.
      const horizons = Object.fromEntries(HORIZONS.map(h => {
        const matured = branch.picks.filter(p => Number.isFinite(p.horizons?.[h]?.returnPercent)).slice(0, pickLimit);
        return [h, {
          ...summarizePicks(matured).horizons[h],
          fromDate: matured.at(-1)?.snapshotDate ?? null,
          toDate: matured[0]?.snapshotDate ?? null,
          lastExitDate: matured[0]?.horizons[h]?.exitDate ?? null,
        }];
      }));

      return {
        bno: branch.bno,
        name: branch.name,
        snapshotCount: branch.marketDates.size,
        recentPickCount: Math.min(branch.picks.length, pickLimit),
        latestMarketDate: [...branch.marketDates].sort().at(-1) ?? null,
        horizon3: horizons[3],
        horizon5: horizons[5],
        horizon10: horizons[10],
      };
    })
    .sort((left, right) => {
      const leftWinRate = left.horizon5?.winRate ?? -Infinity;
      const rightWinRate = right.horizon5?.winRate ?? -Infinity;
      if (rightWinRate !== leftWinRate) return rightWinRate - leftWinRate;

      const leftSample = left.horizon5?.sampleCount ?? 0;
      const rightSample = right.horizon5?.sampleCount ?? 0;
      if (rightSample !== leftSample) return rightSample - leftSample;

      return String(left.bno).localeCompare(String(right.bno));
    });
}

export function mergeBrokerBranchHistory({
  existingHistory = null,
  marketDate,
  generatedAt,
  brokerRadar = null,
  detailList = [],
  days = null,
  asOf = marketDate,
  limit = 40,
  pickLimit = 20,
} = {}) {
  const normalizedMarketDate = normalizeDate(marketDate);

  if (!normalizedMarketDate || !brokerRadar?.dailyVersion || normalizedMarketDate !== brokerRadar.marketDate) {
    return existingHistory ?? { generatedAt: null, marketDate: null, horizons: HORIZONS, snapshots: [], branchSummaries: [] };
  }

  const snapshots = [...(existingHistory?.snapshots ?? [])]
    .filter((item) => normalizeDate(item?.marketDate))
    .map((item) => ({
      marketDate: item.marketDate,
      dailyVersion: item.dailyVersion,
      generatedAt: item.generatedAt ?? null,
      branches: (item.branches ?? []).map((branch) => ({
        bno: String(branch?.bno ?? '').trim(),
        name: branch?.name ?? '',
        score: normalizeNumber(branch?.score),
        picks: (branch?.picks ?? []).map((pick) => ({
          ...pick,
          code: String(pick?.code ?? '').trim(),
          entryClose: normalizeNumber(pick?.entryClose),
          netLots: normalizeNumber(pick?.netLots),
          performance: normalizeNumber(pick?.performance),
          sourceType: pick?.sourceType ?? null,
          marketDate: normalizeDate(pick?.marketDate) ?? item.marketDate,
          horizons: pick?.horizons ?? {},
        })),
      })),
    }));

  const nextSnapshot = buildSnapshot(normalizedMarketDate, generatedAt, brokerRadar);
  const currentIndex = snapshots.findIndex((item) => item.marketDate === normalizedMarketDate);
  if (currentIndex >= 0) {
    snapshots[currentIndex] = nextSnapshot;
  } else {
    snapshots.push(nextSnapshot);
  }

  const historyRowsByCode = days ? new Map() : createHistoryRowsByCode(detailList);
  // Index by market sessions, not just by days on which a stock traded. A
  // missing exit close cannot be silently moved to the next available price.
  if (days) {
    const dates = Object.keys(days).filter(date => normalizeDate(date) && date <= asOf).sort();
    const codes = new Set(snapshots.filter(s => s.dailyVersion === brokerRadar.dailyVersion)
      .flatMap(s => s.branches.flatMap(b => b.picks.map(p => p.code))));
    for (const code of codes) historyRowsByCode.set(code, dates.map(date => ({ date, close: null })));
    dates.forEach((date, index) => {
      for (const venue of ['twse', 'tpex']) {
        for (const row of days[date][venue] ?? []) {
          const rows = historyRowsByCode.get(row[0]);
          if (rows && Number.isFinite(row[4]) && row[4] > 0) rows[index].close = row[4];
        }
      }
    });
  }
  const normalizedSnapshots = snapshots
    .sort((left, right) => left.marketDate.localeCompare(right.marketDate))
    .slice(-limit)
    .map((snapshot) => snapshot.dailyVersion !== brokerRadar.dailyVersion ? snapshot : ({
      ...snapshot,
      branches: (snapshot.branches ?? []).map((branch) => {
        const picks = (branch.picks ?? []).map((pick) => {
          const rows = historyRowsByCode.get(pick.code) ?? [];
          return {
            ...pick,
            horizons: computeHorizonPerformance(rows, snapshot.marketDate, pick.entryClose, pick.horizons),
          };
        });

        return {
          ...branch,
          picks,
          summary: summarizePicks(picks),
        };
      }),
    }));

  const verified = normalizedSnapshots.filter(snapshot => snapshot.dailyVersion === brokerRadar.dailyVersion
    && snapshot.marketDate <= normalizedMarketDate);
  const branchSummaries = summarizeBranches(verified, pickLimit);

  return {
    generatedAt,
    marketDate: normalizedMarketDate,
    verifiedSnapshotCount: verified.length,
    verifiedFrom: verified[0]?.marketDate ?? null,
    asOf,
    horizons: HORIZONS,
    snapshots: normalizedSnapshots,
    branchSummaries,
  };
}
