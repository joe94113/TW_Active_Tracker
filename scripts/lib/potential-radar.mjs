import { researchFields, reviewFactors } from '../../src/lib/potentialScore.js';
import { buildPotentialBacktest } from './potential-backtest.mjs';

const change = (value, base) => (value / base - 1) * 100;
const sum = values => values.reduce((a, b) => a + b, 0);
const avg = values => sum(values) / values.length;
const round = value => Number(value.toFixed(2));
const num = value => round(value).toLocaleString('zh-TW');
const pct = value => num(value) + '%';
const positive = n => Number.isFinite(n) && n > 0;
const monthId = month => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7));

export function revenueSignal(rows, marketDate) {
  const byMonth = new Map();
  for (const row of rows) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(row?.month) || !Number.isFinite(row.yoy)) continue;
    if (!row.availableDate || row.availableDate > marketDate || row.month >= marketDate.slice(0, 7)) continue;
    const old = byMonth.get(row.month);
    if (!old || row.availableDate > old.availableDate) byMonth.set(row.month, row);
  }
  const revenue = [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month)).slice(-3);
  const fresh = revenue.length === 3 &&
    monthId(revenue[2].month) - monthId(revenue[0].month) === 2 &&
    monthId(marketDate) - monthId(revenue[2].month) <= (Number(marketDate.slice(8)) >= 15 ? 1 : 2);
  return {
    revenue,
    accelerating: fresh ? revenue[0].yoy < revenue[1].yoy && revenue[1].yoy < revenue[2].yoy : null,
  };
}

const missing = (key, label, max, detail) => ({ key, label, max, points: null, detail });
function factor(key, label, max, passed, detail) {
  return { key, label, max, points: passed == null ? null : passed ? max : 0, detail };
}

function newsLead(key, stock, day) {
  const { label, max, hint } = researchFields[key];
  const release = stock.releases?.[key];
  if (release && release.date <= day) {
    return { ...missing(key, label, max, '公告「' + release.title + '」。' + hint),
      url: release.url, source: '公開資訊觀測站 · 查 ' + stock.code, date: release.date };
  }
  const rule = {
    trend: /產業趨勢|長期需求|成長動能|未來[兩三23]年|擴產|新產能/,
    orders: /訂單|接單|漲價|長約|簽約|缺貨|得標|新客戶/,
    outlook: /上修.*(?:獲利|每股盈餘|EPS)|(?:獲利|每股盈餘|EPS).*上修/i,
  }[key];
  const lead = stock.news?.find(n => {
    if (!/^https?:\/\//.test(n.link) || !rule.test(n.title)) return false;
    if (!n.title.includes(stock.code) && !n.title.includes(stock.name)) return false;
    const age = Date.parse(day + 'T23:59:59+08:00') - Date.parse(n.publishedAt);
    return age >= 0 && age < 7 * 86400000;
  });
  if (!lead) return missing(key, label, max, hint);
  return {
    ...missing(key, label, max, hint),
    url: lead.link, source: '新聞線索，待核對 · ' + (lead.source || '原文'),
    date: new Date(Date.parse(lead.publishedAt) + 8 * 3600000).toISOString().slice(0, 10),
  };
}

function range(bars) {
  return change(Math.max(...bars.map(b => b.high)), Math.min(...bars.map(b => b.low)));
}

function readMetrics(stock, calendar, map) {
  // Align with the exchange calendar. A suspension must not extend the window.
  const rows = calendar.slice(-41).map(d => map.get(d.date));
  const last = rows.slice(-21);
  const valid = b => b && [b.high, b.low, b.close, b.volume].every(positive);
  if (last.length < 21 || !last.every(valid)) return null;
  const today = last.at(-1);
  const previous = last.slice(0, -1);
  const recent = last.slice(1);
  const averagePrice = avg(recent.map(b => b.close));
  const volumeRatio = today.volume / avg(previous.map(b => b.volume));
  const priorHigh = Math.max(...previous.map(b => b.high));
  const high = Math.max(...recent.map(b => b.high));
  const estimated = recent.some(b => !positive(b.turnover));
  const turnover = avg(recent.map(b => positive(b.turnover) ? b.turnover : b.volume * b.close));
  const gain = change(today.close, last[0].close);
  const daily = change(today.close, previous.at(-1).close);
  const index = calendar.slice(-21);
  const benchmark = change(index[20].close, index[0].close);
  const strong = daily > 0 && daily > change(index[20].close, index[19].close) &&
    today.close > averagePrice && gain > benchmark;
  const drops = [];
  for (let i = 1; i <= 20; i++) {
    if (index[i].close < index[i - 1].close) {
      drops.push(last[i].close / last[i - 1].close > index[i].close / index[i - 1].close);
    }
  }
  const width = range(previous);
  const earlierWidth = rows.length === 41 && rows.every(valid) ? range(rows.slice(0, 20)) : null;
  return { stock, today, gain, daily, averagePrice, volumeRatio, priorHigh, high, turnover, estimated,
    benchmark, strong, drops, width, earlierWidth };
}

function checkRisks(metrics, context) {
  const { stock, today, gain, volumeRatio } = metrics;
  const { code } = stock;
  const risks = [];
  const pe = context.pe?.[code];
  const oldPe = context.priorPe?.[code];
  const [previous, current] = context.margin?.[code] ?? [];
  if (gain > 40) risks.push('近 20 日上漲 ' + pct(gain) + '，超過 40%');
  if (positive(pe) && positive(oldPe) && pe >= 1.3 * oldPe) {
    risks.push('本益比 20 日內由 ' + num(oldPe) + ' 倍升至 ' + num(pe) + ' 倍');
  }
  if (positive(previous) && current >= previous * 1.1 && current - previous >= 100) {
    risks.push('融資單日增加 ' + num(current - previous) + ' 張（' + pct(change(current, previous)) + '）');
  }
  if (volumeRatio > 2 && today.high > today.low && positive(today.open) &&
    (today.high - Math.max(today.open, today.close)) >= (today.high - today.low) / 2) {
    risks.push('爆量長上影，影線占當日振幅至少一半');
  }
  if (stock.isUnderDisposition) risks.push('處置股');
  if (stock.hasAttentionWarning) risks.push('注意股');
  if (stock.hasChangedTrading) risks.push('變更交易');
  return risks;
}

function earlyTests({ turnover, gain, benchmark, today, averagePrice, high }, bought) {
  return [turnover > 1e7, gain > benchmark, today.close > averagePrice, today.close > high * 0.95, bought];
}

function buildItem(metrics, peers, context, day, evidence) {
  const { stock, today, gain, daily, averagePrice, priorHigh, volumeRatio, high, turnover, estimated,
    benchmark, drops, width, earlierWidth } = metrics;
  const { code, name, industryName } = stock;
  const { revenue, accelerating } = revenueSignal(stock.revenues ?? [], day);
  const [foreign, foreignDays, trust, trustDays] = context.flows?.[code] ?? [];
  const flowComplete = Number.isFinite(foreign) && Number.isFinite(trust);
  const bought = foreign > 0 || trust > 0 ? true : flowComplete ? false : null;
  const sustained = (foreign > 0 && foreignDays >= 5) || (trust > 0 && trustDays >= 5) ? true : flowComplete ? false : null;
  const describe = (total, days) => Number.isFinite(total) ? num(total / 1000) + ' 張（買超 ' + days + ' 日）' : '待補';
  const flowText = '外資 ' + describe(foreign, foreignDays) + '，投信 ' + describe(trust, trustDays);
  const tests = earlyTests(metrics, bought);
  const earlyChecks = [
    { label: '20 日均成交額逾千萬', detail: (estimated ? '估計 ' : '') + num(Math.round(turnover / 10000)) + ' 萬元' },
    { label: '20 日強於大盤', detail: '個股 ' + pct(gain) + '，加權指數 ' + pct(benchmark) },
    { label: '站上月線', detail: '20 日均價 ' + num(averagePrice) + ' 元' },
    { label: '距 20 日高點不到 5%', detail: '距高點 ' + pct((1 - today.close / high) * 100) },
    { label: '外資或投信 10 日累計買超', detail: flowText },
  ].map((check, i) => ({ ...check, passed: tests[i] }));
  const early = earlyChecks.every(check => check.passed);
  const breakout = today.close > priorHigh && volumeRatio > 2;
  const peerCount = peers ? peers.length : null;
  const confirmed = breakout && peerCount >= 3 && accelerating === true;
  const riskGaps = [];
  if (!(context.pe?.[code] > 0 && context.priorPe?.[code] > 0)) riskGaps.push('本益比');
  if (!context.margin?.[code]) riskGaps.push('融資');
  const victories = drops.filter(Boolean).length;
  const factors = [
    newsLead('trend', stock, day),
    factor('revenue', '營收加速', 15, accelerating, accelerating == null ? '最近連續三個月的營收年增率不足' :
      revenue.map(r => r.month + ' ' + pct(r.yoy)).join(' → ')),
    newsLead('orders', stock, day),
    factor('relative', '相對強度', 10, drops.length >= 3 ? victories * 2 > drops.length : null,
      '近 20 日大盤下跌 ' + drops.length + ' 天，其中 ' + victories + ' 天跑贏大盤，須超過一半且至少有 3 個下跌日'),
    factor('flow', '法人籌碼', 10, sustained, flowText + '。同一法人近 10 日累計買超且至少 5 天買超'),
    factor('range', '技術整理', 10, earlierWidth == null ? null : width <= 15 && width < earlierWidth,
      earlierWidth == null ? '前兩段 20 日資料不完整' : '今日以前兩段 20 日區間振幅 ' + pct(earlierWidth) + ' → ' + pct(width) + '，須收斂至 15% 以內'),
    factor('peers', '族群連動', 10, peers ? peerCount >= 3 : null, peers ?
      peerCount + ' 檔同業同步走強，須至少 3 檔' + (peerCount ? '，包括 ' + peers.slice(0, 3).join('、') : '') : '缺少同產業比較資料'),
    factor('volume', '成交量', 5, breakout, '收盤須高於 ' + num(priorHigh) + ' 元，今日量為前 20 日均量的 ' + num(volumeRatio) + ' 倍，須超過 2 倍'),
    newsLead('outlook', stock, day),
  ];
  return reviewFactors({
    code, name, industryName, close: today.close, changePercent: round(daily), return20: round(gain),
    volumeRatio, priorHigh, early, breakout, confirmed, accelerating, peerCount,
    risks: checkRisks(metrics, context), riskGaps, factors, earlyChecks,
    revenue: revenue.map(({ month, yoy, availableDate }) => ({ month, yoy, availableDate })), timeline: [],
  }, evidence, day);
}

function comparable(industry) {
  return Boolean(industry && !['其他', '其他業', '未分類'].includes(industry));
}

// Recreate only signals whose historical inputs were known on each date.
// Industry is taken from the contemporaneous filing, never today's profile.
export function reconstructSignals(stocks, calendar, barMaps, flowHistory, previous) {
  const saved = new Set(previous?.snapshots?.map(s => s.date));
  const reconstructed = [];
  for (let i = 20; i < calendar.length - 1; i++) {
    const date = calendar[i].date;
    if (saved.has(date)) continue;
    const bought = new Set(flowHistory?.[date]);
    const window = calendar.slice(Math.max(0, i - 40), i + 1);
    if (!window.slice(-21).every(row => positive(row.close))) continue;
    const counts = new Map();
    const candidates = [];
    for (const stock of stocks) {
      const m = readMetrics(stock, window, barMaps.get(stock.code));
      if (!m) continue;
      const early = bought.has(stock.code) && earlyTests(m, true).every(Boolean);
      const breakout = m.today.close > m.priorHigh && m.volumeRatio > 2;
      if (!m.strong && !breakout && !early) continue;
      const available = stock.revenues?.filter(r => r.availableDate <= date && r.month < date.slice(0, 7)) ?? [];
      const latestIndustry = available.findLast(r => r.industry)?.industry;
      const industry = comparable(latestIndustry) ? latestIndustry : null;
      if (m.strong && industry) counts.set(industry, (counts.get(industry) ?? 0) + 1);
      const supported = breakout && !!industry && revenueSignal(available, date).accelerating === true;
      if (early || supported) {
        candidates.push({ code: stock.code, name: stock.name, early, industry, strong: m.strong, supported });
      }
    }
    const items = candidates.map(({ code, name, early, industry, strong, supported }) => ({
      code, name, early, confirmed: supported && (counts.get(industry) ?? 0) - Number(strong) >= 3,
    })).filter(item => item.early || item.confirmed);
    reconstructed.push({ date, items });
  }
  return reconstructed;
}

export function buildPotentialRadar({ stocks, benchmark, marketDate, generatedAt, context = {}, previous, adjustments, evidence = [] }) {
  const calendar = benchmark.filter(b => b.date <= marketDate).sort((a, b) => a.date.localeCompare(b.date));
  if (calendar.length < 21 || calendar.at(-1).date !== marketDate ||
      !calendar.slice(-21).every(b => positive(b.close)) || new Set(calendar.map(b => b.date)).size !== calendar.length) {
    throw new Error('加權指數交易日不足或未對齊');
  }
  const synced = context.marketDate === marketDate ? context : {};
  const barMaps = new Map(stocks.map(s => [s.code, new Map(s.bars.map(b => [b.date, b]))]));
  const metrics = stocks.map(s => readMetrics(s, calendar, barMaps.get(s.code))).filter(Boolean);
  const groups = new Map();
  for (const m of metrics) {
    const key = m.stock.industryName;
    if (!comparable(key)) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(m);
  }
  const items = metrics.map(m => {
    const industry = groups.get(m.stock.industryName);
    const peers = industry?.length > 1 ? industry.filter(p => p.strong && p.stock.code !== m.stock.code).map(p => p.stock.name) : null;
    return buildItem(m, peers, synced, marketDate, evidence.filter(e => e.code === m.stock.code));
  });
  const reconstructed = reconstructSignals(stocks, calendar, barMaps, synced.flowHistory, previous);
  const { history, backtest } = buildPotentialBacktest({ marketDate, benchmark: calendar, stocks, items, previous, reconstructed, adjustments });
  const events = new Map(items.map(item => [item.code, item.timeline]));
  for (const snapshot of history.snapshots) {
    for (const row of snapshot.items) {
      const timeline = events.get(row.code);
      if (!timeline) continue;
      for (const [key, label] of [['early', '首次提前布局'], ['breakout', '首次放量突破'], ['confirmed', '首次突破確認']]) {
        if (row[key] && !timeline.some(t => t.label === label)) timeline.push({ date: snapshot.date, label });
      }
    }
  }
  const coverage = {
    total: stocks.filter(s => s.listed !== false).length,
    scanned: items.length,
    institutionalDate: synced.institutionalDate ?? null,
    institutionalCount: items.filter(i => i.earlyChecks.at(-1).passed !== null).length,
    revenueCount: items.filter(i => i.accelerating !== null).length,
    marginCount: items.filter(i => synced.margin?.[i.code]).length,
    valuationCount: items.filter(i => synced.pe?.[i.code] > 0 && synced.priorPe?.[i.code] > 0).length,
  };
  const notes = [
    '採上市、上櫃個股與加權指數同一交易日資料。近 21 日有缺價、缺量或停牌者不列入當日掃描。距高點含今日，突破與量比只看今日以前的 20 日。',
    '同業須屬同產業，不含自己。當日上漲、站上月線，且當日與近 20 日都跑贏加權指數，才列為同步走強。',
    '營收年增率須連續三個月逐月改善，每月 15 日起須包含上月，之前最多回推至前兩個月。由負轉好仍可能是衰退。缺資料不補零。',
    '警戒包含 20 日漲逾 40%、本益比增加至少 30%、融資單日增幅至少 10% 且增加 100 張、爆量長上影與交易警示。已比對本益比 ' +
      coverage.valuationCount + ' 檔、融資 ' + coverage.marginCount + ' 檔，未觸發不代表沒有風險。',
    '查證有效期為 180 天。新聞僅提供線索，產業、訂單及獲利展望須提供來源與判斷。首次訊號只查最近 120 份實際盤後紀錄。',
  ];
  return { radar: { marketDate, generatedAt, items, backtest, coverage, notes }, history };
}
