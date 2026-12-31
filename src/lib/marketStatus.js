import { getDataFreshnessStatus } from './dataFreshness.js';

const labels = {
  market: '市場行情', etf: '主動式 ETF', financial: '財務報表', margin: '融資融券',
  institutional: '三大法人', futures: '期貨法人', brokerBranches: '勝率分點', tdcc: '股權分散',
  potential: '潛力股', releases: '重大訊息', highDividend: '高股息持股', disclosures: '公告日期',
};
const displaySources = {
  'twse-tpex-market-data':'證交所、櫃買中心', 'official-providers':'各投信官網',
  'twse-tpex-openapi':'證交所、櫃買中心', 'twse-tpex-margin':'上市、上櫃融資融券表',
  'twse-tpex-daily-reports':'上市、上櫃法人日報', 'taifex-openapi':'期交所 OpenAPI',
  'taifex-institution-download':'期交所下載報表', 'histock-single-day':'HiStock 單日買賣超',
  'tdcc-open-data':'集保結算所', 'deployed-cache':'前次網站紀錄', 'TWSE / TPEx':'證交所、櫃買中心',
};
const daily = new Set(['margin','institutional','futures','brokerBranches','potential']);
export function describeSources(manifest) {
  const health = manifest?.sourceHealth ?? {};
  return Object.entries(health).map(([key, item]) => {
    const date = item?.dataDate || (key === 'etf' ? manifest.latestDisclosureDate : null);
    const behind = daily.has(key) && date && date < health.market?.dataDate;
    const status = behind ? 'stale' : item?.status || 'unavailable';
    const details = [...(item?.staleCodes ?? []).map(code => code + ' 沿用前次'), ...(item?.missingDatasets ?? []), ...(item?.partialDates ?? []).map(row => row.date ?? row)];
    return {
      key, label: labels[key] || key, date, status, source: displaySources[item?.source] || item?.source || '', lastSuccessAt: item?.lastSuccessAt,
      note: details.length ? details.join('、') : behind ? '等待 ' + health.market.dataDate + ' 資料'
        : key === 'disclosures' && item.count ? '共 ' + item.count + ' 檔有可核對的公告' : '',
      text: ({ healthy: '已取得', partial:'部分缺漏', stale:'沿用前次', unavailable:'尚未取得' })[status] ?? '待確認',
    };
  });
}

export function marketStatus(manifest, date, now) {
  const base = getDataFreshnessStatus({ generatedAt:manifest?.generatedAt, marketDate:date, now });
  const issues = describeSources(manifest).filter(r => r.status !== 'healthy');
  const taipei = new Date(now.getTime() + 8 * 3600_000);
  const minute = taipei.getUTCHours() * 60 + taipei.getUTCMinutes();
  const delay = now.getTime() - Date.parse(manifest?.generatedAt);
  const overdue = taipei.getUTCDay() % 6 !== 0 && minute >= 9 * 60 + 45 && minute <= 13 * 60 + 30
    && delay > 45 * 60_000 && date === taipei.toISOString().slice(0,10);
  if (!base.isStale && (issues.length || overdue)) {
    return { ...base, isWarning:true, label:overdue ? '盤中更新延遲' : '部分資料待更新', tone:'warning',
      reason: [overdue && '行情超過 45 分鐘未更新', ...issues.slice(0, 2).map(x => x.label + (x.date ? ' ' + x.date.slice(5).replace('-','/') : ' ' + x.text)), issues.length > 2 && '另 ' + (issues.length - 2) + ' 項'].filter(Boolean).join(' · ') };
  }
  return base;
}
