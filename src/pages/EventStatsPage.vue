<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import StatusCard from '../components/StatusCard.vue';
import { useFavoriteStocks } from '../composables/useFavoriteStocks';
import { useGlobalData } from '../composables/useGlobalData';
import { useSeoMeta } from '../composables/useSeoMeta';
import { fetchOptionalJson } from '../lib/api';
import { loadEventDetail } from '../lib/eventStats';
import { priceLabel } from '../lib/watchboard';
import { buildStockEventPerformance } from '../lib/stockEventPerformance';
import { formatDate, formatNumber, formatPercent } from '../lib/formatters';
import { createStockRoute } from '../lib/stockRouting';
import { createStockCodeMap, mergeStockUniverse } from '../lib/stockUniverse';

const { favoriteCodes } = useFavoriteStocks();
const { dashboard, stockList, stockSearchList, isLoading, errorMessage, loadGlobalData } = useGlobalData();
const closedDate = computed(() => dashboard.value?.市場總覽?.盤後資料日期);
const disclosures = ref({});

const query = ref('');
const selectedCode = ref('');
const detail = ref(null);
const isDetailLoading = ref(false);
const detailError = ref('');

const universe = computed(() => mergeStockUniverse(stockList.value, stockSearchList.value));
const stockMap = computed(() => createStockCodeMap(universe.value));
const favoriteMatches = computed(() => favoriteCodes.value.map((code) => stockMap.value.get(code)).filter(Boolean));
const searchMatches = computed(() => {
  const keyword = query.value.trim().toLowerCase();
  if (!keyword) return [];
  return universe.value
    .filter((item) =>
      [item.code, item.name, item.industryName]
        .filter(Boolean)
        .some((field) => String(field).toLowerCase().includes(keyword)),
    )
    .slice(0, 10);
});
const selectedStock = computed(() => stockMap.value.get(selectedCode.value) ?? null);
const eventPerformance = computed(() => buildStockEventPerformance(detail.value, {
  disclosures: disclosures.value[selectedCode.value], closedDate: closedDate.value,
}));
const hasData = computed(() => Boolean(universe.value.length));
const eventOverviewCards = computed(() => {
  const actual = eventPerformance.value.filter(entry => !entry.estimated);
  if (!actual.length) {
    return [];
  }

  const best5Day = [...actual]
    .filter((entry) => entry.metrics[5]?.averageReturn !== null)
    .sort((left, right) => (right.metrics[5]?.averageReturn ?? -Infinity) - (left.metrics[5]?.averageReturn ?? -Infinity))[0];
  const bestWinRate = [...actual]
    .filter((entry) => entry.metrics[5]?.winRate !== null)
    .sort((left, right) => (right.metrics[5]?.winRate ?? -Infinity) - (left.metrics[5]?.winRate ?? -Infinity))[0];
  const totalSamples = actual.reduce((sum, entry) => sum + entry.metrics[5].sampleCount, 0);

  return [
    {
      title: '事件後 5 日最強',
      value: best5Day ? formatPercent(best5Day.metrics[5]?.averageReturn) : '-',
      note: best5Day ? `${best5Day.title} 的平均反應最好` : '暫時沒有可比較樣本',
      tone: (best5Day?.metrics[5]?.averageReturn ?? 0) > 0 ? 'up' : (best5Day?.metrics[5]?.averageReturn ?? 0) < 0 ? 'down' : 'neutral',
    },
    {
      title: '5 日勝率最高',
      value: bestWinRate ? formatPercent(bestWinRate.metrics[5]?.winRate) : '-',
      note: bestWinRate ? `${bestWinRate.title}，已滿 5 日共 ${bestWinRate.metrics[5].sampleCount} 次` : '暫時沒有可比較樣本',
      tone: (bestWinRate?.metrics[5]?.winRate ?? 0) >= 60 ? 'up' : (bestWinRate?.metrics[5]?.winRate ?? 0) < 45 ? 'down' : 'neutral',
    },
    {
      title: '實際公告滿 5 日',
      value: formatNumber(totalSamples, 0),
      note: '月營收與財報各取最近 8 次，排除估算日與未滿期樣本。',
      tone: 'neutral',
    },
  ];
});
const selectedSnapshotCards = computed(() => {
  if (!selectedStock.value) {
    return [];
  }

  return [
    {
      label: '產業',
      value: selectedStock.value.industryName || '台股個股',
      tone: 'neutral',
    },
    {
      label: priceLabel(selectedStock.value.priceDate, closedDate.value),
      value: formatNumber(selectedStock.value.close),
      tone: 'neutral',
    },
    {
      label: '單日',
      value: formatPercent(selectedStock.value.changePercent),
      tone:
        (selectedStock.value.changePercent ?? 0) > 0 ? 'up' : (selectedStock.value.changePercent ?? 0) < 0 ? 'down' : 'neutral',
    },
    {
      label: '20 日',
      value: formatPercent(selectedStock.value.return20),
      tone: (selectedStock.value.return20 ?? 0) > 0 ? 'up' : (selectedStock.value.return20 ?? 0) < 0 ? 'down' : 'neutral',
    },
  ];
});

const pageSeo = computed(() => ({
  title: '事件後表現統計',
  description: '回看月營收與財報觀察窗後 3 / 5 / 10 日平均表現，幫助你判斷消息公布後是利多延續還是容易利多出盡。',
  routePath: '/event-stats',
  keywords: ['事件後表現', '月營收統計', '財報統計'],
}));

useSeoMeta(pageSeo);

onMounted(async () => {
  await Promise.all([loadGlobalData(), fetchOptionalJson('data/events/disclosures.json')
    .then(data => { disclosures.value = data?.byCode ?? {}; }).catch(() => {})]);
  if (!selectedCode.value && favoriteCodes.value.length) {
    selectedCode.value = favoriteCodes.value[0];
  }
});

watch(
  () => selectedCode.value,
  async () => {
    await loadStockDetail();
  },
  { immediate: true },
);

async function loadStockDetail() {
  const code = selectedCode.value;
  detail.value = null;
  if (!code) return;

  isDetailLoading.value = true;
  detailError.value = '';

  try {
    const result = await loadEventDetail(selectedStock.value);
    if (code === selectedCode.value) detail.value = result;
  } catch (error) {
    if (code !== selectedCode.value) return;
    detailError.value = error instanceof Error ? error.message : '事件統計載入失敗';
  } finally {
    if (code === selectedCode.value) isDetailLoading.value = false;
  }
}

function selectStock(code) {
  selectedCode.value = String(code ?? '').trim();
  query.value = '';
}

function buildEventReading(entry) {
  if (entry.estimated) return '這段期間缺少可核實的公告日期，只呈現固定日期後的走勢，不能視為公告後的反應。';
  if (entry.metrics[5].sampleCount < 3) return '已滿 5 日的樣本不足 3 次，暫不判斷走勢。';
  const completed = entry.samples.filter(sample => sample.horizons[5]);
  const positive = completed.filter(sample => sample.horizons[5].returnPercent > 0).length;
  return `已滿 5 日的 ${completed.length} 次公告中，有 ${positive} 次報酬為正。報酬也會受同期大盤和除權息影響。`;
}
</script>

<template>
  <section class="page-shell event-stats-page">
    <StatusCard
      :is-loading="isLoading || isDetailLoading"
      :error-message="detailError || errorMessage"
      :has-data="hasData"
      empty-message="事件後表現統計資料尚未整理完成。"
    />

    <template v-if="hasData">
      <section class="panel compact-page-heading event-stats-page-heading">
        <div>
          <h1>事件統計</h1>
          <p>月營收與財報分列實際公告和估算日期。摘要只統計已核實的公告。</p>
        </div>
        <span v-if="selectedStock" class="meta-chip">{{ selectedStock.code }} {{ selectedStock.name }}</span>
      </section>

      <section class="event-stats-stack">
        <section class="panel event-stats-filter event-stats-filter-bar">
          <div class="panel-header">
            <div>
              <h2 class="panel-title">選股票</h2>
              <p class="panel-subtitle">可以從自選股挑，或直接搜尋代號 / 名稱。</p>
            </div>
          </div>

          <div class="event-stats-filter-grid">
            <div class="event-stats-filter-main">
              <label class="scanner-filter-field is-wide">
                <span>搜尋股票</span>
                <input v-model="query" type="text" placeholder="例如 2330、聯發科、CPO" />
              </label>

              <div v-if="favoriteMatches.length" class="event-stats-pick-group">
                <div class="event-stats-group-label">自選股快速帶入</div>
                <div class="tag-row">
                  <button
                    v-for="item in favoriteMatches"
                    :key="`fav-${item.code}`"
                    type="button"
                    class="keyword-pill button-pill"
                    @click="selectStock(item.code)"
                  >
                    {{ item.code }} {{ item.name }}
                  </button>
                </div>
              </div>

              <div v-if="searchMatches.length" class="event-stats-pick-group">
                <div class="event-stats-group-label">搜尋結果</div>
                <div class="event-stats-match-list">
                  <button
                    v-for="item in searchMatches"
                    :key="`match-${item.code}`"
                    type="button"
                    class="event-stats-match"
                    @click="selectStock(item.code)"
                  >
                    <strong>{{ item.code }} {{ item.name }}</strong>
                    <span>{{ item.industryName || '台股個股' }}</span>
                  </button>
                </div>
              </div>
            </div>

            <div v-if="selectedSnapshotCards.length" class="sub-panel event-stats-selected-card">
              <div class="event-stats-selected-head">
                <div>
                  <strong>{{ selectedStock.code }} {{ selectedStock.name }}</strong>
                  <p class="muted">行情日期 {{ formatDate(selectedStock.priceDate) }}</p>
                </div>
                <span class="meta-chip">目前觀察</span>
              </div>
              <div class="event-stats-selected-grid">
                <div
                  v-for="item in selectedSnapshotCards"
                  :key="item.label"
                  class="event-stats-selected-metric"
                >
                  <span>{{ item.label }}</span>
                  <strong :class="{ 'text-up': item.tone === 'up', 'text-down': item.tone === 'down' }">{{ item.value }}</strong>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section class="panel event-stats-result">
          <div class="panel-header">
            <div>
              <h2 class="panel-title">{{ selectedStock ? `${selectedStock.code} ${selectedStock.name}` : '事件統計' }}</h2>
              <p class="panel-subtitle">收盤資料截至 {{ formatDate(closedDate) }}。以公告或估算日之後第一個有收盤價的交易日為起點，計算再過 3、5、10 個交易日的收盤價報酬。各期間只計已滿期樣本。</p>
              <p v-if="eventPerformance.length && !eventOverviewCards.length" class="panel-subtitle">尚無可核實的公告樣本，以下只顯示估算觀察窗。</p>
            </div>
            <RouterLink v-if="selectedStock" class="ghost-button" :to="createStockRoute(selectedStock.code)">看個股頁</RouterLink>
          </div>

          <div v-if="eventOverviewCards.length" class="event-stats-summary-grid">
            <article
              v-for="card in eventOverviewCards"
              :key="`summary-${card.title}`"
              class="sub-panel event-stats-summary-card"
              :class="`is-${card.tone}`"
            >
              <span>{{ card.title }}</span>
              <strong>{{ card.value }}</strong>
              <p>{{ card.note }}</p>
            </article>
          </div>

          <div v-if="eventPerformance.length" class="event-performance-grid">
            <article v-for="entry in eventPerformance" :key="entry.key" class="sub-panel event-performance-card">
              <div class="event-performance-head">
                <div>
                  <strong>{{ entry.title }}</strong>
                  <p class="muted">{{ entry.note }}</p>
                </div>
                <span class="meta-chip">{{ entry.sampleCount }} 次</span>
              </div>

              <div class="compact-grid event-performance-metric-grid">
                <div class="event-performance-metric">
                  <span>3 日平均 · {{ entry.metrics[3].sampleCount }} 次</span>
                  <strong :class="{ 'text-up': (entry.metrics[3]?.averageReturn ?? 0) > 0, 'text-down': (entry.metrics[3]?.averageReturn ?? 0) < 0 }">
                    {{ formatPercent(entry.metrics[3]?.averageReturn) }}
                  </strong>
                </div>
                <div class="event-performance-metric">
                  <span>5 日平均 · {{ entry.metrics[5].sampleCount }} 次</span>
                  <strong :class="{ 'text-up': (entry.metrics[5]?.averageReturn ?? 0) > 0, 'text-down': (entry.metrics[5]?.averageReturn ?? 0) < 0 }">
                    {{ formatPercent(entry.metrics[5]?.averageReturn) }}
                  </strong>
                </div>
                <div class="event-performance-metric">
                  <span>10 日平均 · {{ entry.metrics[10].sampleCount }} 次</span>
                  <strong :class="{ 'text-up': (entry.metrics[10]?.averageReturn ?? 0) > 0, 'text-down': (entry.metrics[10]?.averageReturn ?? 0) < 0 }">
                    {{ formatPercent(entry.metrics[10]?.averageReturn) }}
                  </strong>
                </div>
                <div class="event-performance-metric">
                  <span>5 日勝率</span>
                  <strong>{{ formatPercent(entry.metrics[5]?.winRate) }}</strong>
                </div>
              </div>

              <div class="event-performance-reading">
                <span class="theme-spotlight-label">怎麼讀這組數字</span>
                <p>{{ buildEventReading(entry) }}</p>
              </div>

              <div class="table-wrap">
                <table class="data-table replay-table">
                  <thead>
                    <tr>
                      <th>期間</th>
                      <th>{{ entry.estimated ? '估算日' : '實際公告日' }}</th>
                      <th>觀察起點</th>
                      <th>3 日</th>
                      <th>5 日</th>
                      <th>10 日</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="sample in entry.samples" :key="`${entry.key}-${sample.period}`">
                      <td>{{ sample.period }}</td>
                      <td>
                        {{ formatDate(sample.eventDate) }} {{ sample.time?.slice(0, 5) }}
                        <a v-if="!entry.estimated" class="code-link" :href="'https://mops.twse.com.tw/mops/#/web/' + sample.source" target="_blank" rel="noopener noreferrer">{{ sample.source === 't51sb10' ? '報表' : '重訊' }}</a>
                      </td>
                      <td>{{ sample.tradeDate ? formatDate(sample.tradeDate) : '待收盤' }}</td>
                      <td :class="{ 'text-up': (sample.horizons[3]?.returnPercent ?? 0) > 0, 'text-down': (sample.horizons[3]?.returnPercent ?? 0) < 0 }">
                        {{ formatPercent(sample.horizons[3]?.returnPercent) }}
                      </td>
                      <td :class="{ 'text-up': (sample.horizons[5]?.returnPercent ?? 0) > 0, 'text-down': (sample.horizons[5]?.returnPercent ?? 0) < 0 }">
                        {{ formatPercent(sample.horizons[5]?.returnPercent) }}
                      </td>
                      <td :class="{ 'text-up': (sample.horizons[10]?.returnPercent ?? 0) > 0, 'text-down': (sample.horizons[10]?.returnPercent ?? 0) < 0 }">
                        {{ formatPercent(sample.horizons[10]?.returnPercent) }}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </article>
          </div>
          <div v-else class="empty-state compact">
            <strong>{{ selectedCode ? '事件樣本還不夠' : '先選一檔股票' }}</strong>
            <p>{{ selectedCode ? '這檔股票的歷史價格或事件樣本不足，等累積更多資料後會自動補齊。' : '可以從自選股點選，或用搜尋框挑一檔股票。' }}</p>
          </div>
        </section>
      </section>
    </template>
  </section>
</template>
