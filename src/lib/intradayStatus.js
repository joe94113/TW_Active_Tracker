const haltSources = {
  twse: ['證交所暫停交易公告', 'https://openapi.twse.com.tw/v1/exchangeReport/TWTAWU'],
  tpex: ['櫃買中心暫停及恢復交易公告', 'https://www.tpex.org.tw/openapi/v1/tpex_spendi_history'],
  tpexMode: ['櫃買中心停止交易資訊', 'https://www.tpex.org.tw/openapi/v1/tpex_cmode'],
};

export function resolveIntradayStatus({ detail, market, report, snapshot }) {
  const series = detail?.盤中走勢;
  const live = snapshot?.code === detail?.code && snapshot?.lastPrice > 0 ? snapshot : null;
  const date = [market?.即時狀態?.marketDate, market?.盤後資料日期, market?.資料日期,
    detail?.priceDate, live?.marketDate, series?.marketDate].filter(Boolean).sort().at(-1);
  const status = date && report?.marketDate === date ? report.byCode?.[detail?.code] : null;
  const dayStart = Date.parse(date + 'T00:00:00+08:00') / 1000;
  const points = series?.marketDate === date ? (series?.points ?? []).filter(point =>
    point?.price > 0 && point.timestamp >= dayStart && point.timestamp < dayStart + 86400) : [];
  if (points.length) return { state: 'ready', date, series: { ...series, points } };

  if (status?.state === 'halt' && Object.hasOwn(haltSources, status.source)) {
    const [label, url] = haltSources[status.source];
    return {
      state: 'halt', date, label, url,
      title: status.source === 'tpexMode' ? '公告停止交易' : '公告暫停交易',
      message: status.end ? '公告列示恢復交易日為 ' + status.end + '。' : '該日列入官方停牌公告，請依交易所最新公告確認復牌時間。',
    };
  }
  if (status?.state === 'noTrades' && status.source === 'mis' && live?.marketDate !== date) {
    return {
      state: 'noTrades', date, title: '整股尚無成交',
      message: (status.time ? '截至 ' + status.time + '，' : '') + '整股成交量為 0 張，沒有可繪製的分時成交價。',
      label: '證交所基本市況報導', url: 'https://mis.twse.com.tw/stock/index.jsp',
    };
  }
  if (detail?.limitedCoverage) {
    return { state: 'limited', date, title: '僅提供盤後行情', message: '這檔股票尚未納入分時追蹤。' };
  }
  return {
    state: 'unavailable', date, title: '暫時無法取得分時資料',
    message: '目前沒有可核對的當日分時行情，無法據此判定是否成交或停牌。',
  };
}
