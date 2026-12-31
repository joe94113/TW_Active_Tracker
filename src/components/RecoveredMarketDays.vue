<script setup>
import { formatNumber } from '../lib/formatters';
defineProps({ history: Object });
</script>

<template>
  <section v-if="history?.gaps?.missing?.length" class="recovered-market panel">
    <p>缺少 {{ history.gaps.missing.length }} 個交易日的原始排行。連續比較從 {{ history.gaps.consecutiveFrom }} 起算。</p>
    <details v-if="history.marketSessions?.length">
    <summary>查看補回的 {{ history.marketSessions.length }} 日上市量價</summary>
    <p>依證交所月報補回加權指數與成交資料。這些日期缺少原始選股或題材排行，已排除於排行比較。</p>
    <div class="table-wrap">
      <table class="ir-table">
        <thead><tr><th>交易日</th><th>加權指數</th><th>成交量（萬張）</th><th>成交金額（億元）</th></tr></thead>
        <tbody>
          <tr v-for="row in history.marketSessions" :key="row.date">
            <td><a class="code-link" target="_blank" rel="noopener noreferrer" :href="'https://www.twse.com.tw/rwd/zh/afterTrading/FMTQIK?response=html&date=' + row.date.replaceAll('-', '')">{{ row.date }}</a></td>
            <td>{{ formatNumber(row.index) }}</td>
            <td>{{ formatNumber(row.shares / 1e7) }}</td>
            <td>{{ formatNumber(row.turnover / 1e8) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    </details>
  </section>
</template>

<style scoped>
.recovered-market { width:100%; max-width:100%; min-width:0; margin:8px 0 12px; font-size:.85rem; }
details { min-width:0; }
summary { color:var(--ir-brand); font-weight:700; cursor:pointer; }
p { color:var(--ir-soft); margin:6px 0; }
td,th { text-align:right; white-space:nowrap; }
td:first-child,th:first-child { text-align:left; }
.table-wrap { overflow:auto; max-height:300px; }
</style>
