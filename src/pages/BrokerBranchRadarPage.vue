<script setup>
import { computed, onMounted, ref, shallowRef, watch } from 'vue';
import { RouterLink } from 'vue-router';
import StatusCard from '../components/StatusCard.vue';
import { useGlobalData } from '../composables/useGlobalData';
import { useSeoMeta } from '../composables/useSeoMeta';
import { fetchJson } from '../lib/api';
import { formatDate, formatNumber, formatPercent, formatSignedNumber } from '../lib/formatters';
import { createStockRoute } from '../lib/stockRouting';

const { manifest, dashboard, isLoading, errorMessage, loadGlobalData } = useGlobalData();
const radar = shallowRef(null);
const loading = ref(true);
const loadError = ref('');
const branchCode = ref('all');
const direction = ref('both');
const query = ref('');
const limit = ref(20);
const horizon = ref(5);
const branches = computed(() => radar.value?.topBranches ?? []);
const selected = computed(() => branches.value.find(b => b.bno === branchCode.value));
const active = computed(() => selected.value ? [selected.value] : branches.value);
const verified = computed(() => radar.value?.dailyVersion === 'daily-close-v1');
const date = computed(() => radar.value?.marketDate);
const lastClose = computed(() => dashboard.value?.市場總覽?.盤後資料日期 ?? radar.value?.sourceHealth?.requestedMarketDate);
const historical = computed(() => !verified.value || !date.value || date.value !== lastClose.value || radar.value?.stale);
const history = computed(() => radar.value?.historicalSummary);
const coverage = computed(() => radar.value?.coverage);
const rows = computed(() => {
  const map = new Map();
  for (const branch of active.value) {
    for (const trade of branch.recentRows ?? []) {
      if (verified.value && trade.marketDate !== date.value) continue;
      if (![trade.netLots, trade.buyLots, trade.sellLots].every(Number.isFinite)) continue;
      const row = map.get(trade.code) ?? {
        code: trade.code, name: trade.name ?? trade.stockName, close: verified.value ? trade.currentPrice : null,
        net: 0, buy: 0, sell: 0, trades: [],
      };
      row.net += trade.netLots / 1000;
      row.buy += trade.buyLots / 1000;
      row.sell += trade.sellLots / 1000;
      row.trades.push({ branch, net: trade.netLots / 1000, buy: trade.buyLots / 1000, sell: trade.sellLots / 1000 });
      map.set(row.code, row);
    }
  }
  return [...map.values()].sort((a, b) => Math.abs(b.net) - Math.abs(a.net) || a.code.localeCompare(b.code));
});
const filtered = computed(() => rows.value.filter(row =>
  (direction.value === 'both' || (direction.value === 'buy' ? row.net > 0 : row.net < 0))
  && (row.code + row.name).includes(query.value.trim()),
));
const stats = computed(() => active.value.map(branch => ({
  branch, result: verified.value ? branch.historicalStats?.['horizon' + horizon.value] : null,
})).sort((a, b) => {
  const rate = item => item.result?.sampleCount >= 5 ? item.result.winRate : -1;
  return rate(b) - rate(a) || (b.result?.sampleCount ?? 0) - (a.result?.sampleCount ?? 0);
}));
function taipeiTime(value) {
  if (!value || Number.isNaN(Date.parse(value))) return '尚無時間';
  return new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(value));
}

watch([branchCode, direction, query], () => { limit.value = 20; });
useSeoMeta(computed(() => ({
  title: '勝率分點雷達', description: '依交易日核對追蹤分點買賣超、個股收盤價與後續報酬樣本。',
  routePath: '/broker-branches', keywords: ['勝率分點', '券商分點', '分點雷達', '分點買賣超'],
})));
onMounted(async () => {
  try {
    await loadGlobalData();
    radar.value = await fetchJson(manifest.value?.brokerBranchRadarPath ?? 'data/radar/broker-branches.json');
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : '分點資料載入失敗';
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <section class="page-shell broker-radar-page">
    <StatusCard :is-loading="isLoading || loading" :error-message="loadError || errorMessage"
      :has-data="branches.length > 0" empty-message="分點交易資料尚未公布，待來源更新後再核對。" />
    <template v-if="branches.length">
      <section class="panel compact-page-heading broker-radar-heading">
        <div>
          <h1>勝率分點</h1>
          <p v-if="!verified" role="status">舊版歷史紀錄，原快照日期 {{ formatDate(date) }}。單日交易日期未核實，暫不計算勝率。</p>
          <p v-else-if="historical" role="status">最近收盤日 {{ formatDate(lastClose) }} 的分點資料待補。以下為 {{ formatDate(date) }} 的交易。</p>
          <p v-else>分點交易與收盤價均採 {{ formatDate(date) }} 的資料。</p>
          <p v-if="verified" class="muted">最近擷取 {{ taipeiTime(radar.fetchedAt) }}（台北時間）{{ radar.sourceHealth?.cacheHit ? ' · 沿用快取' : '' }}</p>
        </div>
        <div class="compact-page-summary">
          <strong>{{ historical ? '歷史資料' : '盤後資料' }} · {{ formatDate(date) }}</strong>
          <span>{{ branches.length }} {{ coverage?.trackedBranches ? '/ ' + coverage.trackedBranches : '' }} 家分點 · {{ formatNumber(radar.summary?.stockCoverageCount) }} 檔股票</span>
        </div>
      </section>

      <section class="panel broker-branch-filter-panel">
        <div class="broker-branch-filter-copy">
          <h2 class="panel-title">查詢分點買賣</h2>
          <p class="branch-note">合計只涵蓋本頁有資料的分點。切換分點可查看該家交易與歷史表現。</p>
          <p v-if="coverage?.trackedBranches > branches.length" role="status">仍有 {{ coverage.trackedBranches - branches.length }} 家未取得同日資料，已排除。</p>
          <a v-if="selected && verified" :href="selected.sourceUrl" class="code-link" target="_blank" rel="noreferrer">{{ selected.name }} · 查看交易日原表 ↗</a>
        </div>
        <div class="broker-branch-filter-controls">
          <label class="broker-branch-filter-select">
            <span>追蹤分點</span>
            <select v-model="branchCode">
              <option value="all">全部分點合計</option>
              <option v-for="branch in branches" :key="branch.bno" :value="branch.bno">{{ branch.name }} · {{ branch.bno }}</option>
            </select>
          </label>
          <input v-model.trim="query" class="branch-search" type="search" autocomplete="off" placeholder="搜尋股票代號或名稱" aria-label="搜尋股票代號或名稱" />
        </div>
      </section>

      <article class="panel">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">{{ selected?.name ?? '追蹤分點合計' }} · {{ verified ? '單日買賣超' : '歷史買賣紀錄' }}</h2>
            <p class="branch-note">{{ formatDate(date) }} · {{ formatNumber(filtered.length) }} 檔，依淨張數絕對值排序。{{ selected ? '' : '展開分點數可核對明細。' }}</p>
          </div>
          <div class="broker-branch-chip-row">
            <button v-for="(label, key) in { both: '全部', buy: '買超', sell: '賣超' }" :key="key"
              type="button" class="broker-branch-chip" :class="{ 'is-active': direction === key }" :aria-pressed="direction === key"
              @click="direction = key">{{ label }}</button>
          </div>
        </div>

        <div v-if="filtered.length" class="table-wrap">
          <table class="data-table branch-table">
            <thead>
              <tr><th>股票</th><th>買賣超（張）</th><th v-if="verified">同日收盤</th><th>買進（張）</th><th>賣出（張）</th><th v-if="!selected">分點明細</th></tr>
            </thead>
            <tbody>
              <tr v-for="row in filtered.slice(0, limit)" :key="branchCode + row.code">
                <td><RouterLink :to="createStockRoute(row.code)" class="code-link">{{ row.code }} {{ row.name }}</RouterLink></td>
                <td><strong :class="{ 'text-up': row.net > 0, 'text-down': row.net < 0 }">{{ formatSignedNumber(row.net) }}</strong></td>
                <td v-if="verified">{{ row.close == null ? '待補' : formatNumber(row.close) }}</td>
                <td>{{ formatNumber(row.buy) }}</td><td>{{ formatNumber(row.sell) }}</td>
                <td v-if="!selected">
                  <details>
                    <summary>{{ row.trades.length }} 家</summary>
                    <div v-for="trade in row.trades" :key="trade.branch.bno" class="trade-detail">
                      <button type="button" class="code-link" @click="branchCode = trade.branch.bno">{{ trade.branch.name }}</button>
                      <span>買 {{ formatNumber(trade.buy) }} · 賣 {{ formatNumber(trade.sell) }} · 淨 {{ formatSignedNumber(trade.net) }}</span>
                    </div>
                  </details>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else role="status">沒有符合條件的交易。</p>
        <button v-if="filtered.length > limit" class="ghost-button more-trades" type="button" @click="limit += 30">顯示更多交易</button>
        <p class="branch-note">分點來源為 HiStock。買進、賣出和淨張數各自四捨五入，單一分點可能相差一張。<template v-if="verified">收盤價採證交所與櫃買中心同日行情，查無價格時保留交易並排除該筆績效。</template></p>
      </article>

      <article v-if="verified" class="panel" id="branch-history">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">歷史勝率與平均報酬</h2>
            <p class="branch-note">已核實 {{ history?.snapshotCount ?? 0 }} 個分點交易日，行情計至 {{ formatDate(history?.asOf) }}。</p>
          </div>
          <div class="broker-branch-chip-row">
            <button v-for="days in [3, 5, 10]" :key="days" type="button" class="broker-branch-chip"
              :class="{ 'is-active': horizon === days }" :aria-pressed="horizon === days" @click="horizon = days">{{ days }} 日</button>
          </div>
        </div>
        <p class="branch-note">取各分點每天淨買超前五檔，從當日收盤算至第 {{ horizon }} 個交易日收盤。以最近 20 筆到期樣本中報酬為正的比例計算勝率，未滿 5 筆暫不顯示百分比。</p>
        <div class="table-wrap">
          <table class="data-table branch-table">
            <thead><tr><th>分點</th><th>{{ horizon }} 日勝率</th><th>平均報酬</th><th>到期樣本</th><th>樣本交易日</th><th>核對買賣</th></tr></thead>
            <tbody>
              <tr v-for="{ branch, result } in stats" :key="branch.bno">
                <td><button type="button" class="code-link" @click="branchCode = branch.bno">{{ branch.name }}</button></td>
                <td>{{ result?.sampleCount >= 5 ? formatPercent(result.winRate) : '樣本累積中' }}</td>
                <td>{{ result?.sampleCount >= 5 ? formatPercent(result.averageReturn) : '—' }}</td>
                <td>{{ result?.sampleCount ?? 0 }} 筆</td>
                <td>{{ result?.fromDate ?? '—' }}{{ result?.toDate !== result?.fromDate ? ' 至 ' + result.toDate : '' }}</td>
                <td><a :href="branch.sourceUrl" class="code-link" target="_blank" rel="noreferrer">{{ formatDate(branch.marketDate) }} 原表 ↗</a></td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="branch-note">報酬為未還原收盤價的變化，未計股息、稅費與成交成本。樣本反映個股後續走勢，無法推算券商或客戶的實際損益。</p>
      </article>
    </template>
  </section>
</template>

<style scoped>
.broker-radar-page > *, .broker-branch-filter-controls { min-width: 0; }
.branch-search {
  width: 100%; min-height: 2.8rem; box-sizing: border-box; padding: 0 .95rem; border-radius: 16px;
  border: 1px solid rgba(113, 142, 166, .38); font: inherit; color: inherit; background: transparent;
}
.branch-table { font-variant-numeric: tabular-nums; }
.branch-table td { vertical-align: top; }
.branch-table button { cursor: pointer; background: none; border: 0; padding: 0; font: inherit; font-weight: 700; }
.branch-table summary { cursor: pointer; }
.trade-detail { display: grid; gap: .2rem; padding: .55rem 0; justify-items: start; white-space: nowrap; }
.more-trades { margin-top: 1rem; }
.branch-note { color: #486178; font-size: .87rem; line-height: 1.6; margin: .5rem 0; }
html[data-theme="dark"] .branch-note { color: #b3ccdc; }
.branch-table th { white-space: nowrap; }
</style>
