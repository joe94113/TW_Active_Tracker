<script setup>
import { computed, onMounted } from 'vue';
import { useGlobalData } from '../composables/useGlobalData';
import { useSeoMeta } from '../composables/useSeoMeta';
import StatusCard from '../components/StatusCard.vue';
import TechnicalChart from '../components/TechnicalChart.vue';
import { formatDate, formatNumber } from '../lib/formatters';

const { dashboard, isLoading, errorMessage, loadGlobalData } = useGlobalData();

onMounted(() => {
  loadGlobalData('shell');
});

const futuresPositioning = computed(() => dashboard.value?.期貨籌碼 ?? null);
const marketDate = computed(() => dashboard.value?.市場總覽?.即時狀態?.marketDate ?? dashboard.value?.市場總覽?.資料日期);
const futuresDailyDate = computed(() => futuresPositioning.value?.sourceHealth?.dataDate ?? futuresPositioning.value?.資料日期);
const closedDate = computed(() => dashboard.value?.市場總覽?.盤後資料日期);
const carriedForward = computed(() => futuresPositioning.value?.stale
  || futuresPositioning.value?.sourceHealth?.status === 'stale'
  || (closedDate.value && futuresDailyDate.value && futuresDailyDate.value < closedDate.value));

const pageSeo = computed(() => ({
  title: '小台 / 微台期貨籌碼與走勢',
  description: '集中看小型臺指期貨與微型臺指期貨的法人未平倉、整體方向判讀與技術走勢圖，方便盤後單獨研究。',
  routePath: '/futures',
  keywords: ['小台', '微台', '期貨籌碼', '小型臺指', '微型臺指', '法人未平倉'],
}));

useSeoMeta(pageSeo);

function formatDirection(value) {
  const text = String(value ?? '');
  if (text.includes('多')) return '偏多';
  if (text.includes('空')) return '偏空';
  return '觀望';
}

const contracts = computed(() => {
  const list = futuresPositioning.value?.契約列表;
  if (!Array.isArray(list)) return [];
  return list.filter(contract => contract?.商品代碼).map(contract => {
    const rows = Array.isArray(contract.法人資料) ? contract.法人資料 : [];
    const positions = ['外資', '自營商', '投信'].map(identity => {
      const row = rows.find(item => item?.身份別 === identity);
      return {
        identity,
        net: Number.isFinite(row?.未平倉淨口數) ? row.未平倉淨口數 : null,
        trade: Number.isFinite(row?.交易淨口數) ? row.交易淨口數 : null,
      };
    });
    // Older snapshots may contain a neutral reading and advice based on missing positions.
    const complete = futuresDailyDate.value && positions.every(position => position.net !== null && position.trade !== null);
    const history = contract.技術面資料?.歷史資料;
    const chartDate = Array.isArray(history) && history.length ? history.at(-1)?.date ?? contract.技術面資料.priceDate : null;
    return {
      ...contract,
      positions,
      chartDate,
      direction: complete && contract.方向 ? formatDirection(contract.方向) : null,
    };
  });
});
const chartContracts = computed(() => contracts.value.filter(contract => contract.chartDate));
const overallDirection = computed(() => {
  const directions = ['MXF', 'TMF'].map(code => contracts.value.find(item => item.商品代碼 === code)?.direction);
  if (!directions.every(Boolean)) return '資料待補';
  if (directions.every((item) => item === '偏多')) return '偏多';
  if (directions.every((item) => item === '偏空')) return '偏空';
  return '觀望';
});
const overallDirectionTone = computed(() => {
  if (overallDirection.value === '偏多') return 'up';
  if (overallDirection.value === '偏空') return 'down';
  return 'neutral';
});
const overallDirectionNote = computed(() => {
  if (overallDirection.value === '資料待補') return '小台或微台的法人資料尚未齊全，暫不判讀整體方向。';
  if (overallDirection.value === '偏多') return '小台與微台方向較偏多，仍要留意追價風險。';
  if (overallDirection.value === '偏空') return '小台與微台方向較偏空，操作先以保守為主。';
  return '法人方向尚未一致，先以區間與風險控管為主。';
});
</script>

<template>
  <section class="page-shell">
    <StatusCard
      :is-loading="isLoading"
      :error-message="errorMessage"
      :has-data="contracts.length > 0"
      empty-message="期貨籌碼資料尚未整理完成。"
    />

    <template v-if="contracts.length">
      <section class="panel futures-direction-hero">
        <div class="futures-direction-copy">
          <h1>期貨籌碼</h1>
          <p>小台與微台 · 市場資料日 {{ formatDate(marketDate) }}</p>
          <p>期貨法人資料日 {{ formatDate(futuresDailyDate) }}<span v-if="carriedForward"> · 沿用前次資料</span><span v-else-if="futuresDailyDate && futuresDailyDate < marketDate"> · 最近完整盤後資料</span></p>
        </div>

        <div class="futures-direction-reading" :class="`is-${overallDirectionTone}`">
          <span>整體方向</span>
          <strong>{{ overallDirection }}</strong>
          <p>{{ overallDirectionNote }}</p>
        </div>
      </section>

      <section class="panel">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">法人未平倉與方向</h2>
            <p class="panel-subtitle">方向依外資與自營商未平倉淨口數判讀。標示「待補」的欄位尚無有效數值。</p>
          </div>
          <span class="meta-chip">法人資料日 {{ formatDate(futuresDailyDate) }}</span>
        </div>

        <div class="futures-grid">
          <article
            v-for="contract in contracts"
            :key="contract.商品代碼"
            class="sub-panel"
          >
            <div class="futures-card-head">
              <div>
                <h3>{{ contract.契約名稱 }}</h3>
                <p class="panel-subtitle">方向 {{ contract.direction ?? '待補' }} · 行情日 {{ formatDate(contract.chartDate) }}</p>
              </div>
              <span class="meta-chip">{{ contract.行情代碼 }}</span>
            </div>

            <div v-for="position in contract.positions" :key="position.identity" class="metric-line">
              <span>{{ position.identity }}未平倉淨口數</span>
              <strong v-if="position.net !== null" :class="{ 'text-up': position.net > 0, 'text-down': position.net < 0 }">
                {{ formatNumber(position.net) }} 口
              </strong>
              <strong v-else>待補</strong>
            </div>

            <ul v-if="contract.direction" class="bullet-list compact">
              <li v-for="item in contract.觀察建議 ?? []" :key="item">{{ item }}</li>
            </ul>
            <p v-else class="panel-subtitle">待法人資料齊全後，再顯示方向與觀察建議。</p>
          </article>
        </div>
      </section>

      <TechnicalChart
        v-for="contract in chartContracts"
        :key="`${contract.商品代碼}-chart`"
        :data="contract.技術面資料"
        :title="`${contract.契約名稱}走勢圖表`"
      />
    </template>
  </section>
</template>
