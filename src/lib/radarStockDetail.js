import { buildIndicatorRows, calculateWindowReturn, defaultIndicatorSettings } from './technicalAnalysis.js';

export function radarStockDetail(index, series) {
  const quoteDate = index.priceDate;
  const tuples = series?.marketDate === quoteDate ? series.byCode?.[index.code] ?? [] : [];
  const rows = tuples.filter(([day]) => day <= quoteDate)
    .map(([date, open, high, low, close, volume, turnover], i, list) => {
      const previous = list[i - 1]?.[4];
      return {
        date, open, high, low, close, volume, turnover,
        change: previous ? close - previous : null,
        changePercent: previous ? (close / previous - 1) * 100 : null,
      };
    });
  // Never attach the last stale candle to a quote from a different session.
  const bars = rows.at(-1)?.date === quoteDate ? buildIndicatorRows(rows) : [];
  const last = bars.at(-1);
  const valuation = [index.peRatio, index.dividendYield, index.pbRatio].some(Number.isFinite)
    ? { 本益比: index.peRatio, 殖利率: index.dividendYield, 股價淨值比: index.pbRatio } : null;
  return {
    code: index.code, name: index.name, kind: 'stock', limitedCoverage: true,
    generatedAt: index.generatedAt, priceDate: quoteDate, indicatorSettings: defaultIndicatorSettings,
    資料來源: ['上市櫃盤後行情'], 歷史資料: bars, 最新指標: last ?? {},
    最新摘要: {
      close: last?.close ?? index.close, change: last?.change ?? index.change,
      changePercent: last?.changePercent ?? index.changePercent, volume: last?.volume ?? index.volume,
      return20: calculateWindowReturn(bars, 20), return60: calculateWindowReturn(bars, 60),
    },
    technicalSignals: [], 觀察摘要: [], 公司概況: { 產業名稱: index.industryName }, 評價面: valuation,
  };
}
