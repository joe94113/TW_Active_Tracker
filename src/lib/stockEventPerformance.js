function normalizeDate(value) {
  const date = String(value ?? '').replaceAll('/', '-');
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date))
    && new Date(date).toISOString().startsWith(date) ? date : null;
}

function estimatedPeriods(detail) {
  const month = String(detail?.財務資料?.月營收?.資料年月 ?? '').replace(/[-/]/g, '');
  const income = detail?.財務資料?.綜合損益表;
  const year = Number(income?.年度);
  const quarter = Number(income?.季別);
  const estimates = [];
  for (let i = 0; i < 8; i++) {
    if (/^\d{4}(?:0[1-9]|1[0-2])$/.test(month)) {
      const day = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(4)) - i, 10));
      const period = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() - 1, 1));
      estimates.push({ kind: 'revenue', period: period.toISOString().slice(0, 7), date: day.toISOString().slice(0, 10) });
    }
    if (year >= 1900 && year <= 2100 && [1, 2, 3, 4].includes(quarter)) {
      const end = new Date(Date.UTC(year, (quarter - i) * 3, 0));
      const q = (end.getUTCMonth() + 1) / 3;
      const day = new Date(Date.UTC(end.getUTCFullYear(), q === 4 ? 14 : q * 3 + 1, q === 4 ? 31 : 14));
      estimates.push({ kind: 'financial', period: end.getUTCFullYear() + '-Q' + q, date: day.toISOString().slice(0, 10) });
    }
  }
  return estimates;
}

function summary(samples, days) {
  const values = samples.map(row => row.horizons[days]?.returnPercent).filter(Number.isFinite);
  return {
    sampleCount: values.length,
    averageReturn: values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null,
    winRate: values.length ? values.filter(value => value > 0).length / values.length * 100 : null,
  };
}

function buildEventStats(rows, events, kind, estimated) {
  const samples = events.filter(event => event.kind === kind && event.date >= rows[0].date && event.date <= rows.at(-1).date)
    .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8)
    .map(({ date, time, period, source }) => {
      // A filing at 20:00 could not have been traded at that day's close.
      const index = rows.findIndex(row => row.date > date);
      const entry = rows[index];
      const horizons = {};
      for (const days of [3, 5, 10]) {
        const exit = entry && rows[index + days];
        horizons[days] = exit ? {
          exitDate: exit.date,
          returnPercent: (exit.close / entry.close - 1) * 100,
        } : null;
      }
      return { eventDate: date, time, period, source, tradeDate: entry?.date, entryClose: entry?.close, horizons };
    });
  if (!samples.length) return null;
  const revenue = kind === 'revenue';
  return {
    key: kind + (estimated ? '-estimate' : '-actual'),
    estimated,
    title: (revenue ? '月營收' : '財報') + (estimated ? '估算觀察窗' : '實際公告'),
    note: estimated
      ? (revenue ? '以次月 10 日估算' : '以 5、8、11 月 14 日及次年 3 月 31 日估算') + '，僅供對照，不代表實際公告日，不列入摘要。'
      : (revenue ? '採公開資訊觀測站月營收發布或營收重大訊息。' : '採公開資訊觀測站財報發布或董事會通過財報的重大訊息。'),
    sampleCount: samples.length,
    metrics: { 3: summary(samples, 3), 5: summary(samples, 5), 10: summary(samples, 10) },
    samples,
  };
}

export function buildStockEventPerformance(detail, { disclosures = [], closedDate } = {}) {
  const cutoff = normalizeDate(closedDate);
  if (!cutoff) return [];
  const byDate = new Map();
  for (const row of detail?.歷史資料 ?? []) {
    const date = normalizeDate(row.date);
    const close = Number(row.close);
    if (date && date <= cutoff && Number.isFinite(close) && close > 0) byDate.set(date, { date, close });
  }
  const rows = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  if (!rows.length) return [];

  const actual = disclosures.filter(row => normalizeDate(row.date) && row.period);
  const estimates = estimatedPeriods(detail).filter(event =>
    !actual.some(row => row.kind === event.kind && row.period === event.period));
  return [
    buildEventStats(rows, actual, 'revenue', false),
    buildEventStats(rows, actual, 'financial', false),
    buildEventStats(rows, estimates, 'revenue', true),
    buildEventStats(rows, estimates, 'financial', true),
  ].filter(Boolean);
}
