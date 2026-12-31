<script setup>
import { computed, nextTick, onMounted, ref, shallowRef, watch } from 'vue';
import { RouterLink, useRoute } from 'vue-router';
import {
  ArrowRightIcon, ArrowTopRightOnSquareIcon, ArrowTrendingUpIcon, ChartBarIcon,
  ChevronLeftIcon, ChevronRightIcon, ClockIcon, ExclamationTriangleIcon,
  MagnifyingGlassIcon, StarIcon, ViewfinderCircleIcon,
} from '@heroicons/vue/24/outline';
import PotentialEvidence from '../components/PotentialEvidence.vue';
import StatusCard from '../components/StatusCard.vue';
import { useGlobalData } from '../composables/useGlobalData';
import { usePotentialEvidence } from '../composables/usePotentialEvidence';
import { useTomorrowWatchCodes } from '../composables/useTomorrowWatchCodes';
import { fetchJson } from '../lib/api';
import { hasFiniteNumber } from '../lib/dataAvailability';
import { getDataFreshnessStatus } from '../lib/dataFreshness';
import { formatDate, formatNumber, formatPercent, formatPriceDelta, formatYearMonth } from '../lib/formatters';
import { createStockRoute } from '../lib/stockRouting';

const { manifest, loadGlobalData } = useGlobalData();
const { applyEvidence } = usePotentialEvidence();
const { isWatched, toggleWatch } = useTomorrowWatchCodes();
const data = shallowRef(null);
const loading = ref(true);
const error = ref('');
const stale = computed(() => data.value && getDataFreshnessStatus(data.value).isStale);

async function loadRadar() {
  loading.value = true;
  error.value = '';
  try {
    await loadGlobalData('shell');
    const result = await fetchJson(manifest.value?.potentialRadarPath ?? 'data/radar/potential.json');
    if (!Array.isArray(result?.items)) throw new Error('雷達資料格式有誤');
    data.value = result;
  } catch {
    error.value = '無法載入潛力股雷達，請稍後再試。';
  } finally {
    loading.value = false;
  }
}
onMounted(loadRadar);

const items = computed(() => (data.value?.items ?? []).map(item => applyEvidence(item, data.value.marketDate)));
const groups = [
  { key: 'early', label: '提前布局', hint: '五項條件皆符合', icon: ViewfinderCircleIcon, matches: item => item.early },
  { key: 'breakout', label: '放量突破', icon: ArrowTrendingUpIcon, matches: item => item.breakout },
  { key: 'accelerating', label: '營收加速族群', hint: '近三月年增率逐月改善', icon: ChartBarIcon, matches: item => item.accelerating },
  { key: 'risk', label: '過熱警戒', hint: '須留意的風險訊號', icon: ExclamationTriangleIcon, matches: item => item.risks.length },
];
const flowPending = computed(() => data.value?.coverage?.institutionalCount === 0);
const valuationPending = computed(() => data.value?.coverage?.valuationCount === 0);
const marginPending = computed(() => data.value?.coverage?.marginCount === 0);
const categories = computed(() => groups.map(group => ({ ...group, rows: items.value.filter(group.matches) })));
const route = useRoute();
const activeKey = ref('');
const active = computed(() => categories.value.find(group => group.key === activeKey.value));
const confirmedOnly = ref(false);
watch(() => route.query.filter, filter => {
  confirmedOnly.value = filter === 'confirmed';
  activeKey.value = confirmedOnly.value ? 'breakout' : '';
}, { immediate: true });
const hideWarnings = ref(false);
const confirmed = computed(() => items.value.filter(item => item.confirmed));
const pool = computed(() => confirmedOnly.value ? confirmed.value : active.value?.rows ?? items.value);
const industries = computed(() => {
  const counts = new Map();
  for (const { industryName } of pool.value) {
    if (industryName) counts.set(industryName, (counts.get(industryName) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1]);
});
const industry = ref('');
const query = ref('');
const sort = ref('stage');
const selectedCode = ref('');
const listPanel = ref(null);
const detailPanel = ref(null);
const historyPanel = ref(null);

function stage(item) {
  if (item.confirmed) return '突破確認';
  if (item.breakout) return '放量突破';
  if (item.early) return '提前布局';
  if (item.accelerating) return '營收加速';
  return item.risks.length ? '過熱警戒' : '觀察中';
}

function rank(item) {
  if (sort.value !== 'stage') return item[sort.value] ?? -Infinity;
  const stageRank = item.confirmed ? 4 : item.breakout ? 3 : item.early ? 2 : item.accelerating ? 1 : 0;
  const supported = (item.accelerating != null && item.revenue.at(-1)?.yoy > 0) ||
    item.factors.some(f => f.key === 'orders' && f.points > 0);
  return stageRank * 4 + (supported ? 2 : 0) + (item.risks.length ? 0 : 1);
}

const rows = computed(() => {
  const term = query.value.trim().toLowerCase();
  return pool.value
    .filter(item => !hideWarnings.value || !item.risks.length)
    .filter(item => !industry.value || item.industryName === industry.value)
    .filter(item => !term || [item.code, item.name, item.industryName].join(' ').toLowerCase().includes(term))
    .sort((a, b) => rank(b) - rank(a) || b.score - a.score || String(a.code).localeCompare(String(b.code)));
});

// Keep the same stock in view when a new source changes its score and rank.
const pageSize = 9;
const selectedIndex = computed(() => Math.max(0, rows.value.findIndex(item => item.code === selectedCode.value)));
const selected = computed(() => rows.value[selectedIndex.value]);
const page = computed(() => Math.floor(selectedIndex.value / pageSize));
const visibleRows = computed(() => rows.value.slice(page.value * pageSize, (page.value + 1) * pageSize));
const pageCount = computed(() => Math.ceil(rows.value.length / pageSize));
watch([activeKey, query, industry, sort, hideWarnings, confirmedOnly], () => { selectedCode.value = ''; });
watch([rows, selectedCode], () => { selectedCode.value = selected.value?.code ?? ''; });

function setGroup(key) {
  activeKey.value = key === activeKey.value ? '' : key;
  confirmedOnly.value = false;
  hideWarnings.value = false;
  query.value = '';
  industry.value = '';
}

function jump(panel) {
  panel?.focus({ preventScroll: true });
  panel?.scrollIntoView({ block: 'start' });
}

async function selectStock(item) {
  selectedCode.value = item.code;
  await nextTick();
  if (window.matchMedia('(max-width: 1040px)').matches) jump(detailPanel.value);
}

function turnPage(delta) {
  selectedCode.value = rows.value[(page.value + delta) * pageSize].code;
  jump(listPanel.value);
}

const confirmation = computed(() => {
  const item = selected.value;
  if (!item) return [];
  return [
    { label: '收盤突破前高', ok: hasFiniteNumber(item.priorHigh) && hasFiniteNumber(item.close) ? item.close > item.priorHigh : null,
      detail: `收盤 ${formatNumber(item.close)} ／ 前 20 日高 ${formatNumber(item.priorHigh)}` },
    { label: '成交量逾兩倍', ok: hasFiniteNumber(item.volumeRatio) ? item.volumeRatio > 2 : null,
      detail: `前 20 日均量的 ${volume(item.volumeRatio)}` },
    { label: '同業同步走強', ok: hasFiniteNumber(item.peerCount) ? item.peerCount >= 3 : null,
      detail: `${formatNumber(item.peerCount)} 檔同業，門檻 3 檔` },
    { label: '營收年增率改善', ok: item.accelerating, detail: item.revenue.length
      ? item.revenue.map(r => `${formatYearMonth(r.month)}　${formatPercent(r.yoy, 1)}`).join(' ／ ') : '尚無月營收資料' },
  ];
});

const backtest = computed(() => data.value?.backtest);
const historyKey = ref('breakout');
const historyGroup = computed(() => backtest.value?.groups?.find(g => g.key === historyKey.value) ?? backtest.value?.groups?.[0]);
const recent = computed(() => (backtest.value?.recent ?? [])
  .filter(row => row.key === historyGroup.value?.key)
  .sort((a, b) => Number(hasFiniteNumber(b.return60)) - Number(hasFiniteNumber(a.return60))
    || Number(hasFiniteNumber(b.return20)) - Number(hasFiniteNumber(a.return20))));
const adjusted = ref(true);
const stats = computed(() => adjusted.value && historyGroup.value?.adjustedStats ? historyGroup.value.adjustedStats : historyGroup.value?.stats);
const metrics = [
  ['meanReturn', '平均報酬'], ['excessReturn', '較大盤（百分點）'], ['winRate', '上漲比例'], ['medianDrawdown', '回撤中位數'], ['maxDrawdown', '單筆最深回撤'],
];

function volume(value) {
  return hasFiniteNumber(value) ? `${Number(value).toFixed(2)} 倍` : '待查';
}

function tone(value) {
  return value > 0 ? 'ir-text-up' : value < 0 ? 'ir-text-down' : '';
}

function resultText(passed) {
  return passed == null ? '待查' : passed ? '符合' : '未達';
}
</script>

<template>
  <section class="potential" aria-label="潛力股雷達">
    <header class="ir-page-heading">
      <div>
        <h1>潛力股雷達</h1>
        <p v-if="data">已掃描 {{ formatNumber(data.coverage.scanned) }} / {{ formatNumber(data.coverage.total) }} 檔，選一檔查看入選條件與待查證據。</p>
      </div>
      <div v-if="data" class="ir-action-row">
        <span class="ir-badge">{{ stale ? '歷史回看' : '資料日' }} {{ formatDate(data.marketDate) }}</span>
        <button v-if="historyGroup" type="button" class="ir-button" @click="jump(historyPanel)"><ClockIcon />20 / 60 日回測</button>
      </div>
    </header>
    <StatusCard :is-loading="loading" :error-message="error" :has-data="!!data" empty-message="潛力股雷達資料尚未更新。" />
    <button v-if="error" class="ir-button" type="button" @click="loadRadar">重新載入</button>

    <template v-if="data">
      <div class="groups ir-surface" role="group" aria-label="篩選候選股，可重複點選取消">
        <button
          v-for="group in categories" :key="group.key" type="button" :class="group.key"
          :aria-pressed="activeKey === group.key" @click="setGroup(group.key)"
        >
          <component :is="group.icon" aria-hidden="true" />
          <span>{{ group.label }}</span>
          <template v-if="group.key === 'early' && flowPending">
            <strong>—</strong>
            <small>法人資料待補</small>
          </template>
          <template v-else>
          <strong>{{ formatNumber(group.rows.length) }}</strong>
          <small>{{ group.key === 'breakout' ? '其中 ' + confirmed.length + ' 檔通過突破確認' : group.hint }}</small>
          </template>
        </button>
      </div>

      <p v-if="flowPending || marginPending || valuationPending" class="ir-data-note is-warning" role="status">
        <span v-if="flowPending">{{ data.marketDate }} 法人資料尚未齊全，暫不判定提前布局。</span>
        <span v-if="valuationPending || marginPending">{{ [valuationPending && '本益比', marginPending && '融資餘額'].filter(Boolean).join('、') }}待補，相關警戒尚未評估。</span>
      </p>

      <div class="workspace" :class="{ 'no-selection': !selected }">
        <section ref="listPanel" tabindex="-1" class="ir-surface candidates" aria-label="候選股名單">
          <div class="controls">
            <div class="ir-heading-row">
              <h2>{{ active?.label ?? '全部股票' }} <span class="ir-count" aria-live="polite">{{ activeKey === 'early' && flowPending ? '待補' : rows.length + ' 檔' }}</span></h2>
              <button v-if="active || industry || query || hideWarnings" type="button" class="text-button" @click="setGroup('')">顯示全部</button>
              <RouterLink v-else class="text-button" to="/watchlist">明日觀察 <ArrowRightIcon /></RouterLink>
            </div>
            <p v-if="activeKey === 'risk'" class="ir-note">本益比可比對 {{ formatNumber(data.coverage.valuationCount) }} 檔，融資可比對 {{ formatNumber(data.coverage.marginCount) }} 檔。資料不完整時，未觸發警戒仍可能有風險。</p>
            <div class="filters">
              <label>
                <MagnifyingGlassIcon aria-hidden="true" />
                <input v-model="query" type="search" class="ir-input" placeholder="代號、名稱、產業" aria-label="搜尋代號、名稱、產業" />
              </label>
              <select v-model="industry" class="ir-select" aria-label="依產業篩選">
                <option value="">全部產業</option>
                <option v-for="[name, count] in industries" :key="name" :value="name">{{ name }}（{{ count }}）</option>
              </select>
              <select v-model="sort" class="ir-select" aria-label="名單排序">
                <option value="stage">突破確認優先</option>
                <option value="score">已得分優先</option>
                <option value="volumeRatio">量比由高到低</option>
                <option value="return20">20 日漲幅優先</option>
              </select>
            </div>
            <div v-if="activeKey !== 'risk'" class="ir-action-row">
              <label v-if="activeKey === 'breakout'" class="ir-check">
                <input v-model="confirmedOnly" type="checkbox" @change="industry = ''" />
                <span>只看突破確認（{{ confirmed.length }} 檔）</span>
              </label>
              <label class="ir-check">
                <input v-model="hideWarnings" type="checkbox" />
                <span>排除已觸發警戒</span>
              </label>
            </div>
            <p v-if="activeKey === 'breakout'" class="ir-note">放量突破後，還需至少三檔同業走強、營收年增率逐月改善才通過確認。</p>
          </div>
          <table v-if="rows.length" class="ir-table picks">
            <thead>
              <tr>
                <th>股票</th>
                <th class="is-number price">收盤 / 漲跌</th>
                <th class="is-number ratio">量比 / 20 日漲跌</th>
                <th class="signal">狀態 / 警戒</th>
                <th class="is-number">已得 / 待查</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="item in visibleRows" :key="item.code" :class="{ 'is-selected': item.code === selected?.code }"
                @click="selectStock(item)"
              >
                <td>
                  <button type="button" class="pick" :aria-pressed="item.code === selected?.code" @click.stop="selectStock(item)">
                    <span class="ir-stock-code">{{ item.code }} {{ item.name }}</span>
                    <span class="ir-stock-name">{{ item.industryName || '產業待查' }}</span>
                  </button>
                </td>
                <td class="is-number price">{{ formatNumber(item.close) }}<span class="line" :class="tone(item.changePercent)">{{ formatPercent(item.changePercent) }}</span></td>
                <td class="is-number ratio">{{ volume(item.volumeRatio) }}<span class="line" :class="tone(item.return20)">{{ formatPercent(item.return20) }}</span></td>
                <td class="signal">
                  <strong :class="{ 'ir-text-brand': item.confirmed }">{{ stage(item) }}</strong>
                  <span v-if="item.risks.length" class="line warning"><ExclamationTriangleIcon />{{ item.risks.length }} 項警戒</span>
                  <span v-else-if="item.riskGaps?.length" class="ir-cell-note">部分警戒待查</span>
                  <span v-else class="ir-cell-note">{{ item.early && item.breakout ? '亦符合提前布局' : '未觸發警戒' }}</span>
                </td>
                <td class="is-number"><strong>{{ item.score }} 分</strong><span class="ir-cell-note">{{ item.pendingPoints ? '待查 ' + item.pendingPoints : '已查完' }}</span></td>
              </tr>
            </tbody>
          </table>
          <div v-else class="ir-empty">
            <strong v-if="activeKey === 'early' && flowPending">等待完整的近十日法人買賣超</strong>
            <strong v-else>{{ query || industry ? '找不到符合搜尋條件的股票' : '這個交易日沒有符合條件的股票' }}</strong>
            <span v-if="active">可切換分類，或查看全部股票。</span>
          </div>
          <footer class="pagination">
            <span>同一檔可符合多組條件。</span>
            <div v-if="pageCount > 1" class="ir-action-row">
              <button type="button" aria-label="上一頁" :disabled="!page" class="ir-icon-button" @click="turnPage(-1)"><ChevronLeftIcon /></button>
              <span>{{ page + 1 }} / {{ pageCount }}</span>
              <button type="button" aria-label="下一頁" :disabled="page + 1 >= pageCount" class="ir-icon-button" @click="turnPage(1)"><ChevronRightIcon /></button>
            </div>
          </footer>
        </section>

        <aside v-if="selected" ref="detailPanel" tabindex="-1" class="ir-surface ir-section detail" aria-label="個股條件與評分">
          <div class="ir-heading-row">
            <div>
              <h2>{{ selected.code }} {{ selected.name }}</h2>
              <p class="ir-note">{{ selected.industryName || '產業待查' }} · {{ stage(selected) }} · 收盤 {{ formatNumber(selected.close) }}</p>
            </div>
            <button type="button" class="text-button return" @click="jump(listPanel)">回名單</button>
          </div>
          <div class="ir-action-row">
            <button type="button" class="ir-button is-primary" :aria-pressed="isWatched(selected.code)" @click="toggleWatch(selected.code)">
              <StarIcon :style="{ fill: isWatched(selected.code) ? 'currentColor' : 'none' }" />{{ isWatched(selected.code) ? '已加入明日觀察' : '加入明日觀察' }}
            </button>
            <RouterLink class="ir-button" :to="createStockRoute(selected.code)">查看個股 <ArrowRightIcon /></RouterLink>
          </div>
          <div v-if="selected.risks.length" class="ir-data-note is-warning">
            <ExclamationTriangleIcon class="ir-inline-icon warning" />
            <div><strong>過熱警戒</strong><p v-for="risk in selected.risks" :key="risk">{{ risk }}</p></div>
          </div>
          <p v-if="selected.riskGaps?.length" class="ir-note">{{ selected.riskGaps.join('、') }}缺少可比較的數值，未評估該項警戒。</p>
          <section class="score">
            <div class="ir-heading-row">
              <h3>已得 <strong>{{ selected.score }}</strong> / 100 分</h3>
              <span class="ir-badge">{{ selected.grade }}</span>
            </div>
            <div class="bar" aria-hidden="true">
              <i :style="{ width: selected.score + '%' }"/><i :style="{ width: selected.pendingPoints + '%' }"/>
            </div>
            <p class="ir-note">待查 {{ selected.pendingPoints }} 分 · 未達 {{ 100 - selected.pendingPoints - selected.score }} 分</p>
          </section>
          <section>
            <h3>研究評分與查證來源</h3>
            <p v-if="selected.pendingPoints" class="ir-note">待查證 · {{ selected.factors.filter(f => f.points == null).map(f => f.label).join('、') }}。公告標題僅供查證，請核對交易角色與金額。</p>
            <div v-for="factor in selected.factors" :key="factor.key" class="factor">
              <strong>{{ factor.label }}</strong>
              <span>
                {{ factor.detail }}
                <a v-if="/^https?:\/\//i.test(factor.url)" :href="factor.url" target="_blank" rel="noopener noreferrer">
                  {{ factor.source || '查看來源' }}<ArrowTopRightOnSquareIcon />
                </a>
                <span v-else-if="factor.source"> · {{ factor.source }}</span>
                <span v-if="factor.date"> · {{ formatDate(factor.date) }}</span>
              </span>
              <strong :class="factor.points == null ? 'pending' : factor.points ? 'ir-text-brand' : ''">
                {{ factor.points ?? '待查' }} / {{ factor.max }}
              </strong>
            </div>
          </section>
          <PotentialEvidence :item="selected" :market-date="data.marketDate" />
          <details>
            <summary>提前布局條件 <span>{{ selected.earlyChecks.filter(check => check.passed === true).length }} / {{ selected.earlyChecks.length }} 項</span></summary>
            <div v-for="check in selected.earlyChecks" :key="check.label" class="check">
              <div><strong>{{ check.label }}</strong><p>{{ check.detail }}</p></div>
              <span :class="{ 'ir-text-brand': check.passed }">{{ resultText(check.passed) }}</span>
            </div>
          </details>
          <details open>
            <summary>突破確認條件 <span>{{ confirmation.filter(check => check.ok).length }} / 4 項</span></summary>
            <div v-for="check in confirmation" :key="check.label" class="check">
              <div><strong>{{ check.label }}</strong><p>{{ check.detail }}</p></div>
              <span :class="{ 'ir-text-brand': check.ok }">{{ resultText(check.ok) }}</span>
            </div>
          </details>
          <section>
            <h3>盤後紀錄中的首次訊號</h3>
            <p v-if="!selected.timeline.length" class="ir-note">尚在累積這檔股票的訊號紀錄。</p>
            <p v-for="event in selected.timeline" :key="event.label" class="event"><time>{{ formatDate(event.date) }}</time>{{ event.label }}</p>
          </section>
          <button type="button" class="ir-button return" @click="jump(listPanel)">回候選名單</button>
        </aside>

        <section ref="historyPanel" tabindex="-1" class="ir-surface ir-section history" aria-label="歷史回測與研究方法">
          <h2>20 / 60 日回測</h2>
          <template v-if="historyGroup">
            <p class="ir-note">各組分開計算。85 分組只看當時留存的正式評分，不含個人補充。</p>
            <div class="ir-tabs" role="group" aria-label="回測組別">
              <button
                v-for="group in backtest.groups" :key="group.key" type="button" class="ir-tab"
                :aria-pressed="historyGroup.key === group.key" :class="{ 'is-active': historyGroup.key === group.key }"
                @click="historyKey = group.key"
              >{{ group.label }}</button>
            </div>
            <p class="ir-note">
              <strong v-if="historyGroup.startDate">{{ formatDate(historyGroup.startDate) }} 至 {{ formatDate(backtest.endDate) }}</strong>
              <strong v-else>等待首次盤後快照</strong>
              · {{ historyGroup.description }}
            </p>
            <label v-if="historyGroup.adjustedStats" class="ir-check">
              <input v-model="adjusted" type="checkbox" /> 還原持有期間的除權息
            </label>
            <p v-else class="ir-note">目前只提供原始收盤價績效。</p>
            <p v-if="adjusted && historyGroup.adjustedStats" class="ir-note">績效按官方除權息參考價還原。單筆明細與加權指數仍為原始值，另行分割、減資可能影響結果。</p>
            <table class="ir-table results">
              <thead>
                <tr><th>觀察期間</th><th v-for="stat in stats" :key="stat.days" class="is-number">{{ stat.days }} 交易日</th></tr>
              </thead>
              <tbody>
                <tr><td>有效樣本</td><td v-for="stat in stats" :key="stat.days" class="is-number">{{ formatNumber(stat.count) }} 筆</td></tr>
                <tr v-for="[key, label] in metrics" :key="key">
                  <td>{{ label }}</td>
                  <td v-for="stat in stats" :key="stat.days" class="is-number" :class="key === 'winRate' ? '' : tone(stat[key])">{{ key === 'excessReturn' ? formatPriceDelta(stat[key]) : formatPercent(stat[key]) }}</td>
                </tr>
                <tr>
                  <td>未滿期 / 缺報價</td>
                  <td v-for="stat in stats" :key="stat.days" class="is-number">{{ formatNumber(stat.pending) }} / {{ formatNumber(stat.missing) }}</td>
                </tr>
              </tbody>
            </table>
            <p class="ir-note">訊號出現後，從下一交易日收盤起算。最深回撤取每筆觀察期內從高點到後續低點的最大跌幅，再列出其中最深的一筆。無有效樣本時以「-」表示。</p>
            <details v-if="recent.length">
              <summary>{{ historyGroup.label }}樣本明細 <span>{{ recent.length }} 筆</span></summary>
              <div class="sample-list">
                <table class="ir-table results">
                  <thead><tr><th>股票 / 訊號日</th><th class="is-number">20 日</th><th class="is-number">60 日</th><th class="is-number">最大回撤</th></tr></thead>
                  <tbody>
                    <tr v-for="row in recent" :key="row.date + row.code">
                      <td>
                        <RouterLink :to="createStockRoute(row.code)">{{ row.code }} {{ row.name }}</RouterLink>
                        <span class="ir-cell-note">{{ formatDate(row.date) }}</span>
                        <span v-if="row.source === 'reconstructed'" class="ir-cell-note">歷史重建</span>
                        <span v-else-if="row.source === 'snapshot'" class="ir-cell-note">盤後快照</span>
                      </td>
                      <td class="is-number" :class="tone(row.return20)">{{ formatPercent(row.return20) }}</td>
                      <td class="is-number" :class="tone(row.return60)">{{ formatPercent(row.return60) }}</td>
                      <td class="is-number">{{ formatPercent(row.maxDrawdown) }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p class="ir-note">僅列部分樣本，優先顯示已有 60 日、20 日報酬的紀錄。單筆回撤按該筆最長已滿期的區間計算。</p>
            </details>
            <details>
              <summary>回測方法與限制</summary>
              <p v-for="note in backtest.notes" :key="note" class="ir-note">{{ note }}</p>
            </details>
          </template>
          <p v-else class="ir-note">尚無回測資料。</p>
          <details>
            <summary>評分規則與資料範圍</summary>
            <p class="ir-note">85 分以上優先研究，75～84 分等待量價確認，65～74 分持續觀察，未滿 65 分暫時跳過。待查項目可能改變分級時，先標為「待補資料」。完整配分與門檻仍待驗證。</p>
            <p class="ir-note">預設排序先看突破確認。同階段先列營收資料齊全且最新年增率為正，或有訂單佐證的個股，再優先列出未觸發警戒者。風險不抵銷分數。</p>
            <p class="ir-note">營收資料 {{ formatNumber(data.coverage.revenueCount) }} 檔 · 法人資料 {{ formatNumber(data.coverage.institutionalCount) }} 檔（{{ formatDate(data.coverage.institutionalDate) }}）</p>
            <p v-for="note in data.notes" :key="note" class="ir-note">{{ note }}</p>
          </details>
        </section>
      </div>
    </template>
  </section>
</template>

<style scoped>
.potential,
.workspace,
.controls,
.detail,
.history {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
}

.potential {
  --radar-warning: #99540c;
  font-variant-numeric: tabular-nums;
}
html[data-theme="dark"] .potential { --radar-warning: #ffc15c; }

h2, h3, p { margin: 0; }
h2 { font-size: 1.06rem; }
h3 { font-size: .9rem; }
.warning { color: var(--radar-warning); }
.potential :focus-visible { outline: 2px solid var(--ir-brand); outline-offset: 2px; }
.potential [tabindex="-1"] { scroll-margin-top: 130px; outline: none; }
.potential button:disabled { cursor: default; opacity: .4; }
.potential .return { display: none; }

.groups {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  overflow: hidden;
}

.groups button {
  display: grid;
  grid-template-columns: auto 1fr auto;
  align-items: center;
  gap: 3px 10px;
  padding: 15px;
  color: var(--ir-text);
  border: 0;
  border-right: 1px solid var(--ir-line);
  background: transparent;
  text-align: left;
  font-size: .92rem;
  font-weight: 800;
  cursor: pointer;
}

.groups button:last-child { border-right: 0; }
.groups button:hover, .groups button[aria-pressed="true"] { background: var(--ir-row-hover); }
.groups button[aria-pressed="true"] { box-shadow: inset 0 -3px var(--ir-brand); }
.groups button:focus-visible { outline-offset: -3px; }
.groups svg { width: 22px; color: var(--ir-brand); }
.groups .risk svg { color: var(--radar-warning); }
.groups strong { grid-row: span 2; font-size: 1.6rem; line-height: 1; }
.groups small { grid-column: 2; color: var(--ir-soft); font-size: .73rem; font-weight: 500; }

.workspace {
  grid-template-columns: minmax(0, 1.55fr) minmax(390px, 1fr);
  grid-template-rows: auto 1fr;
  align-items: start;
}

.detail { grid-column: 2; grid-row: 1 / span 2; }
.history { gap: 10px; grid-column: 1; }
.no-selection .history { grid-column: 2; }
.candidates { overflow: hidden; }
.controls { padding: 14px; gap: 10px; }
.filters { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr) minmax(140px, 1fr); gap: 8px; }
.filters label { position: relative; }
.filters svg { position: absolute; top: 11px; left: 11px; width: 18px; color: var(--ir-soft); }
.filters input { padding-left: 36px; }
.filters select { min-width: 0; text-overflow: ellipsis; }
.text-button, .pick {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: none;
  padding: 0;
  background: none;
  font-size: .81rem;
  color: var(--ir-brand);
  font-weight: 700;
  cursor: pointer;
}
.text-button svg { width: 15px; }
.text-button:hover, .sample-list a:hover { text-decoration: underline; }
.pick { display: block; width: 100%; text-align: left; }
.pick .ir-stock-name { font-weight: 500; }
.ir-table { min-width: 0; }
.ir-table th { background: var(--ir-surface-muted); }
.picks th:first-child { width: 26%; }
.picks th:last-child { width: 16%; }
.picks th.ratio { width: 21%; }
.picks th.signal { padding-left: 18px; }
.picks td.signal { padding-left: 18px; }
.picks th:first-child, .picks td:first-child { padding-left: 14px; }
.picks th:last-child, .picks td:last-child { padding-right: 14px; }
.picks tbody tr { cursor: pointer; }
.picks td { height: 68px; }
.line { display: block; margin-top: 2px; font-size: .75rem; }
.line svg { width: 14px; margin-right: 3px; vertical-align: -2px; }
.pagination, .check {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: .76rem;
  color: var(--ir-soft);
}
.pagination { padding: 10px 14px; flex-wrap: wrap; }

.detail .ir-action-row > * { flex: 1 0 auto; }
.detail .ir-data-note strong { color: var(--radar-warning); }
.score { padding: 10px 12px; background: var(--ir-surface-muted); border-radius: 6px; }
.score strong { font-size: 1.45rem; color: var(--ir-brand); }
.bar { display: flex; height: 7px; margin: 6px 0; border-radius: 4px; overflow: hidden; background: var(--ir-line); }
.bar i:first-child { background: var(--ir-brand); }
.bar i + i { background: repeating-linear-gradient(120deg, transparent 0 3px, var(--ir-soft) 3px 5px); opacity: .6; }
.factor {
  display: grid;
  grid-template-columns: 4.5rem minmax(0, 1fr) 3.85rem;
  align-items: start;
  gap: 6px;
  padding: 9px 0;
  border-bottom: 1px solid var(--ir-line);
  font-size: .78rem;
}
.factor:last-child { border-bottom: none; padding-bottom: 0; }
.factor > span { color: var(--ir-soft); overflow-wrap: anywhere; line-height: 1.5; }
.factor a, .sample-list a { color: var(--ir-brand); }
.factor a { text-decoration: underline; text-underline-offset: 2px; }
.factor svg { width: 13px; vertical-align: -1px; }
.factor strong:last-child { text-align: right; }
.pending { color: var(--ir-soft); }
details { border-top: 1px solid var(--ir-line); padding-top: 9px; min-width: 0; }
summary { cursor: pointer; font-weight: 800; font-size: .86rem; }
summary::marker { color: var(--ir-brand); }
summary span { color: var(--ir-soft); font-size: .77rem; margin-left: 6px; }
.check { margin-top: 9px; align-items: flex-start; }
.check strong { color: var(--ir-text); }
.check > span { flex-shrink: 0; font-weight: 700; }
.event { display: flex; align-items: baseline; gap: 12px; margin-top: 4px; font-size: .78rem; }
.event time { color: var(--ir-soft); }
.results th, .results td { padding: 8px 10px; }
.history > .results th:first-child { width: 42%; }
.history details p { margin-top: 8px; }
.history .ir-tabs { flex-wrap: wrap; overflow: visible; }
.sample-list { margin-top: 10px; max-height: 350px; overflow: auto; }
.sample-list th { position: sticky; top: 0; background: var(--ir-surface-strong); }

@media (max-width: 1160px) {
  .picks th, .picks td { padding-inline: 6px; }
  .picks th.signal, .picks td.signal { padding-left: 9px; }
  .groups button { padding: 12px; gap: 2px 6px; }
  .groups small { grid-column: 1 / 3; }
}

@media (max-width: 1040px) {
  .workspace { grid-template-columns: minmax(0,1fr); grid-template-rows: auto; }
  .detail, .no-selection .history { grid-column: 1; grid-row: auto; }
  .potential .return { display: inline-flex; }
}

@media (max-width: 820px) {
  .groups { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .groups button:nth-child(2) { border-right: none; }
  .groups button:nth-child(-n+2) { border-bottom: 1px solid var(--ir-line); }
  .potential .ir-page-heading { gap: 9px; }
}

@media (max-width: 630px) {
  .potential, .workspace { gap: 10px; }
  .controls, .pagination { padding: 10px; }
  .filters { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
  .filters label { grid-column: 1 / -1; }
  .groups button { font-size: .82rem; padding: 10px; }
  .groups strong { font-size: 1.2rem; grid-row: auto; }
  .groups small { grid-column: 1 / -1; font-size: .69rem; }
  .groups svg { width: 16px; }
  .picks .ratio { display: none; }
  .picks th:first-child, .picks td:first-child { width: 31%; padding-left: 9px; }
  .picks th:last-child, .picks td:last-child { width: 21%; padding-right: 9px; }
  .picks th.signal, .picks td.signal { width: 26%; }
  .picks td, .picks th, .results td, .results th { padding-inline: 4px; }
  .picks td, .pick, .results td { font-size: .76rem; }
  .picks th, .picks .ir-cell-note, .picks .line { font-size: .69rem; }
  .factor { grid-template-columns: minmax(0, 1fr) auto; gap: 3px; }
  .factor > span { grid-column: 1 / -1; grid-row: 2; }
  .history .ir-tab { padding-inline: 8px; }
  .sample-list th:first-child { width: 33%; }
}

@media (max-width: 410px) {
  .groups button { padding: 9px 7px; font-size: .77rem; gap: 3px; }
  .groups svg { display: none; }
  .groups strong { justify-self: end; }
  .history .ir-tab { padding-inline: 5px; font-size: .76rem; }
  .picks th.signal, .picks td.signal { padding-left: 6px; }
}

@media (max-width: 359px) {
  .picks .price { display: none; }
  .picks th:first-child, .picks td:first-child { width: 40%; }
  .picks th.signal, .picks td.signal { width: 35%; }
  .picks th:last-child, .picks td:last-child { width: 25%; }
}
</style>
