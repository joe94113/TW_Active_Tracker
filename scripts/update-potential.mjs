import { readFile, writeFile, rename } from 'node:fs/promises';
import { assemblePotentialRadar, closedBenchmark } from './lib/potential-pipeline.mjs';
import { updatePotentialContext } from './lib/potential-context.mjs';
import { updatePotentialSources } from './lib/potential-sources.mjs';

async function read(file) {
  try {
    return JSON.parse(await readFile('public/data/' + file + '.json', 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function save(part, data) {
  const filename = 'public/data/radar/potential' + part + '.json';
  await writeFile(filename + '.tmp', JSON.stringify(data) + '\n');
  await rename(filename + '.tmp', filename);
}

const dashboard = await read('dashboard');
let cache = await read('radar/potential-sources');
const benchmark = closedBenchmark(dashboard.市場總覽, cache?.benchmark);
const marketDate = dashboard.市場總覽.盤後資料日期;
const generatedAt = dashboard.generatedAt;
const dates = benchmark.map(row => row.date);
const stockList = await read('stocks/search');
const history = await read('radar/potential-history');
let context = await read('radar/potential-context');
if (!marketDate || dates.at(-1) !== marketDate) throw new Error('等盤後指數與市場日期一致再重建');
if (process.argv.includes('--refresh')) {
  const { fetchRecentInstitutionalTrading } = await import('./update-data.mjs');
  const backfill = dates.slice(20).some(date => !context?.flowHistory?.[date]);
  const days = await fetchRecentInstitutionalTrading(new Map(), backfill ? dates.length : 10, marketDate);
  context = await updatePotentialContext({ dates, days, existing: context });
  cache = await updatePotentialSources({ marketDate, tradingDates: dates, existing: cache, generatedAt });
  cache.benchmark = benchmark;
}
if (cache?.marketDate !== marketDate) throw new Error('快取與市場日期不同，請使用 npm run potential:update -- --refresh');
const newsList = (await Promise.all(stockList.filter(s => s.hasLocalDetail).map(s => read('stocks/news/' + s.code)))).filter(Boolean);
const result = await assemblePotentialRadar({ cache, context, history, benchmark, stockList, newsList, generatedAt });
if (process.argv.includes('--refresh')) {
  await save('-sources', cache);
  await save('-context', context);
}
await save('-history', result.history);
await save('', result.radar);
console.log(marketDate, result.radar.coverage);
for (const key of ['early', 'breakout', 'accelerating', 'confirmed']) {
  console.log(key, result.radar.items.filter(i => i[key]).length);
}
