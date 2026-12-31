import { computed, ref } from 'vue';
import { fetchJson, setDataVersion } from '../lib/api';

const manifest = ref(null);
const dashboard = ref(null);
const overlap = ref(null);
const stockList = ref([]);
const stockSearchList = ref([]);
const earningsCalendar = ref(null);
const productEvents = ref(null);
const insiderHoldings = ref(null);
const signalConfidenceStats = ref(null);
const globalMarkets = ref(null);
const isLoading = ref(false);
const errorMessage = ref('');

const compact = ref([]);
const loads = new Map();
let pending = 0;
function once(name, load) {
  if (!loads.has(name)) {
    const request = Promise.resolve().then(load).catch(error => {
      loads.delete(name);
      throw error;
    });
    loads.set(name, request);
  }
  return loads.get(name);
}

async function fetchJsonOptional(path) {
  try {
    return await fetchJson(path);
  } catch (error) {
    console.warn(`[useGlobalData] skip optional data ${path}:`, error?.message ?? error);
    return null;
  }
}

async function loadGlobalData(scope = 'full') {
  pending++;
  isLoading.value = true;
  errorMessage.value = '';
  try {
    const data = await once('manifest', async () => {
      manifest.value = await fetchJson('data/manifest.json');
      setDataVersion(manifest.value.generatedAt);
      return manifest.value;
    });
    const jobs = [
      once('dashboard', async () => {
        dashboard.value = await fetchJson(data.dashboardPath ?? 'data/dashboard.json');
      }),
    ];
    if (scope === 'home' || scope === 'shell') {
      if (!stockSearchList.value.length) jobs.push(once('compact', async () => {
        const list = data.compactSearchPath && await fetchJsonOptional(data.compactSearchPath);
        compact.value = list?.length ? list : await fetchJson(data.stockSearchPath ?? 'data/stocks/search.json');
      }));
    }
    if (scope !== 'shell') jobs.push(once('context', async () => {
      [earningsCalendar.value, productEvents.value, globalMarkets.value] = await Promise.all([
        fetchJsonOptional(data.earningsCalendarPath ?? 'data/calendar/earnings.json'),
        fetchJsonOptional(data.productEventsPath ?? 'data/calendar/product-events.json'),
        fetchJsonOptional(data.globalMarketsPath ?? 'data/markets/global.json'),
      ]);
    }));
    if (scope !== 'shell' && scope !== 'home') jobs.push(once('research', async () => {
      [overlap.value, stockList.value, stockSearchList.value, insiderHoldings.value, signalConfidenceStats.value] = await Promise.all([
        fetchJson(data.overlapPath ?? 'data/etf-overlap.json'),
        fetchJson(data.stockIndexPath ?? 'data/stocks/index.json'),
        fetchJson(data.stockSearchPath ?? 'data/stocks/search.json'),
        fetchJsonOptional(data.insiderHoldingsPath ?? 'data/insider/holdings.json'),
        fetchJsonOptional(data.signalConfidencePath ?? 'data/radar/signal-confidence.json'),
      ]);
    }));
    await Promise.all(jobs);
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '資料讀取失敗';
    throw error;
  } finally {
    pending--;
    isLoading.value = pending > 0;
  }
}

export function useGlobalData() {
  return {
    manifest,
    dashboard,
    overlap,
    isLoading,
    errorMessage,
    loadGlobalData,
    trackedEtfs: computed(() => manifest.value?.trackedEtfs ?? []),
    etfOverviewList: computed(() => manifest.value?.latestOverview ?? []),
    compact,
    stockList: computed(() => stockList.value),
    stockSearchList: computed(() => stockSearchList.value),
    earningsCalendar: computed(() => earningsCalendar.value),
    productEvents: computed(() => productEvents.value),
    insiderHoldings: computed(() => insiderHoldings.value),
    signalConfidenceStats: computed(() => signalConfidenceStats.value),
    globalMarkets: computed(() => globalMarkets.value),
  };
}

export const useGlobalDataState = useGlobalData;
