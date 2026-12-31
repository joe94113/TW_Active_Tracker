import { shallowRef } from 'vue';
import { reviewFactors, validEvidence } from '../lib/potentialScore.js';

const key = 'tw-active-tracker.potential-evidence.v1';
function load() {
  try {
    const value = JSON.parse(window.localStorage.getItem(key) ?? '{}');
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // Local storage may be disabled.
  }
  return {};
}

const records = shallowRef(load());

function applyEvidence(item, marketDate) {
  const reviews = records.value[item.code];
  return reviews ? reviewFactors(item, Object.values(reviews), marketDate, true) : item;
}

function getRecord(code, field) {
  return records.value[code]?.[field];
}

function saveRecord(code, field, record, marketDate) {
  if (record && (!validEvidence(record, marketDate) || record.key !== field)) return false;
  const next = { ...records.value, [code]: { ...records.value[code] } };
  if (record) next[code][field] = record;
  else delete next[code][field];
  if (!Object.keys(next[code]).length) delete next[code];
  try {
    window.localStorage.setItem(key, JSON.stringify(next));
    records.value = next;
    return true;
  } catch {
    return false;
  }
}

export function usePotentialEvidence() {
  return { applyEvidence, getRecord, saveRecord };
}
