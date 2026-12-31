<script setup>
import { computed, ref, watch } from 'vue';
import { researchFields, validEvidence } from '../lib/potentialScore';
import { usePotentialEvidence } from '../composables/usePotentialEvidence';

const props = defineProps({
  item: { type: Object, required: true },
  marketDate: { type: String, required: true },
});
const { getRecord, saveRecord } = usePotentialEvidence();
const field = ref('trend');
const saved = computed(() => getRecord(props.item.code, field.value));
const draft = ref({});
const status = ref('');
const earliest = computed(() => new Date(Date.parse(props.marketDate) - 180 * 86400000).toISOString().slice(0, 10));

watch([() => props.item.code, field, saved], () => {
  status.value = '';
  draft.value = {
    key: field.value,
    date: props.marketDate,
    detail: '',
    url: '',
    supported: null,
    ...saved.value,
  };
}, { immediate: true, flush: 'sync' });

function persist(remove) {
  const data = remove ? null : { ...draft.value };
  if (data && !validEvidence(data, props.marketDate)) {
    status.value = '請確認日期、查證結論及有效的來源網址。';
    return;
  }
  const ok = saveRecord(props.item.code, field.value, data, props.marketDate);
  status.value = ok ? (remove ? '已移除個人查證，恢復網站評分。' : '已儲存，評分已更新。') : '無法儲存，請檢查瀏覽器的儲存權限。';
}
</script>

<template>
  <details class="evidence">
    <summary>補充我的查證紀錄</summary>
    <form :key="item.code" @submit.prevent="persist(false)">
      <p>只存於這個瀏覽器，影響個人評分，不列入網站回測。來源超過 180 天需重新查證。</p>
      <label>查證項目
        <select v-model="field">
          <option v-for="(spec, key) in researchFields" :key="key" :value="key">{{ spec.label }}（{{ spec.max }} 分）{{ getRecord(item.code, key) ? ' · 有紀錄' : '' }}</option>
        </select>
      </label>
      <p>{{ researchFields[field].hint }}</p>
      <a href="https://mops.twse.com.tw/mops/" target="_blank" rel="noopener noreferrer">到公開資訊觀測站查詢 {{ item.code }} {{ item.name }} 的公告</a>
      <p v-if="saved && !validEvidence(saved, marketDate)">這筆查證不在資料日的有效範圍內，未列入計分。</p>
      <label>來源公布日<input v-model="draft.date" type="date" :min="earliest" :max="marketDate" required /></label>
      <label>來源網址<input v-model.trim="draft.url" type="url" placeholder="https://" maxlength="2048" required /></label>
      <label>查證摘要<textarea v-model.trim="draft.detail" rows="2" maxlength="180" required /></label>
      <label>查證結論
        <select v-model="draft.supported" required>
          <option disabled :value="null">選擇結論</option>
          <option :value="true">有證據支持（取得 {{ researchFields[field].max }} 分）</option>
          <option :value="false">已確認不符合（0 分）</option>
        </select>
      </label>
      <div>
        <button type="submit" class="ir-button is-primary">儲存查證</button>
        <button v-if="saved" type="button" class="ir-button" @click="persist(true)">移除紀錄</button>
      </div>
      <p v-if="status" role="status">{{ status }}</p>
    </form>
  </details>
</template>

<style scoped>
.evidence { font-size: .85rem; color: var(--ir-text); min-width: 0; }
summary { color: var(--ir-brand); font-weight: 700; cursor: pointer; padding-block: 10px; }
form, label { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; }
form { gap: 12px; padding: 12px; background: var(--ir-surface-muted); border-radius: 8px; }
form p { margin: 0; line-height: 1.6; color: var(--ir-soft); }
form a { color: var(--ir-brand); text-decoration: underline; text-underline-offset: 2px; }
form div { display: flex; gap: 6px; flex-wrap: wrap; }
input, select, textarea {
  min-width: 0; width: 100%; font: inherit; padding: 8px;
  color: var(--ir-text); background: var(--ir-surface-strong);
  border: 1px solid var(--ir-line-strong); border-radius: 6px;
}
</style>
