const number = value => {
  const text = String(value ?? '').trim().replaceAll(',', '');
  return text && Number.isFinite(Number(text)) ? Number(text) : null;
};

// Use only the ten sessions ending on the screen date. A missing daily report
// cannot be replaced by an older session or counted as a zero buy.
export function summarizeFlows(days, dates) {
  const daysByDate = new Map(days.map(day => [day.日期, day.索引]));
  const window = dates.slice(-10).map(date => daysByDate.get(date));
  const output = {};
  if (window.length !== 10 || window.some(day => !day)) return output;
  for (const code of window.at(-1).keys()) {
    const summarize = key => {
      const series = window.map(day => day.get(code)?.[key]);
      if (!series.every(Number.isFinite)) return [null, null];
      return [series.reduce((a, b) => a + b, 0), series.filter(n => n > 0).length];
    };
    const values = [...summarize('外資買賣超'), ...summarize('投信買賣超')];
    if (values.some(Number.isFinite)) output[code] = values;
  }
  return output;
}

async function readReport(date, otc, margin, fetcher) {
  const compact = date.replaceAll('-', '');
  const roc = encodeURIComponent((Number(date.slice(0, 4)) - 1911) + date.slice(4).replaceAll('-', '/'));
  const url = otc
    ? 'https://www.tpex.org.tw/www/zh-tw/' + (margin ? 'margin/balance' : 'afterTrading/peQryDate') + '?date=' + roc
    : 'https://www.twse.com.tw/rwd/zh/' + (margin ? 'marginTrading/MI_MARGN' : 'afterTrading/BWIBBU_d') + '?selectType=ALL&date=' + compact;
  const payload = await fetcher(url + '&response=json');
  if (String(payload?.date) !== compact) throw new Error('報表日期不符');
  const table = payload.tables?.find(t => (!margin || t.fields?.[0] === '代號') &&
    t.fields?.includes(margin ? (otc ? '前資餘額(張)' : '前日餘額') : '本益比')) ?? payload;
  const pos = table.fields?.indexOf(margin ? (otc ? '前資餘額(張)' : '前日餘額') : '本益比');
  if (!(pos >= 0) || !table.data?.length) throw new Error('無有效報表');
  const result = {};
  for (const row of table.data) {
    const code = String(row[0]).trim();
    if (!/^[1-9]\d{3}$/.test(code)) continue;
    const value = number(row[pos]);
    if (!margin && value > 0) result[code] = value;
    if (margin) {
      const current = number(row[table.fields.indexOf(otc ? '資餘額' : '今日餘額')]);
      if (Number.isFinite(value) && Number.isFinite(current)) result[code] = [value, current];
    }
  }
  return result;
}

async function getJson(url) {
  const result = await fetch(url, { signal: AbortSignal.timeout(12000) });
  if (!result.ok) throw new Error('HTTP ' + result.status);
  return result.json();
}

export async function updatePotentialContext({ dates, days, existing, fetcher = getJson }) {
  const marketDate = dates.at(-1);
  const priorDate = dates.at(-21);
  const current = existing?.marketDate === marketDate && existing.priorDate === priorDate ? existing : {};
  const flows = { ...current.flows, ...summarizeFlows(days, dates) };
  const flowHistory = {};
  for (let i = 20; i < dates.length; i++) {
    const date = dates[i];
    const old = existing?.flowHistory?.[date];
    if (old) flowHistory[date] = old;
    if (old && date !== marketDate) continue;
    const daily = date === marketDate ? flows : summarizeFlows(days, dates.slice(i - 9, i + 1));
    if (Object.keys(daily).length) {
      flowHistory[date] = Object.keys(daily).filter(code => daily[code][0] > 0 || daily[code][2] > 0);
    }
  }
  const context = {
    marketDate, priorDate, flows, flowHistory,
    institutionalDate: Object.keys(flows).length ? marketDate : days.map(d => d.日期).filter(d => d <= marketDate).sort().at(-1) ?? null,
    pe: { ...current.pe }, priorPe: { ...current.priorPe }, margin: { ...current.margin },
    reports: { ...current.reports },
  };
  for (const key of ['pe', 'priorPe', 'margin']) {
    const date = key === 'priorPe' ? priorDate : marketDate;
    if (!date) continue;
    await Promise.all([false, true].map(async otc => {
      const id = key + (otc ? 'TPEx' : 'TWSE');
      if (context.reports[id] === date) return;
      try {
        const report = await readReport(date, otc, key === 'margin', fetcher);
        if (Object.keys(report).length) {
          Object.assign(context[key], report);
          context.reports[id] = date;
        }
      } catch (error) {
        console.warn('[潛力股雷達] ' + date + ' ' + id + ' ' + error.message);
      }
    }));
  }
  return context;
}
