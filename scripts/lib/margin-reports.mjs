// Both exchanges report balances in trading units (張) for common stocks.
// TWSE repeats the same headers for financing and short sales. Check the
// column layout before mapping either section, especially TPEx's 券賣/券買.
const layouts = {
  TWSE: {
    fields: ['代號', '名稱', '買進', '賣出', '現金償還', '前日餘額', '今日餘額', '次一營業日限額',
      '買進', '賣出', '現券償還', '前日餘額', '今日餘額', '次一營業日限額', '資券互抵', '註記'],
    columns: [0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  },
  TPEx: {
    fields: ['代號', '名稱', '前資餘額(張)', '資買', '資賣', '現償', '資餘額', '資屬證金', '資使用率(%)', '資限額',
      '前券餘額(張)', '券賣', '券買', '券償', '券餘額', '券屬證金', '券使用率(%)', '券限額', '資券相抵(張)', '備註'],
    columns: [0, 3, 4, 5, 2, 6, 9, 12, 11, 13, 10, 14, 17, 18, 19],
  },
};
const keys = ['股票代號', '融資買進', '融資賣出', '融資現金償還', '融資前日餘額', '融資今日餘額', '融資限額',
  '融券買進', '融券賣出', '融券現券償還', '融券前日餘額', '融券今日餘額', '融券限額', '資券互抵', '註記'];

function urlFor(venue, day) {
  if (venue === 'TWSE') {
    return 'https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?selectType=ALL&date=' + day.replaceAll('-', '') + '&response=json';
  }
  const roc = (Number(day.slice(0, 4)) - 1911) + day.slice(4).replaceAll('-', '/');
  return 'https://www.tpex.org.tw/www/zh-tw/margin/balance?date=' + encodeURIComponent(roc) + '&response=json';
}

function parseReport(payload, venue, day) {
  if (String(payload?.date) !== day.replaceAll('-', '')) throw new Error('日期不符或尚未公布');
  const { fields, columns } = layouts[venue];
  const report = payload.tables?.find(t => fields.every((name, i) => t.fields?.[i]?.trim() === name));
  if (!report?.data?.length) throw new Error('欄位不符或無資料');
  const rows = report.data.filter(row => /^[1-9]\d{3}$/.test(String(row[0]).trim())).map(row => ({
    venue,
    date: day,
    ...Object.fromEntries(keys.map((key, i) => [key, row[columns[i]]])),
  }));
  if (!rows.length) throw new Error('無普通股資料');
  return rows;
}

export async function fetchMarginReports({ marketDate, sessions = [], fetchJson }) {
  const dates = [...new Set([marketDate, ...sessions])]
    .filter(day => /^\d{4}-\d{2}-\d{2}$/.test(day) && day <= marketDate)
    .sort().reverse().slice(0, 3);
  const reports = await Promise.all(Object.keys(layouts).map(async venue => {
    const errors = [];
    for (const day of dates) {
      try {
        const rows = parseReport(await fetchJson(urlFor(venue, day)), venue, day);
        return { venue, rows, dataDate: day, errors };
      } catch (error) {
        errors.push(day + ' ' + error.message);
      }
    }
    return { venue, rows: [], dataDate: null, errors };
  }));
  const datesFound = reports.map(r => r.dataDate).filter(Boolean).sort();
  const healthy = reports.every(r => r.dataDate && r.dataDate === marketDate);
  return {
    rows: reports.flatMap(r => r.rows),
    sourceHealth: {
      source: 'twse-tpex-margin',
      status: healthy ? 'healthy' : datesFound.length ? 'partial' : 'unavailable',
      dataDate: datesFound[0] ?? null,
      requestedMarketDate: marketDate,
      venues: reports.map(({ venue, rows, dataDate, errors }) => ({ venue, count: rows.length, dataDate, errors })),
    },
  };
}
