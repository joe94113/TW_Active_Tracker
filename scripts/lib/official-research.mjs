const feeds = {
  twse: 'https://openapi.twse.com.tw/v1/opendata/t187ap04_L',
  tpex: 'https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap04_O',
};
export function isoROC(raw) {
  const digits = String(raw).replace(/\D/g, '');
  if (!/^\d{7,8}$/.test(digits)) return null;
  const date = (digits.length === 7 ? Number(digits.slice(0, 3)) + 1911 : digits.slice(0, 4)) + '-' + digits.slice(-4, -2) + '-' + digits.slice(-2);
  return Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date) ? date : null;
}
export function normalizeRelease(row, venue) {
  const code = String(row.公司代號 ?? row.SecuritiesCompanyCode ?? '').trim();
  const name = row.公司名稱 ?? row.CompanyName;
  const date = isoROC(row.發言日期);
  const digits = String(row.發言時間 ?? '').replace(/\D/g, '').padStart(6, '0');
  const title = String(row.主旨 ?? row['主旨 '] ?? '').trim().replace(/\s+/g,' ');
  if (!/^\d{4}$/.test(code) || !date || !title || !/^(?:[01]\d|2[0-3])[0-5]\d[0-5]\d$/.test(digits)) return null;
  const time = digits.match(/../g).join(':');
  return { code, date, name, time, title, url: feeds[venue] };
}

export async function fetchReleases(fetchJson) {
  const rows = [], errors = [], dates = [];
  await Promise.all(Object.entries(feeds).map(async ([venue,url]) => {
    try {
      const data = await fetchJson(url);
      const valid = data.map(row => normalizeRelease(row, venue)).filter(Boolean);
      if (!valid.length) throw new Error('沒有可辨識的公告');
      rows.push(...valid);
      dates.push(valid.map(r => r.date).sort().at(-1));
    } catch (error) { errors.push(venue); }
  }));
  return { rows, health: {source:'TWSE / TPEx',dataDate:dates.sort()[0],status:errors.length ? rows.length ? 'partial' : 'unavailable' : 'healthy',missingDatasets:errors,count:rows.length} };
}

export function collectResearch(rows, asOf) {
  const unique = new Map();
  const rules = {
    orders: /得標|接單|接獲.{0,12}訂單|獲.{0,6}訂單|簽(?:訂|署).{0,30}(?:供貨|銷售|承攬|營造|工程|採購|合作|授權|經銷)|新客戶|供應合約|長約/,
    trend: /產能|擴建|擴廠|量產|新廠|新產線|建廠|營運展望|新藥.{0,16}(?:核准|上市)|臨床試驗|策略聯盟/,
    outlook: /財務預測|獲利預估|自結.{0,15}(?:獲利|損益|盈餘)|上修.{0,16}(?:獲利|財測|盈餘)/,
  };
  for (const row of rows) {
    if (!/^\d{4}$/.test(row?.code) || !row.title || !isoROC(row.date) || row.date > asOf || Date.parse(asOf) - Date.parse(row.date) > 180 * 86400000) continue;
    for (const [key, rule] of Object.entries(rules)) {
      if (!rule.test(row.title)) continue;
      const id = [row.code,row.date,row.title,key].join('/');
      // The portal links to its historical search. A contract title alone does
      // not say who the supplier is, whether a contract is new or its value.
      unique.set(id, { code:row.code, key, date:row.date, title:row.title.slice(0,180), url:'https://mops.twse.com.tw/mops/#/web/t05st01' });
    }
  }
  return [...unique.values()].sort((a,b) => b.date.localeCompare(a.date) || a.code.localeCompare(b.code));
}

export function parseAdjustments(table, venue, start, end) {
  const list = [], fields = table?.fields ?? [];
  const [day, ticker, previous, reference] = [
    venue === 'twse' ? '資料日期' : '除權息日期',venue === 'twse' ? '股票代號' : '代號','除權息前收盤價','除權息參考價',
  ].map(key => fields.indexOf(key));
  if ([day,ticker,previous,reference].includes(-1) || !Array.isArray(table.data)) throw new Error('除權息欄位不完整');
  for (const r of table.data) {
    const code = String(r[ticker]).trim();
    const date = isoROC(r[day]);
    const price = i => Number(String(r[i]).replaceAll(',', ''));
    if (!/^[1-9]\d{3}$/.test(code) || !date || date < start || date > end) continue;
    if (!(price(previous)>0 && price(reference)>0)) throw new Error('除權息價格無效');
    list.push([code,date,price(previous)/price(reference)]);
  }
  if (!list.length) throw new Error('除權息查無資料');
  return list;
}

export async function loadAdjustments(start, end, fetchJson) {
  const raw = day => day.replaceAll('-','');
  const roc = day => encodeURIComponent((Number(day.slice(0,4))-1911) + day.slice(4).replaceAll('-','/'));
  const [twse,tpex] = await Promise.all([
    fetchJson('https://www.twse.com.tw/rwd/zh/exRight/TWT49U?response=json&startDate='+raw(start)+'&endDate='+raw(end)),
    fetchJson('https://www.tpex.org.tw/www/zh-tw/bulletin/exDailyQ?startDate='+roc(start)+'&endDate='+roc(end)+'&id=&response=json'),
  ]);
  const rows = [...parseAdjustments(twse,'twse',start,end), ...parseAdjustments(tpex?.tables?.[0],'tpex',start,end)];
  return { start, end, rows };
}

// Nightly incremental backfill. The daily official feeds still cover all issuers.
export async function backfillReleases({ stocks, scanned = {}, today, request = fetch, limit = 12 }) {
  const rows = [];
  const remaining = stocks.filter(stock => /^\d{4}$/.test(stock.code) &&
    (!scanned[stock.code] || Date.parse(today) - Date.parse(scanned[stock.code]) >= 30));
  const rank = stock => stock.confirmed ? 3 : stock.breakout ? 2 : stock.early ? 1 : 0;
  const queue = remaining.sort((a,b) => rank(b) - rank(a) || b.score - a.score).slice(0,limit);
  for (const {code:companyId} of queue) {
    try {
      const r = await request('https://mops.twse.com.tw/mops/api/t05st01', {
        method:'POST', signal:AbortSignal.timeout(6500),
        headers:{'Content-Type':'application/json',Referer:'https://mops.twse.com.tw/mops/'},
        body:JSON.stringify({companyId,year:String(Number(today.slice(0,4))-1911),month:'all',firstDay:'',lastDay:''}),
      });
      if (!r.ok) break;
      const payload = await r.json();
      if (payload.code !== 200 || !Array.isArray(payload.result?.data)) break;
      for (const [code,name,raw,time,title] of payload.result.data) {
        const date = isoROC(raw);
        if (code === companyId && date && date <= today && title) rows.push({code,name,date,time,title});
      }
      scanned[companyId] = today;
    } catch { break; }
    if (queue.length > 1) await new Promise(resolve => setTimeout(resolve, 950));
  }
  return { rows, scanned };
}
