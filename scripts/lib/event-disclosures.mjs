const reportUrl = 'https://mops.twse.com.tw/mops/api/home_page/t51sb10';
const pad = number => String(number).padStart(2, '0');
const yearNumber = year => Number(year) + (year.length === 3 ? 1911 : 0);

function toDate(raw) {
  const parts = String(raw).match(/^(\d{3,4})[/-](\d{2})[/-](\d{2})$/);
  if (!parts) return null;
  const value = yearNumber(parts[1]) + '-' + parts[2] + '-' + parts[3];
  const stamp = Date.parse(value);
  return Number.isFinite(stamp) && new Date(stamp).toISOString().startsWith(value) ? value : null;
}

function reportedPeriod(kind, year, number, date) {
  const periodMonth = kind === 'revenue' ? number : number * 3;
  const lag = (Number(date.slice(0, 4)) - year) * 12 + Number(date.slice(5, 7)) - periodMonth;
  if (!(periodMonth >= 1 && periodMonth <= 12 && lag >= 1 && lag <= (kind === 'revenue' ? 1 : 4))) return null;
  return kind === 'revenue' ? year + '-' + pad(number) : year + '-Q' + number;
}

export function parseDisclosure(row) {
  const [code, , rawDate, time, subject] = Array.isArray(row)
    ? row : [row.code, null, row.date, row.time, row.title];
  const date = toDate(rawDate);
  if (!date || !/^\d{4}$/.test(code)) return null;
  const title = String(subject ?? '').normalize('NFKC').replace(/\s/g, '')
    .replace(/([一二三四五六七八九〇零]{3,4})年/g, (_, year) =>
      year.replace(/./g, digit => '〇一二三四五六七八九'.indexOf(digit.replace('零', '〇'))) + '年');
  if (/子公司|關係企業|代.{1,20}公告|更正|補充|重編|修正|澄清|召開|預計|預告|擬於|日期|開會|新聞|媒體|差異|附註|更補|重行|應為|自結損益公告|說明會|未通過/.test(title)) return null;
  let kind, period;
  if (row.source === 't51sb10') {
    const match = title.match(/^(\d{3,4})(\d{2})-(?:IFRSs?-?)?(月營業收入(?:資訊)?|月營收(?:資訊)?|營業收入(?:資訊)?|綜合損益表)$/i);
    if (!match) return null;
    kind = match[3] === '綜合損益表' ? 'financial' : 'revenue';
    period = reportedPeriod(kind, yearNumber(match[1]), Number(match[2]), date);
  } else {
    const month = title.match(/(\d{3,4})年度?(\d{1,2})月份?(?:份|之|自結|合併|個別|單月|集團|營業額|及|本公司|國內外|單一)*(?:營收|營業收入)/);
    const quarter = title.match(/(\d{3,4})年度?第?([1-4一二三四])季/);
    const annual = title.match(/(\d{3,4})年(?:年?度)?(?:合併|個體|個別)?(?:財務報告|財報)/);
    if (month) {
      kind = 'revenue';
      period = reportedPeriod(kind, yearNumber(month[1]), Number(month[2]), date);
    } else if ((quarter || annual) && /財務報告|財報/.test(title)
      && (/通過|提報董事會|董事會提報|業經董事會決議/.test(title) || /^公告本公司.+(?:財務報告|財報)[。.]?$/.test(title))) {
      kind = 'financial';
      const q = quarter ? Number(quarter[2]) || '一二三四'.indexOf(quarter[2]) + 1 : 4;
      period = reportedPeriod(kind, yearNumber((quarter ?? annual)[1]), q, date);
    }
  }
  if (!period) return null;
  return { code: String(code), kind, period, date, time: /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(time) ? time : null,
    source: row.source === 't51sb10' ? 't51sb10' : 't05st01' };
}

// MOPS 今日總覽 only gives a clock time. Require the server's Taipei date to
// match this run, and never infer a release date from an OpenAPI 出表日期.
export function todayReports(response, today) {
  const [date, now] = String(response?.datetime).split(' ');
  if (response?.code !== 200 || toDate(date) !== today || !now) return [];
  return response.result.data
    .filter(item => item.time && item.time <= now)
    .map(item => ({ code: item.companyId, title: item.subject, time: item.time, date: today, source: 't51sb10' }));
}

export function buildDisclosures({ previous = [], rows = [], today }) {
  const byCode = {};
  const records = previous.flatMap(snapshot => Object.entries(snapshot?.byCode ?? {})
    .flatMap(([code, entries]) => entries.map(entry => ({ ...entry, code }))));
  for (const record of [...records, ...rows.map(parseDisclosure)]) {
    if (!record || record.date > today || !/^\d{4}$/.test(record.code)) continue;
    const { code, ...event } = record;
    const entries = byCode[code] ??= [];
    const index = entries.findIndex(item => item.kind === event.kind && item.period === event.period);
    if (index < 0) entries.push(event);
    else if (event.date + (event.time ?? '~') < entries[index].date + (entries[index].time ?? '~')) entries[index] = event;
  }
  for (const code in byCode) {
    const sorted = byCode[code].sort((a, b) => b.date.localeCompare(a.date));
    byCode[code] = ['revenue', 'financial'].flatMap(kind => sorted.filter(row => row.kind === kind).slice(0, 8));
  }
  return { byCode };
}

export async function refreshDisclosures({ today, rows, previous, request = fetch }) {
  const missingDatasets = [];
  const reports = await Promise.all(['sii', 'otc'].map(async marketKind => {
    try {
      const response = await request(reportUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Referer: 'https://mops.twse.com.tw/mops/' },
        body: JSON.stringify({ count: '0', marketKind }), signal: AbortSignal.timeout(12000),
      });
      if (!response.ok) throw Error('HTTP ' + response.status);
      const body = await response.json();
      const [date, time] = String(body?.datetime).split(' ');
      if (body?.code !== 200 || toDate(date) !== today || !time || !Array.isArray(body.result?.data)) {
        throw new Error('報表日期或欄位不符');
      }
      return todayReports(body, today);
    } catch (error) {
      missingDatasets.push(marketKind === 'sii' ? '上市公告' : '上櫃公告');
      console.warn('[公告] ' + marketKind + ' 當日報表未取得，保留歷史公告。' + error.message);
      return [];
    }
  }));
  return { ...buildDisclosures({ today, rows: [...(rows ?? []), ...reports.flat()], previous }), missingDatasets };
}
