import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { rename, unlink } from 'node:fs/promises';
import { readdir } from 'node:fs/promises';
import { getCathayPortfolio, getYuantaPortfolio, hasDatedPortfolio, previousWeekday, usableDatedPortfolio } from './lib/active-etf-portfolios.mjs';
import * as XLSX from 'xlsx';
import { fetchFhWorkbook, isFhWorkbook } from './lib/fh-etf.mjs';
import { refreshDisclosures } from './lib/event-disclosures.mjs';
import { fetchCapitalPortfolio, isCapitalPortfolio } from './lib/capital-etf.mjs';
import { dividendCategory, loadDividendPortfolios, validDividendPortfolio } from './lib/high-dividend-etfs.mjs';
import {
  buildIndicatorRows,
  buildTechnicalSignalSummary,
  calculateWindowReturn,
  defaultIndicatorSettings,
  summarizeSignalTitles,
} from '../src/lib/technicalAnalysis.js';
import {
  buildStockSelectionSignals,
  createStockSelectionSignalDataset,
} from '../src/lib/stockSelectionSignals.js';
import { decodeHtmlEntities, extractNewsKeywords, stripHtml } from '../src/lib/newsKeywords.js';
import { extractForeignTargetPriceSummary } from '../src/lib/analystTargets.js';
import { computeDailyTradeValue, classifyLiquidity } from '../src/lib/liquidity.js';
import { buildIndustryValuationIndex, computeIndustryValuation } from '../src/lib/industryValuation.js';
import { scoreVolumeQuality } from '../src/lib/volumeQuality.js';
import { detectPatterns } from '../src/lib/patternDetection.js';
import { aggregateSignalConfidence } from '../src/lib/signalConfidence.js';
import { getMarginSurge } from '../src/lib/stockHealth.js';
import { fetchMarginReports } from './lib/margin-reports.mjs';
import { buildThemeRadar, TOPIC_DEFINITIONS } from './lib/theme-radar.mjs';
import { buildThemeHistorySnapshot, mergeThemeHistory } from './lib/theme-history.mjs';
import { mergeRadarReplayHistory } from './lib/radar-replay.mjs';
import { mergeBrokerBranchHistory } from './lib/broker-branch-history.mjs';
import { buildGlobalMarketsDashboard, GLOBAL_MARKET_SYMBOLS } from './lib/global-markets.mjs';
import { buildSelectionRadar } from './lib/selection-radar.mjs';
import { buildEntryRadar } from './lib/entry-radar.mjs';
import { fetchReleases, collectResearch, backfillReleases } from './lib/official-research.mjs';
import { makeInstitutionalCache, readInstitutionalDay } from './lib/institutional-cache.mjs';
import { recordSourceChecks, mergeStored, markGaps, compactSearch, scanSummary, recoverMarketDays } from './lib/market-audit.mjs';
import { closedBenchmark, refreshPotentialRadar } from './lib/potential-pipeline.mjs';
import { refreshSerenityIfNeeded, usableSerenity } from './lib/serenity-refresh.mjs';
import { misTradePrice } from '../src/lib/misTrade.js';
import { fetchIntradayStatus } from './lib/intraday-status.mjs';
import { buildWatchGroups } from './lib/watch-groups.mjs';
import { refreshBrokerBranchDay } from './lib/broker-branch-daily.mjs';
import { createResilientRequester } from './lib/resilient-request.mjs';
import { createDeployedCacheReader } from './lib/deployed-cache.mjs';
import {
  fetchMegaProviderData,
  fetchTaishinProviderData,
} from './lib/etf-provider-sources.mjs';
import {
  getUsableCachedSnapshot,
  requireCurrentOrPastSnapshotDate,
  selectCacheFallback,
} from './lib/etf-snapshot-policy.mjs';
import {
  getFuturesSnapshotInstitutionIssues,
  hasCompleteFuturesSnapshot,
  hasCompleteFuturesInstitutionData,
} from './lib/futures-quality.mjs';
import { parseTaifexInstitutions } from './lib/taifex-institutions.mjs';
import {
  buildEarningsCalendar,
  buildProductEvents,
  buildInsiderHoldings,
  buildSignalConfidenceStats,
} from './lib/aux-datasets.mjs';

const 根目錄 = process.cwd();
const 資料目錄 = path.join(根目錄, 'public', 'data');
const ETF資料目錄 = path.join(資料目錄, 'etfs');
const 個股新聞資料目錄 = path.join(資料目錄, 'stocks', 'news');
const 題材資料目錄 = path.join(資料目錄, 'topics');
const 選股雷達資料目錄 = path.join(資料目錄, 'radar');
const 市場資料目錄 = path.join(資料目錄, 'markets');
const 已部署站台網址 = 'https://joe94113.github.io/TW_Active_Tracker/';
const RECENT_NEWS_WINDOW_DAYS = 7;
const 使用者代理 =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36';
const 台北日期格式器 = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const 台北時間格式器 = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});
const 預設請求逾時毫秒 = 20000;
const 預設請求重試次數 = 3;
const 韌性請求 = createResilientRequester({
  hostPolicies: {
    'openapi.twse.com.tw': { concurrency: 2, minIntervalMs: 250, jitterMs: 150 },
    'www.twse.com.tw': { concurrency: 1, minIntervalMs: 350, jitterMs: 200 },
    'mis.twse.com.tw': { concurrency: 1, minIntervalMs: 300, jitterMs: 150 },
    'www.tpex.org.tw': { concurrency: 2, minIntervalMs: 300, jitterMs: 200 },
    'openapi.taifex.com.tw': { concurrency: 1, minIntervalMs: 350, jitterMs: 150 },
    'www.taifex.com.tw': { concurrency: 1, minIntervalMs: 600, jitterMs: 250 },
    'opendata.tdcc.com.tw': { concurrency: 1, minIntervalMs: 250, jitterMs: 100 },
    'joe94113.github.io': { concurrency: 6, minIntervalMs: 20, jitterMs: 20 },
    'r.jina.ai': { concurrency: 1, minIntervalMs: 1000, jitterMs: 250 },
  },
});
const 高股息ETF關鍵字 = ['高息', '高股息', '入息', '收益', '豐收', '鑫收'];
const 主動ETF單股一般上限 = 10;
const 主動ETF單股接近一般上限線 = 8;
const 主動ETF單股總曝險提醒線 = 20;
const 主動ETF股票加債券總曝險上限 = 25;
const 主動ETF上限貼近容差 = 0.5;

function createEtfConfig({
  code,
  fullName,
  provider,
  providerLabel,
  sourceName,
  sourceUrl,
  trackingStatus,
  providerConfig = {},
}) {
  return {
    code,
    name: fullName.replace('主動式交易所交易基金', '').trim(),
    fullName,
    provider,
    providerLabel,
    sourceName,
    sourceUrl,
    trackingStatus,
    providerConfig,
  };
}

const 追蹤ETF清單 = [
  createEtfConfig({
    code: '00980A',
    fullName: '主動野村臺灣優選主動式交易所交易基金',
    provider: 'nomura',
    providerLabel: '野村投信',
    sourceName: '野村投信 ETF 官方持股資料',
    sourceUrl: 'https://www.nomurafunds.com.tw/ETFWEB/product-description?fundNo=00980A',
    trackingStatus: '已串接',
  }),
  createEtfConfig({
    code: '00982A',
    fullName: '主動群益台灣強棒主動式交易所交易基金',
    provider: 'capital',
    providerLabel: '群益投信',
    sourceName: '群益投信 ETF 官方持股資料',
    sourceUrl: 'https://www.capitalfund.com.tw/etf/product/detail/399/portfolio',
    trackingStatus: '已串接',
  }),
  createEtfConfig({
    code: '00981A',
    fullName: '主動統一台股增長主動式交易所交易基金',
    provider: 'unity',
    providerLabel: '統一投信',
    sourceName: '統一投信 ETF 官方資料頁',
    sourceUrl: 'https://www.ezmoney.com.tw/ETF/Fund/Info?FundCode=49YTW',
    trackingStatus: '已串接',
    providerConfig: {
      fundCode: '49YTW',
    },
  }),
  createEtfConfig({
    code: '00403A',
    fullName: '主動統一台股升級50主動式交易所交易基金',
    provider: 'unity',
    providerLabel: '統一投信',
    sourceName: '統一投信 ETF 官方資料頁',
    sourceUrl: 'https://www.ezmoney.com.tw/ETF/Fund/Info?FundCode=63YTW',
    trackingStatus: '已串接',
    providerConfig: {
      fundCode: '63YTW',
    },
  }),
  createEtfConfig({
    code: '00407A',
    fullName: '主動凱基台灣主動式交易所交易基金',
    provider: 'kgi',
    providerLabel: '凱基投信',
    sourceName: '凱基投信 ETF 官方申購買回清單',
    sourceUrl: 'https://www.kgifund.com.tw/Fund/RedemptionList?fundNo=J024',
    trackingStatus: '已串接',
    providerConfig: {
      fundId: 'J024',
    },
  }),
  createEtfConfig({
    code: '00983A',
    fullName: '主動中信ARK創新主動式交易所交易基金',
    provider: 'ctbc',
    providerLabel: '中信投信',
    sourceName: '中信投信 ETF 官方持股資料',
    sourceUrl: 'https://www.ctbcinvestments.com.tw/CTWEB/Content/ETF/pcd.aspx?ETF_ID=00983A',
    trackingStatus: '已串接',
  }),
  createEtfConfig({
    code: '00984A',
    fullName: '主動安聯台灣高息主動式交易所交易基金',
    provider: 'allianz',
    providerLabel: '安聯投信',
    sourceName: '安聯 ETF 官方 API',
    sourceUrl: 'https://etf.allianzgi.com.tw/tw/00984A',
    trackingStatus: '已串接',
    providerConfig: {
      fundNo: 'E0001',
    },
  }),
  createEtfConfig({
    code: '00985A',
    fullName: '主動野村台灣50主動式交易所交易基金',
    provider: 'nomura',
    providerLabel: '野村投信',
    sourceName: '野村投信 ETF 官方持股資料',
    sourceUrl: 'https://www.nomurafunds.com.tw/ETFWEB/product-description?fundNo=00985A',
    trackingStatus: '已串接',
  }),
  createEtfConfig({
    code: '00986A',
    fullName: '主動台新龍頭成長主動式交易所交易基金',
    provider: 'taishin',
    providerLabel: '台新投信',
    sourceName: '台新投信 ETF 官方持股資料',
    sourceUrl: 'https://www.tsit.com.tw/ETF/Home/ETFSeriesDetail/00986A',
    trackingStatus: '已串接',
  }),
  createEtfConfig({
    code: '00982D',
    fullName: '主動富邦動態入息主動式交易所交易基金',
    provider: 'fubon',
    providerLabel: '富邦投信',
    sourceName: '富邦投信 ETF 官方資產頁',
    sourceUrl: 'https://websys.fsit.com.tw/FubonETF/Fund/Assets.aspx?stkId=00982D',
    trackingStatus: '已串接',
  }),
  createEtfConfig({
    code: '00983D',
    fullName: '主動富邦複合收益主動式交易所交易基金',
    provider: 'fubon',
    providerLabel: '富邦投信',
    sourceName: '富邦投信 ETF 官方資產頁',
    sourceUrl: 'https://websys.fsit.com.tw/FubonETF/Fund/Assets.aspx?stkId=00983D',
    trackingStatus: '已串接',
  }),
  createEtfConfig({
    code: '00989A',
    fullName: '主動摩根美國科技主動式交易所交易基金',
    provider: 'jpm',
    providerLabel: '摩根投信',
    sourceName: '摩根投信 ETF 官方估值檔案',
    sourceUrl: 'https://am.jpmorgan.com/tw/zh/asset-management/twetf/products/jpmorgan-taiwan-u-s-tech-leaders-active-etf-tw00000989a5',
    trackingStatus: '已串接',
    providerConfig: {
      xlsxUrl:
        'https://am.jpmorgan.com/content/dam/jpm-am-aem/asiapacific/tw/zh/regulatory/etf-supplement/jpm_apac_tw_etf_pcf_updates_00989A_TW00000989A5.xlsx',
    },
  }),
  createEtfConfig({
    code: '00988A',
    fullName: '主動統一全球創新主動式交易所交易基金',
    provider: 'unity',
    providerLabel: '統一投信',
    sourceName: '統一投信 ETF 官方資料頁',
    sourceUrl: 'https://www.ezmoney.com.tw/ETF/Fund/Info?FundCode=61YTW',
    trackingStatus: '已串接',
    providerConfig: {
      fundCode: '61YTW',
    },
  }),
  createEtfConfig({
    code: '00991A',
    fullName: '主動復華未來50主動式交易所交易基金',
    provider: 'fh',
    providerLabel: '復華投信',
    sourceName: '復華投信 ETF 官方持股資料',
    sourceUrl: 'https://www.fhtrust.com.tw/ETF/etf_detail/ETF23',
    trackingStatus: '已串接',
  }),
  createEtfConfig({
    code: '00990A',
    fullName: '主動元大AI新經濟主動式交易所交易基金',
    provider: 'yuanta',
    providerLabel: '元大投信',
    sourceName: '元大投信 ETF 官方持股資料',
    sourceUrl: 'https://www.yuantaetfs.com/product/detail/00990A/ratio',
    trackingStatus: '已串接',
  }),
  createEtfConfig({
    code: '00987A',
    fullName: '主動台新優勢成長主動式交易所交易基金',
    provider: 'taishin',
    providerLabel: '台新投信',
    sourceName: '台新投信 ETF 官方持股資料',
    sourceUrl: 'https://www.tsit.com.tw/ETF/Home/ETFSeriesDetail/00987A',
    trackingStatus: '已串接',
  }),
  createEtfConfig({
    code: '00992A',
    fullName: '主動群益科技創新主動式交易所交易基金',
    provider: 'capital',
    providerLabel: '群益投信',
    sourceName: '群益投信 ETF 官方持股資料',
    sourceUrl: 'https://www.capitalfund.com.tw/etf/product/detail/500/portfolio',
    trackingStatus: '已串接',
  }),
  createEtfConfig({
    code: '00994A',
    fullName: '主動第一金台股優主動式交易所交易基金',
    provider: 'first',
    providerLabel: '第一金投信',
    sourceName: '第一金投信 ETF 官方持股 API',
    sourceUrl: 'https://www.fsitc.com.tw/FundDetail.aspx?ID=150',
    trackingStatus: '已串接',
    providerConfig: {
      fundApiId: '182',
    },
  }),
  createEtfConfig({
    code: '00995A',
    fullName: '主動中信台灣卓越主動式交易所交易基金',
    provider: 'ctbc',
    providerLabel: '中信投信',
    sourceName: '中信投信 ETF 官方持股資料',
    sourceUrl: 'https://www.ctbcinvestments.com.tw/CTWEB/Content/ETF/pcd.aspx?ETF_ID=00995A',
    trackingStatus: '已串接',
  }),
  createEtfConfig({
    code: '00993A',
    fullName: '主動安聯台灣主動式交易所交易基金',
    provider: 'allianz',
    providerLabel: '安聯投信',
    sourceName: '安聯 ETF 官方 API',
    sourceUrl: 'https://etf.allianzgi.com.tw/tw/00993A',
    trackingStatus: '已串接',
    providerConfig: {
      fundNo: 'E0002',
    },
  }),
  createEtfConfig({
    code: '00984D',
    fullName: '主動聯博全球非投主動式交易所交易基金',
    provider: 'ab',
    providerLabel: '聯博投信',
    sourceName: '聯博 ETF 官方 API',
    sourceUrl: 'https://www.abfunds.com.tw/zh-tw/funds/etf/active/fixed-income/abitl-select-global-high-yield-active-etf.-.TW00000984D0.html',
    trackingStatus: '已串接',
    providerConfig: {
      shareClassId: 'TW00000984D0',
    },
  }),
  createEtfConfig({
    code: '00996A',
    fullName: '主動兆豐台灣豐收主動式交易所交易基金',
    provider: 'mega',
    providerLabel: '兆豐投信',
    sourceName: '兆豐投信 ETF 官方持股資料',
    sourceUrl: 'https://www.megafunds.com.tw/MEGA/etf/etf_product.aspx?id=23',
    trackingStatus: '已串接',
  }),
  createEtfConfig({
    code: '00400A',
    fullName: '主動國泰動能高息主動式交易所交易基金',
    provider: 'cathay',
    providerLabel: '國泰投信',
    sourceName: '國泰投信 ETF 官方 API',
    sourceUrl: 'https://www.cathaysite.com.tw/ETF/00400A',
    trackingStatus: '已串接',
    providerConfig: {
      fundCode: 'EA',
    },
  }),
  createEtfConfig({
    code: '00401A',
    fullName: '主動摩根台灣鑫收主動式交易所交易基金',
    provider: 'jpm',
    providerLabel: '摩根投信',
    sourceName: '摩根投信 ETF 官方估值檔案',
    sourceUrl: 'https://am.jpmorgan.com/tw/zh/asset-management/twetf/products/jpmorgan-taiwan-taiwan-equity-high-income-active-etf-tw00000401a1',
    trackingStatus: '已串接',
    providerConfig: {
      xlsxUrl:
        'https://am.jpmorgan.com/content/dam/jpm-am-aem/asiapacific/tw/zh/regulatory/etf-supplement/jpm_apac_tw_etf_pcf_updates_00401A_TW00000401A1.xlsx',
    },
  }),
  createEtfConfig({
    code: '00997A',
    fullName: '主動群益美國增長主動式交易所交易基金',
    provider: 'capital',
    providerLabel: '群益投信',
    sourceName: '群益投信 ETF 官方持股資料',
    sourceUrl: 'https://www.capitalfund.com.tw/etf/product/detail/502/portfolio',
    trackingStatus: '已串接',
  }),
];

const 上市公司綜合損益端點 = [
  {
    類別: '一般業',
    url: 'https://openapi.twse.com.tw/v1/opendata/t187ap06_L_ci',
  },
  {
    類別: '金融業',
    url: 'https://openapi.twse.com.tw/v1/opendata/t187ap06_L_basi',
  },
  {
    類別: '證券期貨業',
    url: 'https://openapi.twse.com.tw/v1/opendata/t187ap06_L_bd',
  },
  {
    類別: '金控業',
    url: 'https://openapi.twse.com.tw/v1/opendata/t187ap06_L_fh',
  },
  {
    類別: '保險業',
    url: 'https://openapi.twse.com.tw/v1/opendata/t187ap06_L_ins',
  },
  {
    類別: '異業',
    url: 'https://openapi.twse.com.tw/v1/opendata/t187ap06_L_mim',
  },
];

const 上市公司資產負債端點 = [
  {
    類別: '一般業',
    url: 'https://openapi.twse.com.tw/v1/opendata/t187ap07_L_ci',
  },
  {
    類別: '金融業',
    url: 'https://openapi.twse.com.tw/v1/opendata/t187ap07_L_basi',
  },
  {
    類別: '證券期貨業',
    url: 'https://openapi.twse.com.tw/v1/opendata/t187ap07_L_bd',
  },
  {
    類別: '金控業',
    url: 'https://openapi.twse.com.tw/v1/opendata/t187ap07_L_fh',
  },
  {
    類別: '保險業',
    url: 'https://openapi.twse.com.tw/v1/opendata/t187ap07_L_ins',
  },
  {
    類別: '異業',
    url: 'https://openapi.twse.com.tw/v1/opendata/t187ap07_L_mim',
  },
];

function getCurrentIso(date = new Date()) {
  return date.toISOString();
}

function normalizeDate(value) {
  const text = String(value ?? '').trim().replaceAll('/', '-');
  if (/^\d{8}$/.test(text)) {
    return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
  }
  if (/^\d{2}-\d{2}-\d{4}$/.test(text)) {
    return `${text.slice(6, 10)}-${text.slice(0, 2)}-${text.slice(3, 5)}`;
  }
  return text.replace(/[T\s].+$/, '');
}

function normalizeYearMonth(value) {
  const text = String(value ?? '').trim().replaceAll('/', '-');
  if (!text) return null;

  if (/^\d{5}$/.test(text)) {
    return `${Number(text.slice(0, 3)) + 1911}-${text.slice(3, 5)}`;
  }

  if (/^\d{6}$/.test(text)) {
    return `${text.slice(0, 4)}-${text.slice(4, 6)}`;
  }

  return text;
}

function toNumber(value) {
  if (value === null || value === undefined) return null;
  const cleaned = String(value).replace(/,/g, '').replace(/[^\d.+-]/g, '');
  if (!cleaned || cleaned === '-') return null;
  const result = Number(cleaned);
  return Number.isFinite(result) ? result : null;
}

function compactText(value) {
  return String(value ?? '').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

function pickFirstField(row, 欄位清單) {
  for (const 欄位 of 欄位清單) {
    const value = row?.[欄位];

    if (value === null || value === undefined) {
      continue;
    }

    if (typeof value === 'string' && !value.trim()) {
      continue;
    }

    return value;
  }

  return null;
}

function pickFirstText(row, 欄位清單) {
  const value = pickFirstField(row, 欄位清單);
  return value === null ? null : compactText(value);
}

function pickFirstNumber(row, 欄位清單) {
  const value = pickFirstField(row, 欄位清單);
  return value === null ? null : toNumber(value);
}

function isTaiwanStockCode(code) {
  return /^[1-9]\d{3}$/.test(String(code ?? '').trim());
}

function isEtfHoldingCode(code) {
  const text = compactText(code);

  if (!text) return false;
  if (isTaiwanStockCode(text)) return true;

  return /^[A-Z0-9][A-Z0-9./-]{0,15}(?:\s+[A-Z]{2,3})?$/.test(text);
}

function sortHoldings(items) {
  return [...items].sort((left, right) => (right.weight ?? 0) - (left.weight ?? 0) || (right.shares ?? 0) - (left.shares ?? 0));
}

function summarizeDiff(diff) {
  return {
    comparisonReady: Boolean(diff.fromDisclosureDate),
    addedCount: diff.added.length,
    removedCount: diff.removed.length,
    increasedCount: diff.increased.length,
    decreasedCount: diff.decreased.length,
    totalChangeCount:
      diff.added.length +
      diff.removed.length +
      diff.increased.length +
      diff.decreased.length,
  };
}

function createHoldingDiff(previousSnapshot, currentSnapshot) {
  const 舊持股 = new Map((previousSnapshot?.holdings ?? []).map((item) => [item.code, item]));
  const 新持股 = new Map((currentSnapshot.holdings ?? []).map((item) => [item.code, item]));

  const diff = {
    code: currentSnapshot.code,
    name: currentSnapshot.name,
    fromDisclosureDate: previousSnapshot?.disclosureDate ?? null,
    toDisclosureDate: currentSnapshot.disclosureDate,
    comparisonReady: Boolean(previousSnapshot?.disclosureDate),
    added: [],
    removed: [],
    increased: [],
    decreased: [],
  };

  if ((currentSnapshot.code === '00991A' || currentSnapshot.provider === 'capital') && !diff.comparisonReady) {
    diff.summary = summarizeDiff(diff);
    return diff;
  }
  for (const item of currentSnapshot.holdings ?? []) {
    const previous = 舊持股.get(item.code);

    if (!previous) {
      diff.added.push({
        code: item.code,
        name: item.name,
        currentShares: item.shares,
        currentWeight: item.weight,
        sharesDelta: item.shares,
        weightDelta: item.weight,
      });
      continue;
    }

    const sharesDelta = (item.shares ?? 0) - (previous.shares ?? 0);
    const weightDelta = (item.weight ?? 0) - (previous.weight ?? 0);

    if (sharesDelta > 0 || (sharesDelta === 0 && weightDelta > 0)) {
      diff.increased.push({
        code: item.code,
        name: item.name,
        previousShares: previous.shares,
        currentShares: item.shares,
        previousWeight: previous.weight,
        currentWeight: item.weight,
        sharesDelta,
        weightDelta,
      });
    } else if (sharesDelta < 0 || (sharesDelta === 0 && weightDelta < 0)) {
      diff.decreased.push({
        code: item.code,
        name: item.name,
        previousShares: previous.shares,
        currentShares: item.shares,
        previousWeight: previous.weight,
        currentWeight: item.weight,
        sharesDelta,
        weightDelta,
      });
    }
  }

  for (const item of previousSnapshot?.holdings ?? []) {
    if (!新持股.has(item.code)) {
      diff.removed.push({
        code: item.code,
        name: item.name,
        previousShares: item.shares,
        previousWeight: item.weight,
        sharesDelta: -(item.shares ?? 0),
        weightDelta: -(item.weight ?? 0),
      });
    }
  }

  const 排序器 = (left, right) => Math.abs(right.weightDelta ?? 0) - Math.abs(left.weightDelta ?? 0);
  diff.added.sort(排序器);
  diff.removed.sort(排序器);
  diff.increased.sort(排序器);
  diff.decreased.sort(排序器);
  diff.summary = summarizeDiff(diff);
  return diff;
}

async function readJsonIfExists(filePath) {
  try {
    const raw = await readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return null;
    }
    if (error instanceof SyntaxError) {
      const raw = await readFile(filePath, 'utf8').catch(() => '');
      if (raw.includes('<<<<<<<') || raw.includes('=======') || raw.includes('>>>>>>>')) {
        console.warn(`[警告] 偵測到 Git 衝突標記，忽略舊 JSON：${filePath}`);
        return null;
      }
    }
    throw error;
  }
}

async function writeJson(filePath, value, indent = 2) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const payload = `${JSON.stringify(value, null, indent)}\n`;
  const tempPath = `${filePath}.tmp`;

  for (let attempt = 1; attempt <= 8; attempt += 1) {
    try {
      await writeFile(tempPath, payload, 'utf8');
      await rename(tempPath, filePath);
      return;
    } catch (error) {
      const code = String(error?.code ?? '').toUpperCase();
      const isRetryable = ['EBUSY', 'EPERM', 'UNKNOWN'].includes(code);

      if (isRetryable) {
        try {
          await rm(filePath, { force: true });
          await rename(tempPath, filePath);
          return;
        } catch {
          // Windows can briefly lock files opened by dev servers or indexers.
        }
      }

      if (isRetryable && attempt === 8) {
        await writeFile(filePath, payload, 'utf8');
        await unlink(tempPath).catch(() => {});
        return;
      }

      if (!isRetryable || attempt === 8) {
        throw error;
      }

      await unlink(tempPath).catch(() => {});
      await delay(250 * attempt);
    }
  }
}

const readDeployedOrLocalJson = createDeployedCacheReader({
  baseUrl: 已部署站台網址,
  defaultTimeoutMs: 預設請求逾時毫秒,
  defaultAttempts: 預設請求重試次數,
  fetchRemoteJson: (url, { relativePath, timeoutMs, attempts }) => requestWithRetry(url, {
    headers: {
      'user-agent': 使用者代理,
      'accept-language': 'zh-TW,zh;q=0.9',
      accept: 'application/json, text/plain, */*',
    },
  }, {
    標籤: `已部署快取 ${relativePath}`,
    逾時毫秒: timeoutMs,
    重試次數: attempts,
    回應類型: 'json',
  }),
  readLocalJson: (relativePath) => readJsonIfExists(path.join(根目錄, 'public', relativePath)),
});

async function fetchHtml(url, limits = {}) {
  const buffer = await requestWithRetry(url, {
    headers: {
      'user-agent': 使用者代理,
      'accept-language': 'zh-TW,zh;q=0.9',
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
  }, {
    標籤: url,
    回應類型: 'array-buffer',
    ...limits,
  });

  const bytes = new Uint8Array(buffer);
  const utf8 = new TextDecoder('utf-8').decode(bytes);
  const big5 = new TextDecoder('big5').decode(bytes);
  const markers = ['condition-date', '基金淨資產價值', '已發行受益權單位總數', '基金資產', '股票', '股票代碼'];
  const score = (text) => markers.reduce((total, marker) => total + (text.includes(marker) ? 1 : 0), 0);

  return score(big5) > score(utf8) ? big5 : utf8;
}

async function fetchText(url, accept = 'text/plain, text/html, application/xml;q=0.9, */*;q=0.8') {
  return requestWithRetry(url, {
    headers: {
      'user-agent': 使用者代理,
      'accept-language': 'zh-TW,zh;q=0.9',
      accept,
    },
  }, {
    標籤: url,
    回應類型: 'text',
  });
}

function cleanTwseFieldText(value) {
  return compactText(decodeHtmlEntities(stripHtml(String(value ?? ''))));
}

function parseTwseChangeDirection(value) {
  const text = cleanTwseFieldText(value);
  if (text.includes('-')) return '-';
  if (text.includes('+')) return '+';
  return '';
}

function tableRowsToObjects(table) {
  const fields = table?.fields ?? [];
  const rows = table?.data ?? [];
  if (!fields.length || !rows.length) return [];
  return rows.map((row) => Object.fromEntries(fields.map((field, index) => [field, row[index]])));
}

function parseAfterTradingStatsRow(rows) {
  const 一般股票 = rows.find((item) => cleanTwseFieldText(item['成交統計']).includes('一般股票')) ?? rows[0] ?? null;
  if (!一般股票) return null;
  return {
    成交值: toNumber(一般股票['成交金額(元)']),
    成交量: toNumber(一般股票['成交股數(股)']),
    成交筆數: toNumber(一般股票['成交筆數']),
  };
}

async function fetchTwseAfterTradingOverview(date) {
  const payload = await fetchJson(`https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=${date}&type=ALLBUT0999&response=json`);
  const 盤後日期 = convertRocDateToIso(payload?.date);
  if (!盤後日期 || 盤後日期 !== normalizeDate(date)) throw new Error('TWSE 盤後資料未公布或日期不符');
  const tables = payload?.tables ?? [];
  const indexRows = tableRowsToObjects(tables[0]);
  const marketStatsRows = tableRowsToObjects(tables[6]);
  const breadthRows = tableRowsToObjects(tables.find(t => t.fields?.includes('股票') && t.fields.includes('整體市場'))).map((item) => ({
    ...item,
    出表日期: 盤後日期,
  }));
  const stockRows = tableRowsToObjects(tables[8]).map((item) => ({
    Date: date,
    Code: item['證券代號'],
    Name: item['證券名稱'],
    TradeVolume: item['成交股數'],
    Transaction: item['成交筆數'],
    TradeValue: item['成交金額'],
    OpeningPrice: item['開盤價'],
    HighestPrice: item['最高價'],
    LowestPrice: item['最低價'],
    ClosingPrice: item['收盤價'],
    Dir: parseTwseChangeDirection(item['漲跌(+/-)']),
    Change: item['漲跌價差'],
    LastBestBidPrice: item['最後揭示買價'],
    LastBestAskPrice: item['最後揭示賣價'],
    PEratio: item['本益比'],
  }));

  return {
    date: 盤後日期,
    indexRows,
    marketStats: parseAfterTradingStatsRow(marketStatsRows),
    breadthRows,
    stockRows,
  };
}

async function fetchTwseAfterTradingPopularStocks(date) {
  const payload = await fetchJson(`https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX20?date=${date}&response=json`);
  return (payload?.data ?? []).map((row) => ({
    Date: payload?.date ?? date,
    Rank: row[0],
    Code: row[1],
    Name: row[2],
    TradeVolume: row[3],
    Transaction: row[4],
    OpeningPrice: row[5],
    HighestPrice: row[6],
    LowestPrice: row[7],
    ClosingPrice: row[8],
    Dir: parseTwseChangeDirection(row[9]),
    Change: row[10],
    LastBestBidPrice: row[11],
    LastBestAskPrice: row[12],
  }));
}

async function fetchTwseAfterTradingValuation(date) {
  const payload = await fetchJson(`https://www.twse.com.tw/rwd/zh/afterTrading/BWIBBU_d?date=${date}&selectType=ALL&response=json`);
  return (payload?.data ?? []).map((row) => ({
    Code: row[0],
    Name: row[1],
    ClosingPrice: row[2],
    DividendYield: row[3],
    PEratio: row[5],
    PBratio: row[6],
    Date: payload?.date ?? date,
  }));
}

async function fetchTwseMarketCadenceMonth(date) {
  const payload = await fetchJson(
    `https://www.twse.com.tw/rwd/zh/afterTrading/FMTQIK?date=${date}&response=json`,
  );
  if (payload?.stat !== 'OK' || !Array.isArray(payload?.data)) return [];
  return payload.data.map((row) => ({
    Date: row?.[0],
    TradeVolume: row?.[1],
    TradeValue: row?.[2],
    Transaction: row?.[3],
    TAIEX: row?.[4],
    Change: row?.[5],
  }));
}

function parseRssField(itemText, tagName) {
  return itemText.match(new RegExp(`<${tagName}(?:[^>]*)>([\\s\\S]*?)<\\/${tagName}>`, 'i'))?.[1] ?? null;
}

function buildGoogleNewsSearchUrl(code, name) {
  const query = `${name} ${code} when:${RECENT_NEWS_WINDOW_DAYS}d`;
  return `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant`;
}

function buildGoogleNewsPageUrl(code, name) {
  const query = `${name} ${code}`;
  return `https://news.google.com/search?q=${encodeURIComponent(query)}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant`;
}

function buildGoogleTopicSearchUrl(topic) {
  return `https://news.google.com/rss/search?q=${encodeURIComponent(`${topic.searchQuery} when:${RECENT_NEWS_WINDOW_DAYS}d`)}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant`;
}

function buildGoogleTopicPageUrl(topic) {
  return `https://news.google.com/search?q=${encodeURIComponent(topic.searchQuery)}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant`;
}

function parseGoogleNewsRss(xmlText) {
  const items = Array.from(xmlText.matchAll(/<item>([\s\S]*?)<\/item>/g), (match) => {
    const body = match[1];
    const title = stripHtml(parseRssField(body, 'title'));
    const link = decodeHtmlEntities(stripHtml(parseRssField(body, 'link')));
    const pubDate = stripHtml(parseRssField(body, 'pubDate'));
    const source = stripHtml(parseRssField(body, 'source'));
    const summary = stripHtml(parseRssField(body, 'description'));
    const publishedTime = pubDate ? new Date(pubDate) : null;

    if (!title || !link) {
      return null;
    }

    return {
      title,
      link,
      source: source || null,
      summary: summary || null,
      publishedAt: publishedTime && !Number.isNaN(publishedTime.getTime()) ? publishedTime.toISOString() : null,
    };
  }).filter(Boolean);

  return items.slice(0, 12);
}

function shouldRefreshNewsData(existing) {
  if (!existing || !Array.isArray(existing.items)) {
    return true;
  }

  return existing.items.some((item) => /<[^>]+>|&nbsp;|&#160;/.test(String(item?.summary ?? ''))) ||
    (existing.keywords ?? []).some((item) => String(item?.keyword ?? '').trim().toLowerCase() === 'nbsp');
}

async function fetchStockNews(item) {
  const today = formatTaipeiDate(new Date());
  const existing = await readJsonIfExists(path.join(個股新聞資料目錄, `${item.code}.json`));

  if (existing?.generatedAtLocalDate === today && existing?.items?.length && !shouldRefreshNewsData(existing)) {
    return existing;
  }

  try {
    const xmlText = await fetchText(buildGoogleNewsSearchUrl(item.code, item.name), 'application/rss+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5');
    const newsItems = parseGoogleNewsRss(xmlText);
    const keywords = extractNewsKeywords(newsItems, {
      code: item.code,
      name: item.name,
      aliases: [item.name],
    });
    const payload = {
      code: item.code,
      name: item.name,
      generatedAt: getCurrentIso(),
      generatedAtLocalDate: today,
      sourceName: 'Google News RSS',
      sourceUrl: buildGoogleNewsPageUrl(item.code, item.name),
      keywords,
      items: newsItems,
    };

    await writeJson(path.join(個股新聞資料目錄, `${item.code}.json`), payload);
    return payload;
  } catch (error) {
    if (existing?.items?.length) {
      return {
        ...existing,
        cacheNote: error instanceof Error ? error.message : String(error),
      };
    }

    await writeJson(path.join(個股新聞資料目錄, `${item.code}.json`), {
      code: item.code,
      name: item.name,
      generatedAt: getCurrentIso(),
      generatedAtLocalDate: today,
      sourceName: 'Google News RSS',
      sourceUrl: buildGoogleNewsPageUrl(item.code, item.name),
      keywords: [],
      items: [],
      errorMessage: error instanceof Error ? error.message : String(error),
    });

    return null;
  }
}

async function fetchStockNewsBatch(items, concurrency = 8) {
  const results = [];
  let currentIndex = 0;

  async function worker() {
    while (currentIndex < items.length) {
      const index = currentIndex;
      currentIndex += 1;
      const result = await fetchStockNews(items[index]);
      if (result) {
        results.push(result);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length || 1) }, () => worker()));
  return results;
}

async function fetchTopicNews(topic) {
  const today = formatTaipeiDate(new Date());
  const filePath = path.join(題材資料目錄, `${topic.slug}.json`);
  const existing = await readJsonIfExists(filePath);

  if (existing?.generatedAtLocalDate === today && Array.isArray(existing?.items) && !shouldRefreshNewsData(existing)) {
    return existing;
  }

  try {
    const xmlText = await fetchText(
      buildGoogleTopicSearchUrl(topic),
      'application/rss+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5',
    );
    const newsItems = parseGoogleNewsRss(xmlText);
    const payload = {
      slug: topic.slug,
      title: topic.title,
      generatedAt: getCurrentIso(),
      generatedAtLocalDate: today,
      sourceName: 'Google News RSS',
      sourceUrl: buildGoogleTopicPageUrl(topic),
      keywords: extractNewsKeywords(newsItems, {
        name: topic.title,
        aliases: topic.aliases,
      }),
      items: newsItems,
    };

    await writeJson(filePath, payload);
    return payload;
  } catch (error) {
    if (existing?.items?.length || existing?.keywords?.length) {
      return {
        ...existing,
        cacheNote: error instanceof Error ? error.message : String(error),
      };
    }

    const payload = {
      slug: topic.slug,
      title: topic.title,
      generatedAt: getCurrentIso(),
      generatedAtLocalDate: today,
      sourceName: 'Google News RSS',
      sourceUrl: buildGoogleTopicPageUrl(topic),
      keywords: [],
      items: [],
      errorMessage: error instanceof Error ? error.message : String(error),
    };

    await writeJson(filePath, payload);
    return payload;
  }
}

async function fetchTopicNewsBatch(topics, concurrency = 4) {
  const results = [];
  let currentIndex = 0;

  async function worker() {
    while (currentIndex < topics.length) {
      const index = currentIndex;
      currentIndex += 1;
      const result = await fetchTopicNews(topics[index]);

      if (result) {
        results.push(result);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, topics.length || 1) }, () => worker()));
  return results;
}

async function fetchNomuraSnapshot(etf) {
  const payload = await requestWithRetry('https://www.nomurafunds.com.tw/API/ETFAPI/api/Fund/GetFundAssets', {
    method: 'POST',
    headers: {
      'user-agent': 使用者代理,
      'accept-language': 'zh-TW,zh;q=0.9',
      accept: 'application/json, text/plain, */*',
      'content-type': 'application/json;charset=UTF-8',
      origin: 'https://www.nomurafunds.com.tw',
      referer: etf.sourceUrl,
    },
    body: JSON.stringify({ FundID: etf.code, SearchDate: null }),
  }, {
    標籤: `野村 ETF ${etf.code}`,
    回應類型: 'json',
  });
  const entries = payload?.Entries ?? payload?.entries ?? null;
  const data = entries?.Data ?? entries?.data ?? payload?.Data ?? payload?.data ?? null;
  const fundAsset = payload?.FundAssets ?? payload?.Data?.FundAssets ?? payload?.fundAssets ?? data?.FundAsset ?? data?.fundAsset;
  const tables = data?.Table ?? data?.table ?? [];
  const stockTable =
    payload?.StockComposition ??
    payload?.Data?.StockComposition ??
    payload?.stockComposition ??
    tables.find((item) => compactText(item?.TableTitle) === '股票') ??
    tables[0] ??
    null;

  if (!fundAsset || !stockTable) {
    throw new Error('野村 ETF 回傳格式已變更');
  }

  const holdings = sortHoldings(
    (stockTable.Rows ?? stockTable.Data ?? stockTable.rows ?? stockTable.data ?? [])
      .map((row) => ({
        code: compactText(row?.[0]),
        name: compactText(row?.[1]),
        shares: toNumber(row?.[2]),
        weight: toNumber(row?.[3]),
      }))
      .filter((item) => /^\d{4,6}$/.test(item.code)),
  );

  return {
    code: etf.code,
    name: etf.name,
    fullName: etf.fullName,
    provider: etf.provider,
    providerLabel: etf.providerLabel,
    sourceName: etf.sourceName,
    sourceUrl: etf.sourceUrl,
    trackingStatus: etf.trackingStatus,
    disclosureDate: normalizeDate(fundAsset.NavDate),
    aum: toNumber(fundAsset.Aum),
    nav: toNumber(fundAsset.Nav),
    units: toNumber(fundAsset.Units),
    holdingsCount: holdings.length,
    holdings,
    fetchedAt: getCurrentIso(),
  };
}

export async function fetchCapitalSnapshot(etf, previousTo = null) {
  const data = await fetchCapitalPortfolio(etf, previousTo ?? formatTaipeiDate(new Date()), postJson, Boolean(previousTo));
  return {
    ...buildEtfSnapshot(etf, data),
    valuationDate: data.valuationDate,
    stockWeight: data.stockWeight,
  };
}

function mergeSetCookieHeaders(setCookieValues = []) {
  return setCookieValues
    .map((item) => String(item ?? '').split(';')[0]?.trim())
    .filter(Boolean)
    .join('; ');
}

function chooseDisclosureDateNotAhead(candidates, now = new Date()) {
  const today = formatTaipeiDate(now);
  const normalizedDates = [...new Set((candidates ?? []).map((item) => normalizeDate(item)).filter(Boolean))].sort();

  if (!normalizedDates.length) {
    return null;
  }

  const availableDates = normalizedDates.filter((item) => item <= today);
  return availableDates.at(-1) ?? normalizedDates[0] ?? null;
}

function decodeHtmlEntitiesDeep(value, times = 4) {
  let decoded = String(value ?? '');

  for (let index = 0; index < times; index += 1) {
    const next = decodeHtmlEntities(decoded);

    if (next === decoded) {
      break;
    }

    decoded = next;
  }

  return decoded;
}

function decodeNumericHtmlEntities(value) {
  return decodeHtmlEntitiesDeep(value)
    .replace(/&#x([\da-f]+);/gi, (_, codePoint) => String.fromCodePoint(Number.parseInt(codePoint, 16)))
    .replace(/&#(\d+);/g, (_, codePoint) => String.fromCodePoint(Number(codePoint)));
}

function stripDecodedHtmlTags(value) {
  return compactText(decodeNumericHtmlEntities(String(value ?? '').replace(/<[^>]+>/g, ' ')));
}

async function createAllianzApiSession(referer) {
  const { data: payload, response } = await requestWithRetry('https://etf.allianzgi.com.tw/webapi/api/AntiForgery/GetAntiForgeryToken', {
    headers: {
      'user-agent': 使用者代理,
      'accept-language': 'zh-TW,zh;q=0.9',
      accept: 'application/json, text/plain, */*',
      origin: 'https://etf.allianzgi.com.tw',
      referer,
    },
  }, {
    標籤: '安聯 ETF 防偽權杖',
    回應類型: 'json-with-response',
  });
  const token = compactText(payload?.token);
  const cookieHeader = mergeSetCookieHeaders(response.headers.getSetCookie?.() ?? []);

  if (!token || !cookieHeader) {
    throw new Error('安聯 ETF 防偽權杖取得失敗');
  }

  return { token, cookieHeader };
}

async function postAllianzJson(apiPath, body, referer, session = null) {
  const auth = session ?? (await createAllianzApiSession(referer));
  return requestWithRetry(`https://etf.allianzgi.com.tw/webapi/api${apiPath}`, {
    method: 'POST',
    headers: {
      'user-agent': 使用者代理,
      'accept-language': 'zh-TW,zh;q=0.9',
      accept: 'application/json, text/plain, */*',
      'content-type': 'application/json;charset=UTF-8',
      origin: 'https://etf.allianzgi.com.tw',
      referer,
      cookie: auth.cookieHeader,
      requestverificationtoken: auth.token,
      'x-xsrf-token': auth.token,
    },
    body: JSON.stringify(body),
  }, {
    標籤: `安聯 ETF ${apiPath}`,
    回應類型: 'json',
  });
}

function parseAllianzHoldingTable(tables) {
  const holdings = [];

  for (const table of tables ?? []) {
    const rows = table?.Rows ?? [];
    const columns = table?.Columns ?? [];

    if (!rows.length || columns.length < 5) {
      continue;
    }

    for (const row of rows) {
      const name = compactText(row?.[2]);
      const shares = toNumber(row?.[3]);
      const weight = toNumber(row?.[4]);
      const rawCode = compactText(row?.[1]).toUpperCase();
      const code = rawCode || (name ? `ALT:${name.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}` : '');

      if (!code || !name || shares === null || weight === null) {
        continue;
      }

      holdings.push({
        code,
        name,
        shares,
        weight,
      });
    }
  }

  return sortHoldings(holdings);
}

async function fetchAllianzSnapshot(etf) {
  const fundNo = etf.providerConfig?.fundNo;

  if (!fundNo) {
    throw new Error('安聯 ETF 缺少 fundNo 設定');
  }

  const session = await createAllianzApiSession(etf.sourceUrl);
  const [assetsPayload, latestNavPayload] = await Promise.all([
    postAllianzJson('/Fund/GetFundAssets', { FundID: fundNo }, etf.sourceUrl, session),
    postAllianzJson('/Fund/GetFundLatestNav', { FundNo: fundNo, IsPreview: false }, etf.sourceUrl, session),
  ]);

  const assetsEntry = assetsPayload?.Entries ?? assetsPayload ?? null;
  const latestNav = latestNavPayload?.Entries ?? latestNavPayload ?? null;
  const fundAsset = assetsEntry?.Data?.FundAsset ?? null;
  const tables = assetsEntry?.Data?.Table ?? [];
  const holdings = parseAllianzHoldingTable(tables);

  if (!fundAsset || !holdings.length) {
    throw new Error('安聯 ETF 官方 API 回傳格式已變更');
  }

  return buildEtfSnapshot(etf, {
    disclosureDate: chooseDisclosureDateNotAhead([fundAsset.PCFDate, latestNav?.CLatestNAVDateStr, fundAsset.NavDate]),
    aum: toNumber(fundAsset.Aum),
    nav: toNumber(latestNav?.CLatestNAV ?? latestNav?.CLatestNAVStr ?? fundAsset.Nav),
    units: toNumber(fundAsset.Units),
    holdings,
  });
}

function normalizeAllianceBernsteinHoldingCode(code, name) {
  const normalizedCode = compactText(code).toUpperCase();

  if (normalizedCode) {
    return normalizedCode;
  }

  const normalizedName = compactText(name).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return normalizedName ? `AB:${normalizedName}` : '';
}

async function fetchAllianceBernsteinSnapshot(etf) {
  const shareClassId = etf.providerConfig?.shareClassId;

  if (!shareClassId) {
    throw new Error('聯博 ETF 缺少 shareClassId 設定');
  }

  const apiBase = `https://webapi.alliancebernstein.com/v2/funds/tw/zh-tw/investor/${shareClassId}`;
  const [holdingsPayload, historicalNavPayload] = await Promise.all([
    fetchJson(`${apiBase}/holdings`),
    fetchJson(`${apiBase}/historical-navs?period=overall`),
  ]);

  const holdings = sortHoldings(
    (holdingsPayload?.domesticHoldings ?? []).flatMap((section) =>
      (section?.holdings ?? []).map((item) => ({
        code: normalizeAllianceBernsteinHoldingCode(item?.holdingCode, item?.holding),
        name: compactText(item?.holding),
        shares: toNumber(item?.holdingShares),
        weight: toNumber(item?.holdingPerc),
      })),
    ),
  ).filter((item) => item.code && item.name && item.weight !== null);

  const navRows = historicalNavPayload?.navs ?? [];
  const latestNav = navRows.at(-1) ?? null;

  if (!holdings.length) {
    throw new Error('聯博 ETF 官方 API 回傳格式已變更');
  }

  return buildEtfSnapshot(etf, {
    disclosureDate: chooseDisclosureDateNotAhead([
      historicalNavPayload?.asOfDate,
      ...(holdingsPayload?.domesticHoldings ?? []).map((section) => section?.asOfDate),
    ]),
    nav: toNumber(latestNav?.price),
    holdings,
  });
}

async function fetchUnityEtfPage(url) {
  const firstResponse = await requestWithRetry(
    url,
    {
      redirect: 'manual',
      headers: {
        'user-agent': 使用者代理,
        'accept-language': 'zh-TW,zh;q=0.9',
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    },
    {
      標籤: `統一 ETF cookie bootstrap ${url}`,
      接受回應: (response) => response.ok || (response.status >= 300 && response.status < 400),
    },
  );

  const cookieHeader = mergeSetCookieHeaders(firstResponse.headers.getSetCookie?.() ?? []);
  await firstResponse.body?.cancel?.().catch(() => {});

  return requestWithRetry(
    url,
    {
      headers: {
        'user-agent': 使用者代理,
        'accept-language': 'zh-TW,zh;q=0.9',
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        ...(cookieHeader ? { cookie: cookieHeader } : {}),
      },
    },
    { 標籤: `統一 ETF 持股頁 ${url}`, 回應類型: 'text' },
  );
}

function parseUnityHiddenData(html, id) {
  const match = html.match(new RegExp(`<div[^>]*id="${id}"[^>]*data-content="([\\s\\S]*?)"`, 'i'));
  const encodedPayload = match?.[1];

  if (!encodedPayload) {
    throw new Error(`統一 ETF 缺少 ${id} 資料節點`);
  }

  return JSON.parse(decodeHtmlEntitiesDeep(encodedPayload));
}

async function fetchUnitySnapshot(etf) {
  const fundCode = etf.providerConfig?.fundCode;

  if (!fundCode) {
    throw new Error('統一 ETF 缺少 fundCode 設定');
  }

  const html = await fetchUnityEtfPage(etf.sourceUrl);
  const assetPayload = parseUnityHiddenData(html, 'DataAsset');
  const assetRows = Array.isArray(assetPayload) ? assetPayload : [];
  const summaryRows = assetRows.filter((item) => compactText(item?.Group) === '1');
  const detailRows = assetRows.filter((item) => compactText(item?.Group) === '2');
  const summaryMap = new Map(summaryRows.map((item) => [compactText(item?.AssetCode).toUpperCase(), item]));
  const holdings = sortHoldings(
    detailRows
      .flatMap((item) => item?.Details ?? [])
      .map((detail) => ({
        code: compactText(detail?.DetailCode).toUpperCase(),
        name: compactText(detail?.DetailName),
        shares: toNumber(detail?.Share),
        weight: toNumber(detail?.NavRate),
      }))
      .filter((item) => item.code && item.name && item.weight !== null && isEtfHoldingCode(item.code)),
  );

  if (!holdings.length) {
    throw new Error('統一 ETF 持股解析失敗');
  }

  const navRow = summaryMap.get('P_UNIT');
  const unitsRow = summaryMap.get('OUT_UNIT');
  const aumRow = summaryMap.get('NAV');
  const disclosureDate = chooseDisclosureDateNotAhead([
    ...summaryRows.flatMap((item) => [item?.EditDate, item?.EndDate, item?.TranDate]),
    ...detailRows.flatMap((item) => [
      item?.EditDate,
      item?.EndDate,
      item?.TranDate,
      ...(item?.Details ?? []).flatMap((detail) => [detail?.TranDate, detail?.EditTime]),
    ]),
  ]);

  return buildEtfSnapshot(etf, {
    disclosureDate,
    aum: toNumber(aumRow?.Value),
    nav: toNumber(navRow?.Value),
    units: toNumber(unitsRow?.Value),
    holdings,
  });
}

function parseFubonSummaryField(html) {
  const disclosureDate = normalizeDate(html.match(/資料日期[：:]\s*(\d{4}[/-]\d{2}[/-]\d{2})/)?.[1]);
  const summarySection =
    html.match(/<div class="fund_big_box mb40">[\s\S]*?<ul>([\s\S]*?)<\/ul>[\s\S]*?<\/div>\s*<\/div>/i)?.[1] ?? '';
  const summaryValues = Array.from(summarySection.matchAll(/<li>[\s\S]*?<p>\s*([\d,.-]+)\s*<\/p>[\s\S]*?<\/li>/g), (match) =>
    toNumber(match[1]),
  ).filter((value) => value !== null);
  const [aumByOrder, unitsByOrder, navByOrder] = summaryValues;
  const extractSummaryValue = (label) => {
    const strongValue = html.match(new RegExp(`${label}[\\s\\S]*?<strong[^>]*>([\\d,.-]+)<\\/strong>`, 'i'))?.[1];
    const spanValue = html.match(new RegExp(`${label}[\\s\\S]*?<span[^>]*>([\\d,.-]+)<\\/span>`, 'i'))?.[1];
    return toNumber(strongValue ?? spanValue);
  };

  return {
    disclosureDate,
    aum: extractSummaryValue('基金淨資產\\(新台幣\\)') ?? aumByOrder ?? null,
    units: extractSummaryValue('基金在外流通單位數\\(單位\\)') ?? unitsByOrder ?? null,
    nav: extractSummaryValue('基金每單位淨值\\(新台幣\\)') ?? navByOrder ?? null,
  };
}

function parseFubonHoldingTable(html) {
  const holdings = [];

  for (const match of html.matchAll(/<h6 class="mb20">([\s\S]*?)<\/h6>\s*<div[\s\S]*?<tbody>([\s\S]*?)<\/tbody>/g)) {
    const tbody = match[2];

    for (const rowMatch of tbody.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
      const cells = Array.from(rowMatch[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g), (cell) =>
        compactText(stripHtml(decodeHtmlEntities(cell[1]))),
      ).filter(Boolean);

      if (cells.length < 5) {
        continue;
      }

      const [rawCode, rawName, rawShares, , rawWeight] = cells;
      const code = compactText(rawCode).toUpperCase();
      const name = compactText(rawName);

      if (!code || !name || code.includes('合計') || name.includes('合計')) {
        continue;
      }

      holdings.push({
        code,
        name,
        shares: toNumber(rawShares),
        weight: toNumber(rawWeight),
      });
    }
  }

  return sortHoldings(holdings.filter((item) => item.code && item.name && item.weight !== null));
}

async function fetchFubonSnapshot(etf) {
  const html = await fetchHtml(etf.sourceUrl);
  const summary = parseFubonSummaryField(html);
  const holdings = parseFubonHoldingTable(html);

  if (!summary.disclosureDate || !holdings.length) {
    throw new Error('富邦 ETF 持股解析失敗');
  }

  return buildEtfSnapshot(etf, {
    disclosureDate: summary.disclosureDate,
    aum: summary.aum,
    nav: summary.nav,
    units: summary.units,
    holdings,
  });
}

function parseCtbcSnapshot(html, etf, today, retrievalTransport) {
  const fundLabel = html.match(/id="Label_ETFNM"[^>]*>([^<]+)</i)?.[1];
  const code = compactText(fundLabel).match(/股票代號\s*[:：]\s*([A-Z0-9]+)\b/i)?.[1];
  if (!code || code !== etf.code) throw new Error('中信 ETF 回應基金代號不符');
  const disclosureDate = requireCurrentOrPastSnapshotDate(
    html.match(/id="Label_AUM01"[^>]*>([^<]+)</i)?.[1], today, '中信 ETF',
  );
  const aum = toNumber(html.match(/id="Label_AUM02"[^>]*>([^<]+)</i)?.[1]);
  const units = toNumber(html.match(/id="Label_AUM03"[^>]*>([^<]+)</i)?.[1]);
  const nav = toNumber(html.match(/id="Label_AUM04"[^>]*>([^<]+)</i)?.[1]);
  if (![aum, units, nav].every(value => value > 0)) throw new Error('中信 ETF 資產數值缺漏或異常');

  // The cash and margin table also has four columns. Only read the stock table.
  const table = html.match(/<table\b[^>]*id="Table_STOCK"[^>]*>([\s\S]*?)<\/table>/i)?.[1] ?? '';
  const holdings = [];
  const seen = new Set();
  for (const row of table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = Array.from(row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi), match => compactText(match[1]));
    if (!cells.length) continue;
    const [code, name, rawShares, rawWeight] = cells;
    const shares = Number(rawShares?.replaceAll(',', '') || NaN);
    const weight = Number(rawWeight || NaN);
    if (cells.length !== 4 || !isEtfHoldingCode(code) || seen.has(code) || !name ||
        !Number.isFinite(shares) || shares < 0 || !Number.isFinite(weight) || weight < 0 || weight > 100) {
      throw new Error('中信 ETF 持股內容異常或代號重複');
    }
    seen.add(code);
    holdings.push({ code, name, shares, weight });
  }
  if (!holdings.length) throw new Error('中信 ETF 持股解析失敗');
  return buildEtfSnapshot(etf, { disclosureDate, aum, nav, units, holdings, retrievalTransport });
}

function fetchCtbcReaderHtml(sourceUrl) {
  return requestWithRetry('https://r.jina.ai/' + sourceUrl, {
    headers: { accept: 'text/html', dnt: '1', 'x-no-cache': 'true', 'x-respond-with': 'html' },
  }, {
    標籤: '中信 ETF Reader ' + sourceUrl,
    逾時毫秒: 30000,
    重試次數: 2,
    回應類型: 'text',
  });
}

export async function fetchCtbcSnapshot(etf, {
  fetchDirectHtml = url => fetchHtml(url, { 重試次數: 1, 逾時毫秒: 10000 }),
  fetchReaderHtml = fetchCtbcReaderHtml,
  today = formatTaipeiDate(new Date()),
} = {}) {
  try {
    return parseCtbcSnapshot(await fetchDirectHtml(etf.sourceUrl), etf, today, 'pcf');
  } catch (directError) {
    const reason = getErrorSummary(directError);
    console.warn('[中信 ETF Reader 備援]', etf.code, reason);
    try {
      return parseCtbcSnapshot(await fetchReaderHtml(etf.sourceUrl), etf, today, 'reader-proxy');
    } catch (readerError) {
      throw new Error('中信 ETF 官方來源無法更新，直連 ' + reason + '，Reader 備援 ' + getErrorSummary(readerError));
    }
  }
}

async function fetchTaishinSnapshot(etf) {
  const result = await fetchTaishinProviderData({
    code: etf.code,
    sourceUrl: etf.sourceUrl,
    targetDate: formatTaipeiDate(new Date()),
    fetchHtml,
  });
  if (result.fallbackReason) {
    console.warn(`[台新 ETF 來源備援] ${etf.code}：${result.fallbackReason}`);
  }
  return buildEtfSnapshot(etf, { ...result.data, retrievalTransport: result.transport });
}

export async function fetchYuantaSnapshot(etf, before = null) {
  const data = await getYuantaPortfolio(etf, formatTaipeiDate(new Date()), fetchJson, before);
  return {
    ...buildEtfSnapshot(etf, data),
    valuationDate: data.valuationDate,
    pcfDate: data.pcfDate,
    stockValue: data.stockValue,
  };
}

export async function fetchFhSnapshot(etf, previousTo = null) {
  const data = await fetchFhWorkbook(previousTo ?? formatTaipeiDate(new Date()), url => requestWithRetry(
    url,
    { headers: { 'user-agent': 使用者代理, referer: etf.sourceUrl } },
    { 標籤: `復華基金資產 ${url}`, 回應類型: 'array-buffer' },
  ), Boolean(previousTo));
  return {
    ...buildEtfSnapshot(etf, data),
    sourceName: '復華投信基金資產表（持股僅含股票，期貨另列）',
    workbookUrl: data.workbookUrl,
    derivatives: data.derivatives,
  };
}

async function fetchFirstGoldSnapshot(etf) {
  const fundApiId = etf.providerConfig?.fundApiId;

  if (!fundApiId) {
    throw new Error('第一金 ETF 缺少 fundApiId 設定');
  }

  const [summaryPayload, holdingsPayload] = await Promise.all([
    postJson('https://www.fsitc.com.tw/WebAPI.aspx/Get_BuySellA', { pStrFundID: fundApiId, pStrDate: '' }, etf.sourceUrl),
    postJson('https://www.fsitc.com.tw/WebAPI.aspx/Get_hd', { pStrFundID: fundApiId, pStrDate: '' }, etf.sourceUrl),
  ]);

  const summaryRows = JSON.parse(summaryPayload?.d ?? '[]');
  const holdingsRows = JSON.parse(holdingsPayload?.d ?? '[]');
  const summaryMap = new Map(
    summaryRows
      .filter((row) => row?.A && row?.B)
      .map((row) => [compactText(row.A), compactText(row.B)]),
  );
  const holdings = holdingsRows
    .filter((row) => row?.group === '1' && row?.A && row?.B)
    .map((row) => ({
      code: compactText(row.A),
      name: compactText(row.B),
      shares: toNumber(row.D),
      weight: toNumber(row.C),
    }))
    .filter((item) => item.code && item.name);

  if (!holdings.length) {
    throw new Error('第一金 ETF 持股解析失敗');
  }

  return buildEtfSnapshot(etf, {
    disclosureDate: holdingsRows.find((row) => row?.sdate)?.sdate ?? summaryRows.find((row) => row?.sdate)?.sdate,
    aum: toNumber(summaryMap.get('基金淨資產價值(元)')),
    nav: toNumber(summaryMap.get('每受益權單位淨資產價值(元)-台幣交易')),
    units: toNumber(summaryMap.get('已發行受益權單位總數-台幣交易')),
    holdings,
  });
}

async function fetchMegaSnapshot(etf) {
  const result = await fetchMegaProviderData({
    code: etf.code,
    sourceUrl: etf.sourceUrl,
    fetchDirectHtml: fetchHtml,
    fetchReaderHtml: (sourceUrl) => requestWithRetry(`https://r.jina.ai/${sourceUrl}`, {
      headers: {
        accept: 'text/html',
        dnt: '1',
        'x-target-selector': '.etfin-content, #asset_div, #fund_content_list_1, #fund_content_list_1_mobile, #more1',
        'x-no-cache': 'true',
        'x-respond-with': 'html',
      },
    }, {
      標籤: `兆豐 ETF Reader ${sourceUrl}`,
      逾時毫秒: 30000,
      重試次數: 2,
      回應類型: 'text',
    }),
  });
  if (result.fallbackReason) {
    console.warn(`[兆豐 ETF Reader 備援] ${etf.code}：${result.fallbackReason}`);
  }
  return buildEtfSnapshot(etf, { ...result.data, retrievalTransport: result.transport });
}

export async function fetchCathaySnapshot(etf, before = null) {
  const data = await getCathayPortfolio(etf, formatTaipeiDate(new Date()), fetchJson, before);
  return {
    ...buildEtfSnapshot(etf, data),
    valuationDate: data.valuationDate,
  };
}

async function fetchKgiRedemptionHtml(etf, fundId) {
  return requestWithRetry('https://www.kgifund.com.tw/Fund/RedemptionVC', {
    method: 'POST',
    headers: {
      'user-agent': 使用者代理,
      'accept-language': 'zh-TW,zh;q=0.9',
      accept: 'text/html, */*;q=0.01',
      'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
      origin: 'https://www.kgifund.com.tw',
      referer: etf.sourceUrl,
      'x-requested-with': 'XMLHttpRequest',
    },
    body: new URLSearchParams({
      fundID: fundId,
      queryDate: '',
    }),
  }, {
    標籤: `凱基 ETF ${fundId} 申購買回清單`,
    回應類型: 'text',
  });
}

async function fetchKgiDetailHtml(fundId) {
  const url = `https://www.kgifund.com.tw/Fund/Detail?fundID=${encodeURIComponent(fundId)}`;
  return requestWithRetry(url, {
    headers: {
      'user-agent': 使用者代理,
      'accept-language': 'zh-TW,zh;q=0.9',
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
  }, {
    標籤: `凱基 ETF ${fundId} 基金詳細頁`,
    回應類型: 'text',
  });
}

function extractHtmlInputValue(html, id) {
  const escapedId = String(id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = html.match(new RegExp(`<input[^>]*id=["']${escapedId}["'][^>]*value=["']([^"']*)`, 'i'));
  return decodeNumericHtmlEntities(match?.[1] ?? '');
}

function parseKgiSummaryRows(html) {
  return new Map(
    Array.from(
      html.matchAll(/<li[^>]*>\s*<span[^>]*>([\s\S]*?)<\/span>\s*<span[^>]*>([\s\S]*?)<\/span>\s*<\/li>/gi),
      (match) => [stripDecodedHtmlTags(match[1]), stripDecodedHtmlTags(match[2])],
    ),
  );
}

function findSummaryValue(summaryRows, keyword) {
  const key = [...summaryRows.keys()].find((item) => item.includes(keyword));
  return key ? summaryRows.get(key) : null;
}

function parseKgiHoldingTable(html) {
  const stockSection =
    html.match(/<h4[^>]*>\s*(?:&#x80A1;&#x7968;|股票)\s*<\/h4>([\s\S]*?)(?:<h4|<div class="textA-C|$)/i)?.[1] ?? html;
  const tableHtml = stockSection.match(/<table[\s\S]*?<\/table>/i)?.[0] ?? '';
  const holdings = Array.from(tableHtml.matchAll(/<tr[^>]*>[\s\S]*?<\/tr>/gi))
    .map((match) => {
      const cells = Array.from(match[0].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi), (cell) =>
        stripDecodedHtmlTags(cell[1]),
      );

      if (cells.length < 4) {
        return null;
      }

      return {
        code: compactText(cells[0]).replace(/\s+/g, ''),
        name: cells[1],
        shares: toNumber(cells[2]),
        weight: toNumber(cells[3]),
      };
    })
    .filter((item) => item?.code && item.name && item.weight !== null && isEtfHoldingCode(item.code));

  return sortHoldings(holdings);
}

function parseKgiSnapshotHtml(etf, html, {
  disclosureDateInputId,
  aumKeyword,
  navKeyword,
  unitsKeyword,
} = {}) {
  const summaryRows = parseKgiSummaryRows(html);
  const holdings = parseKgiHoldingTable(html);
  const disclosureDate = extractHtmlInputValue(html, disclosureDateInputId);

  if (!disclosureDate || !holdings.length) {
    throw new Error('凱基 ETF 申購買回清單解析失敗');
  }

  return buildEtfSnapshot(etf, {
    disclosureDate,
    aum: toNumber(findSummaryValue(summaryRows, aumKeyword)),
    nav: toNumber(findSummaryValue(summaryRows, navKeyword)),
    units: toNumber(findSummaryValue(summaryRows, unitsKeyword)),
    holdings,
  });
}

async function fetchKgiSnapshot(etf) {
  const fundId = etf.providerConfig?.fundId;

  if (!fundId) {
    throw new Error('凱基 ETF 缺少 fundId 設定');
  }

  try {
    const html = await fetchKgiRedemptionHtml(etf, fundId);
    return parseKgiSnapshotHtml(etf, html, {
      disclosureDateInputId: 'DataDate',
      aumKeyword: '基金淨資產價值',
      navKeyword: '每受益權單位淨資產價值',
      unitsKeyword: '已發行受益權單位總數',
    });
  } catch (primaryError) {
    console.warn(
      `[凱基 ETF 備援] ${fundId} 申購買回清單無法使用，改讀基金詳細頁：${getErrorSummary(primaryError)}`,
    );

    try {
      const html = await fetchKgiDetailHtml(fundId);
      return parseKgiSnapshotHtml(etf, html, {
        disclosureDateInputId: 'LatestNAVDate',
        aumKeyword: '基金淨值資產價值',
        navKeyword: '基金每單位淨值',
        unitsKeyword: '基金在外流通單位數',
      });
    } catch (fallbackError) {
      throw new AggregateError(
        [primaryError, fallbackError],
        `凱基 ETF ${fundId} 主要來源與備援來源皆失敗：${getErrorSummary(primaryError)}；${getErrorSummary(fallbackError)}`,
      );
    }
  }
}

async function fetchJpmorganSnapshot(etf) {
  const xlsxUrl = etf.providerConfig?.xlsxUrl;

  if (!xlsxUrl) {
    throw new Error('摩根 ETF 缺少 xlsxUrl 設定');
  }

  const workbookBuffer = await requestWithRetry(
    xlsxUrl,
    {
      headers: {
        'user-agent': 使用者代理,
        'accept-language': 'zh-TW,zh;q=0.9',
        referer: etf.sourceUrl,
      },
    },
    { 標籤: `摩根 ETF XLSX ${xlsxUrl}`, 回應類型: 'array-buffer' },
  );

  const workbook = XLSX.read(Buffer.from(workbookBuffer), { type: 'buffer' });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: null });
  const summaryHeaderIndex = rows.findIndex((row) => row?.[0] === 'Record Type' && row.includes('Fund Ticker'));
  const detailHeaderIndex = rows.findIndex(
    (row, index) => index > summaryHeaderIndex && row?.[0] === 'Record Type' && row.includes('Constituent Ticker'),
  );

  if (summaryHeaderIndex < 0 || detailHeaderIndex < 0) {
    throw new Error('摩根 ETF XLSX 欄位格式已變更');
  }

  const summaryHeaders = rows[summaryHeaderIndex];
  const summaryValues = rows[summaryHeaderIndex + 1];
  const detailHeaders = rows[detailHeaderIndex];
  const summary = Object.fromEntries(summaryHeaders.map((header, index) => [header, summaryValues?.[index] ?? null]));
  const totalMarketValue =
    toNumber(summary['Estimated Total Market Value']) ?? toNumber(summary['Estimated NAV']) ?? null;
  const holdings = rows
    .slice(detailHeaderIndex + 1)
    .filter((row) => row?.[0] === 'D')
    .map((row) => Object.fromEntries(detailHeaders.map((header, index) => [header, row[index] ?? null])))
    .map((item) => {
      const marketValue = toNumber(item['Market Value Base']);
      const weight = totalMarketValue && marketValue !== null ? Number(((marketValue / totalMarketValue) * 100).toFixed(4)) : null;

      return {
        code: compactText(item['Constituent Ticker']),
        name: compactText(item['Constituent Description']),
        shares: toNumber(item['Shares or PAR Amount']),
        weight,
      };
    })
    .filter((item) => item.code && item.name);

  if (!holdings.length) {
    throw new Error('摩根 ETF XLSX 持股解析失敗');
  }

  return buildEtfSnapshot(etf, {
    disclosureDate: summary['Valuation Date'],
    aum: toNumber(summary['Estimated NAV']),
    nav: toNumber(summary['Estimated NAV per Share']),
    units: toNumber(summary['Outstanding Shares']),
    holdings,
  });
}

async function fetchEtfSnapshot(etf) {
  if (etf.provider === 'nomura') return fetchNomuraSnapshot(etf);
  if (etf.provider === 'capital') return fetchCapitalSnapshot(etf);
  if (etf.provider === 'allianz') return fetchAllianzSnapshot(etf);
  if (etf.provider === 'ab') return fetchAllianceBernsteinSnapshot(etf);
  if (etf.provider === 'unity') return fetchUnitySnapshot(etf);
  if (etf.provider === 'fubon') return fetchFubonSnapshot(etf);
  if (etf.provider === 'ctbc') return fetchCtbcSnapshot(etf);
  if (etf.provider === 'taishin') return fetchTaishinSnapshot(etf);
  if (etf.provider === 'yuanta') return fetchYuantaSnapshot(etf);
  if (etf.provider === 'fh') return fetchFhSnapshot(etf);
  if (etf.provider === 'first') return fetchFirstGoldSnapshot(etf);
  if (etf.provider === 'mega') return fetchMegaSnapshot(etf);
  if (etf.provider === 'cathay') return fetchCathaySnapshot(etf);
  if (etf.provider === 'kgi') return fetchKgiSnapshot(etf);
  if (etf.provider === 'jpm') return fetchJpmorganSnapshot(etf);
  throw new Error('官方持股來源尚未串接');
}

async function cleanupLegacyHistoryFiles(code) {
  const etfDir = path.join(ETF資料目錄, code);
  await rm(path.join(etfDir, 'history.json'), { force: true });
  await rm(path.join(etfDir, 'snapshots'), { recursive: true, force: true });
}

export async function updateSingleEtf(etf, deployedCacheOptions = {}) {
  const etfDir = path.join(ETF資料目錄, etf.code);
  const latestPath = path.join(etfDir, 'latest.json');
  const previousPath = path.join(etfDir, 'previous.json');
  const diffPath = path.join(etfDir, 'diff-latest.json');
  const deployedBasePath = `data/etfs/${etf.code}`;
  const taipeiToday = formatTaipeiDate(new Date());
  const dated = hasDatedPortfolio(etf);
  const sourceDates = value => dated ? {
    retrievalTransport: value.retrievalTransport,
    valuationDate: value.valuationDate,
    ...(value.pcfDate ? { pcfDate: value.pcfDate } : {}),
  } : {};
  // A first complete snapshot is a baseline, not a purchase of the whole fund.
  const compare = (previous, current) => createHoldingDiff(previous,
    dated && !previous ? { ...current, holdings: [] } : current);
  // Legacy HTML caches contain just the first ten stocks and cannot be compared.
  const usable = value => {
    if (dated && !usableDatedPortfolio(etf, value, taipeiToday)) return null;
    if (etf.code === '00991A' && !isFhWorkbook(value)) return null;
    if (etf.provider === 'capital' && (value?.code !== etf.code || !isCapitalPortfolio(value))) return null;
    return value;
  };
  async function readCachePair() {
    // The deployed reader can itself fall back to checkout. Prefer checkout on tied dates.
    const results = await Promise.allSettled([
      readJsonIfExists(latestPath),
      readJsonIfExists(previousPath),
      readDeployedOrLocalJson(`${deployedBasePath}/latest.json`, deployedCacheOptions),
      readDeployedOrLocalJson(`${deployedBasePath}/previous.json`, deployedCacheOptions),
    ]);
    const candidates = results.flatMap((result, index) => {
      if (result.status !== 'fulfilled') return [];
      const value = result.value;
      if (value?.code !== etf.code || !Array.isArray(value.holdings) || !value.holdings.length) return [];
      const cached = getUsableCachedSnapshot(usable(value), taipeiToday);
      if (!cached) return [];
      return [{
        snapshot: cached,
        source: index < 2 ? 'checkout-cache' : 'deployed-cache',
        file: index % 2 === 0 ? 'latest' : 'previous',
      }];
    }).sort((a, b) => b.snapshot.disclosureDate.localeCompare(a.snapshot.disclosureDate));
    const best = candidates[0];
    const prior = candidates.find(item => item.snapshot.disclosureDate < best.snapshot.disclosureDate);
    return { best, prior };
  }
  let snapshot;
  try {
    snapshot = await fetchEtfSnapshot(etf);
    const disclosureDate = requireCurrentOrPastSnapshotDate(
      snapshot.disclosureDate,
      taipeiToday,
      '官方來源',
    );
    snapshot = { ...snapshot, disclosureDate };
  } catch (error) {
    const { best, prior } = await readCachePair();
    const fallback = selectCacheFallback({
      latest: best?.snapshot,
      previous: prior?.snapshot,
      today: taipeiToday,
    });

    if (fallback) {
      const reason = error instanceof Error ? error.message : String(error);
      const cacheNote = `${reason}，沿用 ${best.source} ${best.file} ${fallback.snapshot.disclosureDate}`;
      const fallbackSnapshot = {
        ...fallback.snapshot,
        stale: true,
        sourceHealth: {
          status: 'stale',
          source: best.source,
          dataDate: fallback.snapshot.disclosureDate,
          ...sourceDates(fallback.snapshot),
          reason: cacheNote,
        },
      };
      const fallbackDiff = compare(fallback.comparisonSnapshot, fallback.snapshot);
      await Promise.all([
        writeJson(latestPath, fallbackSnapshot),
        fallback.comparisonSnapshot
          ? writeJson(previousPath, fallback.comparisonSnapshot)
          : rm(previousPath, { force: true }),
        writeJson(diffPath, fallbackDiff),
      ]);
      await cleanupLegacyHistoryFiles(etf.code);
      return {
        etf,
        snapshot: fallbackSnapshot,
        diff: fallbackDiff,
        cacheNote,
      };
    }

    throw error;
  }

  const disclosureDate = snapshot.disclosureDate;
  snapshot = {
    ...snapshot,
    disclosureDate,
    stale: false,
    sourceHealth: {
      status: 'healthy',
      source: 'official-provider',
      dataDate: disclosureDate,
      fetchedAt: getCurrentIso(),
      ...(dated ? sourceDates(snapshot) : snapshot.retrievalTransport ? { retrievalTransport: snapshot.retrievalTransport } : {}),
    },
  };
  const pair = dated ? await readCachePair() : null;
  const [rawExistingLatest, rawExistingPrevious] = pair ? [pair.best?.snapshot, pair.prior?.snapshot] : await Promise.all([
    readDeployedOrLocalJson(`${deployedBasePath}/latest.json`, deployedCacheOptions),
    readDeployedOrLocalJson(`${deployedBasePath}/previous.json`, deployedCacheOptions),
  ]);
  const existingLatest = getUsableCachedSnapshot(usable(rawExistingLatest), taipeiToday);
  const existingPrevious = getUsableCachedSnapshot(usable(rawExistingPrevious), taipeiToday);
  let previousSnapshot =
    existingPrevious?.disclosureDate < disclosureDate ? existingPrevious : null;

  if (
    existingLatest &&
    existingLatest.disclosureDate > disclosureDate
  ) {
    const source = pair?.best?.source ?? 'deployed-cache';
    const cacheNote = `官方來源回傳日期 ${disclosureDate}，落後 ${source} 快照 ${existingLatest.disclosureDate}`;
    const fallbackSnapshot = {
      ...existingLatest,
      stale: true,
      sourceHealth: {
        status: 'stale',
        source,
        dataDate: existingLatest.disclosureDate,
        ...sourceDates(existingLatest),
        reason: cacheNote,
      },
    };
    const comparisonSnapshot =
      existingPrevious?.disclosureDate < existingLatest.disclosureDate ? existingPrevious : null;
    const fallbackDiff = compare(comparisonSnapshot, existingLatest);
    await Promise.all([
      writeJson(latestPath, fallbackSnapshot),
      comparisonSnapshot
        ? writeJson(previousPath, comparisonSnapshot)
        : rm(previousPath, { force: true }),
      writeJson(diffPath, fallbackDiff),
    ]);
    await cleanupLegacyHistoryFiles(etf.code);
    return {
      etf,
      snapshot: fallbackSnapshot,
      diff: fallbackDiff,
      cacheNote,
    };
  }

  if (existingLatest && existingLatest.disclosureDate !== disclosureDate) {
    previousSnapshot = existingLatest;
  }

  if (dated && previousSnapshot?.disclosureDate !== previousWeekday(disclosureDate)) {
    try {
      const getPrevious = etf.provider === 'yuanta' ? fetchYuantaSnapshot : fetchCathaySnapshot;
      const prior = await getPrevious(etf, snapshot);
      if (usable(prior) && prior.disclosureDate < disclosureDate &&
          (!previousSnapshot || prior.disclosureDate > previousSnapshot.disclosureDate)) previousSnapshot = prior;
    } catch (error) {
      console.warn(`[${etf.code}] 無法回查前期，${previousSnapshot ? '沿用已驗證持股' : '暫停計算異動'}`, error.message);
    }
  }

  if (etf.code === '00991A' && !previousSnapshot) {
    try {
      previousSnapshot = await fetchFhSnapshot(etf, disclosureDate);
    } catch (error) {
      console.warn('[00991A] 無法驗證前期持股，暫停計算異動', error.message);
    }
  }

  if (etf.provider === 'capital' && !previousSnapshot) {
    try {
      previousSnapshot = await fetchCapitalSnapshot(etf, disclosureDate);
    } catch (error) {
      console.warn(`[${etf.code}] 無法驗證前期持股，暫停計算異動`, error.message);
    }
  }

  const diff = compare(previousSnapshot, snapshot);

  await Promise.all([
    writeJson(latestPath, snapshot),
    previousSnapshot
      ? writeJson(previousPath, previousSnapshot)
      : rm(previousPath, { force: true }),
    writeJson(diffPath, diff),
  ]);
  await cleanupLegacyHistoryFiles(etf.code);

  return { etf, snapshot, diff, cacheNote: null };
}

function formatTaipeiDate(date) {
  return 台北日期格式器.format(date).replaceAll('/', '-');
}

function formatTaipeiTime(date) {
  return 台北時間格式器.format(date);
}

function convertRocDateToIso(value) {
  const text = String(value ?? '').trim();

  if (!text) return null;

  const slashMatch = text.match(/^(\d{2,4})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (slashMatch) {
    const rawYear = Number(slashMatch[1]);
    const year = rawYear < 1911 ? rawYear + 1911 : rawYear;
    const month = slashMatch[2].padStart(2, '0');
    const day = slashMatch[3].padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  if (/^\d{7}$/.test(text)) {
    return `${Number(text.slice(0, 3)) + 1911}-${text.slice(3, 5)}-${text.slice(5, 7)}`;
  }

  if (/^\d{8}$/.test(text)) {
    return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
  }

  return normalizeDate(text);
}

function formatDateQuery(date) {
  return `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`;
}

function resolveConfiguredMarketDate() {
  const rawValue =
    process.env.MARKET_DATA_DATE ??
    process.env.DIGEST_TARGET_DATE ??
    process.env.DATA_TARGET_DATE ??
    '';
  const normalized = normalizeDate(rawValue);

  if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    return normalized;
  }

  if (rawValue) {
    console.warn(`[警告] MARKET_DATA_DATE 格式不正確，改用執行當下日期：${rawValue}`);
  }

  return null;
}

function createTaipeiNoonDate(dateText) {
  return dateText ? new Date(`${dateText}T12:00:00+08:00`) : new Date();
}

function formatRocDateQuery(date) {
  return `${date.getFullYear() - 1911}/${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`;
}

function formatTaifexDateText(dateText) {
  const text = String(dateText ?? '').trim();
  if (!text) return null;
  return text.replaceAll('-', '/');
}

function isCommonStockCode(code) {
  return isTaiwanStockCode(code);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getErrorCode(error) {
  return error?.cause?.code ?? error?.code ?? null;
}

function getErrorSummary(error) {
  if (error instanceof Error) {
    const code = getErrorCode(error);
    return code ? `${error.message} (${code})` : error.message;
  }

  return String(error);
}

async function requestWithRetry(
  url,
  options = {},
  {
    標籤 = url,
    逾時毫秒 = 預設請求逾時毫秒,
    重試次數 = 預設請求重試次數,
    回應類型 = 'response',
    接受回應,
  } = {},
) {
  return 韌性請求({
    url,
    options,
    label: 標籤,
    timeoutMs: 逾時毫秒,
    attempts: 重試次數,
    responseType: 回應類型,
    ...(接受回應 ? { acceptResponse: 接受回應 } : {}),
  });
}

async function fetchJson(url, options = {}) {
  return requestWithRetry(url, {
    headers: {
      'user-agent': 使用者代理,
      'accept-language': 'zh-TW,zh;q=0.9',
      accept: 'application/json, text/plain, */*',
    },
  }, {
    標籤: url,
    回應類型: 'json',
    ...options,
  });
}

function isHighDividendEtfName(name) {
  const text = compactText(name);
  return 高股息ETF關鍵字.some((keyword) => text.includes(keyword));
}

async function fetchTextData(url, options = {}) {
  return requestWithRetry(url, {
    headers: {
      'user-agent': 使用者代理,
      'accept-language': 'zh-TW,zh;q=0.9',
      ...(options.headers ?? {}),
    },
    ...options,
  }, {
    標籤: url,
    回應類型: 'text',
  });
}

async function postJson(url, body, referer) {
  return requestWithRetry(url, {
    method: 'POST',
    headers: {
      'user-agent': 使用者代理,
      'accept-language': 'zh-TW,zh;q=0.9',
      accept: 'application/json, text/plain, */*',
      'content-type': 'application/json; charset=utf-8',
      ...(referer ? { referer } : {}),
      'x-requested-with': 'XMLHttpRequest',
    },
    body: JSON.stringify(body),
  }, {
    標籤: url,
    回應類型: 'json',
  });
}

async function fetchJsonOrFallback(url, fallbackValue, 錯誤標籤 = url) {
  try {
    return await fetchJson(url);
  } catch (error) {
    console.warn(`[端點略過] ${錯誤標籤}：${getErrorSummary(error)}`);
    return fallbackValue;
  }
}

function buildMisSnapshotUrl(exChanges) {
  return `https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=${encodeURIComponent(exChanges)}&json=1&delay=0&_=${Date.now()}`;
}

function formatMisDate(value) {
  const text = String(value ?? '').trim();

  if (/^\d{8}$/.test(text)) {
    return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
  }

  return null;
}

function formatMisTime(value) {
  const text = String(value ?? '').trim().replaceAll(':', '');

  if (/^\d{6}$/.test(text)) {
    return text;
  }

  return null;
}

function formatMisDisplayTime(value) {
  const text = formatMisTime(value);

  if (!text) {
    return null;
  }

  return `${text.slice(0, 2)}:${text.slice(2, 4)}`;
}

function buildMisUpdatedAt(marketDate, marketTime) {
  const normalizedTime = formatMisTime(marketTime);

  if (!marketDate || !normalizedTime) {
    return null;
  }

  return `${marketDate}T${normalizedTime.slice(0, 2)}:${normalizedTime.slice(2, 4)}:${normalizedTime.slice(4, 6)}+08:00`;
}

function parseMisMarketSnapshot(payload) {
  const item =
    payload?.msgArray?.find((entry) => String(entry?.c ?? '').trim() === 't00') ??
    payload?.msgArray?.find((entry) => String(entry?.['@'] ?? '').trim() === 't00.tw') ??
    payload?.msgArray?.[0];

  if (!item) {
    return null;
  }

  const marketDate = formatMisDate(item.d ?? item['^']);
  const marketTime = formatMisTime(item.t ?? item['%']);
  const previousClose = toNumber(item.y);
  const lastPrice = toNumber(item.z) ?? toNumber(item.o) ?? previousClose;
  const change = lastPrice !== null && previousClose !== null ? lastPrice - previousClose : null;
  const changePercent = previousClose ? (change / previousClose) * 100 : null;

  return {
    marketDate,
    marketTime,
    updatedAt: buildMisUpdatedAt(marketDate, marketTime),
    previousClose,
    lastPrice,
    change,
    changePercent,
    open: toNumber(item.o),
    high: toNumber(item.h),
    low: toNumber(item.l),
    volumeLots: toNumber(item.v),
    sourceLabel: 'TWSE MIS 即時指數',
  };
}

export function parseMisStockSnapshot(item, codeOverride = null) {
  const code = compactText(codeOverride ?? item?.c ?? '').toUpperCase();

  if (!code) {
    return null;
  }

  const marketDate = formatMisDate(item?.d ?? item?.['^']);
  const marketTime = formatMisTime(item?.t ?? item?.['%']);
  const previousClose = toNumber(item?.y);
  const volumeLots = toNumber(item?.v);
  const latestTradeVolumeLots = toNumber(item?.tv);
  const lastPrice = misTradePrice(item);
  if (lastPrice === null) return null;
  const change = lastPrice !== null && previousClose !== null ? lastPrice - previousClose : null;
  const changePercent = previousClose ? (change / previousClose) * 100 : null;

  return {
    code,
    name: compactText(item?.n ?? item?.nf ?? code),
    shortName: compactText(item?.n ?? item?.nf ?? code),
    previousClose,
    lastPrice,
    change,
    changePercent,
    open: toNumber(item?.o),
    high: toNumber(item?.h),
    low: toNumber(item?.l),
    volumeLots,
    volumeShares: volumeLots !== null ? volumeLots * 1000 : null,
    latestTradeVolumeLots,
    latestTradeVolumeShares: latestTradeVolumeLots !== null ? latestTradeVolumeLots * 1000 : null,
    updatedAt: buildMisUpdatedAt(marketDate, marketTime),
    marketDate,
    marketTime,
    sourceLabel: 'TWSE 即時行情',
  };
}

async function fetchMisMarketSnapshot() {
  return parseMisMarketSnapshot(await fetchJson(buildMisSnapshotUrl('tse_t00.tw')));
}

export async function fetchMisStockSnapshotsBatch(codes, batchSize = 12, get = fetchJson, misRows = null) {
  const normalizedCodes = [...new Set((codes ?? []).map((code) => compactText(code).toUpperCase()).filter(Boolean))];
  const snapshotMap = new Map();

  for (let index = 0; index < normalizedCodes.length; index += batchSize) {
    const batch = normalizedCodes.slice(index, index + batchSize);
    const channels = batch.flatMap((code) => [`tse_${code}.tw`, `otc_${code}.tw`]).join('|');
    let payload;
    try {
      payload = await get(buildMisSnapshotUrl(channels), {
        標籤: 'TWSE 即時行情 ' + batch[0], 逾時毫秒: 8000, 重試次數: 2,
      });
    } catch (error) {
      console.warn('[略過即時行情批次]', batch.join(','), getErrorSummary(error));
      if ([403, 429].includes(error?.status)) break;
      continue;
    }

    for (const item of payload?.msgArray ?? []) {
      if (misRows && batch.includes(item.c)) misRows.push(item);
      const snapshot = parseMisStockSnapshot(item);

      if (snapshot?.code && !snapshotMap.has(snapshot.code)) {
        snapshotMap.set(snapshot.code, snapshot);
      }
    }
  }

  return snapshotMap;
}

function applyMisSnapshotToRankItem(item, snapshotMap) {
  const snapshot = snapshotMap.get(compactText(item?.代號).toUpperCase());

  if (!snapshot) {
    return item;
  }

  return {
    ...item,
    名稱: snapshot.shortName ?? item.名稱,
    收盤價: snapshot.lastPrice ?? item.收盤價,
    漲跌值: snapshot.change ?? item.漲跌值,
    漲跌幅: snapshot.changePercent ?? item.漲跌幅,
    成交量: snapshot.volumeShares ?? item.成交量,
    即時更新時間: snapshot.updatedAt ?? null,
    即時來源: snapshot.sourceLabel ?? null,
  };
}

function buildEtfSnapshot(
  etf,
  { disclosureDate, aum = null, nav = null, units = null, holdings = [], retrievalTransport = null },
) {
  const 排序後持股 = sortHoldings(holdings);

  return {
    code: etf.code,
    name: etf.name,
    fullName: etf.fullName,
    provider: etf.provider,
    providerLabel: etf.providerLabel,
    sourceName: etf.sourceName,
    sourceUrl: etf.sourceUrl,
    trackingStatus: etf.trackingStatus,
    disclosureDate: normalizeDate(disclosureDate),
    aum,
    nav,
    units,
    holdingsCount: 排序後持股.length,
    holdings: 排序後持股,
    fetchedAt: getCurrentIso(),
    ...(retrievalTransport ? { retrievalTransport } : {}),
  };
}

function getYahooRange(monthCount) {
  if (monthCount >= 12) return '1y';
  if (monthCount >= 6) return '6mo';
  return '3mo';
}

function addDailyChangeFields(rows) {
  return rows
    .sort((left, right) => left.date.localeCompare(right.date))
    .map((item, index, list) => {
      const previousClose = index > 0 ? list[index - 1]?.close ?? null : null;
      const change = item.close !== null && previousClose !== null ? item.close - previousClose : null;
      const changePercent = previousClose ? (change / previousClose) * 100 : null;

      return {
        ...item,
        change,
        changePercent,
      };
    });
}

function mergeDailyRowsByDate(rows = []) {
  const byDate = new Map();

  for (const row of rows ?? []) {
    const date = normalizeDate(row?.date);

    if (!date) {
      continue;
    }

    byDate.set(date, {
      ...byDate.get(date),
      ...row,
      date,
    });
  }

  return [...byDate.values()].sort((left, right) => left.date.localeCompare(right.date));
}

function buildOfficialStockDailyRow(市場個股資料, 市場資料日期, previousClose = null) {
  const date = normalizeDate(市場資料日期);
  const open = toNumber(市場個股資料?.開盤價);
  const high = toNumber(市場個股資料?.最高價);
  const low = toNumber(市場個股資料?.最低價);
  const close = toNumber(市場個股資料?.收盤價);

  if (!date || !validDailyPrices({ open, high, low, close })) {
    return null;
  }

  const volume = toNumber(市場個股資料?.成交量);
  const turnover = toNumber(市場個股資料?.成交值);
  const transactions = toNumber(市場個股資料?.成交筆數);
  const rawChange = toNumber(市場個股資料?.漲跌值);
  const inferredPreviousClose = previousClose ?? (rawChange !== null ? close - rawChange : null);
  const change = rawChange ?? (inferredPreviousClose !== null ? close - inferredPreviousClose : null);
  const changePercent =
    inferredPreviousClose && change !== null
      ? (change / inferredPreviousClose) * 100
      : toNumber(市場個股資料?.漲跌幅);

  return {
    date,
    open,
    high,
    low,
    close,
    volume,
    turnover,
    transactions,
    change,
    changePercent,
  };
}

export function validDailyPrices({ open, high, low, close }) {
  return [open, high, low, close].every(p => Number.isFinite(p) && p > 0)
    && low <= Math.min(open, close) && high >= Math.max(open, close);
}

function mergeLatestOfficialDailyRow(rows = [], 市場個股資料, 市場資料日期) {
  const existingRows = (rows ?? []).filter((item) => normalizeDate(item?.date) && validDailyPrices(item));
  const previousClose = existingRows.at(-1)?.close ?? null;
  const latestOfficialRow = buildOfficialStockDailyRow(市場個股資料, 市場資料日期, previousClose);

  if (!latestOfficialRow) {
    return addDailyChangeFields(existingRows);
  }

  return addDailyChangeFields(mergeDailyRowsByDate([...existingRows, latestOfficialRow]));
}

async function fetchYahooDailyBars(代號清單, monthCount = 6) {
  const range = getYahooRange(monthCount);
  let payload = null;
  let result = null;
  let quote = null;
  let timestamps = [];
  let 最後錯誤 = null;

  for (const 代號 of 代號清單) {
    try {
      payload = await fetchJson(
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(代號)}?interval=1d&range=${range}&includeAdjustedClose=true`,
      );
      result = payload.chart?.result?.[0];
      quote = result?.indicators?.quote?.[0];
      timestamps = result?.timestamp ?? [];

      if (quote && timestamps.length) {
        break;
      }
    } catch (error) {
      最後錯誤 = error;
    }
  }

  if (!quote || !timestamps.length) {
    throw 最後錯誤 ?? new Error(`${代號清單.join(', ')} 歷史日線資料不足`);
  }

  const rows = timestamps
    .map((timestamp, index) => ({
      date: new Date(timestamp * 1000).toISOString().slice(0, 10),
      open: quote.open?.[index] ?? null,
      high: quote.high?.[index] ?? null,
      low: quote.low?.[index] ?? null,
      close: quote.close?.[index] ?? null,
      volume: quote.volume?.[index] ?? null,
      turnover: null,
      transactions: null,
    }))
    .filter((item) => item.date && item.close !== null && item.open !== null && item.high !== null && item.low !== null);

  return addDailyChangeFields(rows);
}

async function fetchTwseDailyBars(code, monthCount = 3) {
  const now = new Date();
  const months = [];

  for (let offset = monthCount - 1; offset >= 0; offset -= 1) {
    const date = new Date(now.getFullYear(), now.getMonth() - offset, 1);
    months.push(formatDateQuery(date).slice(0, 6) + '01');
  }

  const rows = [];
  let lastError = null;

  for (const monthDate of months) {
    try {
      const payload = await fetchJson(
        `https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=${monthDate}&stockNo=${encodeURIComponent(code)}&response=json`,
      );
      const monthlyRows = (payload?.data ?? [])
        .map((row) => ({
          date: convertRocDateToIso(row[0]),
          volume: toNumber(row[1]),
          turnover: toNumber(row[2]),
          open: toNumber(row[3]),
          high: toNumber(row[4]),
          low: toNumber(row[5]),
          close: toNumber(row[6]),
          change: toNumber(row[7]),
          transactions: toNumber(row[8]),
        }))
        .filter((item) => item.date && item.open !== null && item.high !== null && item.low !== null && item.close !== null);

      rows.push(...monthlyRows);
    } catch (error) {
      lastError = error;
    }
  }

  if (!rows.length) {
    throw lastError ?? new Error(`${code} 官方歷史日線資料不足`);
  }

  return addDailyChangeFields(mergeDailyRowsByDate(rows));
}

function parseCsvLine(line) {
  const cells = [];
  let current = '';
  let inQuote = false;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];

    if (char === '"') {
      if (inQuote && line[index + 1] === '"') {
        current += '"';
        index += 1;
      } else {
        inQuote = !inQuote;
      }
      continue;
    }

    if (char === ',' && !inQuote) {
      cells.push(current);
      current = '';
      continue;
    }

    current += char;
  }

  cells.push(current);
  return cells.map((item) => item.trim());
}

function parseCsvText(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map(parseCsvLine);
}

function formatTaifexDownloadDate(date) {
  return `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`;
}

function addDays(date, days) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

async function fetchSecurityDailyBars(code, monthCount = 6, options = {}) {
  const {
    市場個股資料 = null,
    市場資料日期 = null,
    舊歷史資料 = [],
  } = options;

  try {
    const yahooRows = await fetchYahooDailyBars([`${code}.TW`, `${code}.TWO`], monthCount);
    return mergeLatestOfficialDailyRow(yahooRows, 市場個股資料, 市場資料日期);
  } catch (yahooError) {
    let fallbackRows = [];

    if (市場個股資料) {
      try {
        fallbackRows = await fetchTwseDailyBars(code, Math.max(2, Math.min(monthCount, 3)));
      } catch {
        fallbackRows = [];
      }
    }

    const mergedRows = mergeLatestOfficialDailyRow(
      fallbackRows.length ? fallbackRows : 舊歷史資料,
      市場個股資料,
      市場資料日期,
    );

    if (mergedRows.length) {
      return mergedRows;
    }

    throw yahooError;
  }
}

async function fetchIndexDailyBars(symbol, monthCount = 6) {
  return fetchYahooDailyBars([symbol], monthCount);
}

async function buildGlobalMarketsData(市場資料日期, 產生時間) {
  const seriesEntries = await Promise.all(
    GLOBAL_MARKET_SYMBOLS.map(async (symbol) => {
      try {
        const rows = await fetchIndexDailyBars(symbol, 6);
        return [symbol, rows];
      } catch (error) {
        console.warn(`[國際市場資料略過] ${symbol} ${error instanceof Error ? error.message : String(error)}`);
        return [symbol, []];
      }
    }),
  );

  return buildGlobalMarketsDashboard({
    seriesMap: new Map(seriesEntries),
    generatedAt: 產生時間,
    marketDate: 市場資料日期,
  });
}

async function fetchYahooIntradaySeries(代號清單) {
  let payload = null;
  let result = null;
  let quote = null;
  let timestamps = [];
  let 最後錯誤 = null;

  for (const 代號 of 代號清單) {
    try {
      payload = await fetchJson(
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(代號)}?interval=5m&range=1d&includePrePost=false`,
      );
      result = payload.chart?.result?.[0];
      quote = result?.indicators?.quote?.[0];
      timestamps = result?.timestamp ?? [];

      if (quote && timestamps.length) {
        break;
      }
    } catch (error) {
      最後錯誤 = error;
    }
  }

  if (!quote || !timestamps.length) {
    throw 最後錯誤 ?? new Error(`${代號清單.join(', ')} 盤中分時資料不足`);
  }

  const previousClose = result.meta?.chartPreviousClose ?? result.meta?.previousClose ?? null;
  const points = timestamps
    .map((timestamp, index) => {
      const price = quote.close?.[index] ?? null;
      if (price === null) return null;

      const change = previousClose !== null ? price - previousClose : null;
      const changePercent = previousClose ? (change / previousClose) * 100 : null;

      return {
        timestamp,
        dateTime: new Date(timestamp * 1000).toISOString(),
        time: formatTaipeiTime(new Date(timestamp * 1000)).slice(0, 5),
        price,
        high: quote.high?.[index] ?? null,
        low: quote.low?.[index] ?? null,
        volume: quote.volume?.[index] ?? null,
        change,
        changePercent,
      };
    })
    .filter(Boolean);

  if (!points.length) {
    throw new Error(`${代號清單.join(', ')} 盤中分時資料為空`);
  }

  return {
    interval: '5m',
    marketDate: points.at(-1)?.dateTime?.slice(0, 10) ?? null,
    updatedAt: result.meta?.regularMarketTime
      ? new Date(result.meta.regularMarketTime * 1000).toISOString()
      : points.at(-1)?.dateTime ?? null,
    previousClose,
    latestPrice: result.meta?.regularMarketPrice ?? points.at(-1)?.price ?? null,
    high: result.meta?.regularMarketDayHigh ?? null,
    low: result.meta?.regularMarketDayLow ?? null,
    volume: result.meta?.regularMarketVolume ?? null,
    points,
    資料來源: ['Yahoo Finance Chart API'],
  };
}

async function fetchFuturesDailyBars(商品代碼, 優先日期 = null, monthCount = 6, { 舊歷史資料 = [] } = {}) {
  const 行情代碼映射 = {
    MXF: 'MTX',
    TMF: 'TMF',
  };
  const 行情代碼 = 行情代碼映射[商品代碼] ?? 商品代碼;
  const 結束日期 = 優先日期 ? new Date(`${優先日期}T12:00:00+08:00`) : new Date();
  const 完整區間開始 = new Date(結束日期);
  完整區間開始.setMonth(完整區間開始.getMonth() - monthCount);
  const 依日期索引 = new Map();
  const 結束日期文字 = formatTaipeiDate(結束日期);

  for (const row of 舊歷史資料 ?? []) {
    const date = normalizeDate(row?.date);
    if (!date || date < formatTaipeiDate(完整區間開始) || date > 結束日期文字) continue;
    依日期索引.set(date, { ...row, date });
  }

  const 舊資料末日 = [...依日期索引.keys()].sort().at(-1) ?? null;
  if (舊資料末日 && 舊資料末日 >= 結束日期文字) {
    return addDailyChangeFields([...依日期索引.values()]);
  }

  const 開始日期 = 舊資料末日
    ? addDays(new Date(`${舊資料末日}T12:00:00+08:00`), -3)
    : new Date(完整區間開始);
  if (開始日期 < 完整區間開始) {
    開始日期.setTime(完整區間開始.getTime());
  }

  for (let 區間起點 = new Date(開始日期); 區間起點 <= 結束日期; ) {
    const 區間終點 = addDays(區間起點, 27);
    if (區間終點 > 結束日期) {
      區間終點.setTime(結束日期.getTime());
    }

    const buffer = await requestWithRetry('https://www.taifex.com.tw/cht/3/futDataDown', {
      method: 'POST',
      headers: {
        'user-agent': 使用者代理,
        'accept-language': 'zh-TW,zh;q=0.9',
        accept: 'text/csv,*/*',
        'content-type': 'application/x-www-form-urlencoded',
        referer: 'https://www.taifex.com.tw/cht/3/futDailyMarketView',
      },
      body: new URLSearchParams({
        down_type: '1',
        queryStartDate: formatTaifexDownloadDate(區間起點),
        queryEndDate: formatTaifexDownloadDate(區間終點),
        commodity_id: 行情代碼,
        commodity_id2: '',
      }).toString(),
    }, {
      標籤: `${商品代碼} ${formatTaifexDownloadDate(區間起點)}-${formatTaifexDownloadDate(區間終點)} 期貨行情`,
      回應類型: 'array-buffer',
    });

    const csvText = new TextDecoder('big5').decode(buffer);
    const [header, ...rows] = parseCsvText(csvText);

    if (!header?.length) {
      區間起點 = addDays(區間終點, 1);
      continue;
    }

    const 欄位索引 = Object.fromEntries(header.map((item, index) => [item, index]));

    for (const row of rows) {
      const 交易日期 = normalizeDate(row[欄位索引['交易日期']]);
      const 交易時段 = compactText(row[欄位索引['交易時段']]);

      if (!交易日期 || 交易時段 !== '一般') {
        continue;
      }

      const 成交量 = toNumber(row[欄位索引['成交量']]);
      const 收盤價 = toNumber(row[欄位索引['收盤價']]);
      const 結算價 = toNumber(row[欄位索引['結算價']]);
      const 有效結算價 = 結算價 !== null && 結算價 > 0 ? 結算價 : null;
      const 有效收盤價 = 收盤價 !== null && 收盤價 > 0 ? 收盤價 : null;
      const 候選資料 = {
        date: 交易日期,
        contractMonth: compactText(row[欄位索引['到期月份(週別)']]),
        open: toNumber(row[欄位索引['開盤價']]),
        high: toNumber(row[欄位索引['最高價']]),
        low: toNumber(row[欄位索引['最低價']]),
        close: 有效結算價 ?? 有效收盤價,
        volume: 成交量,
        turnover: null,
        transactions: null,
      };

      if (
        候選資料.open === null ||
        候選資料.high === null ||
        候選資料.low === null ||
        候選資料.close === null ||
        候選資料.open <= 0 ||
        候選資料.high <= 0 ||
        候選資料.low <= 0 ||
        候選資料.close <= 0
      ) {
        continue;
      }

      const 舊資料 = 依日期索引.get(交易日期);
      if (!舊資料 || (候選資料.volume ?? 0) > (舊資料.volume ?? 0)) {
        依日期索引.set(交易日期, 候選資料);
      }
    }

    區間起點 = addDays(區間終點, 1);
  }

  const rows = [...依日期索引.values()];
  if (!rows.length) {
    throw new Error(`${商品代碼} 期貨歷史日線資料不足`);
  }

  return addDailyChangeFields(rows);
}

function buildTechnicalObservationSummary(name, 歷史資料) {
  const latest = 歷史資料.at(-1);
  if (!latest) return [];
  const bullets = [];

  if (latest.close > (latest.maMedium ?? Infinity) && (latest.maMedium ?? 0) > (latest.maLong ?? Infinity)) {
    bullets.push(`${name} 目前站在 MA20 與 MA60 之上，短中期均線仍偏向多方排列。`);
  } else if (latest.close < (latest.maMedium ?? -Infinity) && (latest.maMedium ?? 0) < (latest.maLong ?? -Infinity)) {
    bullets.push(`${name} 收盤落在 MA20 與 MA60 下方，現階段仍屬偏弱整理格局。`);
  } else {
    bullets.push(`${name} 目前位在均線交錯區，短線偏向震盪整理，宜觀察下一段量價方向。`);
  }

  if ((latest.rsi ?? 50) >= 70) {
    bullets.push('RSI14 已進入偏熱區，若後續量能沒有跟上，容易出現高檔震盪。');
  } else if ((latest.rsi ?? 50) <= 30) {
    bullets.push('RSI14 落在偏低區，若出現量縮止跌，反而可以留意技術性反彈。');
  } else {
    bullets.push('RSI14 仍在中性帶，代表價格慣性延續，但還沒有極端過熱或過冷。');
  }

  if ((latest.macdHist ?? 0) > 0) {
    bullets.push('MACD 柱體維持正值，短線動能仍偏向多方。');
  } else if ((latest.macdHist ?? 0) < 0) {
    bullets.push('MACD 柱體位於負值區，代表短線修正力道仍在。');
  }

  const return20 = calculateWindowReturn(歷史資料, 20);
  if (return20 !== null) {
    bullets.push(`近 20 個交易日報酬 ${return20.toFixed(2)}%，可用來觀察波段資金是否持續留在主線。`);
  }

  return bullets.slice(0, 4);
}

function calculateSimpleMovingAverage(rows, index, period) {
  if (index + 1 < period) {
    return null;
  }

  const window = rows.slice(index - period + 1, index + 1);
  const values = window
    .map((item) => toNumber(item?.close))
    .filter((value) => value !== null && value > 0);

  if (values.length !== period) {
    return null;
  }

  return values.reduce((sum, value) => sum + value, 0) / period;
}

function buildTechnicalAnalysisData({ code, name, kind, 歷史資料 }) {
  const settings = { ...defaultIndicatorSettings };
  const enrichedAll = buildIndicatorRows(歷史資料, settings).map((row, index, rows) => ({
    ...row,
    ma5: row.maFast ?? null,
    ma10: row.maShort ?? null,
    ma20: row.maMedium ?? null,
    ma60: row.maLong ?? null,
    ma240: calculateSimpleMovingAverage(rows, index, 240),
    rsi14: row.rsi ?? null,
    k9: row.stochasticK ?? null,
    d9: row.stochasticD ?? null,
  }));
  const enriched = enrichedAll
    .slice(-160)
    .map((row) => ({
      ...row,
    }));
  const latest = enriched.at(-1) ?? {};
  const previous = enriched.at(-2) ?? {};
  const technicalSignals = buildTechnicalSignalSummary(enriched, settings, { name });
  const maBullStack =
    [latest.ma5, latest.ma10, latest.ma20, latest.ma240].every((value) => value !== null) &&
    latest.ma5 > latest.ma10 &&
    latest.ma10 > latest.ma20 &&
    latest.ma20 > latest.ma240;
  const previousMaBullStack =
    [previous.ma5, previous.ma10, previous.ma20, previous.ma240].every((value) => value !== null) &&
    previous.ma5 > previous.ma10 &&
    previous.ma10 > previous.ma20 &&
    previous.ma20 > previous.ma240;
  const maStackCrossedAbove240 =
    maBullStack &&
    !previousMaBullStack &&
    [previous.ma5, previous.ma10, previous.ma20, previous.ma240].every((value) => value !== null);

  return {
    code,
    name,
    kind,
    priceDate: latest.date ?? null,
    generatedAt: getCurrentIso(),
    indicatorSettings: settings,
    歷史資料: enriched,
    technicalSignals,
    訊號摘要: summarizeSignalTitles(technicalSignals),
    最新摘要: {
      close: latest.close ?? null,
      change: latest.change ?? null,
      changePercent: latest.changePercent ?? null,
      volume: latest.volume ?? null,
      turnover: latest.turnover ?? null,
      return5: calculateWindowReturn(enriched, 5),
      return20: calculateWindowReturn(enriched, 20),
      return60: calculateWindowReturn(enriched, 60),
    },
    最新指標: {
      maFast: latest.maFast ?? null,
      maShort: latest.maShort ?? null,
      maMedium: latest.maMedium ?? null,
      maLong: latest.maLong ?? null,
      ma5: latest.ma5 ?? null,
      ma10: latest.ma10 ?? null,
      ma20: latest.ma20 ?? null,
      ma60: latest.ma60 ?? null,
      ma240: latest.ma240 ?? null,
      rsi: latest.rsi ?? null,
      rsi14: latest.rsi14 ?? null,
      stochasticK: latest.stochasticK ?? null,
      stochasticD: latest.stochasticD ?? null,
      k9: latest.k9 ?? null,
      d9: latest.d9 ?? null,
      macd: latest.macd ?? null,
      macdSignal: latest.macdSignal ?? null,
      macdHist: latest.macdHist ?? null,
      maBullStack,
      maStackCrossedAbove240,
    },
    觀察摘要: buildTechnicalObservationSummary(name, enriched),
    資料來源: ['Yahoo Finance Chart API'],
  };
}

const 持股分級標籤 = {
  1: '1 張以下',
  2: '1-5 張',
  3: '5-10 張',
  4: '10-15 張',
  5: '15-20 張',
  6: '20-30 張',
  7: '30-40 張',
  8: '40-50 張',
  9: '50-100 張',
  10: '100-200 張',
  11: '200-400 張',
  12: '400-600 張',
  13: '600-800 張',
  14: '800-1,000 張',
  15: '1,000 張以上',
  16: '差異數調整',
  17: '合計',
};

async function fetchTdccHoldingDistributionIndex() {
  const text = await requestWithRetry('https://opendata.tdcc.com.tw/getOD.ashx?id=1-5', {
    headers: {
      'user-agent': 使用者代理,
      'accept-language': 'zh-TW,zh;q=0.9',
      accept: 'text/csv,*/*',
    },
  }, {
    標籤: 'TDCC 持股分級資料',
    回應類型: 'text',
  });
  const lines = text.trim().split(/\r?\n/).slice(1);
  const map = new Map();

  for (const line of lines) {
    const [date, codeRaw, levelRaw, holdersRaw, sharesRaw, ratioRaw] = line.split(',');
    const code = String(codeRaw ?? '').trim();
    const level = Number(levelRaw);

    if (!code || !Number.isFinite(level)) continue;

    if (!map.has(code)) {
      map.set(code, { date, bands: [] });
    }

    map.get(code).bands.push({
      level,
      label: 持股分級標籤[level] ?? `分級 ${level}`,
      holders: toNumber(holdersRaw),
      shares: toNumber(sharesRaw),
      ratio: toNumber(ratioRaw),
    });
  }

  for (const entry of map.values()) {
    entry.bands.sort((left, right) => left.level - right.level);
  }

  return map;
}

function buildHoldingDistributionSummary(entry, previousSummary = null) {
  if (!entry) {
    return previousSummary
      ? {
          ...previousSummary,
          stale: true,
          sourceHealth: {
            status: 'stale',
            source: 'deployed-cache',
            dataDate: previousSummary.date ?? null,
            reason: 'TDCC 本次資料暫時無法取得',
          },
        }
      : null;
  }

  const bands = entry.bands;
  const retailRatio = bands
    .filter((item) => item.level >= 1 && item.level <= 3)
    .reduce((total, item) => total + (item.ratio ?? 0), 0);
  const largeHolderRatio = bands
    .filter((item) => item.level >= 12 && item.level <= 15)
    .reduce((total, item) => total + (item.ratio ?? 0), 0);
  const totalRow = bands.find((item) => item.level === 17);

  return {
    date: normalizeDate(entry.date),
    retailRatio,
    largeHolderRatio,
    retailRatioDelta:
      previousSummary?.retailRatio !== undefined && previousSummary?.retailRatio !== null
        ? retailRatio - previousSummary.retailRatio
        : null,
    largeHolderRatioDelta:
      previousSummary?.largeHolderRatio !== undefined && previousSummary?.largeHolderRatio !== null
        ? largeHolderRatio - previousSummary.largeHolderRatio
        : null,
    totalHolders: totalRow?.holders ?? null,
    totalRatio: totalRow?.ratio ?? null,
    bands,
    資料說明: '依 TDCC 持股分級，散戶定義為 10 張以下，大戶定義為 400 張以上。',
  };
}

function calculateChangePercent(收盤價, 漲跌值) {
  if (收盤價 === null || 漲跌值 === null) return null;
  const 前收 = 收盤價 - 漲跌值;
  if (!前收) return null;
  return (漲跌值 / 前收) * 100;
}

function buildListedStockMarketData(item) {
  const 收盤價 = toNumber(item.ClosingPrice);
  const 方向 = item.Dir ?? parseTwseChangeDirection(item['漲跌(+/-)']);
  const 漲跌值 = toNumber(`${方向 === '-' ? '-' : ''}${item.Change ?? item['漲跌價差'] ?? ''}`);

  return {
    代號: compactText(item.Code),
    名稱: compactText(item.Name),
    日期: convertRocDateToIso(item.Date),
    開盤價: toNumber(item.OpeningPrice),
    最高價: toNumber(item.HighestPrice),
    最低價: toNumber(item.LowestPrice),
    收盤價,
    漲跌值,
    漲跌幅: calculateChangePercent(收盤價, 漲跌值),
    成交量: toNumber(item.TradeVolume),
    成交值: toNumber(item.TradeValue),
    成交筆數: toNumber(item.Transaction),
  };
}

function parseTpexSignedChange(value) {
  const text = compactText(value);
  if (!text) return null;
  const numeric = toNumber(text);
  if (numeric === null) return null;
  return text.startsWith('-') ? -Math.abs(numeric) : Math.abs(numeric);
}

function buildTpexStockMarketData(item) {
  const 收盤價 = toNumber(item.Close);
  const 漲跌值 = parseTpexSignedChange(item.Change);

  return {
    代號: compactText(item.SecuritiesCompanyCode),
    名稱: compactText(item.CompanyName),
    日期: convertRocDateToIso(item.Date),
    開盤價: toNumber(item.Open),
    最高價: toNumber(item.High),
    最低價: toNumber(item.Low),
    收盤價,
    漲跌值,
    漲跌幅: calculateChangePercent(收盤價, 漲跌值),
    成交量: toNumber(item.TradingShares),
    成交值: toNumber(item.TransactionAmount),
    成交筆數: toNumber(item.TransactionNumber),
    市場: '上櫃',
  };
}

function buildTpexValuationRow(item) {
  return {
    Code: compactText(item.SecuritiesCompanyCode),
    Name: compactText(item.CompanyName),
    PEratio: item.PriceEarningRatio,
    DividendYield: item.YieldRatio,
    PBratio: item.PriceBookRatio,
    Date: convertRocDateToIso(item.Date),
  };
}

function mergeMarketStockRows(...rowGroups) {
  const map = new Map();

  for (const rows of rowGroups) {
    for (const item of rows ?? []) {
      const code = compactText(item?.代號);
      if (!code || map.has(code)) continue;
      map.set(code, item);
    }
  }

  return [...map.values()];
}

function buildPopularStockData(item) {
  const 收盤價 = toNumber(item.ClosingPrice);
  const 方向 = item.Dir ?? parseTwseChangeDirection(item['漲跌(+/-)']);
  const 漲跌值 = toNumber(`${方向 === '-' ? '-' : ''}${item.Change ?? item['漲跌價差'] ?? ''}`);

  return {
    代號: compactText(item.Code),
    名稱: compactText(item.Name),
    收盤價,
    漲跌值,
    漲跌幅: calculateChangePercent(收盤價, 漲跌值),
    成交量: toNumber(item.TradeVolume),
    成交筆數: toNumber(item.Transaction),
  };
}

function buildIndexCardData(indexRows) {
  const 規則 = [
    { 簡稱: '加權指數', patterns: [/發行量加權股價指數/] },
    { 簡稱: '寶島指數', patterns: [/寶島股價指數/] },
    { 簡稱: '電子類', patterns: [/電子類指數/, /電子工業類指數/, /資訊科技/ ] },
    { 簡稱: '金融類', patterns: [/金融保險類指數/, /金融保險/] },
  ];

  return 規則
    .map((rule) => {
      const row = indexRows.find((item) => rule.patterns.some((pattern) => pattern.test(item['指數'] ?? item['報酬指數'] ?? '')));

      if (!row) return null;

      const 漲跌方向 = parseTwseChangeDirection(row['漲跌(+/-)'] ?? row['漲跌']);
      const 漲跌點數 = toNumber(`${漲跌方向 === '-' ? '-' : ''}${row['漲跌點數'] ?? ''}`);
      const 指數值 = toNumber(row['收盤指數']);
      const 直接百分比 = toNumber(`${漲跌方向 === '-' ? '-' : ''}${row['漲跌百分比'] ?? row['漲跌百分比(%)'] ?? ''}`);
      const 漲跌百分比 =
        直接百分比 !== null
          ? 直接百分比
          : 指數值 !== null && 漲跌點數 !== null && 指數值 !== 漲跌點數
            ? (漲跌點數 / (指數值 - 漲跌點數)) * 100
            : null;

      return {
        簡稱: rule.簡稱,
          名稱: row['指數'] ?? row['報酬指數'],
          指數值,
          漲跌點數,
          漲跌百分比,
        走勢: 漲跌點數 > 0 ? '偏多' : 漲跌點數 < 0 ? '回檔' : '整理',
      };
    })
    .filter(Boolean);
}

function buildMarketBreadthData(rows, asOfDate = null) {
  const 新制列 = rows.filter((item) => item && Object.prototype.hasOwnProperty.call(item, '股票') && Object.prototype.hasOwnProperty.call(item, '整體市場'));

  if (新制列.length) {
    const 解析數值 = (value) => {
      const match = String(value ?? '').match(/([\d,]+)(?:\(([\d,]+)\))?/);
      return {
        數量: toNumber(match?.[1]),
        極值: toNumber(match?.[2]),
      };
    };
    const 找列 = (keyword) => 新制列.find((item) => compactText(item['類型']).includes(keyword)) ?? null;
    const 上漲列 = 找列('上漲');
    const 下跌列 = 找列('下跌');
    const 持平列 = 找列('持平');
    const 未成交列 = 找列('未成交');
    const 無比價列 = 找列('無比價');
    const 建立摘要 = (key) => {
      const 上漲 = 解析數值(上漲列?.[key]);
      const 下跌 = 解析數值(下跌列?.[key]);
      return {
        類型: key,
        資料日期: asOfDate ?? normalizeDate(上漲列?.出表日期) ?? null,
        上漲: 上漲.數量,
        漲停: 上漲.極值,
        下跌: 下跌.數量,
        跌停: 下跌.極值,
        持平: toNumber(持平列?.[key]),
        未成交: toNumber(未成交列?.[key]),
        無比價: toNumber(無比價列?.[key]),
        強弱比: 下跌.數量 ? 上漲.數量 / 下跌.數量 : 上漲.數量 ? null : 1,
        淨上漲家數: (上漲.數量 ?? 0) - (下跌.數量 ?? 0),
      };
    };
    const 股票市場 = 建立摘要('股票');
    const 整體市場 = 建立摘要('整體市場');
    const 主體 = 股票市場 ?? 整體市場;
    return {
      資料日期: 主體?.資料日期 ?? null,
      股票市場,
      整體市場,
      強弱比: 股票市場?.強弱比 ?? 整體市場?.強弱比 ?? null,
      淨上漲家數: 股票市場?.淨上漲家數 ?? 整體市場?.淨上漲家數 ?? null,
      市場情緒:
        (股票市場?.強弱比 ?? 整體市場?.強弱比 ?? 1) >= 1.15
          ? '多方擴散'
          : (股票市場?.強弱比 ?? 整體市場?.強弱比 ?? 1) <= 0.85
            ? '空方擴散'
            : '輪動整理',
    };
  }

  const 解析單列 = (matcher) => {
    const row = rows.find((item) => matcher(compactText(item['類型'])));
    if (!row) return null;

    const 上漲 = toNumber(row['上漲']);
    const 下跌 = toNumber(row['下跌']);

    return {
      類型: compactText(row['類型']),
      資料日期: convertRocDateToIso(row['出表日期']),
      上漲,
      漲停: toNumber(row['漲停']),
      下跌,
      跌停: toNumber(row['跌停']),
      持平: toNumber(row['持平']),
      未成交: toNumber(row['未成交']),
      無比價: toNumber(row['無比價']),
      強弱比: 下跌 ? 上漲 / 下跌 : 上漲 ? null : 1,
      淨上漲家數: (上漲 ?? 0) - (下跌 ?? 0),
    };
  };

  const 股票市場 = 解析單列((value) => value.includes('股票'));
  const 整體市場 = 解析單列((value) => value.includes('整體市場') || value === '整體');
  const 主體 = 股票市場 ?? 整體市場;

  if (!主體) return null;

  return {
    資料日期: 主體.資料日期,
    股票市場,
    整體市場,
    強弱比: 股票市場?.強弱比 ?? 整體市場?.強弱比 ?? null,
    淨上漲家數: 股票市場?.淨上漲家數 ?? 整體市場?.淨上漲家數 ?? null,
    市場情緒:
      (股票市場?.強弱比 ?? 整體市場?.強弱比 ?? 1) >= 1.15
        ? '多方擴散'
        : (股票市場?.強弱比 ?? 整體市場?.強弱比 ?? 1) <= 0.85
          ? '空方擴散'
          : '輪動整理',
  };
}

function buildForeignSectorFocus(rows) {
  const 全部類股 = rows
    .map((item) => ({
      產業名稱: compactText(item.IndustryCat),
      上市檔數: toNumber(item.Numbers),
      總股數: toNumber(item.ShareNumber),
      外資持股數: toNumber(item.ForeignMainlandAreaShare),
      外資持股比: toNumber(item.Percentage),
    }))
    .filter((item) => item.產業名稱 && item.產業名稱 !== 'ETF');

  const 高比重類股 = [...全部類股]
    .sort((left, right) => (right.外資持股比 ?? 0) - (left.外資持股比 ?? 0))
    .slice(0, 8);
  const 低比重類股 = [...全部類股]
    .filter((item) => (item.上市檔數 ?? 0) >= 5)
    .sort((left, right) => (left.外資持股比 ?? Infinity) - (right.外資持股比 ?? Infinity))
    .slice(0, 6);

  return {
    高比重類股,
    低比重類股,
  };
}

function buildForeignHoldingFocus(rows) {
  return rows
    .filter((item) => isCommonStockCode(item.Code))
    .map((item) => ({
      排名: toNumber(item.Rank),
      代號: compactText(item.Code),
      名稱: compactText(item.Name),
      發行股數: toNumber(item.ShareNumber),
      外資持有股數: toNumber(item.SharesHeld),
      外資持股比: toNumber(item.SharesHeldPer),
      尚可投資比: toNumber(item.AvailableInvestPer),
      投資上限: toNumber(item.Upperlimit),
    }))
    .slice(0, 10);
}

function buildMarketObservationSummary({ 大盤摘要, 近五日節奏, 熱門股, 指數卡片, 市場廣度, 外資類股焦點 }) {
  const 摘要 = [];
  const 平均成交值 =
    近五日節奏.reduce((total, item) => total + (item.成交值 ?? 0), 0) / (近五日節奏.length || 1);
  const 電子類 = 指數卡片.find((item) => item.簡稱 === '電子類');
  const 強勢股 = 熱門股.filter((item) => (item.漲跌幅 ?? 0) > 0).slice(0, 3);

  if ((大盤摘要.漲跌幅 ?? 0) > 0) {
    摘要.push(`加權指數收在 ${大盤摘要.加權指數} 點之上，單日漲幅 ${大盤摘要.漲跌幅.toFixed(2)}%，盤面仍由多方掌握。`);
  } else if ((大盤摘要.漲跌幅 ?? 0) < 0) {
    摘要.push(`加權指數回落至 ${大盤摘要.加權指數} 點，短線先看量能是否能重新回溫。`);
  } else {
    摘要.push('加權指數接近平盤，短線更適合觀察量價是否重新擴散。');
  }

  if ((大盤摘要.成交值 ?? 0) >= 平均成交值 * 1.05) {
    摘要.push('今日成交值高於近五日均值，代表資金仍積極在主流股之間輪動。');
  } else {
    摘要.push('今日成交值低於近五日均值，追價力道稍微降溫，節奏上宜偏向分批。');
  }

  if (市場廣度?.股票市場?.上漲 && 市場廣度?.股票市場?.下跌) {
    const 強弱比 = 市場廣度.股票市場.強弱比 ?? 1;
    const 文字 = `上市股票上漲 ${市場廣度.股票市場.上漲} 家、下跌 ${市場廣度.股票市場.下跌} 家`;

    if (強弱比 >= 1.15) {
      摘要.push(`${文字}，市場廣度轉佳，盤面不是只靠權值股撐盤。`);
    } else if (強弱比 <= 0.85) {
      摘要.push(`${文字}，市場廣度偏弱，短線宜留意輪動是否只剩少數族群。`);
    }
  }

  if (電子類 && (電子類.漲跌百分比 ?? 0) > (大盤摘要.漲跌幅 ?? 0)) {
    摘要.push('電子類指數表現優於大盤，科技股仍是短線人氣核心。');
  }

  if (外資類股焦點?.高比重類股?.length) {
    const 類股 = 外資類股焦點.高比重類股
      .slice(0, 2)
      .map((item) => item.產業名稱)
      .join('、');
    摘要.push(`外資持股比相對集中的類股落在 ${類股}，可當作中期資金偏好的參考座標。`);
  }

  if (強勢股.length) {
    摘要.push(`熱門股以 ${強勢股.map((item) => item.名稱).join('、')} 最具人氣，短線可留意是否延續量價結構。`);
  }

  return 摘要.slice(0, 5);
}

async function fetchMarketOverview(優先日期 = null, 既有市場總覽 = null, pairedRetry = false) {
  const 查詢日期物件 = createTaipeiNoonDate(優先日期);
  const 今日查詢字串 = formatDateQuery(查詢日期物件);
  const [
    盤後總覽結果,
    盤後熱門股結果,
    盤後估值結果,
    indexRowsOpenApi,
    hotRowsOpenApi,
    intradayRows,
    trendRows,
    stockRowsOpenApi,
    valuationRowsOpenApi,
    tpexDailyRows,
    tpexValuationRows,
    breadthRowsOpenApi,
    foreignIndustryRows,
    foreignTopRows,
  ] = await Promise.all([
    fetchTwseAfterTradingOverview(今日查詢字串).catch(() => null),
    fetchTwseAfterTradingPopularStocks(今日查詢字串).catch(() => null),
    fetchTwseAfterTradingValuation(今日查詢字串).catch(() => null),
    fetchJsonOrFallback('https://openapi.twse.com.tw/v1/exchangeReport/MI_INDEX', [], 'TWSE OpenAPI MI_INDEX'),
    fetchJsonOrFallback('https://openapi.twse.com.tw/v1/exchangeReport/MI_INDEX20', [], 'TWSE OpenAPI MI_INDEX20'),
    fetchJsonOrFallback('https://openapi.twse.com.tw/v1/exchangeReport/MI_5MINS', [], 'TWSE OpenAPI MI_5MINS'),
    fetchJsonOrFallback('https://openapi.twse.com.tw/v1/exchangeReport/FMTQIK', [], 'TWSE OpenAPI FMTQIK'),
    fetchJsonOrFallback('https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL', [], 'TWSE OpenAPI STOCK_DAY_ALL'),
    fetchJsonOrFallback('https://openapi.twse.com.tw/v1/exchangeReport/BWIBBU_ALL', [], 'TWSE OpenAPI BWIBBU_ALL'),
    fetchJsonOrFallback('https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes', [], 'TPEx OpenAPI daily close quotes'),
    fetchJsonOrFallback('https://www.tpex.org.tw/openapi/v1/tpex_mainboard_peratio_analysis', [], 'TPEx OpenAPI peratio analysis'),
    fetchJsonOrFallback('https://openapi.twse.com.tw/v1/opendata/twtazu_od', [], 'TWSE OpenAPI twtazu_od'),
    fetchJsonOrFallback('https://openapi.twse.com.tw/v1/fund/MI_QFIIS_cat', [], 'TWSE OpenAPI MI_QFIIS_cat'),
    fetchJsonOrFallback('https://openapi.twse.com.tw/v1/fund/MI_QFIIS_sort_20', [], 'TWSE OpenAPI MI_QFIIS_sort_20'),
  ]);
  if (pairedRetry && (盤後總覽結果?.date !== 優先日期 || !盤後總覽結果.stockRows?.length)) {
    throw new Error('缺少同日期上市行情，停止發布');
  }
  const indexRows = 盤後總覽結果?.indexRows?.length ? 盤後總覽結果.indexRows : indexRowsOpenApi;
  const hotRows = 盤後熱門股結果?.length ? 盤後熱門股結果 : hotRowsOpenApi;
  const stockRows = 盤後總覽結果?.stockRows?.length ? 盤後總覽結果.stockRows : stockRowsOpenApi;
  const valuationRows = [
    ...(盤後估值結果?.length ? 盤後估值結果 : valuationRowsOpenApi),
    ...(tpexValuationRows ?? []).filter((item) => isCommonStockCode(item.SecuritiesCompanyCode)).map(buildTpexValuationRow),
  ];

  const 指數卡片 = buildIndexCardData(indexRows);
  let 節奏原始列 = [...trendRows];
  let 節奏補充來源 = null;
  if (new Set(節奏原始列.map((item) => convertRocDateToIso(item?.Date)).filter(Boolean)).size < 5) {
    const 前月月底 = new Date(查詢日期物件);
    前月月底.setDate(0);
    try {
      const 前月節奏列 = await fetchTwseMarketCadenceMonth(formatDateQuery(前月月底));
      節奏原始列 = [...前月節奏列, ...節奏原始列];
      if (前月節奏列.length) 節奏補充來源 = 'twse-afterTrading-fmtqik-previous-month';
    } catch (error) {
      console.warn(`[市場節奏補充略過] ${getErrorSummary(error)}`);
    }
  }
  const 端點近五日節奏 = 節奏原始列
    .map((item) => ({
      日期: convertRocDateToIso(item.Date),
      指數: toNumber(item.TAIEX),
      漲跌點數: toNumber(item.Change),
      成交量: toNumber(item.TradeVolume),
      成交值: toNumber(item.TradeValue),
      成交筆數: toNumber(item.Transaction),
    }))
    .filter((item) => item.日期 && (!pairedRetry || item.日期 <= 優先日期))
    .sort((left, right) => left.日期.localeCompare(right.日期))
    .slice(-5);
  const 端點節奏日期 = new Set(端點近五日節奏.map((item) => item.日期));
  const 近五日節奏索引 = new Map(
    (既有市場總覽?.近五日節奏 ?? [])
      .filter((item) => normalizeDate(item?.日期))
      .map((item) => [normalizeDate(item.日期), { ...item, 日期: normalizeDate(item.日期) }]),
  );
  for (const item of 端點近五日節奏) {
    近五日節奏索引.set(item.日期, item);
  }
  const 近五日節奏 = [...近五日節奏索引.values()]
    .sort((left, right) => left.日期.localeCompare(right.日期))
    .slice(-5);
  if (盤後總覽結果?.date && 盤後總覽結果.marketStats) {
    const 加權指數列 = indexRows.find((item) => /發行量加權股價指數/.test(item['指數'] ?? item['報酬指數'] ?? ''));
    const 漲跌方向 = parseTwseChangeDirection(加權指數列?.['漲跌(+/-)'] ?? 加權指數列?.['漲跌']);
    const 盤後當日節奏 = {
      日期: 盤後總覽結果.date,
      指數: toNumber(加權指數列?.['收盤指數']),
      漲跌點數: toNumber(`${漲跌方向 === '-' ? '-' : ''}${加權指數列?.['漲跌點數'] ?? ''}`),
      成交量: 盤後總覽結果.marketStats.成交量,
      成交值: 盤後總覽結果.marketStats.成交值,
      成交筆數: 盤後總覽結果.marketStats.成交筆數,
    };
    const 既有當日索引 = 近五日節奏.findIndex((item) => item.日期 === 盤後總覽結果.date);
    if (既有當日索引 >= 0) {
      近五日節奏[既有當日索引] = 盤後當日節奏;
    } else {
      近五日節奏.push(盤後當日節奏);
    }
    近五日節奏.sort((left, right) => left.日期.localeCompare(right.日期));
    while (近五日節奏.length > 5) {
      近五日節奏.shift();
    }
  }
  const 沿用節奏日期 = 近五日節奏
    .map((item) => item.日期)
    .filter((date) => !端點節奏日期.has(date) && date !== 盤後總覽結果?.date);

  const 最新大盤 = 近五日節奏.at(-1) ?? {};
  const 盤中原始資料 = [...intradayRows].reverse().find((item) => item.AccTradeValue) ?? intradayRows.at(-1) ?? {};
  const 上市個股 = stockRows
    .filter((item) => isCommonStockCode(item.Code))
    .map(buildListedStockMarketData);
  const 盤後資料日期 = 最新大盤.日期 ?? 指數卡片[0]?.日期 ?? null;
  const { resolveTpexDailyQuotes } = await import('./lib/tpex-daily-quotes.mjs');
  const 上櫃行情 = await resolveTpexDailyQuotes({
    date: 盤後資料日期, openApi: tpexDailyRows, normalizeDate: convertRocDateToIso, fetchJson,
    readCache: () => Promise.all([
      readJsonIfExists(path.join(選股雷達資料目錄, 'potential-sources.json')),
      readJsonIfExists(path.join(資料目錄, 'stocks', 'search.json')),
    ]),
  });
  if (!上櫃行情.rows.length) {
    // TWSE may finalize before TPEx. Only rebuild the pair on the last
    // published common day. Never backdate an intraday or single-venue row.
    const previous = 既有市場總覽?.盤後資料日期;
    if (!pairedRetry && previous && previous < 盤後資料日期 && 近五日節奏.at(-2)?.日期 === previous) {
      const pair = await fetchMarketOverview(previous, 既有市場總覽, true);
      const health = pair.市場總覽.sourceHealth;
      health.status = 'partial';
      health.requestedMarketDate = 盤後資料日期;
      health.missingDatasets.push(盤後資料日期 + ' 上櫃收盤待公布');
      pair.市場總覽.stale = true;
      console.warn('[等待完整收盤] ' + 盤後資料日期 + ' 上櫃報表未齊，上市與上櫃同步採 ' + previous);
      return pair;
    }
    throw new Error('上櫃行情缺少同日有效資料，禁止發布縮水名單 ' + 盤後資料日期);
  }
  const 上櫃個股 = 上櫃行情.rows.map(buildTpexStockMarketData);
  const 全部個股 = mergeMarketStockRows(上市個股, 上櫃個股);
  const 個股索引 = new Map(全部個股.map((item) => [item.代號, item]));
  const 評價索引 = new Map(
    valuationRows
      .filter((item) => isCommonStockCode(item.Code))
      .map((item) => [
        compactText(item.Code),
        {
          本益比: toNumber(item.PEratio),
          殖利率: toNumber(item.DividendYield),
          股價淨值比: toNumber(item.PBratio),
        },
      ]),
  );
  const 熱門股 = hotRows
    .filter((item) => isCommonStockCode(item.Code))
    .map(buildPopularStockData)
    .slice(0, 10);
  const 成交排行 = [...全部個股]
    .sort((left, right) => (right.成交值 ?? 0) - (left.成交值 ?? 0))
    .slice(0, 10);
  const 強勢股 = [...全部個股]
    .filter((item) => (item.成交值 ?? 0) >= 300000000 && item.漲跌幅 !== null)
    .sort((left, right) => (right.漲跌幅 ?? -Infinity) - (left.漲跌幅 ?? -Infinity))
    .slice(0, 10);
  const 外資類股焦點 = buildForeignSectorFocus(foreignIndustryRows);
  const 外資持股焦點 = buildForeignHoldingFocus(foreignTopRows);
  // During the session today's MI_INDEX does not exist yet. Only use breadth
  // for the last completed trading day, even if twtazu_od serves old rows.
  let breadthRows = 盤後總覽結果?.date === 盤後資料日期 ? 盤後總覽結果.breadthRows : [];
  if (!breadthRows.length && 盤後資料日期) {
    breadthRows = breadthRowsOpenApi.filter(row => convertRocDateToIso(row.出表日期) === 盤後資料日期);
    if (!breadthRows.length && 盤後資料日期.replaceAll('-', '') !== 今日查詢字串) {
      const lastReport = await fetchTwseAfterTradingOverview(盤後資料日期.replaceAll('-', '')).catch(() => null);
      breadthRows = lastReport?.breadthRows ?? [];
    }
  }
  const 市場廣度 = buildMarketBreadthData(breadthRows, 盤後資料日期)
    ?? (既有市場總覽?.市場廣度?.資料日期 === 盤後資料日期 ? 既有市場總覽.市場廣度 : null);

  const 大盤摘要 = {
    資料日期: 盤後資料日期,
    加權指數: 最新大盤.指數 ?? null,
    漲跌點數: 最新大盤.漲跌點數 ?? null,
    漲跌幅: 最新大盤.指數 && 最新大盤.漲跌點數
      ? (最新大盤.漲跌點數 / (最新大盤.指數 - 最新大盤.漲跌點數)) * 100
      : null,
    成交量: 最新大盤.成交量 ?? null,
    成交值: 最新大盤.成交值 ?? null,
    成交筆數: 最新大盤.成交筆數 ?? null,
  };
  let 技術面資料 = null;
  let 盤中走勢 = null;
  let 即時狀態 = null;

  try {
    技術面資料 = buildTechnicalAnalysisData({
      code: '^TWII',
      name: '加權指數',
      kind: 'index',
      歷史資料: await fetchIndexDailyBars('^TWII', 6),
    });
  } catch (error) {
    技術面資料 = {
      code: '^TWII',
      name: '加權指數',
      kind: 'index',
      priceDate: 最新大盤.日期 ?? null,
      generatedAt: getCurrentIso(),
      歷史資料: [],
      最新摘要: {},
      最新指標: {},
      觀察摘要: [`大盤技術資料暫時無法更新：${error instanceof Error ? error.message : String(error)}`],
      資料來源: ['Yahoo Finance Chart API'],
    };
  }

  try {
    盤中走勢 = await fetchYahooIntradaySeries(['^TWII']);
  } catch (error) {
    盤中走勢 = {
      interval: '5m',
      marketDate: 最新大盤.日期 ?? null,
      updatedAt: null,
      previousClose: null,
      latestPrice: null,
      high: null,
      low: null,
      volume: null,
      points: [],
      錯誤訊息: error instanceof Error ? error.message : String(error),
      資料來源: ['Yahoo Finance Chart API'],
    };
  }

  {
    const 排行代號 = [...new Set([...熱門股, ...成交排行, ...強勢股].map((item) => item.代號).filter(Boolean))];
    const [即時大盤結果, 即時個股結果] = await Promise.allSettled([
      fetchMisMarketSnapshot(),
      排行代號.length ? fetchMisStockSnapshotsBatch(排行代號) : Promise.resolve(new Map()),
    ]);

    const 即時大盤快照 = 即時大盤結果.status === 'fulfilled' ? 即時大盤結果.value : null;
    const 即時個股快照 = 即時個股結果.status === 'fulfilled' ? 即時個股結果.value : new Map();

    if (即時大盤快照?.marketDate > 盤後資料日期) {
      大盤摘要.資料日期 = 即時大盤快照.marketDate ?? 大盤摘要.資料日期;
      大盤摘要.加權指數 = 即時大盤快照.lastPrice ?? 大盤摘要.加權指數;
      大盤摘要.漲跌點數 = 即時大盤快照.change ?? 大盤摘要.漲跌點數;
      大盤摘要.漲跌幅 = 即時大盤快照.changePercent ?? 大盤摘要.漲跌幅;

      const 加權指數卡 = 指數卡片.find((item) => item.簡稱 === '加權指數');

      if (加權指數卡) {
        加權指數卡.指數值 = 即時大盤快照.lastPrice ?? 加權指數卡.指數值;
        加權指數卡.漲跌點數 = 即時大盤快照.change ?? 加權指數卡.漲跌點數;
        加權指數卡.漲跌百分比 = 即時大盤快照.changePercent ?? 加權指數卡.漲跌百分比;
        加權指數卡.走勢 = (即時大盤快照.change ?? 0) > 0 ? '偏多' : (即時大盤快照.change ?? 0) < 0 ? '回檔' : '整理';
      }

      即時狀態 = {
        marketDate: 即時大盤快照.marketDate ?? null,
        updatedAt: 即時大盤快照.updatedAt ?? null,
        updatedTime: formatMisDisplayTime(即時大盤快照.marketTime) ?? 盤中原始資料.Time ?? null,
        sources: ['TWSE MIS 即時指數', 'TWSE OpenAPI MI_5MINS'],
      };
    }

    for (const key of ['熱門股', '成交排行', '強勢股']) {
      const 原始列表 = key === '熱門股' ? 熱門股 : key === '成交排行' ? 成交排行 : 強勢股;
      const 覆蓋後列表 = 原始列表.map((item) => 即時個股快照.get(item.代號)?.marketDate > 盤後資料日期
        ? applyMisSnapshotToRankItem(item, 即時個股快照) : item);

      if (key === '熱門股') {
        熱門股.splice(0, 熱門股.length, ...覆蓋後列表);
      } else if (key === '成交排行') {
        成交排行.splice(0, 成交排行.length, ...覆蓋後列表);
      } else {
        強勢股.splice(0, 強勢股.length, ...覆蓋後列表);
      }
    }
  }

  const 觀察摘要 = buildMarketObservationSummary({ 大盤摘要, 近五日節奏, 熱門股, 指數卡片, 市場廣度, 外資類股焦點 });

  if (即時狀態?.marketDate && 盤後資料日期 && 即時狀態.marketDate !== 盤後資料日期) {
    const 即時時間 = 即時狀態.updatedTime ? ` ${即時狀態.updatedTime}` : '';
    觀察摘要.unshift(`盤中即時資料已更新到 ${即時狀態.marketDate}${即時時間}，以下排行與摘要基底仍沿用 ${盤後資料日期} 的盤後資料。`);
  }
  const 市場缺少資料集 = [
    !indexRows.length ? '上市指數' : null,
    !stockRows.length ? '上市個股行情' : null,
    !上櫃個股.length ? '上櫃個股行情' : null,
    !valuationRows.length ? '估值' : null,
    !breadthRows.length ? '市場廣度' : null,
    !近五日節奏.length ? '市場節奏' : null,
  ].filter(Boolean);
  const 市場來源狀態 = 市場缺少資料集.length || 沿用節奏日期.length ? 'partial' : 'healthy';

  return {
    市場總覽: {
      資料日期: 盤後資料日期,
      盤後資料日期,
      排行基準日期: 盤後資料日期,
      指數卡片,
      大盤摘要,
      技術面資料,
      盤中走勢,
      盤中脈動: {
        資料日期: 即時狀態?.marketDate ?? 盤後資料日期,
        更新時間: 盤中原始資料.Time ?? null,
        累計委買筆數: toNumber(盤中原始資料.AccBidOrders),
        累計委買張數: toNumber(盤中原始資料.AccBidVolume),
        累計委賣筆數: toNumber(盤中原始資料.AccAskOrders),
        累計委賣張數: toNumber(盤中原始資料.AccAskVolume),
        累計成交筆數: toNumber(盤中原始資料.AccTransaction),
        累計成交張數: toNumber(盤中原始資料.AccTradeVolume),
        累計成交值: toNumber(盤中原始資料.AccTradeValue),
      },
      即時狀態,
      市場廣度,
      外資類股焦點,
      外資持股焦點,
      熱門股,
      成交排行,
      強勢股,
      近五日節奏,
      stale: 市場來源狀態 !== 'healthy',
      sourceHealth: {
        status: 市場來源狀態,
        source: 'twse-tpex-market-data',
        dataDate: 盤後資料日期,
        tpexDailyQuotes: 上櫃行情.health,
        missingDatasets: 市場缺少資料集,
        marketCadence: {
          status: 沿用節奏日期.length ? 'stale' : 'healthy',
          source: 沿用節奏日期.length ? 'deployed-dashboard+twse' : 'twse-fmtqik',
          cachedDates: 沿用節奏日期,
          supplementalSource: 節奏補充來源,
        },
      },
      觀察摘要,
      資料說明: [
        'TWSE OpenAPI：MI_INDEX、MI_5MINS、FMTQIK、MI_INDEX20、STOCK_DAY_ALL、twtazu_od、MI_QFIIS_cat、MI_QFIIS_sort_20',
        'TPEx OpenAPI：tpex_mainboard_daily_close_quotes、tpex_mainboard_peratio_analysis',
        '盤中大盤與個股即時覆蓋：TWSE MIS 即時指數與即時行情。',
        '熱門股以成交量與成交值為主，並排除 ETF 與受益證券，聚焦上市與上櫃一般股票。',
      ],
    },
    closingReports: { twse: 上市個股, tpex: 上櫃個股 },
    全部個股,
    個股索引,
    評價索引,
  };
}

function buildCompanyProfileData(row) {
  if (!row) return null;

  return {
    公司名稱: pickFirstText(row, ['公司名稱', 'CompanyName']),
    公司簡稱: pickFirstText(row, ['公司簡稱', 'CompanyAbbreviation']),
    產業代碼: pickFirstText(row, ['產業別', 'SecuritiesIndustryCode']),
    董事長: pickFirstText(row, ['董事長', 'Chairman']),
    總經理: pickFirstText(row, ['總經理', 'GeneralManager']),
    發言人: pickFirstText(row, ['發言人', 'Spokesman']),
    成立日期: convertRocDateToIso(row['成立日期'] ?? row['DateOfIncorporation']),
    上市日期: convertRocDateToIso(row['上市日期'] ?? row['DateOfListing']),
    實收資本額: pickFirstNumber(row, ['實收資本額', 'Paidin.Capital.NTDollars']),
    已發行股數: pickFirstNumber(row, ['已發行普通股數或TDR原股發行股數', 'IssueShares']),
    面額: pickFirstText(row, ['普通股每股面額', 'ParValueOfCommonStock']),
    住址: pickFirstText(row, ['住址', 'Address']),
    網址: pickFirstText(row, ['網址', 'WebAddress']),
    更新日期: convertRocDateToIso(row['出表日期'] ?? row['Date']),
  };
}

function buildMonthlyRevenueData(row) {
  if (!row) return null;

  return {
    出表日期: convertRocDateToIso(row['出表日期']),
    資料年月: normalizeYearMonth(row['資料年月']),
    產業名稱: pickFirstText(row, ['產業別']),
    當月營收: toNumber(row['營業收入-當月營收']),
    上月營收: toNumber(row['營業收入-上月營收']),
    去年同月營收: toNumber(row['營業收入-去年當月營收']),
    月增率: toNumber(row['營業收入-上月比較增減(%)']),
    年增率: toNumber(row['營業收入-去年同月增減(%)']),
    累計營收: toNumber(row['累計營業收入-當月累計營收']),
    去年累計營收: toNumber(row['累計營業收入-去年累計營收']),
    累計年增率: toNumber(row['累計營業收入-前期比較增減(%)']),
    備註: pickFirstText(row, ['備註']),
  };
}

function buildIncomeStatementData(row, 報表類別) {
  if (!row) return null;

  const 年度 = toNumber(row['年度']);

  return {
    出表日期: convertRocDateToIso(row['出表日期']),
    年度: 年度 !== null ? 年度 + 1911 : null,
    季別: toNumber(row['季別']),
    報表類別,
    主要收益欄位: ['營業收入', '收益', '收入', '利息淨收益', '淨收益'].find((key) => row[key] !== undefined) ?? null,
    主要收益: pickFirstNumber(row, ['營業收入', '收益', '收入', '利息淨收益', '淨收益']),
    營業毛利: pickFirstNumber(row, ['營業毛利（毛損）淨額', '營業毛利（毛損）']),
    營業利益: pickFirstNumber(row, ['營業利益（損失）', '營業利益']),
    稅前淨利: pickFirstNumber(row, [
      '稅前淨利（淨損）',
      '繼續營業單位稅前淨利（淨損）',
      '繼續營業單位稅前損益',
      '繼續營業單位稅前純益（純損）',
    ]),
    本期淨利: pickFirstNumber(row, [
      '本期淨利（淨損）',
      '本期稅後淨利（淨損）',
      '繼續營業單位本期淨利（淨損）',
      '繼續營業單位本期純益（純損）',
    ]),
    母公司淨利: pickFirstNumber(row, ['淨利（淨損）歸屬於母公司業主', '淨利（損）歸屬於母公司業主']),
    每股盈餘: toNumber(row['基本每股盈餘（元）']),
  };
}

function buildBalanceSheetData(row, 報表類別) {
  if (!row) return null;

  const 年度 = toNumber(row['年度']);
  const 資產總額 = pickFirstNumber(row, ['資產總額', '資產總計']);
  const 負債總額 = pickFirstNumber(row, ['負債總額', '負債總計']);
  const 權益總額 = pickFirstNumber(row, ['權益總額', '權益總計']);

  return {
    出表日期: convertRocDateToIso(row['出表日期']),
    年度: 年度 !== null ? 年度 + 1911 : null,
    季別: toNumber(row['季別']),
    報表類別,
    資產總額,
    負債總額,
    權益總額,
    歸母權益: pickFirstNumber(row, ['歸屬於母公司業主之權益合計', '歸屬於母公司業主之權益', '權益總計']),
    股本: toNumber(row['股本']),
    保留盈餘: toNumber(row['保留盈餘']),
    每股參考淨值: toNumber(row['每股參考淨值']),
    負債比: 資產總額 ? ((負債總額 ?? 0) / 資產總額) * 100 : null,
  };
}

function buildFinancialObservationSummary({ 月營收, 綜合損益表, 資產負債表, 評價面 }) {
  const 摘要 = [];

  if (月營收?.年增率 !== null && 月營收?.年增率 !== undefined) {
    if (月營收.年增率 >= 15) {
      摘要.push(`最新月營收年增 ${月營收.年增率.toFixed(2)}%，營收動能明顯轉強。`);
    } else if (月營收.年增率 > 0) {
      摘要.push(`最新月營收年增 ${月營收.年增率.toFixed(2)}%，營收仍維持溫和成長。`);
    } else {
      摘要.push(`最新月營收年減 ${Math.abs(月營收.年增率).toFixed(2)}%，短線要留意營運動能是否放緩。`);
    }
  }

  if (綜合損益表?.每股盈餘 !== null && 綜合損益表?.每股盈餘 !== undefined) {
    if (綜合損益表.每股盈餘 > 0) {
      摘要.push(`最新季報 EPS ${綜合損益表.每股盈餘.toFixed(2)} 元，仍具獲利能力。`);
    } else {
      摘要.push(`最新季報 EPS ${綜合損益表.每股盈餘.toFixed(2)} 元，獲利表現偏弱。`);
    }
  }

  if (資產負債表?.負債比 !== null && 資產負債表?.負債比 !== undefined) {
    if (資產負債表.負債比 >= 65) {
      摘要.push(`負債比約 ${資產負債表.負債比.toFixed(2)}%，財務槓桿相對偏高。`);
    } else {
      摘要.push(`負債比約 ${資產負債表.負債比.toFixed(2)}%，資本結構仍在可觀察區間。`);
    }
  }

  if (評價面?.本益比 !== null && 評價面?.本益比 !== undefined) {
    摘要.push(`官方估值顯示本益比 ${評價面.本益比.toFixed(2)} 倍、股價淨值比 ${評價面.股價淨值比?.toFixed(2) ?? '-'} 倍。`);
  }

  return 摘要.slice(0, 4);
}

async function fetchFinancialDatasets(端點清單) {
  const 結果 = await Promise.allSettled(
    端點清單.map(async (item) => ({
      ...item,
      rows: await fetchJson(item.url),
    })),
  );

  return 結果.flatMap((result) => {
    if (result.status === 'fulfilled') {
      return [result.value];
    }

    console.warn(`[財務端點略過] ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`);
    return [];
  });
}

async function fetchSingleFinancialDataset(url, 錯誤標籤) {
  try {
    return await fetchJson(url);
  } catch (error) {
    console.warn(`[財務端點略過] ${錯誤標籤}：${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}

function formatCompactRocDispositionDate(value) {
  const text = compactText(value);
  if (/^\d{7}$/.test(text)) {
    return `${text.slice(0, 3)}/${text.slice(3, 5)}/${text.slice(5, 7)}`;
  }

  if (/^\d{8}$/.test(text)) {
    return `${text.slice(0, 4)}/${text.slice(4, 6)}/${text.slice(6, 8)}`;
  }

  return text;
}

function normalizeTpexDispositionPeriod(value) {
  const [start, end] = compactText(value).split(/[~～-]/).map(formatCompactRocDispositionDate).filter(Boolean);
  return [start, end].filter(Boolean).join('～');
}

function inferTpexDispositionMeasures(row) {
  const detail = compactText(row?.DisposalCondition);
  if (/20|二十/.test(detail)) return '第二次處置';
  if (/5|五/.test(detail)) return '第一次處置';
  return '處置交易';
}

function normalizeTpexDispositionRows(rows = []) {
  return (rows ?? [])
    .map((row, index) => ({
      Number: String(index + 1),
      Date: row?.Date ?? null,
      Code: compactText(row?.SecuritiesCompanyCode),
      Name: compactText(row?.CompanyName),
      NumberOfAnnouncement: null,
      ReasonsOfDisposition: compactText(row?.DispositionReasons),
      DispositionPeriod: normalizeTpexDispositionPeriod(row?.DispositionPeriod),
      DispositionMeasures: inferTpexDispositionMeasures(row),
      Detail: compactText(row?.DisposalCondition),
      LinkInformation: '',
      Source: 'TPEx OpenAPI tpex_disposal_information',
      Market: '上櫃',
    }))
    .filter((row) => row.Code);
}

async function fetchStockSelectionSupportData(asOfDate = null) {
  const [
    上市處置股票列,
    上櫃處置股票列,
    注意累計列,
    變更交易列,
    除權息列,
    借券賣出列,
  ] = await Promise.all([
    fetchSingleFinancialDataset('https://openapi.twse.com.tw/v1/announcement/punish', '處置股票'),
    fetchSingleFinancialDataset('https://www.tpex.org.tw/openapi/v1/tpex_disposal_information', '上櫃處置股票'),
    fetchSingleFinancialDataset('https://openapi.twse.com.tw/v1/announcement/notetrans', '注意股累計次數異常'),
    fetchSingleFinancialDataset('https://openapi.twse.com.tw/v1/exchangeReport/TWT85U', '變更交易'),
    fetchSingleFinancialDataset('https://openapi.twse.com.tw/v1/exchangeReport/TWT48U_ALL', '除權除息預告'),
    fetchSingleFinancialDataset('https://openapi.twse.com.tw/v1/SBL/TWT96U', '可借券賣出股數'),
  ]);
  const 處置股票列 = [
    ...上市處置股票列.map((row) => ({
      ...row,
      Source: row?.Source ?? 'TWSE OpenAPI announcement/punish',
      Market: row?.Market ?? '上市',
    })),
    ...normalizeTpexDispositionRows(上櫃處置股票列),
  ];

  const dataset = createStockSelectionSignalDataset({
    asOfDate,
    dispositionRows: 處置股票列,
    attentionRows: 注意累計列,
    changedTradingRows: 變更交易列,
    exDividendRows: 除權息列,
    shortSaleRows: 借券賣出列,
  });

  return {
    ...dataset,
    dispositionRows: 處置股票列,
    sourceCoverage: {
      twseDispositionCount: 上市處置股票列.length,
      tpexDispositionCount: 上櫃處置股票列.length,
      dispositionCount: 處置股票列.length,
    },
  };
}

async function fetchStockFinancialIndex() {
  const [上市公司基本資料列, 上櫃公司基本資料列, 上市月營收列, 上櫃月營收列, 綜合損益資料組, 資產負債資料組] = await Promise.all([
    fetchSingleFinancialDataset('https://openapi.twse.com.tw/v1/opendata/t187ap03_L', '上市公司基本資料'),
    fetchSingleFinancialDataset('https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O', '上櫃公司基本資料'),
    fetchSingleFinancialDataset('https://openapi.twse.com.tw/v1/opendata/t187ap05_L', '上市公司月營收'),
    fetchSingleFinancialDataset('https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap05_O', '上櫃公司月營收'),
    fetchFinancialDatasets(上市公司綜合損益端點),
    fetchFinancialDatasets(上市公司資產負債端點),
  ]);
  const 公司基本資料列 = [...上市公司基本資料列, ...上櫃公司基本資料列];
  const 月營收列 = [...上市月營收列, ...上櫃月營收列];
  const 有效綜合損益資料組 = 綜合損益資料組.filter((item) => Array.isArray(item?.rows) && item.rows.length);
  const 有效資產負債資料組 = 資產負債資料組.filter((item) => Array.isArray(item?.rows) && item.rows.length);

  const 公司概況索引 = new Map(
    公司基本資料列
      .map((row) => [compactText(row['公司代號'] ?? row['SecuritiesCompanyCode']), buildCompanyProfileData(row)])
      .filter(([code]) => isCommonStockCode(code)),
  );

  const 月營收索引 = new Map(
    月營收列
      .map((row) => [compactText(row['公司代號'] ?? row['SecuritiesCompanyCode']), buildMonthlyRevenueData(row)])
      .filter(([code]) => isCommonStockCode(code)),
  );

  const 綜合損益索引 = new Map();
  for (const 資料組 of 有效綜合損益資料組) {
    for (const row of 資料組.rows ?? []) {
      const code = compactText(row['公司代號']);
      if (!isCommonStockCode(code)) continue;
      綜合損益索引.set(code, buildIncomeStatementData(row, 資料組.類別));
    }
  }

  const 資產負債索引 = new Map();
  for (const 資料組 of 有效資產負債資料組) {
    for (const row of 資料組.rows ?? []) {
      const code = compactText(row['公司代號']);
      if (!isCommonStockCode(code)) continue;
      資產負債索引.set(code, buildBalanceSheetData(row, 資料組.類別));
    }
  }

  const 缺少資料集 = [
    !上市公司基本資料列.length ? '上市公司基本資料' : null,
    !上櫃公司基本資料列.length ? '上櫃公司基本資料' : null,
    !上市月營收列.length ? '上市公司月營收' : null,
    !上櫃月營收列.length ? '上櫃公司月營收' : null,
    有效綜合損益資料組.length < 上市公司綜合損益端點.length ? '部分綜合損益表' : null,
    有效資產負債資料組.length < 上市公司資產負債端點.length ? '部分資產負債表' : null,
  ].filter(Boolean);
  const 可用資料集數 =
    Number(Boolean(上市公司基本資料列.length)) +
    Number(Boolean(上櫃公司基本資料列.length)) +
    Number(Boolean(上市月營收列.length)) +
    Number(Boolean(上櫃月營收列.length)) +
    有效綜合損益資料組.length +
    有效資產負債資料組.length;

  return {
    公司概況索引,
    月營收索引,
    綜合損益索引,
    資產負債索引,
    sourceHealth: {
      status: 缺少資料集.length ? (可用資料集數 ? 'partial' : 'unavailable') : 'healthy',
      source: 'twse-tpex-openapi',
      missingDatasets: 缺少資料集,
      fallback: 缺少資料集.length ? 'deployed-stock-detail' : null,
    },
  };
}

function matchesInstitutionalReportDate(date, ...reportedDates) {
  const expected = normalizeDate(formatDateQuery(date));
  const present = reportedDates.filter(value => value != null && String(value).trim());
  return present.length > 0 && present.every(value => convertRocDateToIso(value) === expected);
}

export function parseTwseInstitutionalCsv(text, compactDate) {
  const [head, fields, ...rows] = parseCsvText(text);
  const stamp = head?.[0]?.match(/^(\d{3})年(\d{1,2})月(\d{1,2})日\s*三大法人買賣超日報$/);
  const date = stamp && String(Number(stamp[1]) + 1911) + stamp[2].padStart(2,'0') + stamp[3].padStart(2,'0');
  const expected = { 0:'證券代號', 1:'證券名稱', 4:'外陸資買賣超股數(不含外資自營商)', 10:'投信買賣超股數', 11:'自營商買賣超股數', 18:'三大法人買賣超股數' };
  if (date !== compactDate || Object.entries(expected).some(([i,label]) => fields?.[i] !== label)) {
    throw new Error('上市法人下載檔的報表日或欄位不符');
  }
  const data = rows.filter(row => isCommonStockCode(row[0]));
  if (data.length < 800 || new Set(data.map(row=>row[0])).size !== data.length ||
      data.some(row => !row[1] || [4,10,11,18].some(i => !Number.isSafeInteger(toNumber(row[i]))))) {
    throw new Error('上市法人下載檔的代號或買賣超不完整');
  }
  return {date, data, fields, stat:'OK'};
}

async function fetchTwseInstitutionalDaily(date, fetcher) {
  const day = formatDateQuery(date);
  const url = 'https://www.twse.com.tw/rwd/zh/fund/T86?date=' + day + '&selectType=ALLBUT0999&response=json';
  let payload;
  try {
    payload = await fetcher(url, { 重試次數: 1, 逾時毫秒: 10000 });
  } catch (error) {
    if (fetcher !== fetchJson) throw error;
    const csv = 'https://www.twse.com.tw/rwd/zh/fund/T86?response=csv&date=' + day + '&selectType=ALLBUT0999';
    const buffer = await requestWithRetry(csv, {headers:{'user-agent':使用者代理}}, {
      回應類型:'array-buffer', 重試次數:2, 逾時毫秒:15000,
    });
    const result = parseTwseInstitutionalCsv(new TextDecoder('big5').decode(buffer), day);
    console.log('[法人日報] ' + day + ' 改用證交所 CSV');
    return result;
  }
  if (payload?.stat !== 'OK' || !Array.isArray(payload.data) || !payload.data.length ||
      !matchesInstitutionalReportDate(date, payload.date)) {
    return null;
  }

  return payload;
}

async function fetchTpexInstitutionalDaily(date, fetcher) {
  const payload = await fetcher(
    `https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade?date=${encodeURIComponent(formatRocDateQuery(date))}&type=Daily&response=json`,
  );
  const table = Array.isArray(payload?.tables)
    ? payload.tables.find((item) => Array.isArray(item?.data))
    : null;

  if (!table?.data.length || !matchesInstitutionalReportDate(date, payload.date, table.date)) {
    return null;
  }

  return {
    ...payload,
    date: table.date ?? payload.date ?? null,
    data: table.data,
    fields: table.fields ?? [],
  };
}

function buildTwseInstitutionalItem(row, 個股索引, 報表日期) {
  const 代號 = compactText(row[0]);
  const 行情 = 個股索引.get(代號);
  const 補充資料 = 行情?.日期 === 報表日期 ? 行情 : {};

  return {
    代號,
    名稱: compactText(row[1]),
    外資買賣超: toNumber(row[4]),
    投信買賣超: toNumber(row[10]),
    自營商買賣超: toNumber(row[11]),
    三大法人買賣超: toNumber(row[18]),
    收盤價: 補充資料.收盤價 ?? null,
    漲跌幅: 補充資料.漲跌幅 ?? null,
    成交值: 補充資料.成交值 ?? null,
    成交量: 補充資料.成交量 ?? null,
    來源: 'TWSE',
    市場: '上市',
  };
}

function buildTpexInstitutionalItem(row, 個股索引, 報表日期) {
  const 代號 = compactText(row[0]);
  const 行情 = 個股索引.get(代號);
  const 補充資料 = 行情?.日期 === 報表日期 ? 行情 : {};

  return {
    代號,
    名稱: compactText(row[1]),
    外資買賣超: toNumber(row[10]),
    投信買賣超: toNumber(row[13]),
    自營商買賣超: toNumber(row[22]),
    三大法人買賣超: toNumber(row[23]),
    收盤價: 補充資料.收盤價 ?? null,
    漲跌幅: 補充資料.漲跌幅 ?? null,
    成交值: 補充資料.成交值 ?? null,
    成交量: 補充資料.成交量 ?? null,
    來源: 'TPEx',
    市場: '上櫃',
  };
}

function buildConsecutiveInstitutionalBuys(日資料清單, key) {
  const 最新資料 = 日資料清單[0]?.資料 ?? [];
  const 其他日資料 = 日資料清單.slice(1);

  return 最新資料
    .filter((item) => (item[key] ?? 0) > 0)
    .map((item) => {
      const 序列 = 日資料清單.map((day) => day.索引.get(item.代號)?.[key] ?? null);

      if (序列.some((value) => value === null || value <= 0)) {
        return null;
      }

      return {
        ...item,
        連買天數: 日資料清單.length,
        累計買超股數: 序列.reduce((total, value) => total + (value ?? 0), 0),
        買超序列: 序列,
        觀察: key === '外資買賣超' ? '外資連買' : '投信連買',
        其他法人態度:
          key === '外資買賣超'
            ? 其他日資料.every((day) => (day.索引.get(item.代號)?.投信買賣超 ?? 0) >= 0)
              ? '投信同步偏多'
              : '投信態度分歧'
            : 其他日資料.every((day) => (day.索引.get(item.代號)?.外資買賣超 ?? 0) >= 0)
              ? '外資同步偏多'
              : '外資態度分歧',
      };
    })
    .filter(Boolean)
    .sort((left, right) => (right.累計買超股數 ?? 0) - (left.累計買超股數 ?? 0))
    .slice(0, 12);
}

function buildDualInstitutionalBuys(日資料清單, 外資連買 = [], 投信連買 = []) {
  const 最新資料 = 日資料清單[0]?.資料 ?? [];
  const 外資連買索引 = new Map(外資連買.map((item) => [item.代號, item]));
  const 投信連買索引 = new Map(投信連買.map((item) => [item.代號, item]));

  return 最新資料
    .filter((item) => (item.外資買賣超 ?? 0) > 0 && (item.投信買賣超 ?? 0) > 0)
    .map((item) => {
      const 外資連買資料 = 外資連買索引.get(item.代號);
      const 投信連買資料 = 投信連買索引.get(item.代號);
      return {
        ...item,
        外資連買天數: 外資連買資料?.連買天數 ?? 0,
        投信連買天數: 投信連買資料?.連買天數 ?? 0,
        累計雙法人買超股數: (item.外資買賣超 ?? 0) + (item.投信買賣超 ?? 0),
        觀察: '雙法人同買超',
      };
    })
    .sort((left, right) =>
      (right.累計雙法人買超股數 ?? 0) - (left.累計雙法人買超股數 ?? 0) ||
      (right.外資連買天數 + right.投信連買天數) - (left.外資連買天數 + left.投信連買天數),
    )
    .slice(0, 12);
}

function buildInstitutionalDivergence(日資料清單) {
  const 最新資料 = 日資料清單[0]?.資料 ?? [];

  return 最新資料
    .filter((item) => (item.外資買賣超 ?? 0) * (item.投信買賣超 ?? 0) < 0)
    .map((item) => ({
      ...item,
      訊號: (item.外資買賣超 ?? 0) > 0 ? '外資偏多、投信偏空' : '外資偏空、投信偏多',
      對作強度: Math.abs(item.外資買賣超 ?? 0) + Math.abs(item.投信買賣超 ?? 0),
    }))
    .filter((item) => item.對作強度 >= 3000)
    .sort((left, right) => (right.對作強度 ?? 0) - (left.對作強度 ?? 0))
    .slice(0, 12);
}

export async function fetchRecentInstitutionalTrading(個股索引, 目標交易日數 = 5, 優先日期 = null, fetcher = fetchJson, caches = []) {
  const 日資料清單 = [];
  const 起始日 = createTaipeiNoonDate(優先日期);
  const 最大回看自然日 = Math.max(12, 目標交易日數 * 2 + 10);

  for (
    let offset = 0;
    offset <= 最大回看自然日 && 日資料清單.filter((day) => day.完整性 === 'complete').length < 目標交易日數;
    offset += 1
  ) {
    const candidate = new Date(起始日);
    candidate.setDate(candidate.getDate() - offset);
    const 報表日期 = normalizeDate(formatDateQuery(candidate));
    // Always recheck the target session, including corrections after close.
    // Only exact, complete historical reports may save a pair of requests.
    if (offset && caches.length) {
      let earlier;
      for (const cache of caches) {
        earlier = readInstitutionalDay(cache, 報表日期, 個股索引);
        if (earlier) break;
      }
      if (earlier) {
        日資料清單.push(earlier);
        continue;
      }
      if ([0, 6].includes(candidate.getUTCDay())) continue;
    }
    const [上市結果, 上櫃結果] = await Promise.allSettled([
      fetchTwseInstitutionalDaily(candidate, fetcher),
      fetchTpexInstitutionalDaily(candidate, fetcher),
    ]);

    if (上市結果.status === 'rejected') {
      console.warn(`[法人資料略過] TWSE ${formatDateQuery(candidate)}：${getErrorSummary(上市結果.reason)}`);
    }

    if (上櫃結果.status === 'rejected') {
      console.warn(`[法人資料略過] TPEx ${formatRocDateQuery(candidate)}：${getErrorSummary(上櫃結果.reason)}`);
    }

    const 上市Payload = 上市結果.status === 'fulfilled' ? 上市結果.value : null;
    const 上櫃Payload = 上櫃結果.status === 'fulfilled' ? 上櫃結果.value : null;

    if (!上市Payload && !上櫃Payload) continue;

    const 上市資料 = (上市Payload?.data ?? [])
      .map((row) => buildTwseInstitutionalItem(row, 個股索引, 報表日期))
      .filter((item) => isCommonStockCode(item.代號));
    const 上櫃資料 = (上櫃Payload?.data ?? [])
      .map((row) => buildTpexInstitutionalItem(row, 個股索引, 報表日期))
      .filter((item) => isCommonStockCode(item.代號));
    const 資料索引 = new Map();

    for (const item of [...上市資料, ...上櫃資料]) {
      資料索引.set(item.代號, item);
    }

    const 資料 = [...資料索引.values()];

    if (!資料.length) continue;

    const 缺少市場 = [
      !上市Payload || !上市資料.length ? '上市' : null,
      !上櫃Payload || !上櫃資料.length ? '上櫃' : null,
    ].filter(Boolean);
    const 完整性 = 缺少市場.length ? 'partial' : 'complete';
    if (完整性 === 'partial') {
      console.warn(`[法人資料不完整] ${normalizeDate(candidate.toISOString())} 缺少${缺少市場.join('、')}，不納入跨市場合計與連買統計`);
    }

    日資料清單.push({
      日期: 報表日期,
      資料,
      索引: 資料索引,
      完整性,
      缺少市場,
      來源統計: {
        上市: 上市資料.length,
        上櫃: 上櫃資料.length,
      },
    });
  }

  return 日資料清單;
}

function dailyReportHealth(source, dataDate, requestedMarketDate, incompleteReason = null, cacheReason = null) {
  const dateMismatch = dataDate && requestedMarketDate && dataDate !== requestedMarketDate;
  const reason = cacheReason || (!dataDate ? '查無可核實的日報' : dateMismatch
    ? `${requestedMarketDate} 報表未齊，資料截至 ${dataDate}`
    : incompleteReason);
  return {
    status: !dataDate ? 'unavailable' : cacheReason ? 'stale' : reason ? 'partial' : 'healthy',
    source, dataDate, requestedMarketDate,
    ...(reason ? { reason } : {}),
  };
}

export function buildInstitutionalTracker(日資料清單, requestedMarketDate, partialDays = []) {
  if (!日資料清單.length) {
    throw new Error('三大法人資料暫時無法取得');
  }

  const 每日法人合計 = 日資料清單.map((day) => ({
    日期: day.日期,
    外資買賣超: day.資料.reduce((total, item) => total + (toNumber(item.外資買賣超) ?? 0), 0),
    投信買賣超: day.資料.reduce((total, item) => total + (toNumber(item.投信買賣超) ?? 0), 0),
    自營商買賣超: day.資料.reduce((total, item) => total + (toNumber(item.自營商買賣超) ?? 0), 0),
    三大法人買賣超: day.資料.reduce((total, item) => total + (toNumber(item.三大法人買賣超) ?? 0), 0),
    上市檔數: day.來源統計?.上市 ?? 0,
    上櫃檔數: day.來源統計?.上櫃 ?? 0,
  }));
  const 外資連買 = buildConsecutiveInstitutionalBuys(日資料清單, '外資買賣超');
  const 投信連買 = buildConsecutiveInstitutionalBuys(日資料清單, '投信買賣超');
  const 雙法人同買超 = buildDualInstitutionalBuys(日資料清單, 外資連買, 投信連買);
  const 土洋對作 = buildInstitutionalDivergence(日資料清單);
  const 觀察摘要 = [];

  if (外資連買.length) {
    觀察摘要.push(`外資連買焦點落在 ${外資連買.slice(0, 3).map((item) => item.名稱).join('、')}，短線偏向順勢資金。`);
  }

  if (投信連買.length) {
    觀察摘要.push(`投信連買以 ${投信連買.slice(0, 3).map((item) => item.名稱).join('、')} 為主，偏向中期布局。`);
  }

  if (土洋對作.length) {
    觀察摘要.push(`${土洋對作[0].名稱} 等個股出現土洋對作，代表短線市場對方向仍有分歧。`);
  } else {
    觀察摘要.push('最新一個交易日沒有特別明顯的土洋對作名單，盤面籌碼分歧略為收斂。');
  }

  return {
    資料日期: 日資料清單[0].日期,
    stale: false,
    sourceHealth: {
      ...dailyReportHealth('twse-tpex-daily-reports', 日資料清單[0].日期, requestedMarketDate,
        日資料清單.length < 5 ? '完整日報不足 5 日' : partialDays.length ? '部分日期缺少單一市場日報' : null),
      partialDates: partialDays.map(item => ({ date: item.日期, missingMarkets: item.缺少市場 ?? [] })),
    },
    回溯交易日: 日資料清單.map((item) => item.日期),
    資料來源統計: 日資料清單.map((item) => ({
      日期: item.日期,
      上市: item.來源統計?.上市 ?? 0,
      上櫃: item.來源統計?.上櫃 ?? 0,
      完整性: item.完整性 ?? 'complete',
      缺少市場: item.缺少市場 ?? [],
    })),
    每日法人合計,
    外資連買,
    投信連買,
    雙法人同買超,
    土洋對作,
    觀察摘要,
    資料說明: [
      `以最近 ${日資料清單.length} 個有資料的交易日計算連買名單。`,
      '資料來源：TWSE 三大法人買賣超日報（T86）與 TPEx 三大法人買賣明細日報，納入上市與上櫃一般股票。',
    ],
  };
}

function stripHtmlTags(value) {
  return compactText(String(value ?? '').replace(/<[^>]+>/g, ' '));
}

function parseFuturesInstitutionRow(rowHtml) {
  const cells = Array.from(rowHtml.matchAll(/<TD[^>]*>([\s\S]*?)<\/TD>/gi), (match) => stripHtmlTags(match[1]));

  if (cells.length < 13) {
    return null;
  }

  const [
    身份別,
    交易多方口數,
    交易多方契約金額,
    交易空方口數,
    交易空方契約金額,
    交易淨口數,
    交易淨契約金額,
    未平倉多方口數,
    未平倉多方契約金額,
    未平倉空方口數,
    未平倉空方契約金額,
    未平倉淨口數,
    未平倉淨契約金額,
  ] = cells;

  return {
    身份別: 身份別 === '外資及陸資' ? '外資' : 身份別,
    交易多方口數: toNumber(交易多方口數),
    交易多方契約金額: toNumber(交易多方契約金額),
    交易空方口數: toNumber(交易空方口數),
    交易空方契約金額: toNumber(交易空方契約金額),
    交易淨口數: toNumber(交易淨口數),
    交易淨契約金額: toNumber(交易淨契約金額),
    未平倉多方口數: toNumber(未平倉多方口數),
    未平倉多方契約金額: toNumber(未平倉多方契約金額),
    未平倉空方口數: toNumber(未平倉空方口數),
    未平倉空方契約金額: toNumber(未平倉空方契約金額),
    未平倉淨口數: toNumber(未平倉淨口數),
    未平倉淨契約金額: toNumber(未平倉淨契約金額),
  };
}

async function fetchFuturesContractData(queryDate, commodityId) {
  const html = await requestWithRetry('https://www.taifex.com.tw/cht/3/futContractsDate', {
    method: 'POST',
    headers: {
      'user-agent': 使用者代理,
      'accept-language': 'zh-TW,zh;q=0.9',
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'content-type': 'application/x-www-form-urlencoded',
      referer: 'https://www.taifex.com.tw/cht/3/futContractsDate',
    },
    body: new URLSearchParams({
      queryType: '1',
      goDay: '',
      doQuery: '1',
      dateaddcnt: '',
      queryDate,
      commodityId,
    }).toString(),
  }, {
    標籤: `TAIFEX HTML ${commodityId} ${queryDate}`,
    回應類型: 'text',
  });
  const match = html.match(
    /<td class="sheet-sticky serial-1" rowspan="3"[\s\S]*?<div[^>]*>\s*(\d+)\s*<\/div><\/td>\s*<td class="sheet-sticky serial-2" rowspan="3"[\s\S]*?<div[^>]*>\s*([^<]+?)\s*<\/div><\/td>([\s\S]*?)<\/TR>\s*<TR class="12bk">([\s\S]*?)<\/TR>\s*<TR class="12bk">([\s\S]*?)<\/TR>/i,
  );

  const actualDate = html.match(/日期\s*(\d{4}\/\d{2}\/\d{2})\s*<\/span>/i)?.[1];
  const expectedName = commodityId === 'MXF' ? '小型臺指期貨' : '微型臺指期貨';
  if (!match || actualDate !== queryDate || stripHtmlTags(match[2]).replace('台', '臺') !== expectedName) {
    throw new Error(`${commodityId} 期貨資料日期或契約不符`);
  }

  return {
    商品代碼: commodityId,
    契約名稱: stripHtmlTags(match[2]),
    法人資料: [match[3], match[4], match[5]].map(parseFuturesInstitutionRow).filter(Boolean),
  };
}

const TAIFEX法人期貨OpenApi網址 =
  'https://openapi.taifex.com.tw/v1/MarketDataOfMajorInstitutionalTradersDetailsOfFuturesContractsBytheDate';

export async function fetchFuturesOpenApiData(優先日期 = null) {
  const payload = await requestWithRetry(TAIFEX法人期貨OpenApi網址, {
    headers: { 'user-agent': 使用者代理, accept: 'application/json' },
  }, { 標籤: 'TAIFEX 法人期貨 OpenAPI', 回應類型: 'array-buffer' });
  return parseTaifexInstitutions(payload, 優先日期);
}

export async function fetchFuturesReport(優先日期) {
  const end = createTaipeiNoonDate(優先日期);
  const payload = await requestWithRetry('https://www.taifex.com.tw/cht/3/futContractsDateDown', {
    method: 'POST',
    headers: {
      'user-agent': 使用者代理,
      'content-type': 'application/x-www-form-urlencoded',
      referer: 'https://www.taifex.com.tw/cht/3/futContractsDate',
    },
    body: new URLSearchParams({
      queryStartDate: formatTaifexDateText(formatTaipeiDate(addDays(end, -12))),
      queryEndDate: formatTaifexDateText(formatTaipeiDate(end)),
      commodityId: '',
    }).toString(),
  }, { 標籤: 'TAIFEX 三大法人區間報表', 回應類型: 'array-buffer' });
  const report = parseTaifexInstitutions(payload, 優先日期);
  return { ...report, source: 'taifex-institution-download' };
}

async function fetchFuturesLegacyData(優先日期 = null) {
  const 起始日期 = 優先日期 ? new Date(`${優先日期}T12:00:00+08:00`) : new Date();
  let 最後錯誤 = null;

  for (let offset = 0; offset < 6; offset += 1) {
    const candidate = new Date(起始日期);
    candidate.setDate(candidate.getDate() - offset);
    const 查詢日期 = formatTaifexDateText(formatTaipeiDate(candidate));

    try {
      const 小型臺指 = await fetchFuturesContractData(查詢日期, 'MXF');
      const 微型臺指 = await fetchFuturesContractData(查詢日期, 'TMF');
      const 快照 = {
        資料日期: 查詢日期.replaceAll('/', '-'),
        契約列表: [小型臺指, 微型臺指],
        source: 'taifex-html-fallback',
        fallbackFromDate: offset > 0 ? formatTaipeiDate(起始日期) : null,
      };
      const issues = getFuturesSnapshotInstitutionIssues(快照);
      if (issues.length) {
        throw new Error(`TAIFEX HTML ${快照.資料日期} 資料尚未完整：${issues.join('、')}`);
      }
      return 快照;
    } catch (error) {
      最後錯誤 = error;
      if ([401, 403].includes(Number(error?.status ?? 0))) {
        throw error;
      }
    }
  }

  throw 最後錯誤 ?? new Error('TAIFEX HTML 期貨籌碼資料暫時無法取得');
}

export function buildFuturesObservationAdvice(契約資料) {
  if (!hasCompleteFuturesInstitutionData(契約資料)) {
    return { 方向: '待補資料', 觀察建議: ['三大法人交易或未平倉口數尚未完整，暫不判讀方向。'] };
  }
  const 外資 = 契約資料.法人資料.find((item) => item.身份別 === '外資');
  const 自營商 = 契約資料.法人資料.find((item) => item.身份別 === '自營商');
  const 投信 = 契約資料.法人資料.find((item) => item.身份別 === '投信');
  let 方向 = '區間整理';

  if (外資.未平倉淨口數 > 0 && 自營商.未平倉淨口數 > 0) {
    方向 = '偏多觀察';
  } else if (外資.未平倉淨口數 < 0 && 自營商.未平倉淨口數 < 0) {
    方向 = '偏空觀察';
  } else if (外資.未平倉淨口數 === 0) {
    方向 = '中性等待';
  }

  const 建議 = [
    `外資未平倉淨口數 ${外資.未平倉淨口數} 口，自營商未平倉淨口數 ${自營商.未平倉淨口數} 口。`,
    `單日交易淨口數方面，外資 ${外資.交易淨口數} 口，投信 ${投信.交易淨口數} 口，自營商 ${自營商.交易淨口數} 口。`,
  ];

  if (方向 === '偏多觀察') {
    建議.push('外資與自營商站在同一側，若現貨續強，可優先用拉回偏多思維觀察。');
  } else if (方向 === '偏空觀察') {
    建議.push('主要法人同步偏空時，短線更適合保守控槓桿，等待壓力區消化後再行布局。');
  } else {
    建議.push('法人未平倉方向尚未一致，短線以區間操作與風險控管為主。');
  }

  return {
    方向,
    觀察建議: 建議,
  };
}

export async function fetchFuturesChipData(優先日期, 既有期貨籌碼 = null, 盤後日期 = 優先日期) {
  const 錯誤清單 = [];
  let 基礎資料 = null;
  const 既有期貨資料完整 = hasCompleteFuturesSnapshot(既有期貨籌碼);

  try {
    基礎資料 = await fetchFuturesOpenApiData(優先日期);
  } catch (error) {
    錯誤清單.push(`OpenAPI: ${getErrorSummary(error)}`);
    console.warn(`[期貨 OpenAPI 改查期交所下載報表] ${getErrorSummary(error)}`);
  }

  if (!基礎資料 || (盤後日期 && 基礎資料.資料日期 < 盤後日期)) {
    try {
      const 報表 = await fetchFuturesReport(盤後日期 ?? 優先日期);
      if (!基礎資料 || 報表.資料日期 > 基礎資料.資料日期) 基礎資料 = 報表;
    } catch (error) {
      錯誤清單.push(`期交所下載報表: ${getErrorSummary(error)}`);
    }
  }

  if (!基礎資料 || (盤後日期 && 基礎資料.資料日期 < 盤後日期)) {
    try {
      const html = await fetchFuturesLegacyData(盤後日期 ?? 優先日期);
      if (!基礎資料 || html.資料日期 > 基礎資料.資料日期) 基礎資料 = html;
    } catch (error) {
      錯誤清單.push(`HTML fallback: ${getErrorSummary(error)}`);
      console.warn(`[期貨 HTML fallback 失敗] ${getErrorSummary(error)}`);
    }
  }

  if (!基礎資料) {
    const reason = 錯誤清單.join('；') || 'TAIFEX 期貨籌碼來源暫時無法取得';
    if (既有期貨資料完整) {
      return {
        ...既有期貨籌碼,
        stale: true,
        sourceHealth: {
          status: 'stale',
          source: 'deployed-cache',
          dataDate: 既有期貨籌碼.資料日期 ?? null,
          reason,
        },
        資料說明: [...new Set([
          ...(既有期貨籌碼.資料說明 ?? []),
          `本次更新失敗，沿用已部署快照：${reason}`,
        ])],
      };
    }

    return {
      資料日期: null,
      契約列表: [],
      整體建議: [],
      stale: true,
      sourceHealth: { status: 'unavailable', source: null, dataDate: null, reason },
      資料說明: [`期貨籌碼暫時無法取得：${reason}`],
    };
  }

  const 新資料日期 = normalizeDate(基礎資料.資料日期);
  const 既有資料日期 = normalizeDate(既有期貨籌碼?.資料日期);
  if (既有期貨資料完整 && 新資料日期 && 既有資料日期 > 新資料日期) {
    const reason = `TAIFEX 本次回傳 ${新資料日期}，落後已部署快照 ${既有資料日期}`;
    const 回退說明 = `本次未覆蓋較新快照：${reason}`;
    return {
      ...既有期貨籌碼,
      stale: true,
      sourceHealth: {
        status: 'stale',
        source: 'deployed-cache',
        dataDate: 既有資料日期,
        reason,
      },
      資料說明: [...new Set([...(既有期貨籌碼.資料說明 ?? []), 回退說明])],
    };
  }

  const 既有契約索引 = new Map(
    (既有期貨籌碼?.契約列表 ?? []).map((item) => [item.商品代碼, item]),
  );
  let 技術資料沿用數 = 0;
  const 強化後契約列表 = await Promise.all(
    基礎資料.契約列表.map(async (item) => {
      const 既有技術面資料 = 既有契約索引.get(item.商品代碼)?.技術面資料 ?? null;
      let 技術面資料;

      try {
        技術面資料 = buildTechnicalAnalysisData({
          code: item.商品代碼,
          name: item.契約名稱,
          kind: 'futures',
          歷史資料: await fetchFuturesDailyBars(item.商品代碼, 基礎資料.資料日期, 6, {
            舊歷史資料: 既有技術面資料?.歷史資料 ?? [],
          }),
        });
        const 行情日期 = 技術面資料.歷史資料.at(-1)?.date ?? null;
        技術面資料.stale = 行情日期 !== 基礎資料.資料日期;
        if (技術面資料.stale) 技術資料沿用數 += 1;
        技術面資料.sourceHealth = {
          status: 技術面資料.stale ? 'stale' : 'healthy',
          source: 'taifex-daily-market-download',
          dataDate: 行情日期,
        };
      } catch (error) {
        技術資料沿用數 += 1;
        const reason = getErrorSummary(error);
        技術面資料 = 既有技術面資料?.歷史資料?.length
          ? {
              ...既有技術面資料,
              stale: true,
              sourceHealth: {
                status: 'stale',
                source: 'deployed-cache',
                dataDate: 既有技術面資料.priceDate ?? null,
                reason,
              },
            }
          : {
              code: item.商品代碼,
              name: item.契約名稱,
              kind: 'futures',
              priceDate: 基礎資料.資料日期,
              generatedAt: getCurrentIso(),
              歷史資料: [],
              最新摘要: {},
              最新指標: {},
              stale: true,
              sourceHealth: { status: 'unavailable', source: null, dataDate: null, reason },
              觀察摘要: [`${item.契約名稱} 技術資料暫時無法更新：${reason}`],
              資料來源: ['TAIFEX 期貨每日交易行情下載'],
            };
      }

      return {
        ...item,
        行情代碼: item.商品代碼 === 'MXF' ? 'MTX' : item.商品代碼,
        技術面資料,
        ...buildFuturesObservationAdvice(item),
      };
    }),
  );
  const 待補日期 = 盤後日期 && 基礎資料.資料日期 < 盤後日期 ? 盤後日期 : 基礎資料.fallbackFromDate;
  const 使用較舊完整資料 = Boolean(待補日期);
  const sourceStatus = ['taifex-openapi', 'taifex-institution-download'].includes(基礎資料.source) && !技術資料沿用數 && !使用較舊完整資料
    ? 'healthy'
    : 'partial';

  return {
    資料日期: 基礎資料.資料日期,
    契約列表: 強化後契約列表,
    整體建議: 強化後契約列表.map((item) => `${item.契約名稱}：${item.觀察建議.at(-1)}`),
    stale: 使用較舊完整資料,
    sourceHealth: {
      status: sourceStatus,
      source: 基礎資料.source,
      dataDate: 基礎資料.資料日期,
      format: 基礎資料.format ?? 'html',
      fallbackFromDate: 待補日期 ?? null,
      technicalHistoryStaleCount: 技術資料沿用數,
      fallbackErrors: 錯誤清單,
    },
    資料說明: [
      基礎資料.source === 'taifex-openapi'
        ? '資料來源：臺灣期貨交易所 OpenAPI 三大法人區分各期貨契約每日交易資訊。'
        : 基礎資料.source === 'taifex-institution-download'
          ? '臺灣期貨交易所三大法人區分各期貨契約每日交易資訊下載報表。'
          : '臺灣期貨交易所三大法人區分各商品每日交易資訊（網頁版）。',
      ...(使用較舊完整資料
        ? [`${待補日期} 資料尚未完整，暫用 ${基礎資料.資料日期} 的完整期貨快照。`]
        : []),
      '技術走勢來源：臺灣期貨交易所期貨每日交易行情下載；優先沿用已部署歷史，只補最近缺口。',
      '以小型臺指期貨與微型臺指期貨作為散戶常見觀察標的，內容僅供籌碼研究參考。',
    ],
  };
}

function buildActiveEtfOverview(successes, pending) {
  return {
    全部檔數: 追蹤ETF清單.length,
    已串接檔數: successes.length,
    待串接檔數: pending.length,
    已串接ETF: successes.map((item) => ({
      code: item.etf.code,
      name: item.etf.name,
      disclosureDate: item.snapshot.disclosureDate,
    })),
    待串接ETF: pending,
  };
}


async function fetchTaiwanHighDividendEtfList() {
  const payload = await fetchJson('https://www.twse.com.tw/zh/ETFReport/ETFWeekly?date=&response=json');
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  const weeklyDate = convertRocDateToIso(payload?.title?.match(/資料截至\s*(\d+)年(\d+)月(\d+)日/)?.slice(1).join('/'));

  return rows
    .map((row) => {
      const code = compactText(row?.[0]);
      const name = compactText(row?.[1]);

      if (!code || !name || !isHighDividendEtfName(name)) {
        return null;
      }

      return {
        code,
        name,
        weeklyDate,
        tradeValue: toNumber(row?.[2]),
        tradeVolume: toNumber(row?.[3]),
        transactions: toNumber(row?.[4]),
        averagePrice: toNumber(row?.[5]),
      };
    })
    .filter(Boolean)
    .sort((left, right) => (right.tradeValue ?? 0) - (left.tradeValue ?? 0) || left.code.localeCompare(right.code));
}

export async function refreshHighDividendPortfolios({
  today = formatTaipeiDate(new Date()), caches,
} = {}) {
  const relative = 'data/etfs/high-dividend-holdings.json';
  const saved = caches ?? await Promise.all([
    readDeployedOrLocalJson(relative, { remoteAttempts: 1, remoteTimeoutMs: 8000 }).catch(() => null),
    readJsonIfExists(path.join(ETF資料目錄, 'high-dividend-holdings.json')).catch(() => null),
  ]);
  const rows = await fetchTaiwanHighDividendEtfList().catch(error => {
    console.warn('[TWSE ETFWeekly] ' + error.message);
    return [];
  });
  const previous = saved.map(cache => cache?.universe).filter(rows => rows?.length)
    .sort((a, b) => String(b[0].weeklyDate).localeCompare(String(a[0].weeklyDate)))[0];
  const universe = rows.length ? rows : previous ?? [];
  const output = await loadDividendPortfolios({
    universe, today, caches: saved, parseKgi: parseKgiHoldingTable,
    fetchLatest: async etf => {
      if (etf.provider !== 'unity') return fetchEtfSnapshot(etf);
      const data = parseUnityHiddenData(await fetchUnityEtfPage(etf.sourceUrl), 'DataAsset');
      const rows = data.find(row => row.FundCode === '46YTW' && row.AssetCode === 'ST')?.Details ?? [];
      const dates = new Set(rows.map(row => row.TranDate?.split('T')[0]));
      if (dates.size !== 1 || !rows.every(row => row.FundCode === '46YTW')) throw new Error('統一基金代號或資料日不一致');
      return { code: etf.code, disclosureDate: [...dates][0], holdings: rows.map(row => ({
        code: compactText(row.DetailCode).replace(/ TT$/, ''), name: compactText(row.DetailName),
        shares: row.Share, weight: row.NavRate,
      })) };
    },
    request: (url, options, type, referer) => requestWithRetry(url, {
      ...options, headers: { 'user-agent': 使用者代理, referer, ...options?.headers },
    }, { 回應類型: type, 重試次數: 2, 逾時毫秒: 12000 }),
  });
  return { ...output, universe, weeklyCached: !rows.length };
}

function buildHighDividendEtfChangeItem(item, stockSummaryMap) {
  const stockSummary = stockSummaryMap.get(item.code) ?? null;

  return {
    code: item.code,
    name: item.name ?? stockSummary?.name ?? item.code,
    sharesDelta: item.sharesDelta ?? null,
    weightDelta: item.weightDelta ?? null,
    previousShares: item.previousShares ?? null,
    currentShares: item.currentShares ?? null,
    previousWeight: item.previousWeight ?? null,
    currentWeight: item.currentWeight ?? null,
    priceDate: stockSummary?.priceDate ?? null,
    close: stockSummary?.close ?? null,
    change: stockSummary?.change ?? null,
    changePercent: stockSummary?.changePercent ?? null,
    return20: stockSummary?.return20 ?? null,
    volume: stockSummary?.volume ?? null,
    turnover: stockSummary?.turnover ?? null,
    industryName: stockSummary?.industryName ?? null,
    foreign5Day: stockSummary?.foreign5Day ?? null,
    investmentTrust5Day: stockSummary?.investmentTrust5Day ?? null,
    total5Day: stockSummary?.total5Day ?? null,
    topSignalTitle: stockSummary?.topSignalTitle ?? null,
    topSignalTone: stockSummary?.topSignalTone ?? null,
    activeEtfCount: stockSummary?.activeEtfCount ?? 0,
    foreignTargetPrice: stockSummary?.foreignTargetPrice ?? null,
    foreignTargetPricePremium: stockSummary?.foreignTargetPricePremium ?? null,
    foreignTargetBroker: stockSummary?.foreignTargetBroker ?? null,
  };
}

function aggregateHighDividendEtfChanges(ETF結果, stockSummaryMap, fieldNames) {
  const map = new Map();

  for (const result of ETF結果) {
    for (const fieldName of fieldNames) {
      for (const item of result.diff?.[fieldName] ?? []) {
        if (!isCommonStockCode(item.code)) continue;

        if (!map.has(item.code)) {
          map.set(item.code, {
            code: item.code,
            name: item.name,
            etfCount: 0,
            sharesDeltaTotal: 0,
            weightDeltaTotal: 0,
            etfs: [],
          });
        }

        const entry = map.get(item.code);
        entry.etfCount += 1;
        entry.sharesDeltaTotal += Number(item.sharesDelta ?? 0);
        entry.weightDeltaTotal += Number(item.weightDelta ?? 0);
        entry.etfs.push({
          etfCode: result.etf.code,
          etfName: result.etf.name,
          sharesDelta: item.sharesDelta ?? null,
          weightDelta: item.weightDelta ?? null,
        });
      }
    }
  }

  return [...map.values()]
    .map((item) => ({
      ...buildHighDividendEtfChangeItem(item, stockSummaryMap),
      etfCount: item.etfCount,
      sharesDeltaTotal: item.sharesDeltaTotal,
      weightDeltaTotal: item.weightDeltaTotal,
      etfs: item.etfs.sort(
        (left, right) => Math.abs(right.weightDelta ?? 0) - Math.abs(left.weightDelta ?? 0) || (right.sharesDelta ?? 0) - (left.sharesDelta ?? 0),
      ),
    }))
    .sort(
      (left, right) =>
        (right.etfCount ?? 0) - (left.etfCount ?? 0) ||
        Math.abs(right.weightDeltaTotal ?? 0) - Math.abs(left.weightDeltaTotal ?? 0) ||
        Math.abs(right.sharesDeltaTotal ?? 0) - Math.abs(left.sharesDeltaTotal ?? 0),
    )
    .slice(0, 24);
}

export function buildHighDividendEtfFlowRadar({ trackedEtfs = 追蹤ETF清單, etfResults = [], stockSummaries, portfolios, generatedAt, marketDate }) {
  const { universe, results, weeklyCached } = portfolios;
  const today = formatTaipeiDate(new Date(generatedAt));
  const eligible = new Set(universe.filter(row => dividendCategory(row) === '台股').map(row => row.code));
  const trackedHighDividendEtfs = [...new Map([...trackedEtfs, ...results.map(row => row.etf)]
    .filter(row => eligible.has(row.code)).map(row => [row.code, row])).values()];
  const trackedMap = new Map(trackedHighDividendEtfs.map((item) => [item.code, item]));
  const resultMap = new Map();
  for (const result of [...etfResults, ...results]) {
    const { etf, snapshot, previous } = result;
    if (!trackedMap.has(etf.code)) continue;
    const stocks = value => value && { ...value, holdings: value.holdings?.filter(row => isCommonStockCode(row.code)) };
    const current = stocks(snapshot);
    const prior = stocks(previous);
    const weightsOnly = etf.provider === 'cathay';
    const valid = validDividendPortfolio(current, today, weightsOnly);
    const comparable = valid && !weightsOnly && validDividendPortfolio(prior, today) && prior.disclosureDate < current.disclosureDate;
    const diff = comparable ? createHoldingDiff(prior, current) : null;
    if (diff) {
      // Changes in market price can change a weight without a share changing hands.
      diff.increased = diff.increased.filter(row => row.sharesDelta > 0);
      diff.decreased = diff.decreased.filter(row => row.sharesDelta < 0);
      diff.summary = summarizeDiff(diff);
    }
    const stale = Boolean(result.stale || snapshot?.stale);
    const status = !valid ? '未取得完整、可驗證的股票明細' : weightsOnly ? '僅公開權重，缺少股數'
      : diff ? '兩期股數可比較' : '僅一期有效持股，等待另一個資料日';
    resultMap.set(etf.code, { etf, snapshot: valid ? current : null, diff, stale,
      trackingStatus: (valid && stale ? '沿用快取，' : '') + status });
  }
  const periods = new Map();
  for (const result of resultMap.values()) {
    if (!result.diff || result.stale) continue;
    const key = result.diff.fromDisclosureDate + '/' + result.diff.toDisclosureDate;
    if (!periods.has(key)) periods.set(key, []);
    periods.get(key).push(result);
  }
  const samePeriod = [...periods.values()].sort((a, b) => b.length - a.length ||
    b[0].diff.toDisclosureDate.localeCompare(a[0].diff.toDisclosureDate) ||
    b[0].diff.fromDisclosureDate.localeCompare(a[0].diff.fromDisclosureDate))[0] ?? [];
  const included = new Set(samePeriod.map(row => row.etf.code));
  const stockSummaryMap = new Map(stockSummaries.map((item) => [item.code, item]));
  const comparisonResults = trackedHighDividendEtfs.map((etf) => {
    const result = resultMap.get(etf.code);
    const topBuys = result?.diff?.comparisonReady
      ? [...(result.diff.added ?? []), ...(result.diff.increased ?? [])]
          .filter((item) => isCommonStockCode(item.code))
          .map((item) => buildHighDividendEtfChangeItem(item, stockSummaryMap))
          .sort(
            (left, right) =>
              Math.abs(right.weightDelta ?? 0) - Math.abs(left.weightDelta ?? 0) ||
              Math.abs(right.sharesDelta ?? 0) - Math.abs(left.sharesDelta ?? 0),
          )
          .slice(0, 8)
      : [];
    const topSells = result?.diff?.comparisonReady
      ? [...(result.diff.removed ?? []), ...(result.diff.decreased ?? [])]
          .filter((item) => isCommonStockCode(item.code))
          .map((item) => buildHighDividendEtfChangeItem(item, stockSummaryMap))
          .sort(
            (left, right) =>
              Math.abs(right.weightDelta ?? 0) - Math.abs(left.weightDelta ?? 0) ||
              Math.abs(right.sharesDelta ?? 0) - Math.abs(left.sharesDelta ?? 0),
          )
          .slice(0, 8)
      : [];

    return {
      code: etf.code,
      name: etf.name,
      fullName: etf.fullName,
      providerLabel: etf.providerLabel,
      sourceName: etf.sourceName,
      sourceUrl: etf.sourceUrl,
      disclosureDate: result?.snapshot?.disclosureDate ?? null,
      reportDate: result?.snapshot?.reportDate ?? null,
      trackingStatus: result?.trackingStatus ?? '持股資料無法取得',
      included: included.has(etf.code),
      fromDisclosureDate: result?.diff?.fromDisclosureDate ?? null,
      toDisclosureDate: result?.diff?.toDisclosureDate ?? null,
      comparisonReady: Boolean(result?.diff?.comparisonReady),
      summary: result?.diff?.summary ?? {
        addedCount: 0,
        removedCount: 0,
        increasedCount: 0,
        decreasedCount: 0,
      },
      topBuys,
      topSells,
    };
  });

  const officialUniverse = universe
    .map((item) => {
      const trackedEtf = trackedMap.get(item.code) ?? null;
      const result = resultMap.get(item.code) ?? null;

      return {
        ...item,
        isTracked: Boolean(trackedEtf),
        category: dividendCategory(item),
        sourceUrl: trackedEtf?.sourceUrl ?? null,
        included: included.has(item.code),
        providerLabel: trackedEtf?.providerLabel ?? null,
        detailAvailability: result?.snapshot ? 'full' : 'market',
        trackingStatus: eligible.has(item.code)
          ? result?.trackingStatus ?? (trackedEtf ? '持股資料無法取得' : '尚無可驗證的持股來源')
          : dividendCategory(item) + '，不納入台股換股比較',
        latestDisclosureDate: result?.snapshot?.disclosureDate ?? null,
        comparisonReady: Boolean(result?.diff?.comparisonReady),
      };
    })
    .sort(
      (left, right) =>
        Number(right.included) - Number(left.included) || Number(right.comparisonReady) - Number(left.comparisonReady) ||
        Number(right.category === '台股') - Number(left.category === '台股') ||
        (right.tradeValue ?? 0) - (left.tradeValue ?? 0) ||
        left.code.localeCompare(right.code),
    );

  const aggregateBuys = aggregateHighDividendEtfChanges(samePeriod, stockSummaryMap, ['added', 'increased']);
  const aggregateSells = aggregateHighDividendEtfChanges(samePeriod, stockSummaryMap, ['removed', 'decreased']);
  const latestDisclosureDate = comparisonResults
    .map((item) => item.disclosureDate)
    .filter(Boolean)
    .sort()
    .at(-1) ?? null;

  return {
    appName: '台股主動通',
    generatedAt,
    marketDate,
    latestDisclosureDate,
    marketHighDividendEtfCount: officialUniverse.length,
    domesticCount: eligible.size,
    weeklyDate: universe[0]?.weeklyDate ?? null,
    weeklyCached,
    aggregateCount: samePeriod.length,
    aggregateFrom: samePeriod[0]?.diff.fromDisclosureDate ?? null,
    aggregateTo: samePeriod[0]?.diff.toDisclosureDate ?? null,
    trackedHighDividendEtfCount: trackedHighDividendEtfs.length,
    comparisonReadyCount: comparisonResults.filter((item) => item.comparisonReady).length,
    officialUniverse,
    aggregateBuys,
    aggregateSells,
    trackedEtfs: comparisonResults.sort((a, b) => Number(b.included) - Number(a.included) || Number(b.comparisonReady) - Number(a.comparisonReady) || a.code.localeCompare(b.code)),
    notes: [
      '高股息 ETF 名單來自 TWSE ETFWeekly，依名稱中的高息 / 高股息 / 入息 / 收益 / 豐收 / 鑫收等關鍵字過濾。',
      '只彙總起訖日完全相同且涵蓋最多基金的一組，排除沿用快取、僅權重變化及非台股基金。持股變動可能與申購、贖回有關。',
      '股票補充欄位會同步帶入股價、20 日表現、外資 / 投信五日與近期技術面，方便判斷是不是值得再追。',
    ],
  };
}

function buildCommonHoldings(successes) {
  const map = new Map();

  for (const result of successes) {
    for (const holding of result.snapshot.holdings ?? []) {
      if (!isCommonStockCode(holding.code)) continue;

      if (!map.has(holding.code)) {
        map.set(holding.code, {
          code: holding.code,
          name: holding.name,
          持有ETF: [],
        });
      }

      map.get(holding.code).持有ETF.push({
        etfCode: result.etf.code,
        etfName: result.etf.name,
        weight: holding.weight,
        shares: holding.shares,
      });
    }
  }

  return [...map.values()]
    .filter((item) => item.持有ETF.length >= 2)
    .map((item) => ({
      ...item,
      出現ETF數: item.持有ETF.length,
      平均權重:
        item.持有ETF.reduce((total, member) => total + (member.weight ?? 0), 0) / item.持有ETF.length,
      ETF代號: item.持有ETF.map((member) => member.etfCode),
    }))
    .sort((left, right) => (right.出現ETF數 ?? 0) - (left.出現ETF數 ?? 0) || (right.平均權重 ?? 0) - (left.平均權重 ?? 0))
    .slice(0, 30);
}

function buildTaiexWeightIndex(全部個股 = [], 公司概況索引 = new Map()) {
  const rows = (全部個股 ?? [])
    .map((item) => {
      const issuedShares = toNumber(公司概況索引.get(item.代號)?.已發行股數);
      const close = toNumber(item.收盤價);

      if (!isCommonStockCode(item.代號) || issuedShares === null || issuedShares <= 0 || close === null || close <= 0) {
        return null;
      }

      return {
        code: item.代號,
        marketCap: issuedShares * close,
      };
    })
    .filter(Boolean);

  const totalMarketCap = rows.reduce((total, item) => total + (item.marketCap ?? 0), 0);

  return new Map(
    rows.map((item) => [
      item.code,
      {
        marketCap: item.marketCap,
        taiexWeight: totalMarketCap > 0 ? (item.marketCap / totalMarketCap) * 100 : null,
      },
    ]),
  );
}

function buildHeavyHoldingList(successes, { taiexWeightMap = new Map() } = {}) {
  const map = new Map();

  for (const result of successes) {
    for (const holding of result.snapshot?.holdings ?? []) {
      if (!isCommonStockCode(holding.code)) continue;

      const weight = toNumber(holding.weight);
      if (weight === null || weight < 主動ETF單股接近一般上限線) continue;

      if (!map.has(holding.code)) {
        map.set(holding.code, {
          code: holding.code,
          name: holding.name,
          etfs: [],
        });
      }

      map.get(holding.code).etfs.push({
        etfCode: result.etf.code,
        etfName: result.etf.name,
        weight,
        shares: holding.shares ?? null,
      });
    }
  }

  return [...map.values()]
    .map((item) => {
      const sortedEtfs = [...item.etfs].sort((left, right) => (right.weight ?? 0) - (left.weight ?? 0));
      const maxWeight = sortedEtfs[0]?.weight ?? null;
      const taiexWeight = taiexWeightMap.get(item.code)?.taiexWeight ?? null;
      const isIndexHeavyCandidate = taiexWeight !== null && taiexWeight > 主動ETF單股一般上限;
      const effectiveCap = isIndexHeavyCandidate ? taiexWeight : 主動ETF單股一般上限;
      const aboveGeneralCapCount = sortedEtfs.filter((member) => (member.weight ?? 0) > 主動ETF單股一般上限).length;
      const nearGeneralCapCount = sortedEtfs.filter(
        (member) => (member.weight ?? 0) >= 主動ETF單股接近一般上限線,
      ).length;
      const highExposureCount = sortedEtfs.filter((member) => (member.weight ?? 0) >= 主動ETF單股總曝險提醒線).length;
      const aboveEffectiveCapCount = sortedEtfs.filter((member) => (member.weight ?? 0) > effectiveCap).length;
      const atCapCount = sortedEtfs.filter(
        (member) => (member.weight ?? 0) >= effectiveCap - 主動ETF上限貼近容差,
      ).length;
      const limitEtfs = sortedEtfs.filter(
        (member) =>
          (member.weight ?? 0) >= effectiveCap - 主動ETF上限貼近容差 ||
          (isIndexHeavyCandidate && (member.weight ?? 0) > 主動ETF單股一般上限),
      );

      let warningTone = 'warning';
      let warningLabel = `接近 ${主動ETF單股一般上限}%`;
      let note = `至少 ${nearGeneralCapCount} 檔主動式 ETF 對這檔股票配置已來到 ${主動ETF單股接近一般上限線}% 以上，若持續加碼就會接近一般單股 ${主動ETF單股一般上限}% 上限。`;

      if (aboveEffectiveCapCount > 0) {
        warningTone = 'risk';
        warningLabel = '超過可投上限';
        note = `已有 ${aboveEffectiveCapCount} 檔主動式 ETF 對這檔股票的配置超過可投上限 ${effectiveCap.toFixed(2)}%，後續若法規或指數權重沒有同步調整，空間相對受限。`;
      } else if (atCapCount > 0 && isIndexHeavyCandidate) {
        warningTone = 'info';
        warningLabel = '貼近放寬上限';
        note = `這檔股票推估占加權指數約 ${taiexWeight?.toFixed(2) ?? '-'}%，已有 ${atCapCount} 檔主動式 ETF 配置貼近該權重上限，後續能否再加碼要看指數權重與債券曝險配置。`;
      } else if (aboveGeneralCapCount > 0 && isIndexHeavyCandidate) {
        warningTone = 'info';
        warningLabel = '權值股放寬內';
        note = `已有 ${aboveGeneralCapCount} 檔主動式 ETF 對這檔股票配置超過一般 ${主動ETF單股一般上限}% 限制，但仍低於推估加權指數權重 ${taiexWeight?.toFixed(2) ?? '-'}%，屬於權值股放寬區間。`;
      } else if (atCapCount > 0) {
        warningTone = 'warning';
        warningLabel = '貼近 10% 上限';
        note = `已有 ${atCapCount} 檔主動式 ETF 配置貼近一般單股 ${主動ETF單股一般上限}% 上限，若沒有法規放寬空間，後續再加碼的餘裕有限。`;
      } else if (aboveGeneralCapCount > 0) {
        warningTone = 'risk';
        warningLabel = `超過 ${主動ETF單股一般上限}%`;
        note = `已有 ${aboveGeneralCapCount} 檔主動式 ETF 對這檔股票配置超過一般單股 ${主動ETF單股一般上限}% 限制，後續加碼空間較受限。`;
      }

      if (highExposureCount > 0) {
        note += ` 其中有 ${highExposureCount} 檔權重來到 ${主動ETF單股總曝險提醒線}% 以上，若再加計公司債或金融債曝險，需特別留意 ${主動ETF股票加債券總曝險上限}% 總額天花板。`;
      }

      return {
        ...item,
        maxWeight,
        averageWeight:
          sortedEtfs.reduce((total, member) => total + (member.weight ?? 0), 0) / (sortedEtfs.length || 1),
        etfCount: sortedEtfs.length,
        aboveGeneralCapCount,
        aboveEffectiveCapCount,
        nearGeneralCapCount,
        highExposureCount,
        atCapCount,
        isIndexHeavyCandidate,
        taiexWeight,
        applicableSingleStockCap: effectiveCap,
        generalCapLine: 主動ETF單股一般上限,
        reminderLine: 主動ETF單股總曝險提醒線,
        grossExposureCapLine: 主動ETF股票加債券總曝險上限,
        warningTone,
        warningLabel,
        note,
        etfs: sortedEtfs,
        limitEtfs,
      };
    })
    .sort(
      (left, right) =>
        (right.aboveEffectiveCapCount ?? 0) - (left.aboveEffectiveCapCount ?? 0) ||
        (right.atCapCount ?? 0) - (left.atCapCount ?? 0) ||
        (right.aboveGeneralCapCount ?? 0) - (left.aboveGeneralCapCount ?? 0) ||
        (right.highExposureCount ?? 0) - (left.highExposureCount ?? 0) ||
        (right.maxWeight ?? 0) - (left.maxWeight ?? 0) ||
        (right.etfCount ?? 0) - (left.etfCount ?? 0),
    )
    .slice(0, 20);
}

function buildEtfChangeStats(successes, fieldName) {
  const map = new Map();

  for (const result of successes) {
    for (const item of result.diff[fieldName] ?? []) {
      if (!isCommonStockCode(item.code)) continue;

      if (!map.has(item.code)) {
        map.set(item.code, {
          code: item.code,
          name: item.name,
          清單: [],
        });
      }

      map.get(item.code).清單.push({
        etfCode: result.etf.code,
        etfName: result.etf.name,
        sharesDelta: item.sharesDelta ?? null,
        weightDelta: item.weightDelta ?? null,
      });
    }
  }

  const 全部項目 = [...map.values()].map((item) => ({
    ...item,
    出現ETF數: item.清單.length,
    ETF代號: item.清單.map((member) => member.etfCode),
  }));

  return {
    共同: 全部項目
      .filter((item) => item.出現ETF數 >= 2)
      .sort((left, right) => (right.出現ETF數 ?? 0) - (left.出現ETF數 ?? 0))
      .slice(0, 20),
    不重複: 全部項目
      .filter((item) => item.出現ETF數 === 1)
      .map((item) => ({
        code: item.code,
        name: item.name,
        etfCode: item.清單[0]?.etfCode,
        etfName: item.清單[0]?.etfName,
        sharesDelta: item.清單[0]?.sharesDelta ?? null,
        weightDelta: item.清單[0]?.weightDelta ?? null,
      }))
      .sort((left, right) => Math.abs(right.weightDelta ?? 0) - Math.abs(left.weightDelta ?? 0))
      .slice(0, 30),
  };
}

function buildEtfOverlapAnalysis(successes, { 全部個股 = [], 公司概況索引 = new Map() } = {}) {
  const 新增統計 = buildEtfChangeStats(successes, 'added');
  const 剔除統計 = buildEtfChangeStats(successes, 'removed');
  const 加碼統計 = buildEtfChangeStats(successes, 'increased');
  const 減碼統計 = buildEtfChangeStats(successes, 'decreased');
  const 加權指數權重索引 = buildTaiexWeightIndex(全部個股, 公司概況索引);
  const 單股重壓 = buildHeavyHoldingList(successes, { taiexWeightMap: 加權指數權重索引 });

  return {
    appName: '台股主動通',
    產生時間: getCurrentIso(),
    最新揭露日期: successes.map((item) => item.snapshot.disclosureDate).sort().at(-1) ?? null,
    已串接ETF數: successes.length,
    單股一般上限線: 主動ETF單股一般上限,
    單股接近上限線: 主動ETF單股接近一般上限線,
    單股總曝險提醒線: 主動ETF單股總曝險提醒線,
    股票加債券總曝險上限: 主動ETF股票加債券總曝險上限,
    單股上限判讀說明: {
      一般上限: `預設單一股票上限 ${主動ETF單股一般上限}%`,
      放寬條件: '若個股本身在加權指數權重高於 10%，主動式 ETF 得放寬至不超過該股加權指數權重。',
      推估方式: '本站以公開的上市收盤價與已發行股數推估加權指數權重，作為放寬候選判讀依據。',
      總曝險提醒: `股票加計公司債或金融債總金額仍以基金淨資產價值 ${主動ETF股票加債券總曝險上限}% 為限。`,
    },
    已串接ETF: successes.map((item) => ({
      code: item.etf.code,
      name: item.etf.name,
      disclosureDate: item.snapshot.disclosureDate,
    })),
    單股重壓,
    共同持股: buildCommonHoldings(successes),
    共同新增: 新增統計.共同,
    共同剔除: 剔除統計.共同,
    共同加碼: 加碼統計.共同,
    共同減碼: 減碼統計.共同,
    不重複異動: {
      新增: 新增統計.不重複,
      剔除: 剔除統計.不重複,
      加碼: 加碼統計.不重複,
      減碼: 減碼統計.不重複,
    },
    各ETF異動摘要: successes.map((item) => ({
      code: item.etf.code,
      name: item.etf.name,
      disclosureDate: item.snapshot.disclosureDate,
      summary: item.diff.summary,
    })),
    資料說明: [
      '共同項目代表同一個異動在 2 檔以上已串接的主動式 ETF 同時出現。',
      '不重複異動只列出目前僅出現在單一 ETF 的標的，方便快速找出特色持股。',
      `一般單一股票比重先看 ${主動ETF單股一般上限}%；若個股在加權指數中的占比本身超過 ${主動ETF單股一般上限}% ，才可能適用權值股放寬。`,
      `加權指數權重採公開收盤價與已發行股數推估，屬站內輔助判讀，不等於主管機關或投信最終合規認定。`,
      `即使適用權值股放寬，股票加上公司債或金融債的總曝險仍要留意 ${主動ETF股票加債券總曝險上限}% 天花板。`,
    ],
  };
}

function buildActiveEtfExposureIndex(ETF結果) {
  const map = new Map();

  for (const result of ETF結果) {
    for (const [index, holding] of (result.snapshot?.holdings ?? []).entries()) {
      if (!isCommonStockCode(holding.code)) continue;

      if (!map.has(holding.code)) {
        map.set(holding.code, []);
      }

      map.get(holding.code).push({
        etfCode: result.etf.code,
        etfName: result.etf.name,
        providerLabel: result.etf.providerLabel,
        disclosureDate: result.snapshot?.disclosureDate ?? null,
        weight: holding.weight ?? null,
        shares: holding.shares ?? null,
        rank: index + 1,
      });
    }
  }

  return new Map(
    [...map.entries()].map(([code, items]) => {
      const 已排序 = [...items].sort(
        (left, right) => (right.weight ?? 0) - (left.weight ?? 0) || (left.rank ?? Infinity) - (right.rank ?? Infinity),
      );
      const 權重合計 = 已排序.reduce((total, item) => total + (item.weight ?? 0), 0);

      return [
        code,
        {
          count: 已排序.length,
          averageWeight: 已排序.length ? 權重合計 / 已排序.length : null,
          totalWeight: 權重合計 || null,
          latestDisclosureDate: 已排序.map((item) => item.disclosureDate).sort().at(-1) ?? null,
          items: 已排序,
        },
      ];
    }),
  );
}

export function buildMarginTradingIndex(rows) {
  const map = new Map();

  for (const row of rows) {
    const code = compactText(row['股票代號']);

    if (!isCommonStockCode(code) || !row.date || map.get(code)?.date > row.date) continue;

    const 融資今日餘額 = toNumber(row['融資今日餘額']);
    const 融資前日餘額 = toNumber(row['融資前日餘額']);
    const 融券今日餘額 = toNumber(row['融券今日餘額']);
    const 融券前日餘額 = toNumber(row['融券前日餘額']);
    const 融資限額 = toNumber(row['融資限額']);
    const 融券限額 = toNumber(row['融券限額']);
    const 融資增減 = 融資今日餘額 !== null && 融資前日餘額 !== null ? 融資今日餘額 - 融資前日餘額 : null;
    const 融券增減 = 融券今日餘額 !== null && 融券前日餘額 !== null ? 融券今日餘額 - 融券前日餘額 : null;
    const 券資比 =
      融資今日餘額 && 融券今日餘額 !== null ? (融券今日餘額 / 融資今日餘額) * 100 : null;
    const 觀察摘要 = [];

    if (融資增減 !== null) {
      if (融資增減 > 0) {
        觀察摘要.push(`融資餘額單日增加 ${融資增減.toLocaleString('zh-TW')} 張，短線追價意願升溫。`);
      } else if (融資增減 < 0) {
        觀察摘要.push(`融資餘額單日減少 ${Math.abs(融資增減).toLocaleString('zh-TW')} 張，浮額略有清洗。`);
      }
    }

    if (融券增減 !== null) {
      if (融券增減 > 0) {
        觀察摘要.push(`融券餘額增加 ${融券增減.toLocaleString('zh-TW')} 張，留意空方避險同步升高。`);
      } else if (融券增減 < 0) {
        觀察摘要.push(`融券餘額減少 ${Math.abs(融券增減).toLocaleString('zh-TW')} 張，空方回補力道偏強。`);
      }
    }

    if (券資比 !== null) {
      if (券資比 >= 30) {
        觀察摘要.push(`券資比約 ${券資比.toFixed(2)}%，多空分歧相對明顯。`);
      } else if (券資比 <= 10) {
        觀察摘要.push(`券資比約 ${券資比.toFixed(2)}%，市場籌碼仍以多方槓桿為主。`);
      }
    }

    map.set(code, {
      date: row.date,
      source: row.venue,
      unit: '張',
      marginBuy: toNumber(row['融資買進']),
      marginSell: toNumber(row['融資賣出']),
      marginRepay: toNumber(row['融資現金償還']),
      marginPrevious: 融資前日餘額,
      marginToday: 融資今日餘額,
      marginLimit: 融資限額,
      marginChange: 融資增減,
      marginUsage: 融資限額 && 融資今日餘額 !== null ? (融資今日餘額 / 融資限額) * 100 : null,
      shortBuy: toNumber(row['融券買進']),
      shortSell: toNumber(row['融券賣出']),
      shortRepay: toNumber(row['融券現券償還']),
      shortPrevious: 融券前日餘額,
      shortToday: 融券今日餘額,
      shortLimit: 融券限額,
      shortChange: 融券增減,
      shortUsage: 融券限額 && 融券今日餘額 !== null ? (融券今日餘額 / 融券限額) * 100 : null,
      offset: toNumber(row['資券互抵']),
      shortToMarginRatio: 券資比,
      note: compactText(row['註記']),
      觀察摘要,
    });
  }

  return map;
}

function buildStockSummaryData({
  code,
  name,
  公司概況,
  財務資料,
  技術資料,
  法人買賣,
  持股分散,
  融資融券,
  主動ETF曝光,
  交易提醒,
  外資目標價,
}) {
  const 月營收 = 財務資料?.月營收 ?? null;
  const 最新指標 = 技術資料?.最新指標 ?? {};
  const 顯示名稱 = name ?? 公司概況?.公司簡稱 ?? 公司概況?.公司名稱 ?? code;
  return {
    code,
    name: 顯示名稱,
    industryName: 公司概況?.產業名稱 ?? null,
    priceDate: 技術資料?.priceDate ?? null,
    close: 技術資料?.最新摘要?.close ?? null,
    change: 技術資料?.最新摘要?.change ?? null,
    changePercent: 技術資料?.最新摘要?.changePercent ?? null,
    return20: 技術資料?.最新摘要?.return20 ?? null,
    return60: 技術資料?.最新摘要?.return60 ?? null,
    volume: 技術資料?.最新摘要?.volume ?? null,
    turnover: 技術資料?.最新摘要?.turnover ?? null,
    ma5: 最新指標.ma5 ?? null,
    ma10: 最新指標.ma10 ?? null,
    ma20: 最新指標.ma20 ?? null,
    ma60: 最新指標.ma60 ?? null,
    ma240: 最新指標.ma240 ?? null,
    maBullStack: Boolean(最新指標.maBullStack),
    maStackCrossedAbove240: Boolean(最新指標.maStackCrossedAbove240),
    foreign5Day: 法人買賣?.summary?.foreign5Day ?? null,
    institutionalDate: 法人買賣?.days?.[0]?.date ?? null,
    institutionalStatus: 法人買賣?.sourceHealth?.status ?? 'unavailable',
    investmentTrust5Day: 法人買賣?.summary?.investmentTrust5Day ?? null,
    total5Day: 法人買賣?.summary?.total5Day ?? null,
    largeHolderRatio: 持股分散?.largeHolderRatio ?? null,
    retailRatio: 持股分散?.retailRatio ?? null,
    shortToMarginRatio: 融資融券?.shortToMarginRatio ?? null,
    activeEtfCount: 主動ETF曝光?.count ?? 0,
    sparkline20: (技術資料?.歷史資料 ?? [])
      .slice(-20)
      .map((item) => Number(item.close))
      .filter((value) => Number.isFinite(value) && value > 0),
    technicalSignals: 技術資料?.technicalSignals ?? [],
    technicalSignalTitles: 技術資料?.訊號摘要 ?? [],
    topSignalTitle: 技術資料?.technicalSignals?.[0]?.title ?? null,
    topSignalTone: 技術資料?.technicalSignals?.[0]?.tone ?? null,
    signalCount: 技術資料?.technicalSignals?.length ?? 0,
    topSelectionSignalTitle: 交易提醒?.summary?.topTitle ?? null,
    selectionSignalTone: 交易提醒?.summary?.topTone ?? null,
    selectionSignalCount: 交易提醒?.summary?.alertCount ?? 0,
    isUnderDisposition: Boolean(交易提醒?.summary?.activeDispositionCount),
    hasAttentionWarning: Boolean(交易提醒?.summary?.attentionWarningCount),
    hasChangedTrading: Boolean(交易提醒?.summary?.changedTradingCount),
    nextExDividendDate: 交易提醒?.summary?.nextExDividendDate ?? null,
    monthlyRevenueDate: 月營收?.出表日期 ?? null,
    monthlyRevenueMoM: 月營收?.月增率 ?? null,
    monthlyRevenueYoY: 月營收?.年增率 ?? null,
    monthlyRevenueDualGrowth: (月營收?.月增率 ?? -Infinity) > 0 && (月營收?.年增率 ?? -Infinity) > 0,
    foreignTargetPrice: 外資目標價?.latestTargetPrice ?? null,
    foreignTargetPricePremium: 外資目標價?.premiumToClose ?? null,
    foreignTargetBroker: 外資目標價?.latestBroker ?? null,
    foreignTargetCount: 外資目標價?.itemCount ?? 0,
  };
}

function buildIndustryValuationStockPool(全部個股, 公司概況索引, 評價索引) {
  return (全部個股 ?? []).map((item) => ({
    code: item.代號,
    name: item.名稱,
    industryName: 公司概況索引.get(item.代號)?.產業名稱 ?? null,
    peRatio: 評價索引.get(item.代號)?.本益比 ?? null,
    pbRatio: 評價索引.get(item.代號)?.股價淨值比 ?? null,
    dividendYield: 評價索引.get(item.代號)?.殖利率 ?? null,
  }));
}

function calculateAverageTradeValue(歷史資料 = []) {
  const values = (歷史資料 ?? [])
    .slice(-20)
    .map((item) => {
      const turnover = toNumber(item?.turnover);
      if (turnover !== null && turnover > 0) return turnover;

      const close = toNumber(item?.close);
      const volume = toNumber(item?.volume);
      if (close !== null && close > 0 && volume !== null && volume > 0) {
        return close * volume;
      }

      return null;
    })
    .filter((value) => value !== null);

  if (!values.length) {
    return null;
  }

  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function buildEarningsDataIndex(財報日曆資料) {
  const map = new Map();

  for (const item of 財報日曆資料?.items ?? []) {
    const code = compactText(item?.code);
    if (!code) continue;
    if (!map.has(code)) {
      map.set(code, []);
    }
    map.get(code).push(item);
  }

  for (const items of map.values()) {
    items.sort((left, right) => String(left?.expectedDate ?? '').localeCompare(String(right?.expectedDate ?? '')));
  }

  return map;
}

function buildInsiderDataIndex(內部人資料) {
  const map = new Map();

  for (const item of 內部人資料?.items ?? []) {
    const code = compactText(item?.code);
    if (!code) continue;
    if (!map.has(code)) {
      map.set(code, []);
    }
    map.get(code).push(item);
  }

  for (const items of map.values()) {
    items.sort((left, right) => String(left?.reportMonth ?? '').localeCompare(String(right?.reportMonth ?? '')));
  }

  return map;
}

function enrichStockSummaryList({
  摘要清單 = [],
  個股明細清單 = [],
  全部個股 = [],
  公司概況索引 = new Map(),
  評價索引 = new Map(),
  信號可信度資料 = null,
  財報日曆資料 = null,
  內部人資料 = null,
}) {
  const 產業估值索引 = buildIndustryValuationIndex(buildIndustryValuationStockPool(全部個股, 公司概況索引, 評價索引));
  const 財報索引 = buildEarningsDataIndex(財報日曆資料);
  const 內部人索引 = buildInsiderDataIndex(內部人資料);
  const 同產業比較索引 = buildIndustryComparisonIndex(摘要清單);
  const 明細索引 = new Map((個股明細清單 ?? []).map((item) => [item.code, item]));

  return 摘要清單.map((summary) => {
    const detail = 明細索引.get(summary.code) ?? null;
    const 評價面 = 評價索引.get(summary.code) ?? null;
    const 公司概況 = detail?.公司概況 ?? null;
    const 歷史資料 = detail?.歷史資料 ?? [];
    const 成交量序列 = 歷史資料
      .map((item) => Number(item?.volume ?? 0))
      .filter((value) => Number.isFinite(value) && value >= 0);
    const 量能品質 =
      成交量序列.length >= 5
        ? scoreVolumeQuality(成交量序列.slice(-20))
        : {
            score: null,
            tone: 'info',
            label: '資料不足',
            dispersion: null,
            maxShare: null,
            avgVolume: null,
            ratio5to20: null,
          };
    const 型態列表 = 歷史資料.length >= 20 ? detectPatterns(歷史資料.slice(-90)) : [];
    const 信號可信度 = aggregateSignalConfidence(summary.technicalSignals ?? detail?.technicalSignals ?? [], 信號可信度資料);
    const 產業估值 = computeIndustryValuation(
      {
        code: summary.code,
        industryName: summary.industryName,
        peRatio: 評價面?.本益比 ?? null,
        pbRatio: 評價面?.股價淨值比 ?? null,
        dividendYield: 評價面?.殖利率 ?? null,
      },
      產業估值索引,
    );
    const 平均成交值 = calculateAverageTradeValue(歷史資料);
    const 單日成交值 =
      computeDailyTradeValue({
        close: summary.close,
        volume: summary.volume,
        turnover: summary.turnover,
      }) ?? 平均成交值;
    const 流動性等級 = classifyLiquidity(平均成交值 ?? 單日成交值);
    const 融資融券 = detail?.融資融券 ?? null;
    const 同產業比較 = 同產業比較索引.get(summary.code) ?? null;
    const 財報事件 = 財報索引.get(summary.code)?.[0] ?? null;
    const 內部人紀錄 = 內部人索引.get(summary.code)?.at(-1) ?? null;
    const 產業排名百分位 =
      同產業比較?.rank20Day && 同產業比較?.peerCount
        ? (同產業比較.rank20Day / 同產業比較.peerCount) * 100
        : null;

    return {
      ...summary,
      name: summary.name ?? 公司概況?.公司簡稱 ?? 公司概況?.公司名稱 ?? summary.code,
      industryName: summary.industryName ?? 公司概況?.產業名稱 ?? null,
      peRatio: 評價面?.本益比 ?? null,
      pbRatio: 評價面?.股價淨值比 ?? null,
      dividendYield: 評價面?.殖利率 ?? null,
      dailyTradeValue: 單日成交值,
      avgTradeValue: 平均成交值 ?? 單日成交值,
      liquidityTier: 流動性等級,
      volumeQuality: 量能品質,
      volumeQualityScore: 量能品質.score,
      patterns: 型態列表,
      topPattern: 型態列表[0] ?? null,
      signalConfidence: 信號可信度.aggregate,
      signalConfidencePerSignal: 信號可信度.perSignal,
      industryValuation: 產業估值,
      pePercentile: 產業估值.pePercentile,
      valuationTone: 產業估值.valuationTone,
      marginDate: 融資融券?.date ?? null,
      marginStatus: 融資融券?.sourceHealth?.status ?? 'unavailable',
      marginUsage: 融資融券?.marginUsage ?? null,
      marginChange: 融資融券?.marginChange ?? null,
      hasMarginSurge: getMarginSurge(融資融券),
      industryRank: 同產業比較?.rank20Day ?? null,
      industryPeerCount: 同產業比較?.peerCount ?? null,
      industryRankPct: 產業排名百分位,
      nextEarnings: 財報事件,
      insiderRecord: 內部人紀錄,
    };
  });
}

export function buildStockSearchIndex({
  全部個股,
  公司概況索引,
  評價索引,
  個股摘要清單,
  選股輔助資料集,
  市場資料日期 = null,
  產生時間 = null,
}) {
  const 明細索引 = new Map(個股摘要清單.map((item) => [item.code, item]));
  const 市場索引 = new Map((全部個股 ?? []).map((item) => [String(item?.代號 ?? '').trim(), item]).filter(([code]) => code));
  const 全部代號 = new Set([...市場索引.keys(), ...明細索引.keys()]);
  const resolveDisplayName = (code, ...candidates) =>
    candidates.find((name) => {
      const normalizedName = String(name ?? '').trim();
      return normalizedName && normalizedName !== code;
    }) ?? code;

  return [...全部代號].sort((left, right) => left.localeCompare(right)).map((code) => {
    const item = 市場索引.get(code) ?? {};
    const 明細摘要 = 明細索引.get(code);
    const 公司概況 = 公司概況索引.get(code);
    const 評價面 = 評價索引.get(code);
    const 交易提醒 = buildStockSelectionSignals(選股輔助資料集, code);
    const 顯示名稱 = resolveDisplayName(code, 明細摘要?.name, item.名稱, 公司概況?.公司簡稱, 公司概況?.公司名稱);

    return {
      code,
      name: 顯示名稱,
      industryName: 明細摘要?.industryName ?? 公司概況?.產業名稱 ?? null,
      priceDate: 明細摘要?.priceDate ?? item.日期 ?? 市場資料日期 ?? null,
      generatedAt: 產生時間,
      close: 明細摘要?.close ?? item.收盤價 ?? null,
      change: 明細摘要?.change ?? item.漲跌值 ?? null,
      changePercent: 明細摘要?.changePercent ?? item.漲跌幅 ?? null,
      volume: 明細摘要?.volume ?? item.成交量 ?? null,
      turnover: 明細摘要?.turnover ?? item.成交值 ?? null,
      peRatio: 評價面?.本益比 ?? null,
      dividendYield: 評價面?.殖利率 ?? null,
      pbRatio: 評價面?.股價淨值比 ?? null,
      hasLocalDetail: Boolean(明細摘要),
      institutionalDate: 明細摘要?.institutionalDate ?? null,
      institutionalStatus: 明細摘要?.institutionalStatus ?? 'unavailable',
      foreign5Day: 明細摘要?.foreign5Day ?? null,
      investmentTrust5Day: 明細摘要?.investmentTrust5Day ?? null,
      total5Day: 明細摘要?.total5Day ?? null,
      foreignTargetPrice: 明細摘要?.foreignTargetPrice ?? null,
      foreignTargetPricePremium: 明細摘要?.foreignTargetPricePremium ?? null,
      foreignTargetBroker: 明細摘要?.foreignTargetBroker ?? null,
      foreignTargetCount: 明細摘要?.foreignTargetCount ?? 0,
      return20: 明細摘要?.return20 ?? null,
      return60: 明細摘要?.return60 ?? null,
      ma5: 明細摘要?.ma5 ?? null,
      ma10: 明細摘要?.ma10 ?? null,
      ma20: 明細摘要?.ma20 ?? null,
      ma60: 明細摘要?.ma60 ?? null,
      ma240: 明細摘要?.ma240 ?? null,
      maBullStack: Boolean(明細摘要?.maBullStack),
      maStackCrossedAbove240: Boolean(明細摘要?.maStackCrossedAbove240),
      dailyTradeValue: 明細摘要?.dailyTradeValue ?? item.成交值 ?? null,
      avgTradeValue: 明細摘要?.avgTradeValue ?? 明細摘要?.dailyTradeValue ?? item.成交值 ?? null,
      liquidityTier: 明細摘要?.liquidityTier ?? null,
      topSignalTitle: 明細摘要?.topSignalTitle ?? null,
      topSignalTone: 明細摘要?.topSignalTone ?? null,
      signalCount: 明細摘要?.signalCount ?? 0,
      technicalSignals: 明細摘要?.technicalSignals ?? [],
      activeEtfCount: 明細摘要?.activeEtfCount ?? 0,
      volumeQuality: 明細摘要?.volumeQuality ?? null,
      volumeQualityScore: 明細摘要?.volumeQualityScore ?? null,
      patterns: 明細摘要?.patterns ?? [],
      topPattern: 明細摘要?.topPattern ?? null,
      signalConfidence: 明細摘要?.signalConfidence ?? null,
      signalConfidencePerSignal: 明細摘要?.signalConfidencePerSignal ?? [],
      industryValuation: 明細摘要?.industryValuation ?? null,
      pePercentile: 明細摘要?.pePercentile ?? null,
      valuationTone: 明細摘要?.valuationTone ?? null,
      marginDate: 明細摘要?.marginDate ?? null,
      marginStatus: 明細摘要?.marginStatus ?? 'unavailable',
      marginUsage: 明細摘要?.marginUsage ?? null,
      marginChange: 明細摘要?.marginChange ?? null,
      hasMarginSurge: Boolean(明細摘要?.hasMarginSurge),
      industryRank: 明細摘要?.industryRank ?? null,
      industryPeerCount: 明細摘要?.industryPeerCount ?? null,
      industryRankPct: 明細摘要?.industryRankPct ?? null,
      nextEarnings: 明細摘要?.nextEarnings ?? null,
      insiderRecord: 明細摘要?.insiderRecord ?? null,
      topSelectionSignalTitle: 明細摘要?.topSelectionSignalTitle ?? 交易提醒?.summary?.topTitle ?? null,
      selectionSignalTone: 明細摘要?.selectionSignalTone ?? 交易提醒?.summary?.topTone ?? null,
      selectionSignalCount: 明細摘要?.selectionSignalCount ?? 交易提醒?.summary?.alertCount ?? 0,
      isUnderDisposition: Boolean(明細摘要?.isUnderDisposition ?? 交易提醒?.summary?.activeDispositionCount),
      hasAttentionWarning: Boolean(明細摘要?.hasAttentionWarning ?? 交易提醒?.summary?.attentionWarningCount),
      hasChangedTrading: Boolean(明細摘要?.hasChangedTrading ?? 交易提醒?.summary?.changedTradingCount),
      nextExDividendDate: 明細摘要?.nextExDividendDate ?? 交易提醒?.summary?.nextExDividendDate ?? null,
      monthlyRevenueDate: 明細摘要?.monthlyRevenueDate ?? null,
      monthlyRevenueMoM: 明細摘要?.monthlyRevenueMoM ?? null,
      monthlyRevenueYoY: 明細摘要?.monthlyRevenueYoY ?? null,
      monthlyRevenueDualGrowth: Boolean(明細摘要?.monthlyRevenueDualGrowth),
    };
  });
}

function buildIndustryComparisonIndex(摘要清單) {
  const 產業分組 = new Map();

  for (const item of 摘要清單) {
    const industryName = compactText(item.industryName);
    if (!industryName) continue;

    if (!產業分組.has(industryName)) {
      產業分組.set(industryName, []);
    }

    產業分組.get(industryName).push(item);
  }

  const 比較索引 = new Map();

  for (const [industryName, items] of 產業分組.entries()) {
    const 依20日報酬排序 = [...items].sort(
      (left, right) =>
        (right.return20 ?? -Infinity) - (left.return20 ?? -Infinity) ||
        (right.changePercent ?? -Infinity) - (left.changePercent ?? -Infinity) ||
        (right.total5Day ?? -Infinity) - (left.total5Day ?? -Infinity),
    );
    const 依單日強度排序 = [...items].sort(
      (left, right) =>
        (right.changePercent ?? -Infinity) - (left.changePercent ?? -Infinity) ||
        (right.return20 ?? -Infinity) - (left.return20 ?? -Infinity),
    );
    const 平均20日報酬 =
      items.reduce((total, item) => total + (item.return20 ?? 0), 0) / Math.max(items.length, 1);
    const 平均單日漲跌 =
      items.reduce((total, item) => total + (item.changePercent ?? 0), 0) / Math.max(items.length, 1);
    const 平均法人五日 =
      items.reduce((total, item) => total + (item.total5Day ?? 0), 0) / Math.max(items.length, 1);
    const 領先名單 = 依20日報酬排序.slice(0, 8);
    const 落後名單 = [...依20日報酬排序]
      .sort((left, right) => (left.return20 ?? Infinity) - (right.return20 ?? Infinity))
      .slice(0, Math.min(3, items.length));

    for (const stock of items) {
      const 二十日排名 = 依20日報酬排序.findIndex((item) => item.code === stock.code) + 1;
      const 單日排名 = 依單日強度排序.findIndex((item) => item.code === stock.code) + 1;
      const 觀察摘要 = [];

      if (items.length <= 1) {
        觀察摘要.push('目前追蹤池中同產業可比較標的有限，先以本身技術面與籌碼面為主。');
      } else {
        if ((stock.return20 ?? -Infinity) > 平均20日報酬) {
          觀察摘要.push(`近 20 日報酬優於同產業平均 ${平均20日報酬.toFixed(2)}%，在同族群相對偏強。`);
        } else if ((stock.return20 ?? Infinity) < 平均20日報酬) {
          觀察摘要.push(`近 20 日報酬低於同產業平均 ${平均20日報酬.toFixed(2)}%，短線強度落後族群。`);
        }

        if ((stock.total5Day ?? 0) > 平均法人五日) {
          觀察摘要.push('最近五日法人買盤強於同產業平均，可留意是否持續吸金。');
        } else if ((stock.total5Day ?? 0) < 平均法人五日) {
          觀察摘要.push('最近五日法人力道弱於同產業平均，需留意資金是否轉往同族群其他標的。');
        }
      }

      比較索引.set(stock.code, {
        industryName,
        peerCount: items.length,
        rank20Day: 二十日排名,
        rankDaily: 單日排名,
        averageReturn20: 平均20日報酬,
        averageChangePercent: 平均單日漲跌,
        leaders: 領先名單,
        laggards: 落後名單,
        觀察摘要,
      });
    }
  }

  return 比較索引;
}

function pickBullishSignalStocks(摘要清單, 上限 = 4) {
  return [...(摘要清單 ?? [])]
    .filter((item) => item.topSignalTone === 'up' && item.topSignalTitle)
    .sort(
      (left, right) =>
        (right.technicalSignals?.[0]?.importance ?? 0) - (left.technicalSignals?.[0]?.importance ?? 0) ||
        (right.activeEtfCount ?? 0) - (left.activeEtfCount ?? 0) ||
        Math.abs(right.total5Day ?? 0) - Math.abs(left.total5Day ?? 0) ||
        Math.abs(right.return20 ?? 0) - Math.abs(left.return20 ?? 0),
    )
    .slice(0, 上限);
}

function fixEtfSnapshotText(snapshot, etf, 個股索引) {
  if (!snapshot) return null;

  return {
    ...snapshot,
    name: etf.name,
    fullName: etf.fullName,
    providerLabel: etf.providerLabel,
    sourceName: etf.sourceName,
    sourceUrl: etf.sourceUrl,
    holdings: (snapshot.holdings ?? []).map((item) => ({
      ...item,
      name: isCommonStockCode(item.code) ? 個股索引.get(item.code)?.名稱 ?? item.name : item.name,
    })),
  };
}

function fixEtfDiffText(diff, 個股索引) {
  if (!diff) return null;

  const 修正清單 = (items) =>
    (items ?? []).map((item) => ({
      ...item,
      name: isCommonStockCode(item.code) ? 個股索引.get(item.code)?.名稱 ?? item.name : item.name,
    }));

  return {
    ...diff,
    name: diff.name,
    added: 修正清單(diff.added),
    removed: 修正清單(diff.removed),
    increased: 修正清單(diff.increased),
    decreased: 修正清單(diff.decreased),
  };
}

function buildSecurityCandidateList({ 市場總覽, 法人追蹤, ETF結果, 全部個股 = [], 選股輔助資料集 = null }) {
  const map = new Map();
  const 股票名稱索引 = new Map(
    全部個股
      .map((item) => [String(item?.代號 ?? '').trim(), item?.名稱 ?? null])
      .filter(([code]) => code),
  );

  const 收納 = (code, name) => {
    if (!isCommonStockCode(code)) return;
    if (!map.has(code)) {
      map.set(code, { code, name });
    }
  };

  for (const key of ['熱門股', '成交排行', '強勢股']) {
    for (const item of 市場總覽[key] ?? []) {
      收納(item.代號, item.名稱);
    }
  }

  for (const key of ['外資連買', '投信連買', '土洋對作']) {
    for (const item of 法人追蹤[key] ?? []) {
      收納(item.代號, item.名稱);
    }
  }

  for (const item of 市場總覽.外資持股焦點 ?? []) {
    收納(item.代號, item.名稱);
  }

  for (const [code, rows] of 選股輔助資料集?.dispositionByCode ?? []) {
    const row = rows?.[0] ?? {};
    收納(code, 股票名稱索引.get(code) ?? row.Name ?? row.CompanyName ?? null);
  }

  const 活躍成交股 = [...全部個股]
    .filter((item) => (item.成交值 ?? 0) >= 300000000)
    .sort((left, right) => (right.成交值 ?? 0) - (left.成交值 ?? 0))
    .slice(0, 400);
  for (const item of 活躍成交股) {
    收納(item.代號, item.名稱);
  }

  const 波動焦點股 = [...全部個股]
    .filter((item) => (item.成交值 ?? 0) >= 100000000 && Math.abs(item.漲跌幅 ?? 0) >= 2.5)
    .sort((left, right) => Math.abs(right.漲跌幅 ?? 0) - Math.abs(left.漲跌幅 ?? 0))
    .slice(0, 260);
  for (const item of 波動焦點股) {
    收納(item.代號, item.名稱);
  }

  for (const result of ETF結果) {
    for (const holding of result.snapshot?.holdings ?? []) {
      收納(holding.code, holding.name);
    }
  }

  for (const topic of TOPIC_DEFINITIONS) {
    for (const code of topic.coreStocks ?? []) {
      收納(code, 股票名稱索引.get(code) ?? null);
    }
  }

  return [...map.values()].sort((left, right) => left.code.localeCompare(right.code));
}

export function buildStockInstitutionalDetail(code, 日資料清單) {
  const expectedDates = 日資料清單.map((day) => day.日期).filter(Boolean);
  const days = 日資料清單
    .map((day) => ({
      date: day.日期,
      foreign: day.索引.get(code)?.外資買賣超 ?? null,
      investmentTrust: day.索引.get(code)?.投信買賣超 ?? null,
      dealer: day.索引.get(code)?.自營商買賣超 ?? null,
      total: day.索引.get(code)?.三大法人買賣超 ?? null,
      source: day.索引.get(code)?.來源 ?? null,
      market: day.索引.get(code)?.市場 ?? null,
    }))
    .filter((item) => item.foreign !== null || item.investmentTrust !== null || item.dealer !== null || item.total !== null);
  const actualDates = new Set(days.map((item) => item.date).filter(Boolean));
  const missingDates = expectedDates.filter((date) => !actualDates.has(date));
  const recentFiveDays = days.filter(item => expectedDates.slice(0, 5).includes(item.date));
  const fiveDayNet = key => recentFiveDays.length === 5 && recentFiveDays.every(day => Number.isFinite(day[key]))
    ? recentFiveDays.reduce((total, day) => total + day[key], 0) : null;

  return {
    days,
    coverage: {
      expectedDays: expectedDates.length,
      actualDays: days.length,
      missingDates,
      isComplete: expectedDates.length > 0 && days.length >= expectedDates.length,
      source: days[0]?.source ?? null,
      market: days[0]?.market ?? null,
    },
    summary: {
      foreign5Day: fiveDayNet('foreign'),
      investmentTrust5Day: fiveDayNet('investmentTrust'),
      dealer5Day: fiveDayNet('dealer'),
      total5Day: fiveDayNet('total'),
    },
  };
}

export function resolveStockDailyReports({
  requestedMarketDate, institutional, margin, previous, institutionalCacheReason, stockCacheReason,
}) {
  const cachedFlows = previous?.法人買賣;
  const cachedDate = cachedFlows?.days?.[0]?.date;
  const useCachedFlows = cachedDate && cachedDate <= requestedMarketDate &&
    (stockCacheReason || institutionalCacheReason || !institutional?.days?.length || cachedDate > institutional.days[0].date);
  const flows = useCachedFlows ? cachedFlows : (institutional ?? buildStockInstitutionalDetail('', []));
  const flowHealth = dailyReportHealth(
    useCachedFlows ? 'deployed-stock-detail' : 'twse-tpex-daily-reports',
    flows.days[0]?.date ?? null, requestedMarketDate,
    flows.coverage?.isComplete && flows.days.length >= 5 ? null : '部分交易日缺少法人資料',
    useCachedFlows ? stockCacheReason || institutionalCacheReason || '本次日報缺少個股紀錄，沿用前次快照' : null,
  );
  const cachedMargin = previous?.融資融券;
  const useCachedMargin = cachedMargin?.date && cachedMargin.date <= requestedMarketDate &&
    (stockCacheReason || !margin?.date || cachedMargin.date > margin.date);
  const balance = useCachedMargin ? cachedMargin : margin;
  const marginHealth = dailyReportHealth(
    useCachedMargin ? 'deployed-stock-detail' : balance?.source ?? 'twse-tpex-margin',
    balance?.date ?? null, requestedMarketDate, null,
    useCachedMargin ? stockCacheReason || '本次日報缺少個股資券資料，沿用前次快照' : null,
  );
  return {
    法人買賣: { ...flows, stale: flowHealth.status === 'stale', sourceHealth: flowHealth },
    融資融券: balance ? { ...balance, stale: marginHealth.status === 'stale', sourceHealth: marginHealth } : null,
  };
}

function parseDispositionPeriodRange(periodText) {
  const matches = [...compactText(periodText).matchAll(/(\d{2,4})[/-](\d{1,2})[/-](\d{1,2})/g)].map((match) =>
    convertRocDateToIso(`${match[1]}/${match[2]}/${match[3]}`),
  );

  return {
    startDate: matches[0] ?? null,
    endDate: matches.at(-1) ?? null,
  };
}

function parseIsoDate(dateText) {
  const normalized = normalizeDate(dateText);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) return null;
  const parsed = new Date(`${normalized}T00:00:00+08:00`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function getCalendarDayDiff(fromDateText, toDateText) {
  const fromDate = parseIsoDate(fromDateText);
  const toDate = parseIsoDate(toDateText);
  if (!fromDate || !toDate) return null;
  return Math.round((toDate.getTime() - fromDate.getTime()) / 86400000);
}

function extractDispositionMinutes(row) {
  const text = compactText([row?.DispositionMeasures, row?.Detail].filter(Boolean).join(' '));
  if (/20|二十/.test(text)) return 20;
  if (/5|五/.test(text)) return 5;
  if (/1|一/.test(text)) return 1;
  return null;
}

function sumInstitutionalLots(rows = []) {
  const shares = rows.reduce((total, item) => total + (item?.total ?? 0), 0);
  return Math.round(shares / 1000);
}

function getPriceTrendFromDisposition(detail, startDate, referenceDate) {
  const history = Array.isArray(detail?.歷史資料) ? detail.歷史資料 : [];
  const rows = history
    .filter((item) => {
      const date = normalizeDate(item?.date);
      return date && (!startDate || date >= startDate) && (!referenceDate || date <= referenceDate);
    })
    .map((item) => Number(item.close))
    .filter((value) => Number.isFinite(value) && value > 0);

  if (rows.length >= 2) return rows.slice(-12);

  return history
    .slice(-8)
    .map((item) => Number(item.close))
    .filter((value) => Number.isFinite(value) && value > 0);
}

function getPriceTrendChange(priceTrend = []) {
  if (!Array.isArray(priceTrend) || priceTrend.length < 2) return 0;
  const first = Number(priceTrend[0]);
  const last = Number(priceTrend.at(-1));
  if (!Number.isFinite(first) || !Number.isFinite(last) || first <= 0) return 0;
  return ((last - first) / first) * 100;
}

function classifyDispositionCase({ preLots, duringLots, priceTrend }) {
  const trendChange = getPriceTrendChange(priceTrend);

  if (preLots > 0 && duringLots > 0 && trendChange >= -3) {
    return {
      caseCode: 'A',
      caseTitle: '真．主力鎖籌碼',
      priceNote: '高檔震盪',
      thesis: '處置前先卡位，處置中仍續買，籌碼沒有鬆掉。',
    };
  }

  if (preLots > 0 && duringLots > 0) {
    return {
      caseCode: 'B',
      caseTitle: '主力護盤套牢',
      priceNote: '處置中走弱',
      thesis: '處置前大買，處置中只維持承接，價格卻往下走。',
    };
  }

  if (preLots > 0 && duringLots < 0) {
    return {
      caseCode: 'C',
      caseTitle: '倒貨主力',
      priceNote: trendChange < 0 ? '高檔轉弱' : '邊拉邊賣',
      thesis: '處置前大買拉抬，進處置後主力反手賣出。',
    };
  }

  if (preLots < 0 && duringLots < 0) {
    return {
      caseCode: 'D',
      caseTitle: '避開不碰',
      priceNote: '題材退潮',
      thesis: '處置前已經賣，處置中繼續賣，主力沒有留下來接。',
    };
  }

  return {
    caseCode: 'O',
    caseTitle: '處置籌碼觀察',
    priceNote: trendChange >= 0 ? '買盤支撐' : '仍需觀察',
    thesis: '籌碼方向尚未形成典型型態，先看處置期間買賣超是否延續。',
  };
}

function buildDispositionRadarData({ 選股輔助資料集, stockDetailList, stockSummaries, generatedAt, marketDate, referenceDate }) {
  const detailMap = new Map((stockDetailList ?? []).map((item) => [String(item?.code ?? '').trim(), item]));
  const summaryMap = new Map((stockSummaries ?? []).map((item) => [String(item?.code ?? '').trim(), item]));
  const rows = [];

  for (const [code, dispositionRows] of 選股輔助資料集?.dispositionByCode ?? []) {
    if (!isCommonStockCode(code)) continue;

    const detail = detailMap.get(code);
    if (!detail) continue;

    const row = dispositionRows?.[0] ?? {};
    const { startDate, endDate } = parseDispositionPeriodRange(row?.DispositionPeriod);
    const activeReferenceDate = referenceDate ?? marketDate;
    const isActive =
      !startDate || !endDate || !activeReferenceDate || (startDate <= activeReferenceDate && activeReferenceDate <= endDate);

    if (!isActive) continue;

    const institutionalRows = [...(detail?.法人買賣?.days ?? [])]
      .filter((item) => item?.date)
      .sort((left, right) => String(left.date).localeCompare(String(right.date)));
    const preRows = institutionalRows.filter((item) => !startDate || item.date < startDate).slice(-10);
    const duringRows = institutionalRows.filter(
      (item) => (!startDate || item.date >= startDate) && (!activeReferenceDate || item.date <= activeReferenceDate),
    );
    const preDispositionNetLots = sumInstitutionalLots(preRows);
    const duringDispositionNetLots = sumInstitutionalLots(duringRows);
    const priceTrend = getPriceTrendFromDisposition(detail, startDate, activeReferenceDate);
    const classification = classifyDispositionCase({
      preLots: preDispositionNetLots,
      duringLots: duringDispositionNetLots,
      priceTrend,
    });
    const summary = summaryMap.get(code) ?? {};
    const daysToExit = endDate && activeReferenceDate ? Math.max(getCalendarDayDiff(activeReferenceDate, endDate) ?? 0, 0) : null;

    rows.push({
      code,
      name: detail.name ?? summary.name ?? row?.Name ?? code,
      market: row?.Market ?? detail?.法人買賣?.coverage?.market ?? null,
      source: row?.Source ?? null,
      announcementDate: convertRocDateToIso(row?.Date),
      dispositionStartDate: startDate,
      dispositionEndDate: endDate,
      statusMinutes: extractDispositionMinutes(row),
      daysToExit,
      preDispositionNetLots,
      duringDispositionNetLots,
      preDispositionTradingDays: preRows.length,
      duringDispositionTradingDays: duringRows.length,
      priceTrend,
      reason: row?.ReasonsOfDisposition ?? null,
      measure: row?.DispositionMeasures ?? null,
      group: duringDispositionNetLots >= 0 ? '主力吃貨區' : '主力倒貨區',
      ...classification,
    });
  }

  const items = rows.sort((left, right) => {
    const leftSign = left.duringDispositionNetLots >= 0 ? 0 : 1;
    const rightSign = right.duringDispositionNetLots >= 0 ? 0 : 1;
    return leftSign - rightSign || Math.abs(right.duringDispositionNetLots) - Math.abs(left.duringDispositionNetLots);
  });

  return {
    generatedAt,
    marketDate,
    referenceDate,
    sourceCoverage: 選股輔助資料集?.sourceCoverage ?? null,
    sources: [
      {
        name: 'TWSE 公布處置有價證券資訊',
        url: 'https://openapi.twse.com.tw/v1/announcement/punish',
      },
      {
        name: 'TPEx 上櫃處置有價證券資訊',
        url: 'https://www.tpex.org.tw/openapi/v1/tpex_disposal_information',
      },
    ],
    summary: {
      activeCount: items.length,
      accumulationCount: items.filter((item) => item.duringDispositionNetLots >= 0).length,
      distributionCount: items.filter((item) => item.duringDispositionNetLots < 0).length,
      mockFallbackCount: 0,
    },
    items,
  };
}

async function writeEtfMarketData(追蹤清單, tdcc索引, deployedCacheOptions = {}) {
  for (const etf of 追蹤清單) {
    const 舊資料 = await readDeployedOrLocalJson(`data/etfs/${etf.code}/market.json`, deployedCacheOptions);
    try {
      const [歷史資料, 盤中走勢] = await Promise.all([
        fetchSecurityDailyBars(etf.code, 6),
        fetchYahooIntradaySeries([`${etf.code}.TW`, `${etf.code}.TWO`]),
      ]);
      const 市場資料 = buildTechnicalAnalysisData({
        code: etf.code,
        name: etf.name,
        kind: 'etf',
        歷史資料,
      });
      市場資料.盤中走勢 = 盤中走勢;

      const 持股分散 = buildHoldingDistributionSummary(tdcc索引.get(etf.code), 舊資料?.持股分散 ?? null);
      if (持股分散) {
        市場資料.持股分散 = 持股分散;
      }

      await writeJson(path.join(ETF資料目錄, etf.code, 'market.json'), 市場資料);
    } catch (error) {
      if (舊資料) {
        await writeJson(path.join(ETF資料目錄, etf.code, 'market.json'), {
          ...舊資料,
          generatedAt: getCurrentIso(),
          stale: true,
          sourceHealth: {
            status: 'stale',
            source: 'deployed-etf-market',
            dataDate: 舊資料.priceDate ?? null,
            reason: `ETF 技術資料本次無法更新：${error instanceof Error ? error.message : String(error)}`,
          },
        });
        continue;
      }

      await writeJson(path.join(ETF資料目錄, etf.code, 'market.json'), {
        code: etf.code,
        name: etf.name,
        kind: 'etf',
        generatedAt: getCurrentIso(),
        priceDate: null,
        歷史資料: [],
        盤中走勢: 舊資料?.盤中走勢 ?? null,
        最新摘要: {},
        最新指標: {},
        觀察摘要: [`技術資料暫時無法更新：${error instanceof Error ? error.message : String(error)}`],
        資料來源: ['Yahoo Finance Chart API'],
      });
    }
  }
}

async function writeStockDetailData(候選清單, 日資料清單, tdcc索引, 財務索引, 其他索引) {
  const 股票資料目錄 = path.join(資料目錄, 'stocks');
  await mkdir(股票資料目錄, { recursive: true });
  const 待寫入資料 = [];
  const 需要部署快取 =
    財務索引.sourceHealth?.status !== 'healthy' ||
    其他索引.法人資料沿用 ||
    其他索引.TDCC資料沿用;
  const 部署舊資料索引 = new Map();

  if (需要部署快取) {
    const remoteCircuit = { open: false, consecutiveFailures: 0, failureThreshold: 2, reported: false };
    let cursor = 0;
    const worker = async () => {
      while (cursor < 候選清單.length) {
        const item = 候選清單[cursor];
        cursor += 1;
        const previous = await readDeployedOrLocalJson(`data/stocks/${item.code}.json`, {
          remoteTimeoutMs: 5000,
          remoteAttempts: 1,
          remoteCircuit,
        });
        部署舊資料索引.set(item.code, previous);
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, 候選清單.length || 1) }, () => worker()));
  }

  for (const item of 候選清單) {
    const 舊資料 = !需要部署快取
      ? await readJsonIfExists(path.join(股票資料目錄, `${item.code}.json`))
      : 部署舊資料索引.get(item.code) ?? null;

    try {
      const 市場個股資料 = 其他索引.市場個股索引?.get(item.code) ?? null;
      const 歷史資料 = await fetchSecurityDailyBars(item.code, 12, {
        市場個股資料,
        市場資料日期: 市場個股資料?.日期 ?? 其他索引.市場資料日期 ?? null,
        舊歷史資料: 舊資料?.歷史資料 ?? [],
      });
      let 盤中走勢 = 舊資料?.盤中走勢 ?? null;

      try {
        盤中走勢 = await fetchYahooIntradaySeries([`${item.code}.TW`, `${item.code}.TWO`]);
      } catch (error) {
        if (盤中走勢?.marketDate !== 其他索引.市場資料日期) 盤中走勢 = null;
        console.warn(`[股票分時${盤中走勢 ? '沿用當日快取' : '待補'}] ${item.code} ${error instanceof Error ? error.message : String(error)}`);
      }

      const { 法人買賣, 融資融券 } = resolveStockDailyReports({
        requestedMarketDate: 其他索引.市場資料日期,
        institutional: buildStockInstitutionalDetail(item.code, 日資料清單),
        margin: 其他索引.融資融券索引.get(item.code),
        previous: 舊資料,
        institutionalCacheReason: 其他索引.法人資料沿用 ? 其他索引.法人資料沿用原因 ?? '法人日報本次無法完整更新' : null,
      });
      const 持股分散 = buildHoldingDistributionSummary(tdcc索引.get(item.code), 舊資料?.持股分散 ?? null);
      const 主動ETF曝光 = 其他索引.主動ETF曝光索引.get(item.code) ?? null;
      const 交易提醒 = buildStockSelectionSignals(其他索引.選股輔助資料集, item.code);
      const 個股新聞 = 其他索引.個股新聞索引?.get(item.code) ?? null;
      const 公司概況原始 = 財務索引.公司概況索引.get(item.code) ?? 舊資料?.公司概況 ?? null;
      const 月營收 = 財務索引.月營收索引.get(item.code) ?? 舊資料?.財務資料?.月營收 ?? null;
      const 綜合損益表 = 財務索引.綜合損益索引.get(item.code) ?? 舊資料?.財務資料?.綜合損益表 ?? null;
      const 資產負債表 = 財務索引.資產負債索引.get(item.code) ?? 舊資料?.財務資料?.資產負債表 ?? null;
      const 評價面 = 財務索引.評價索引.get(item.code) ?? 舊資料?.評價面 ?? null;
      const 使用財務快取 = Boolean(
        (!財務索引.公司概況索引.has(item.code) && 舊資料?.公司概況) ||
        (!財務索引.月營收索引.has(item.code) && 舊資料?.財務資料?.月營收) ||
        (!財務索引.綜合損益索引.has(item.code) && 舊資料?.財務資料?.綜合損益表) ||
        (!財務索引.資產負債索引.has(item.code) && 舊資料?.財務資料?.資產負債表)
      );
      const 公司概況 =
        公司概況原始 || 月營收
          ? {
              公司名稱: 公司概況原始?.公司名稱 ?? item.name,
              公司簡稱: 公司概況原始?.公司簡稱 ?? item.name,
              產業名稱: 月營收?.產業名稱 ?? null,
              產業代碼: 公司概況原始?.產業代碼 ?? null,
              董事長: 公司概況原始?.董事長 ?? null,
              總經理: 公司概況原始?.總經理 ?? null,
              發言人: 公司概況原始?.發言人 ?? null,
              成立日期: 公司概況原始?.成立日期 ?? null,
              上市日期: 公司概況原始?.上市日期 ?? null,
              實收資本額: 公司概況原始?.實收資本額 ?? null,
              已發行股數: 公司概況原始?.已發行股數 ?? null,
              面額: 公司概況原始?.面額 ?? null,
              住址: 公司概況原始?.住址 ?? null,
              網址: 公司概況原始?.網址 ?? null,
              更新日期: 公司概況原始?.更新日期 ?? 月營收?.出表日期 ?? null,
            }
          : null;
      const 財務資料 =
        月營收 || 綜合損益表 || 資產負債表 || 評價面
          ? {
              月營收,
              綜合損益表,
              資產負債表,
              觀察摘要: buildFinancialObservationSummary({ 月營收, 綜合損益表, 資產負債表, 評價面 }),
              資料說明: [
                '財務與公司基本資料來源：TWSE / TPEx OpenAPI（上市櫃公司基本資料、月營收、綜合損益表、資產負債表）。',
                '估值欄位來源：TWSE BWIBBU_ALL 與 TPEx tpex_mainboard_peratio_analysis。',
              ],
              stale: 使用財務快取,
              sourceHealth: 使用財務快取
                ? {
                    status: 'stale',
                    source: 'deployed-stock-detail',
                    dataDate: 月營收?.出表日期 ?? 綜合損益表?.出表日期 ?? 資產負債表?.出表日期 ?? null,
                    missingDatasets: 財務索引.sourceHealth?.missingDatasets ?? [],
                  }
                : { status: 'healthy', source: 'twse-tpex-openapi' },
            }
          : null;
      const 顯示名稱 = item.name ?? 公司概況?.公司簡稱 ?? 公司概況?.公司名稱 ?? item.code;
      const 技術資料 = buildTechnicalAnalysisData({
        code: item.code,
        name: 顯示名稱,
        kind: 'stock',
        歷史資料,
      });
      const 外資目標價 = extractForeignTargetPriceSummary(個股新聞, {
        currentClose: 技術資料?.最新摘要?.close ?? null,
        recentDays: RECENT_NEWS_WINDOW_DAYS,
      });
      const 觀察摘要 = [...技術資料.觀察摘要];

      const 法人摘要天數 = Math.min(法人買賣.days.length, 5);
      if (法人摘要天數 && 法人買賣.summary.total5Day > 0) {
        觀察摘要.push(`截至 ${法人買賣.days[0].date}，近 ${法人摘要天數} 個交易日三大法人合計買超 ${法人買賣.summary.total5Day.toLocaleString('zh-TW')} 股。`);
      } else if (法人摘要天數 && 法人買賣.summary.total5Day < 0) {
        觀察摘要.push(`截至 ${法人買賣.days[0].date}，近 ${法人摘要天數} 個交易日三大法人合計賣超 ${Math.abs(法人買賣.summary.total5Day).toLocaleString('zh-TW')} 股。`);
      }

      if (
        Number.isFinite(持股分散?.largeHolderRatioDelta) &&
        Number.isFinite(持股分散?.largeHolderRatio)
      ) {
        觀察摘要.push(
          `大戶持股比 ${持股分散.largeHolderRatio.toFixed(2)}%，相較前次 ${持股分散.largeHolderRatioDelta >= 0 ? '增加' : '減少'} ${Math.abs(持股分散.largeHolderRatioDelta).toFixed(2)} 個百分點。`,
        );
      }

      if (融資融券?.觀察摘要?.length) {
        觀察摘要.push(`截至 ${融資融券.date}，${融資融券.觀察摘要[0]}`);
      }

      if (交易提醒?.highlights?.length) {
        觀察摘要.push(交易提醒.highlights[0]);
      }

      if (主動ETF曝光?.count) {
        const 最高權重ETF = 主動ETF曝光.items?.[0];
        const 描述 =
          最高權重ETF?.weight !== null && 最高權重ETF?.weight !== undefined
            ? `${最高權重ETF.etfName} 權重 ${最高權重ETF.weight.toFixed(2)}%`
            : 最高權重ETF?.etfName ?? '已串接主動式 ETF';
        觀察摘要.push(`目前有 ${主動ETF曝光.count} 檔已串接主動式 ETF 持有這檔個股，最高權重來自 ${描述}。`);
      }

      if (外資目標價?.itemCount) {
        const 溢價描述 =
          外資目標價.premiumToClose !== null
            ? `，相對現價約 ${外資目標價.premiumToClose >= 0 ? '有' : '低於'} ${Math.abs(外資目標價.premiumToClose).toFixed(2)}% 空間`
            : '';
        觀察摘要.push(`近 ${外資目標價.recentDays} 天新聞整理到 ${外資目標價.itemCount} 則外資／券商目標價，最新 ${外資目標價.latestBroker ?? '市場'} 看 ${外資目標價.latestTargetPrice} 元${溢價描述}。`);
      }

      const 個股資料 = {
        ...技術資料,
        盤中走勢,
        name: 顯示名稱,
        priceDate: 技術資料.priceDate,
        公司概況,
        評價面,
        財務資料,
        法人買賣,
        持股分散,
        融資融券,
        交易提醒,
        主動ETF曝光,
        foreignTargetPrice: 外資目標價,
        觀察摘要: 觀察摘要.slice(0, 5),
        資料來源: [
          'Yahoo Finance Chart API',
          'TWSE MIS 即時行情',
          'TWSE STOCK_DAY',
          'TPEx daily close quotes',
          'TWSE T86',
          'TDCC 1-5',
          'TWSE MI_MARGN、TPEx 融資融券餘額日報',
          'TWSE OpenAPI punish',
          'TWSE OpenAPI notetrans',
          'TWSE OpenAPI TWT48U_ALL',
          'TWSE OpenAPI TWT85U',
          'TWSE OpenAPI TWT96U',
          'TWSE OpenAPI t187ap03_L',
          'TWSE OpenAPI t187ap05_L',
          'TWSE OpenAPI t187ap06_L_*',
          'TWSE OpenAPI t187ap07_L_*',
          'TWSE OpenAPI BWIBBU_ALL',
          'Google News RSS（近 7 天）',
        ],
      };

      待寫入資料.push({
        code: item.code,
        name: 顯示名稱,
        filePath: path.join(股票資料目錄, `${item.code}.json`),
        data: 個股資料,
        summary: buildStockSummaryData({
          code: item.code,
          name: 顯示名稱,
          公司概況,
          財務資料,
          技術資料,
          法人買賣,
          持股分散,
          融資融券,
          交易提醒,
          主動ETF曝光,
          外資目標價,
        }),
      });
    } catch (error) {
      const 錯誤訊息 = error instanceof Error ? error.message : String(error);
      const 快取資料 = 需要部署快取
        ? 舊資料
        : await readDeployedOrLocalJson(`data/stocks/${item.code}.json`, {
            remoteTimeoutMs: 5000,
            remoteAttempts: 1,
          });

      if (快取資料) {
        const 顯示名稱 = 快取資料.name ?? item.name ?? item.code;
        const 快取回退資料 = {
          ...快取資料,
          ...resolveStockDailyReports({
            requestedMarketDate: 其他索引.市場資料日期,
            previous: 快取資料,
            stockCacheReason: `個股資料本次無法更新：${錯誤訊息}`,
          }),
          generatedAt: getCurrentIso(),
          stale: true,
          sourceHealth: {
            status: 'stale',
            source: 'deployed-stock-detail',
            dataDate: 快取資料.priceDate ?? null,
            reason: `個股資料本次無法更新：${錯誤訊息}`,
          },
        };
        待寫入資料.push({
          code: item.code,
          name: 顯示名稱,
          filePath: path.join(股票資料目錄, `${item.code}.json`),
          data: 快取回退資料,
          summary: buildStockSummaryData({
            code: item.code,
            name: 顯示名稱,
            公司概況: 快取資料.公司概況 ?? null,
            財務資料: 快取資料.財務資料 ?? null,
            技術資料: 快取資料,
            法人買賣: 快取回退資料.法人買賣,
            持股分散: 快取資料.持股分散 ?? null,
            融資融券: 快取回退資料.融資融券,
            主動ETF曝光: 快取資料.主動ETF曝光 ?? null,
            交易提醒: 快取資料.交易提醒 ?? null,
            外資目標價: 快取資料.foreignTargetPrice ?? null,
          }),
        });
        console.warn(`[股票沿用快取] ${item.code} ${錯誤訊息}`);
        continue;
      }

      console.error(`[股票略過] ${item.code}`, 錯誤訊息);
    }
  }

  const 摘要清單 = 待寫入資料.map((item) => item.summary);
  const 同產業比較索引 = buildIndustryComparisonIndex(摘要清單);

  for (const item of 待寫入資料) {
    await writeJson(item.filePath, {
      ...item.data,
      同產業比較: 同產業比較索引.get(item.code) ?? null,
    });
  }

  await writeJson(path.join(股票資料目錄, 'index.json'), 摘要清單);
  return {
    summaries: 摘要清單,
    details: 待寫入資料.map((item) => item.data),
  };
}

async function main() {
  await mkdir(ETF資料目錄, { recursive: true });
  await mkdir(個股新聞資料目錄, { recursive: true });
  await mkdir(題材資料目錄, { recursive: true });
  await mkdir(選股雷達資料目錄, { recursive: true });

  const successes = [];
  const failures = [];
  const pending = [];
  const etfDeployedCacheOptions = {
    remoteTimeoutMs: 5000,
    remoteAttempts: 1,
    remoteCircuit: { open: false, consecutiveFailures: 0, failureThreshold: 2, reported: false },
  };

  for (const etf of 追蹤ETF清單) {
    if (etf.trackingStatus !== '已串接') {
      pending.push({
        code: etf.code,
        name: etf.name,
        fullName: etf.fullName,
        providerLabel: etf.providerLabel,
        sourceName: etf.sourceName,
        sourceUrl: etf.sourceUrl,
        trackingStatus: etf.trackingStatus,
        detailAvailability: 'market',
      });
      continue;
    }

    try {
      const result = await updateSingleEtf(etf, etfDeployedCacheOptions);
      successes.push(result);
      if (result.cacheNote) {
        console.warn(`[ETF 沿用快取] ${etf.code} ${result.snapshot.disclosureDate}：${result.cacheNote}`);
      } else {
        console.log(`[完成] ${etf.code} ${result.snapshot.disclosureDate}`);
      }
    } catch (error) {
      failures.push({
        code: etf.code,
        name: etf.name,
        providerLabel: etf.providerLabel,
        message: error instanceof Error ? error.message : String(error),
      });
      console.error(`[失敗] ${etf.code}`, error);
    }
  }

  const 現在 = new Date();
  const 指定市場查詢日期 = resolveConfiguredMarketDate();
  const 既有儀表板 = await readDeployedOrLocalJson('data/dashboard.json');
  const { 市場總覽, 全部個股, 個股索引, 評價索引, closingReports } = await fetchMarketOverview(
    指定市場查詢日期,
    既有儀表板?.市場總覽 ?? null,
  );
  const {
    公司概況索引,
    月營收索引,
    綜合損益索引,
    資產負債索引,
    sourceHealth: 財務來源健康,
  } = await fetchStockFinancialIndex();
  const 選股輔助資料集 = await fetchStockSelectionSupportData(市場總覽.資料日期);
  let 日資料清單 = [];
  let 明細法人日資料清單 = [];
  let 完整法人日資料清單 = [];
  let 法人追蹤;
  const 法人目標日期 = 市場總覽.盤後資料日期 ?? 市場總覽.資料日期 ?? 指定市場查詢日期;

  try {
    const flowFile = path.join(選股雷達資料目錄, 'institutional-history.json');
    const archives = await Promise.all([
      readDeployedOrLocalJson('data/radar/institutional-history.json', { remoteAttempts: 1, remoteTimeoutMs: 9000 }).catch(() => null),
      readJsonIfExists(flowFile).catch(() => null),
    ]);
    明細法人日資料清單 = await fetchRecentInstitutionalTrading(個股索引, 20, 法人目標日期, fetchJson, archives);
    const 部分法人日資料 = 明細法人日資料清單.filter((item) => item.完整性 === 'partial');
    完整法人日資料清單 = 明細法人日資料清單.filter((item) => item.完整性 !== 'partial');
    日資料清單 = 完整法人日資料清單.slice(0, 5);
    // Do not bridge a missing session with a sixth report. The latest day
    // itself may still be awaiting release on either exchange.
    const tradingDays = closedBenchmark(市場總覽).map(row => row.date).reverse();
    const first = tradingDays.indexOf(日資料清單[0]?.日期);
    if (first >= 0 && tradingDays.length >= first + 5 &&
        日資料清單.some((row, i) => row.日期 !== tradingDays[first + i])) {
      throw new Error('近期兩市法人日報不連續，保留前次完整的五日資料');
    }
    const 前次法人追蹤 = 既有儀表板?.法人追蹤;
    if (前次法人追蹤?.回溯交易日?.length >= 5 && 前次法人追蹤.資料日期 <= 法人目標日期 &&
        (日資料清單.length < 5 || 前次法人追蹤.資料日期 > 日資料清單[0].日期)) {
      throw new Error('本次完整日報不足 5 日或落後於前次完整快照');
    }
    法人追蹤 = buildInstitutionalTracker(日資料清單, 法人目標日期, 部分法人日資料);
    const reportCache = makeInstitutionalCache(完整法人日資料清單);
    const cachedDays = Object.keys(reportCache.days).length;
    if (cachedDays) {
      await writeJson(flowFile, reportCache, 0);
      console.log('[法人日報] 已留存可核對的兩市報表 ' + cachedDays + ' 日');
    }
  } catch (error) {
    明細法人日資料清單 = [];
    完整法人日資料清單 = [];
    日資料清單 = [];
    const reason = error instanceof Error ? error.message : String(error);
    const 快取法人追蹤 = 既有儀表板?.法人追蹤?.資料日期 <= 法人目標日期 ? 既有儀表板.法人追蹤 : null;
    法人追蹤 = {
      ...(快取法人追蹤 ?? {
        資料日期: null,
        回溯交易日: [],
        外資連買: [],
        投信連買: [],
        土洋對作: [],
        觀察摘要: ['法人日報暫時無法更新，先沿用前一次成功快照或改以技術面觀察。'],
        資料說明: [],
      }),
      stale: true,
      sourceHealth: {
        status: 快取法人追蹤 ? 'stale' : 'unavailable',
        source: 快取法人追蹤 ? 'deployed-cache' : null,
        dataDate: 快取法人追蹤?.資料日期 ?? null,
        requestedMarketDate: 法人目標日期,
        reason,
      },
    };
    法人追蹤.資料說明 = [
      ...(法人追蹤.資料說明 ?? []),
      `本次更新未能重新抓取 TWSE / TPEx 法人日報：${reason}`,
    ];
  }
  const 期貨籌碼 = await fetchFuturesChipData(
    市場總覽.即時狀態?.marketDate ?? 市場總覽.資料日期,
    既有儀表板?.期貨籌碼 ?? null,
    市場總覽.盤後資料日期,
  ).catch((error) => {
    const reason = `未預期的期貨更新錯誤：${getErrorSummary(error)}`;
    console.warn(`[期貨資料保護性 fallback] ${reason}`);
    return hasCompleteFuturesSnapshot(既有儀表板?.期貨籌碼)
      ? {
          ...既有儀表板.期貨籌碼,
          stale: true,
          sourceHealth: {
            status: 'stale',
            source: 'deployed-cache',
            dataDate: 既有儀表板.期貨籌碼.資料日期 ?? null,
            reason,
          },
        }
      : {
          資料日期: null,
          契約列表: [],
          整體建議: [],
          stale: true,
          sourceHealth: { status: 'unavailable', source: null, dataDate: null, reason },
          資料說明: [reason],
        };
  });
  let tdcc索引 = new Map();
  let TDCC來源健康 = { status: 'healthy', source: 'tdcc-open-data' };
  try {
    tdcc索引 = await fetchTdccHoldingDistributionIndex();
  } catch (error) {
    const reason = getErrorSummary(error);
    console.warn(`[TDCC 沿用快取] ${reason}`);
    TDCC來源健康 = { status: 'unavailable', source: 'tdcc-open-data', reason };
  }

  for (const result of successes) {
    result.snapshot = fixEtfSnapshotText(result.snapshot, result.etf, 個股索引);
    result.diff = fixEtfDiffText(result.diff, 個股索引);

    await writeJson(path.join(ETF資料目錄, result.etf.code, 'latest.json'), result.snapshot);
    await writeJson(path.join(ETF資料目錄, result.etf.code, 'diff-latest.json'), result.diff);
  }

  await writeEtfMarketData(追蹤ETF清單, tdcc索引, etfDeployedCacheOptions);
  const 個股候選清單 = buildSecurityCandidateList({ 市場總覽, 法人追蹤, ETF結果: successes, 全部個股, 選股輔助資料集 });
  let 市場個股索引 = new Map(
    [...個股索引.entries()].map(([code, item]) => [
      code,
      {
        代號: item.代號,
        名稱: item.名稱,
        日期: item.日期 ?? null,
        開盤價: item.開盤價,
        最高價: item.最高價,
        最低價: item.最低價,
        收盤價: item.收盤價,
        漲跌值: item.漲跌值,
        漲跌幅: item.漲跌幅,
        成交量: item.成交量,
        成交值: item.成交值,
        成交筆數: item.成交筆數,
      },
    ]),
  );

  const misRows = [];
  const collectLiveQuotes = 市場總覽.盤後資料日期 < formatTaipeiDate(現在);
  try {
    const 即時個股索引 = collectLiveQuotes
      ? await fetchMisStockSnapshotsBatch(個股候選清單.map((item) => item.code), 12, fetchJson, misRows) : new Map();
    市場個股索引 = new Map([
      ...市場個股索引.entries(),
      ...[...即時個股索引.entries()].filter(([, item]) => item.marketDate > 市場總覽.盤後資料日期).map(([code, item]) => [
        code,
        {
          代號: code,
          名稱: item.name,
          日期: item.marketDate ?? null,
          開盤價: item.open,
          最高價: item.high,
          最低價: item.low,
          收盤價: item.lastPrice,
          漲跌值: item.change,
          漲跌幅: item.changePercent,
          成交量: item.volumeShares,
          成交值: null,
          成交筆數: null,
        },
      ]),
    ]);
  } catch (error) {
    console.warn(`[個股即時快照略過] ${error instanceof Error ? error.message : String(error)}`);
  }

  const 融資融券報表 = await fetchMarginReports({
    marketDate: 市場總覽.盤後資料日期 ?? 市場總覽.資料日期,
    sessions: 市場總覽.近五日節奏.map(day => day.日期),
    fetchJson,
  });
  const 融資融券索引 = buildMarginTradingIndex(融資融券報表.rows);
  const 主動ETF曝光索引 = buildActiveEtfExposureIndex(successes);
  const 個股新聞清單 = await fetchStockNewsBatch(個股候選清單);
  const 個股新聞索引 = new Map(個股新聞清單.map((item) => [item.code, item]));
  const 題材新聞清單 = await fetchTopicNewsBatch(TOPIC_DEFINITIONS);
  const 高股息持股更新 = refreshHighDividendPortfolios().catch(error => {
    console.warn('[高股息持股更新略過] ' + error.message);
    return { universe: [], results: [], weeklyCached: true };
  });
  const 資料市場日 = 市場總覽?.即時狀態?.marketDate ?? 市場總覽?.資料日期 ?? null;
  const 產生時間 = getCurrentIso(現在);
  const { summaries: 個股摘要清單, details: 個股明細清單 } = await writeStockDetailData(個股候選清單, 完整法人日資料清單.length ? 完整法人日資料清單 : 日資料清單, tdcc索引, {
    評價索引,
    公司概況索引,
    月營收索引,
    綜合損益索引,
    資產負債索引,
    sourceHealth: 財務來源健康,
  }, {
    市場個股索引,
    市場資料日期: 市場總覽?.即時狀態?.marketDate ?? 市場總覽?.資料日期 ?? null,
    融資融券索引,
    選股輔助資料集,
    主動ETF曝光索引,
    個股新聞索引,
    法人資料沿用: ['stale', 'unavailable'].includes(法人追蹤.sourceHealth?.status),
    法人資料沿用原因: 法人追蹤.sourceHealth?.reason ?? null,
    TDCC資料沿用: TDCC來源健康.status !== 'healthy',
  });
  const intradayDate = [資料市場日, 市場總覽.盤後資料日期].filter(Boolean).sort().at(-1);
  // The regular MIS pass is skipped after the daily close. Check at most one
  // batch of missing charts, in parallel with other data preparation.
  const missingIntraday = !collectLiveQuotes && intradayDate === formatTaipeiDate(現在)
    ? 個股明細清單.filter(item => item.盤中走勢?.marketDate !== intradayDate || !item.盤中走勢?.points?.length)
      .slice(0, 12).map(item => item.code) : [];
  const intradayStatus = fetchMisStockSnapshotsBatch(missingIntraday, 12,
    (url, options) => fetchJson(url, { ...options, 逾時毫秒: 4500, 重試次數: 1 }), misRows)
    .then(() => fetchIntradayStatus({ marketDate: intradayDate, misRows, fetchJson }));
  const 訊號可信度資料 = buildSignalConfidenceStats({
    stockDetails: 個股明細清單,
    updatedAt: 產生時間,
    marketDate: 資料市場日,
  });
  const 財報日曆資料 = buildEarningsCalendar({
    stockDetails: 個股明細清單,
    updatedAt: 產生時間,
    marketDate: 資料市場日,
  });
  const 產品事件資料 = buildProductEvents({
    topicDefinitions: TOPIC_DEFINITIONS,
    topicNewsList: 題材新聞清單,
    updatedAt: 產生時間,
    marketDate: 資料市場日,
  });
  const 內部人持股資料 = buildInsiderHoldings({
    stockNewsList: 個股新聞清單,
    updatedAt: 產生時間,
    marketDate: 資料市場日,
  });
  const 強化個股摘要清單 = enrichStockSummaryList({
    摘要清單: 個股摘要清單,
    個股明細清單,
    全部個股,
    公司概況索引,
    評價索引,
    信號可信度資料: 訊號可信度資料,
    財報日曆資料,
    內部人資料: 內部人持股資料,
  });
  const 股票搜尋索引 = buildStockSearchIndex({
    全部個股,
    公司概況索引,
    評價索引,
    個股摘要清單: 強化個股摘要清單,
    選股輔助資料集,
    市場資料日期: 資料市場日,
    產生時間,
  });
  const 處置股雷達 = buildDispositionRadarData({
    選股輔助資料集,
    stockDetailList: 個股明細清單,
    stockSummaries: 強化個股摘要清單,
    generatedAt: 產生時間,
    marketDate: 資料市場日,
    referenceDate: formatTaipeiDate(現在),
  });
  const 主動ETF總覽 = buildActiveEtfOverview(successes, pending);
  const ETF重疊分析 = buildEtfOverlapAnalysis(successes, {
    全部個股,
    公司概況索引,
  });
  const 高股息持股 = await 高股息持股更新;
  await writeJson(path.join(資料目錄, 'events', 'intraday.json'), await intradayStatus, 0);
  const 高股息主動基金 = await Promise.all(successes.filter(({ etf }) => dividendCategory(etf) === '台股')
    .map(async result => ({
      ...result, previous: await readJsonIfExists(path.join(ETF資料目錄, result.etf.code, 'previous.json')),
    })));
  const 高股息ETF換股雷達 = buildHighDividendEtfFlowRadar({
    etfResults: 高股息主動基金,
    stockSummaries: 強化個股摘要清單,
    portfolios: 高股息持股,
    generatedAt: 產生時間,
    marketDate: 資料市場日,
  });
  const 國際市場儀表板 = await buildGlobalMarketsData(資料市場日, 產生時間);
  const 題材雷達 = buildThemeRadar({
    stockSummaries: 強化個股摘要清單,
    stockNewsList: 個股新聞清單,
    topicNewsList: 題材新聞清單,
    marketOverview: 市場總覽,
    generatedAt: 產生時間,
    marketDate: 資料市場日,
  });
  async function restoreHistory(file) {
    const [local, deployed] = await Promise.all([
      readJsonIfExists(path.join(資料目錄, file)),
      readDeployedOrLocalJson('data/' + file),
    ]);
    return mergeStored(local, deployed);
  }
  const lastSessions = await readJsonIfExists(path.join(選股雷達資料目錄, 'potential-sources.json'));
  const sessions = closedBenchmark(市場總覽, lastSessions?.benchmark);
  const dailyReleases = await fetchReleases(fetchJson);
  const archivePath = path.join(選股雷達資料目錄, 'research.json');
  const [archive, savedArchive] = await Promise.all([
    readJsonIfExists(archivePath),
    readDeployedOrLocalJson('data/radar/research.json', { remoteTimeoutMs: 8000, remoteAttempts: 1 }),
  ]);
  const lastRadar = await readJsonIfExists(path.join(選股雷達資料目錄, 'potential.json'));
  const scanned = { ...archive?.scanned };
  for (const [code, day] of Object.entries(savedArchive?.scanned ?? {})) {
    if (!scanned[code] || day > scanned[code]) scanned[code] = day;
  }
  if (Number(formatTaipeiTime(現在).slice(0,2)) >= 14) {
    const extra = await backfillReleases({ stocks: lastRadar?.items ?? [], scanned, today: formatTaipeiDate(現在) });
    dailyReleases.rows.push(...extra.rows);
  }
  const research = collectResearch([...(archive?.rows ?? []), ...(savedArchive?.rows ?? []), ...dailyReleases.rows], formatTaipeiDate(現在));
  await writeJson(archivePath, { generatedAt: 產生時間, rows: research, scanned }, 0);
  const 既有題材歷史 = await restoreHistory('topics/history.json');
  const disclosureFile = path.join(資料目錄, 'events', 'disclosures.json');
  const disclosures = await refreshDisclosures({
    today: formatTaipeiDate(現在),
    rows: dailyReleases.rows,
    previous: await Promise.all([
      readJsonIfExists(disclosureFile),
      readDeployedOrLocalJson('data/events/disclosures.json'),
    ]),
  });
  await writeJson(disclosureFile, disclosures, 0);
  const 題材輪動歷史 = mergeThemeHistory(既有題材歷史, buildThemeHistorySnapshot(題材雷達));
  markGaps(題材輪動歷史, sessions);
  const 選股雷達資料 = buildSelectionRadar({
    dashboard: { 法人追蹤, 市場總覽, 題材雷達 },
    stockMetaList: 股票搜尋索引,
    stockDetailList: 個股明細清單,
  });
  const 起漲卡位雷達 = buildEntryRadar({
      dashboard: { 市場總覽, 法人追蹤, 題材雷達, generatedAt: 產生時間 },
      stockMetaList: 股票搜尋索引,
      stockDetailList: 個股明細清單,
      selectionRadar: 選股雷達資料,
      themeHistory: 題材輪動歷史,
    });
  await refreshPotentialRadar({
    research, fetchJson, closingReports,
    read: async (file, opts) => {
      const [online, stored] = await Promise.all([
        readDeployedOrLocalJson(file, opts),
        readJsonIfExists(path.join(根目錄, 'public', file)),
      ]);
      const dateOf = obj => obj?.marketDate || obj?.snapshots?.at(-1)?.date || '';
      if (stored && online && dateOf(stored) === dateOf(online)) {
        // Preserve a newly computed adjustment set during an upgrade even if
        // the production server still serves the previous format for the day.
        if (stored.adjustments && !online.adjustments) return stored;
        if (stored.backtest?.groups?.[0]?.adjustedStats && !online.backtest?.groups?.[0]?.adjustedStats) return stored;
      }
      return dateOf(stored) > dateOf(online) ? stored : online ?? stored;
    },
    write: (name, data) => writeJson(path.join(選股雷達資料目錄, name), data, 0),
    marketDate: 市場總覽.盤後資料日期,
    market: 市場總覽,
    monthlyRevenueIndex: 月營收索引,
    days: 完整法人日資料清單,
    loadFlows: (count, date) => fetchRecentInstitutionalTrading(new Map(), count, date),
    stockList: 股票搜尋索引,
    newsList: 個股新聞清單,
    generatedAt: 產生時間,
  });
  const 分點市場日 = 市場總覽.盤後資料日期;
  const [分點行情, 遠端分點, 本機分點, 遠端分點歷史, 本機分點歷史] = await Promise.all([
    readJsonIfExists(path.join(選股雷達資料目錄, 'potential-sources.json')),
    readDeployedOrLocalJson('data/radar/broker-branches.json'),
    readJsonIfExists(path.join(選股雷達資料目錄, 'broker-branches.json')),
    readDeployedOrLocalJson('data/radar/broker-branches-history.json'),
    readJsonIfExists(path.join(選股雷達資料目錄, 'broker-branches-history.json')),
  ]);
  const 最近分點 = [遠端分點, 本機分點].filter(item => item?.marketDate && item.marketDate <= 分點市場日 && Array.isArray(item.topBranches))
    .sort((a, b) => Number(Boolean(b.dailyVersion)) - Number(Boolean(a.dailyVersion))
      || b.marketDate.localeCompare(a.marketDate) || b.topBranches.length - a.topBranches.length)[0];
  const 分點勝率雷達 = await refreshBrokerBranchDay({
    existing: 最近分點, marketDate: 分點市場日, days: 分點行情?.days, marketRows: 全部個股, generatedAt: 產生時間,
    force: /^(?:1|true|yes)$/i.test(String(process.env.FORCE_DAILY_REFRESH ?? '')),
  });
  const 既有分點回放 = [遠端分點歷史, 本機分點歷史].filter(item => item?.snapshots?.length)
    .sort((a, b) => Number(Boolean(b.verifiedSnapshotCount)) - Number(Boolean(a.verifiedSnapshotCount))
      || String(b.marketDate).localeCompare(String(a.marketDate))
      || (b.verifiedSnapshotCount ?? 0) - (a.verifiedSnapshotCount ?? 0))[0];
  const 分點回放歷史 = mergeBrokerBranchHistory({
    existingHistory: 既有分點回放, marketDate: 分點勝率雷達.marketDate, generatedAt: 產生時間,
    brokerRadar: 分點勝率雷達, days: 分點行情?.days ?? {}, asOf: 分點市場日,
  });
  const 分點歷史摘要映射 = new Map((分點回放歷史.branchSummaries ?? []).map((item) => [item.bno, item]));
  const 分點勝率雷達資料 = {
    ...分點勝率雷達,
    historicalSummary: {
      snapshotCount: 分點回放歷史.verifiedSnapshotCount ?? 0,
      verifiedFrom: 分點回放歷史.verifiedFrom ?? null,
      asOf: 分點回放歷史.asOf ?? null,
      trackedBranchCount: 分點回放歷史.branchSummaries?.length ?? 0,
      bestWinRateBranch: (分點回放歷史.branchSummaries ?? []).find(
        (item) => (item?.horizon5?.sampleCount ?? 0) >= 5 && item?.horizon5?.winRate !== null,
      ) ?? null,
      bestAverageReturnBranch: [...(分點回放歷史.branchSummaries ?? [])]
        .filter((item) => (item?.horizon5?.sampleCount ?? 0) >= 5 && item?.horizon5?.averageReturn !== null)
        .sort((left, right) => (right?.horizon5?.averageReturn ?? -Infinity) - (left?.horizon5?.averageReturn ?? -Infinity))[0] ?? null,
    },
    topBranches: (分點勝率雷達.topBranches ?? []).map((branch) => ({
      ...branch,
      historicalStats: 分點歷史摘要映射.get(branch.bno) ?? null,
    })),
  };
  const 選股分組 = buildWatchGroups({
    institutionalResonance: 選股雷達資料.institutionalResonance,
    bullishSignals: pickBullishSignalStocks(個股摘要清單),
    volumeSqueezeRisers: 選股雷達資料.volumeSqueezeRisers,
    consolidationWatch: 選股雷達資料.consolidationWatch,
  });
  const 既有選股回放 = await restoreHistory('radar/history.json');
  const 選股回放歷史 = mergeRadarReplayHistory({
    existingHistory: 既有選股回放,
    marketDate: 資料市場日,
    generatedAt: 產生時間,
    watchGroups: 選股分組,
    detailList: 個股明細清單,
    priceLookup: new Map(強化個股摘要清單.map((item) => [item.code, item])),
  });
  markGaps(選股回放歷史, sessions);
  選股回放歷史.marketSessions = 既有選股回放.marketSessions ?? [];
  題材輪動歷史.marketSessions = 既有題材歷史.marketSessions ?? [];
  await recoverMarketDays([選股回放歷史, 題材輪動歷史], fetchTwseMarketCadenceMonth, convertRocDateToIso);
  const candidateRadar = await readJsonIfExists(path.join(選股雷達資料目錄, 'potential.json'));
  const ETF快取結果 = successes.filter((item) => item.cacheNote || item.snapshot?.stale);
  const ETF來源健康 = {
    status: failures.length || ETF快取結果.length ? (successes.length ? 'partial' : 'unavailable') : 'healthy',
    source: 'official-providers',
    freshCount: successes.length - ETF快取結果.length,
    staleCount: ETF快取結果.length,
    failedCount: failures.length,
    staleCodes: ETF快取結果.map((item) => item.etf.code),
  };
  主動ETF總覽.stale = ETF來源健康.status !== 'healthy';
  主動ETF總覽.sourceHealth = ETF來源健康;
  const 資料來源健康 = {
    market: 市場總覽.sourceHealth ?? { status: 'healthy', source: 'twse-tpex-market-data' },
    etf: ETF來源健康,
    financial: 財務來源健康,
    margin: 融資融券報表.sourceHealth,
    institutional: 法人追蹤.sourceHealth,
    futures: 期貨籌碼.sourceHealth,
    brokerBranches: 分點勝率雷達資料.sourceHealth,
    releases: dailyReleases.health,
    disclosures: {
      source: '公開資訊觀測站', dataDate: Object.values(disclosures.byCode).flat().map(r => r.date).sort().at(-1) ?? null,
      status: !Object.keys(disclosures.byCode).length ? 'unavailable' : disclosures.missingDatasets.length ? 'partial' : 'healthy',
      missingDatasets: disclosures.missingDatasets,
      count: Object.keys(disclosures.byCode).length,
    },
    highDividend: {
      status: 高股息ETF換股雷達.weeklyCached || !高股息ETF換股雷達.aggregateCount || 高股息持股.results.some(item => item.stale) ? 'partial' : 'healthy',
      source: '投信持股清單', dataDate: 高股息ETF換股雷達.latestDisclosureDate,
      staleCodes: 高股息持股.results.filter(item => item.stale).map(item => item.etf.code),
    },
    potential: {
      status: candidateRadar?.marketDate === 市場總覽.盤後資料日期 ? 'healthy' : 'stale',
      dataDate: candidateRadar?.marketDate, source: 'TWSE / TPEx',
      cacheHit: candidateRadar?.generatedAt !== 產生時間, fetchedAt: candidateRadar?.generatedAt,
    },
    tdcc: TDCC來源健康,
  };
  recordSourceChecks(資料來源健康, 既有儀表板?.sourceHealth, new Date().toISOString());
  const 有降級資料來源 = Object.values(資料來源健康).some((item) => item?.status !== 'healthy');
  const dashboard = {
    appName: '台股主動通',
    generatedAt: 產生時間,
    stale: 有降級資料來源,
    sourceHealth: 資料來源健康,
    市場總覽,
    法人追蹤,
    期貨籌碼,
    主動ETF總覽,
    題材雷達,
    國際市場儀表板,
    免責聲明: [
      '本站資料來自公開官方來源與投信揭露頁面，僅供資訊整理與研究參考。',
      '首頁的籌碼觀察與交易建議屬於統計推論，不構成任何投資建議。',
    ],
  };
  const manifest = {
    appName: '台股主動通',
    generatedAt: 產生時間,
    stale: 有降級資料來源,
    sourceHealth: 資料來源健康,
    generatedAtLocalDate: formatTaipeiDate(現在),
    generatedAtLocalTime: formatTaipeiTime(現在),
    dashboardPath: 'data/dashboard.json',
    overlapPath: 'data/etf-overlap.json',
    stockIndexPath: 'data/stocks/index.json',
    stockSearchPath: 'data/stocks/search.json',
    compactSearchPath: 'data/stocks/compact.json',
    potentialSummary: scanSummary(candidateRadar),
    historyGaps: { radar: 選股回放歷史.gaps, themes: 題材輪動歷史.gaps },
    stockNewsPathTemplate: 'data/stocks/news/{code}.json',
    topicRadarPath: 'data/topics/index.json',
    topicHistoryPath: 'data/topics/history.json',
    stockRadarHistoryPath: 'data/radar/history.json',
    entryRadarPath: 'data/radar/entry.json',
    potentialRadarPath: 'data/radar/potential.json',
    dispositionRadarPath: 'data/radar/disposition.json',
    brokerBranchRadarPath: 'data/radar/broker-branches.json',
    brokerBranchHistoryPath: 'data/radar/broker-branches-history.json',
    highDividendEtfFlowPath: 'data/etfs/high-dividend-flow.json',
    earningsCalendarPath: 'data/calendar/earnings.json',
    productEventsPath: 'data/calendar/product-events.json',
    insiderHoldingsPath: 'data/insider/holdings.json',
    signalConfidencePath: 'data/radar/signal-confidence.json',
    globalMarketsPath: 'data/markets/global.json',
    topicPathTemplate: 'data/topics/{slug}.json',
    trackedEtfs: 追蹤ETF清單,
    latestOverview: 追蹤ETF清單.map((etf) => {
      const result = successes.find((item) => item.etf.code === etf.code);
      const failure = failures.find((item) => item.code === etf.code);
      const detailAvailability = result?.snapshot ? 'full' : 'market';
      return {
        code: etf.code,
        name: etf.name,
        fullName: etf.fullName,
        provider: etf.provider,
        providerLabel: etf.providerLabel,
        sourceName: etf.sourceName,
        sourceUrl: etf.sourceUrl,
        trackingStatus: etf.trackingStatus,
        detailAvailability,
        disclosureDate: result?.snapshot.disclosureDate ?? null,
        stale: result?.snapshot?.stale ?? Boolean(failure),
        sourceHealth: result?.snapshot?.sourceHealth ?? (failure
          ? { status: 'unavailable', source: null, dataDate: null, reason: failure.message }
          : null),
        nav: result?.snapshot.nav ?? null,
        aum: result?.snapshot.aum ?? null,
        holdingsCount: result?.snapshot.holdingsCount ?? 0,
        trackingMessage:
          result?.cacheNote
            ? `官方來源暫時無法更新，先沿用最近一次成功快取：${result.cacheNote}`
            : failure
              ? `官方來源暫時無法更新，且目前沒有可用快取：${failure.message}`
            : etf.trackingStatus === '已串接'
              ? '官方來源每日同步'
              : '官方持股來源待串接',
        changeSummary: result?.diff.summary ?? {
          addedCount: 0,
          removedCount: 0,
          increasedCount: 0,
          decreasedCount: 0,
        },
      };
    }),
    latestDisclosureDate: ETF重疊分析.最新揭露日期,
    connectedCount: successes.length,
    stockDetailCount: 個股候選清單.length,
    pendingEtfs: pending,
    failedEtfs: failures,
    sources: [
      ...追蹤ETF清單.map((etf) => ({
        code: etf.code,
        sourceName: etf.sourceName,
        sourceUrl: etf.sourceUrl,
      })),
      { code: 'TWSE', sourceName: 'TWSE OpenAPI', sourceUrl: 'https://openapi.twse.com.tw/' },
      { code: 'TPEx', sourceName: 'TPEx OpenAPI', sourceUrl: 'https://www.tpex.org.tw/openapi/' },
    ],
    storagePolicy: '每檔 ETF 僅保留 latest.json、previous.json、diff-latest.json，方便和前一日比較。',
  };

  await writeJson(path.join(資料目錄, 'dashboard.json'), dashboard);
  await writeJson(path.join(資料目錄, 'etf-overlap.json'), ETF重疊分析);
  await writeJson(path.join(資料目錄, 'stocks', 'index.json'), 強化個股摘要清單);
  await writeJson(path.join(資料目錄, 'stocks', 'search.json'), 股票搜尋索引);
  await writeJson(path.join(資料目錄, 'stocks', 'compact.json'), compactSearch(股票搜尋索引), 0);
  await writeJson(path.join(題材資料目錄, 'index.json'), 題材雷達);
  await writeJson(path.join(題材資料目錄, 'history.json'), 題材輪動歷史);
  await writeJson(path.join(選股雷達資料目錄, 'history.json'), 選股回放歷史);
  await writeJson(path.join(選股雷達資料目錄, 'entry.json'), 起漲卡位雷達);
  await writeJson(path.join(選股雷達資料目錄, 'disposition.json'), 處置股雷達);
  await writeJson(path.join(選股雷達資料目錄, 'broker-branches.json'), 分點勝率雷達資料);
  await writeJson(path.join(選股雷達資料目錄, 'broker-branches-history.json'), 分點回放歷史);
  await writeJson(path.join(選股雷達資料目錄, 'signal-confidence.json'), 訊號可信度資料);
  if (高股息持股.universe.length) {
    await writeJson(path.join(ETF資料目錄, 'high-dividend-holdings.json'), 高股息持股.cache);
  }
  await writeJson(path.join(ETF資料目錄, 'high-dividend-flow.json'), 高股息ETF換股雷達);
  await writeJson(path.join(市場資料目錄, 'global.json'), 國際市場儀表板);
  const 財報日曆資料目錄 = path.join(資料目錄, 'calendar');
  const 內部人資料目錄 = path.join(資料目錄, 'insider');
  await writeJson(path.join(財報日曆資料目錄, 'earnings.json'), 財報日曆資料);
  await writeJson(path.join(財報日曆資料目錄, 'product-events.json'), 產品事件資料);
  await writeJson(path.join(內部人資料目錄, 'holdings.json'), 內部人持股資料);

  const serenityPath = path.join(資料目錄, 'influencers', 'serenity', 'summary.json');
  try {
    await refreshSerenityIfNeeded({
      generatedAt: 產生時間,
      read: async relativePath => {
        const [remote, local] = await Promise.all([
          readDeployedOrLocalJson(relativePath, { remoteAttempts: 1, remoteTimeoutMs: 10000 }),
          readJsonIfExists(serenityPath),
        ]);
        return [remote, local].filter(usableSerenity)
          .sort((a, b) => Date.parse(b.generatedAt) - Date.parse(a.generatedAt))[0] ?? null;
      },
      write: data => writeJson(serenityPath, data),
    });
  } catch (error) {
    console.warn('[Serenity 暫時無法更新]', getErrorSummary(error));
  }

  await writeJson(path.join(資料目錄, 'manifest.json'), manifest);

  if (failures.length) {
    console.warn(
      `[部分 ETF 更新失敗] ${failures.length} 檔 ETF 無法取得官方快照；失敗明細已寫入 manifest.failedEtfs，其餘資料照常完成。`,
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
