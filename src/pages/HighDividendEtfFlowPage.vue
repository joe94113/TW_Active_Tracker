<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import StatusCard from '../components/StatusCard.vue';
import { useGlobalData } from '../composables/useGlobalData';
import { useSeoMeta } from '../composables/useSeoMeta';
import { fetchJson } from '../lib/api';
import { createStockRoute } from '../lib/stockRouting';
import {
  formatAmount,
  formatDate,
  formatLots,
  formatNumber,
  formatPercent,
} from '../lib/formatters';

const { manifest, isLoading, errorMessage, loadGlobalData } = useGlobalData();

const highDividendFlow = ref(null);
const isFlowLoading = ref(false);
const flowError = ref('');

const hasData = computed(
  () =>
    Boolean(highDividendFlow.value) &&
    Boolean(
      highDividendFlow.value?.officialUniverse?.length ||
        highDividendFlow.value?.aggregateBuys?.length ||
        highDividendFlow.value?.aggregateSells?.length ||
        highDividendFlow.value?.trackedEtfs?.length,
    ),
);

const category = ref('ready');
const showAll = ref(false);
const showAllChanges = ref(false);
const groups = [
  { key: 'ready', label: '可比較', test: item => item.comparisonReady },
  { key: 'waiting', label: '尚不可比較', test: item => item.category === '台股' && !item.comparisonReady },
  { key: 'bond', label: '債券型', test: item => item.category === '債券型' },
  { key: 'other', label: '海外及其他', test: item => !['台股', '債券型'].includes(item.category) },
  { key: 'all', label: '全部', test: () => true },
];
const filters = computed(() => groups.map(group => ({
  ...group, rows: (highDividendFlow.value?.officialUniverse ?? []).filter(group.test),
})));
const visibleFunds = computed(() => filters.value.find(g => g.key === category.value)?.rows ?? []);
const visibleEtfs = computed(() => (highDividendFlow.value?.trackedEtfs ?? [])
  .filter(item => visibleFunds.value.some(fund => fund.code === item.code) && item.comparisonReady));
const sides = [
  { key: 'aggregateBuys', label: '增持', tone: 'up' },
  { key: 'aggregateSells', label: '減持', tone: 'down' },
];
const coverage = computed(() => {
  const flow = highDividendFlow.value;
  return flow?.domesticCount ? Math.round(flow.comparisonReadyCount / flow.domesticCount * 100) + '%' : '待更新';
});
const period = computed(() => {
  const flow = highDividendFlow.value;
  return flow?.aggregateCount ? flow.aggregateFrom + ' → ' + flow.aggregateTo : '等待相同區間的資料';
});
const spotlightCards = computed(() => {
  const flow = highDividendFlow.value;
  return [
    {
      key: 'ready', label: '台股持股比較覆蓋率', tone: 'info', title: coverage.value,
      description: flow.comparisonReadyCount + ' / ' + flow.domesticCount + ' 檔台股 ETF 具兩期完整股數',
      meta: '同區間彙總 ' + flow.aggregateCount + ' 檔',
    },
    ...sides.map(side => {
      const item = flow?.[side.key]?.[0];
      return {
        ...side, label: '多檔' + side.label,
        title: item?.etfCount > 1 ? item.code + ' ' + item.name : '尚無同向變化',
        description: item?.etfCount > 1 ? item.etfCount + ' 檔 ETF 合計' + side.label + ' ' + formatLots(Math.abs(item.sharesDeltaTotal)) : '需要至少兩檔 ETF 同期' + side.label,
        meta: period.value,
      };
    }),
  ];
});

const pageSeo = computed(() => ({
  title: '高股息 ETF 換股雷達',
  description: '整理台股高息與收益型 ETF 的兩期持股數量、資料覆蓋率與同區間持股增減。',
  routePath: '/high-dividend-etfs',
  keywords: ['高股息 ETF', '收益 ETF', 'ETF 換股', '高息 ETF', '台股主動通'],
}));

useSeoMeta(pageSeo);

onMounted(async () => {
  await loadGlobalData();
  await loadFlowData();
});

watch(
  () => manifest.value?.highDividendEtfFlowPath,
  async () => {
    await loadFlowData();
  },
);

async function loadFlowData() {
  const flowPath = manifest.value?.highDividendEtfFlowPath ?? 'data/etfs/high-dividend-flow.json';

  if (!flowPath) {
    return;
  }

  isFlowLoading.value = true;
  flowError.value = '';

  try {
    const data = await fetchJson(flowPath);
    if (!Number.isInteger(data?.domesticCount)) throw new Error('持股資料仍在更新，請稍後再試。');
    highDividendFlow.value = data;
    if (!data.comparisonReadyCount) category.value = 'all';
  } catch (error) {
    highDividendFlow.value = null;
    flowError.value = error instanceof Error ? error.message : '高股息 ETF 換股資料載入失敗';
  } finally {
    isFlowLoading.value = false;
  }
}

function getTrackingLabel(item) {
  if (item.included) return '同區間';
  if (item.comparisonReady) return '個別比較';
  return item.category === '台股' ? '待補資料' : item.category;
}

function getTrackingTone(item) {
  if (item.comparisonReady) return 'up';
  return item.category === '台股' ? 'warning' : 'info';
}

function formatTargetPrice(item) {
  if (item?.foreignTargetPrice === null || item?.foreignTargetPrice === undefined) {
    return '暫無';
  }

  const premium =
    item.foreignTargetPricePremium === null || item.foreignTargetPricePremium === undefined
      ? ''
      : ` / ${formatPercent(item.foreignTargetPricePremium)}`;
  const broker = item.foreignTargetBroker ? ` ${item.foreignTargetBroker}` : '';
  return `${formatNumber(item.foreignTargetPrice)}${premium}${broker}`;
}

function formatDisclosureRange(item) {
  if (!item?.comparisonReady) {
    return item?.disclosureDate ? `最新揭露 ${formatDate(item.disclosureDate)}` : '等待可比較揭露';
  }

  return `${formatDate(item.fromDisclosureDate)} → ${formatDate(item.toDisclosureDate)}`;
}

function getEtfTopList(items) {
  return (items ?? []).slice(0, 5);
}

function weightChange(value) {
  return Number.isFinite(value) ? (value > 0 ? '+' : '') + value.toFixed(2) + ' 個百分點' : '—';
}
</script>

<template>
  <section class="page-shell">
    <StatusCard
      :is-loading="isLoading || isFlowLoading"
      :error-message="flowError || errorMessage"
      :has-data="hasData"
      empty-message="高股息 ETF 換股資料尚未整理完成。"
    />

    <template v-if="hasData">
      <section class="page-hero compact theme-page-hero high-dividend-page-hero">
        <div class="hero-copy">
          <span class="hero-kicker">High Dividend ETF Flow</span>
          <h1>高股息 ETF 換股雷達</h1>
          <p>依 TWSE 名稱篩出高息與收益型 ETF，分開列出台股、債券和海外標的。比較兩期持股股數，排除僅因價格波動而改變的權重。</p>
          <div class="theme-radar-summary">
            <span class="theme-observation-chip">市場日 {{ formatDate(highDividendFlow.marketDate) }}</span>
            <span class="theme-observation-chip">最新揭露 {{ formatDate(highDividendFlow.latestDisclosureDate) }}</span>
            <span class="theme-observation-chip">名稱篩選 {{ formatNumber(highDividendFlow.marketHighDividendEtfCount, 0) }} 檔</span>
            <span class="theme-observation-chip">台股 {{ formatNumber(highDividendFlow.domesticCount, 0) }} 檔</span>
          </div>
        </div>

        <aside class="theme-hero-board">
          <div class="theme-spotlight-grid">
            <article
              v-for="card in spotlightCards"
              :key="card.key"
              class="theme-spotlight-card"
              :class="`is-${card.tone}`"
            >
              <span class="theme-spotlight-label">{{ card.label }}</span>
              <strong>{{ card.title }}</strong>
              <p>{{ card.description }}</p>
              <span class="theme-spotlight-meta">{{ card.meta }}</span>
            </article>
          </div>
        </aside>
      </section>

      <section class="panel high-dividend-universe-panel">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">持股資料覆蓋率 {{ coverage }}</h2>
            <p class="fund-caption">
              依 TWSE 名稱篩出 {{ highDividendFlow.marketHighDividendEtfCount }} 檔，其中 {{ highDividendFlow.domesticCount }} 檔投資台股。
              台股已串接 {{ highDividendFlow.trackedHighDividendEtfCount }} 檔，{{ highDividendFlow.comparisonReadyCount }} 檔可比較。週成交資料截至 {{ formatDate(highDividendFlow.weeklyDate) }}
              {{ highDividendFlow.weeklyCached ? '（沿用快取）' : '' }}。
              <a href="https://www.twse.com.tw/zh/ETFReport/ETFWeekly?date=&response=json" target="_blank" rel="noopener noreferrer">TWSE 週報</a>
            </p>
          </div>
        </div>
        <div class="fund-filters">
          <button v-for="filter in filters" :key="filter.key" type="button"
            :aria-pressed="category === filter.key" @click="category = filter.key; showAll = false">
            {{ filter.label }} {{ filter.rows.length }}
          </button>
        </div>

        <div class="high-dividend-universe-grid">
          <article
            v-for="item in showAll ? visibleFunds : visibleFunds.slice(0, 6)"
            :key="item.code"
            class="high-dividend-universe-card"
          >
            <div class="high-dividend-universe-head">
              <div>
                <strong>{{ item.code }} {{ item.name }}</strong>
                <p class="muted">{{ item.category }} · <a v-if="item.sourceUrl" :href="item.sourceUrl" target="_blank" rel="noopener noreferrer">{{ item.providerLabel }} ↗</a><span v-else>TWSE 週報</span></p>
              </div>
              <span class="status-badge" :class="`is-${getTrackingTone(item)}`">{{ getTrackingLabel(item) }}</span>
            </div>

            <div class="high-dividend-universe-metrics">
              <div>
                <span>週成交值</span>
                <strong>{{ formatAmount(item.tradeValue) }}</strong>
              </div>
              <div>
                <span>週成交量</span>
                <strong>{{ formatLots(item.tradeVolume) }}</strong>
              </div>
              <div>
                <span>均價</span>
                <strong>{{ formatNumber(item.averagePrice) }}</strong>
              </div>
              <div>
                <span>揭露</span>
                <strong>{{ formatDate(item.latestDisclosureDate) }}</strong>
              </div>
            </div>

            <p class="high-dividend-universe-note">{{ item.trackingStatus }}</p>
          </article>
        </div>
        <button v-if="visibleFunds.length > 6" type="button" class="fund-toggle" @click="showAll = !showAll">
          {{ showAll ? '收合名單' : '顯示全部 ' + visibleFunds.length + ' 檔' }}
        </button>
        <p v-if="!visibleFunds.length" class="muted">這一組暫無 ETF。</p>
      </section>

      <section v-if="visibleEtfs.length" class="panel">
        <h2 class="panel-title">同區間持股變動 · {{ highDividendFlow.aggregateCount }} 檔</h2>
        <p class="panel-subtitle">{{ period }}。選取起訖日相同、基金數最多的一組，排除沿用快取。申購與贖回也會改變持股數量，無法據此判斷基金經理人的交易意圖。</p>
        <div class="dual-grid high-dividend-overview-grid">
          <article v-for="side in sides" :key="side.key">
            <h3>持股{{ side.label }}</h3>
            <div class="high-dividend-stock-grid">
              <article v-for="item in highDividendFlow[side.key].slice(0, showAllChanges ? 24 : 4)" :key="item.code"
                class="high-dividend-stock-card" :class="'is-' + side.tone">
                <div class="high-dividend-stock-head">
                  <RouterLink :to="createStockRoute(item.code)"><strong>{{ item.code }} {{ item.name }} ↗</strong></RouterLink>
                  <span class="meta-chip" :class="'is-' + side.tone">{{ item.etfCount }} 檔{{ side.label }}</span>
                </div>
                <p class="high-dividend-stock-note">
                  合計 {{ formatLots(item.sharesDeltaTotal) }} · 權重變化合計 {{ weightChange(item.weightDeltaTotal) }}
                </p>
                <div class="high-dividend-etf-chip-row">
                  <span v-for="etf in item.etfs" :key="etf.etfCode" class="theme-observation-chip">
                    {{ etf.etfCode }} {{ formatLots(etf.sharesDelta) }}
                  </span>
                </div>
                <details>
                  <summary>個股行情 · {{ formatDate(item.priceDate) }}</summary>
                  <div class="high-dividend-stock-metrics">
                    <div><span>收盤</span><strong>{{ formatNumber(item.close) }}</strong></div>
                    <div><span>單日</span><strong>{{ formatPercent(item.changePercent) }}</strong></div>
                    <div><span>20 日</span><strong>{{ formatPercent(item.return20) }}</strong></div>
                    <div><span>外資 5 日</span><strong>{{ formatLots(item.foreign5Day) }}</strong></div>
                    <div><span>投信 5 日</span><strong>{{ formatLots(item.investmentTrust5Day) }}</strong></div>
                    <div><span>技術面</span><strong>{{ item.topSignalTitle || '尚無資料' }}</strong></div>
                    <div class="is-wide"><span>外資目標價</span><strong>{{ formatTargetPrice(item) }}</strong></div>
                  </div>
                </details>
              </article>
              <p v-if="!highDividendFlow[side.key].length" class="muted">本區間未見持股{{ side.label }}。</p>
            </div>
          </article>
        </div>
        <button v-if="sides.some(s => highDividendFlow[s.key].length > 4)" class="fund-toggle" type="button" @click="showAllChanges = !showAllChanges">
          {{ showAllChanges ? '收合持股變動' : '展開更多持股變動' }}
        </button>
      </section>

      <section v-if="visibleEtfs.length" class="panel">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">各 ETF 兩期持股變化</h2>
            <p class="fund-caption">依各基金實際持股日比較，列出權重變化較大的前五檔。日期不同的基金僅供個別查看。</p>
          </div>
        </div>

        <div class="high-dividend-etf-grid">
          <article
            v-for="item in visibleEtfs"
            :key="item.code"
            class="high-dividend-etf-card"
          >
            <div class="high-dividend-etf-head">
              <div>
                <strong>{{ item.code }} {{ item.name }}</strong>
                <p class="muted">{{ item.providerLabel }}｜{{ formatDisclosureRange(item) }}</p>
              </div>
              <span class="status-badge" :class="item.comparisonReady ? 'is-up' : 'is-warning'">
                {{ getTrackingLabel(item) }}
              </span>
            </div>

            <p class="muted">{{ item.trackingStatus }} <span v-if="item.reportDate && item.reportDate !== item.disclosureDate">· 公告日 {{ item.reportDate }}</span></p>
            <div class="high-dividend-etf-summary">
              <span class="theme-observation-chip">新增 {{ formatNumber(item.summary?.addedCount, 0) }}</span>
              <span class="theme-observation-chip">剔除 {{ formatNumber(item.summary?.removedCount, 0) }}</span>
              <span class="theme-observation-chip">增持 {{ formatNumber(item.summary?.increasedCount, 0) }}</span>
              <span class="theme-observation-chip">減持 {{ formatNumber(item.summary?.decreasedCount, 0) }}</span>
            </div>

            <div class="high-dividend-etf-columns">
              <div class="high-dividend-etf-column">
                <h3>新增 / 增持</h3>
                <ul v-if="getEtfTopList(item.topBuys).length" class="high-dividend-mini-list">
                  <li v-for="stock in getEtfTopList(item.topBuys)" :key="`${item.code}-buy-${stock.code}`">
                    <RouterLink :to="createStockRoute(stock.code)">
                      <strong>{{ stock.code }} {{ stock.name }}</strong>
                    </RouterLink>
                    <span>{{ weightChange(stock.weightDelta) }} / {{ formatLots(stock.sharesDelta) }}</span>
                  </li>
                </ul>
                <p v-else class="muted">這次沒有明顯新增或加碼的台股。</p>
              </div>

              <div class="high-dividend-etf-column">
                <h3>剔除 / 減持</h3>
                <ul v-if="getEtfTopList(item.topSells).length" class="high-dividend-mini-list">
                  <li v-for="stock in getEtfTopList(item.topSells)" :key="`${item.code}-sell-${stock.code}`">
                    <RouterLink :to="createStockRoute(stock.code)">
                      <strong>{{ stock.code }} {{ stock.name }}</strong>
                    </RouterLink>
                    <span>{{ weightChange(stock.weightDelta) }} / {{ formatLots(stock.sharesDelta) }}</span>
                  </li>
                </ul>
                <p v-else class="muted">這次沒有明顯剔除或減碼的台股。</p>
              </div>
            </div>

          </article>
        </div>
      </section>
    </template>
  </section>
</template>

<style scoped>
.fund-caption { color: var(--text-soft); font-size: .9rem; line-height: 1.65; margin: 8px 0; }
.fund-filters { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 16px; }
.fund-filters button, .fund-toggle {
  border: 1px solid var(--line, #6597ae66); background: transparent; border-radius: 24px;
  padding: 9px 16px; color: inherit; font: inherit; font-size: .9rem; cursor: pointer;
}
.fund-filters button[aria-pressed=true] { background: #086596; border-color: #086596; color: white; }
.fund-toggle { display: block; margin: 16px auto 0; }
.high-dividend-etf-head, .high-dividend-universe-head, .high-dividend-stock-head { flex-wrap: wrap; }
.high-dividend-mini-list li { flex-wrap: wrap; }
.high-dividend-stock-card, .high-dividend-universe-card, .high-dividend-etf-card { overflow-wrap: anywhere; }
summary { cursor: pointer; color: var(--text-soft); }
a { text-decoration: underline; text-underline-offset: .2em; }
@media (max-width: 800px) {
  .high-dividend-universe-grid, .high-dividend-etf-grid, .high-dividend-overview-grid,
  .high-dividend-etf-columns { grid-template-columns: minmax(0, 1fr); }
}
</style>
