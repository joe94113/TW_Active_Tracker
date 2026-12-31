import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getCathayPortfolio, getYuantaPortfolio, usableDatedPortfolio } from './active-etf-portfolios.mjs';

const yuanta = { code: '00990A', provider: 'yuanta' };
const cathay = { code: '00400A', provider: 'cathay', providerConfig: { fundCode: 'EA' } };
const today = '2025-12-31';
const date = '2025-12-30';
const prior = '2025-12-29';

function yuantaData(trandate = '20251230', anndate = '20260105') {
  return {
    PCF: { markcd: '00990A', trandate, anndate, fundid: '1254', totalav: 1000000, osunit: 100000, nav: 10 },
    FundWeights: {
      Summary: { code: '1254', fundsize: 1000000, stkvalues: 960000 },
      StockWeights: Array.from({ length: 20 }, (_, i) => ({
        code: i === 0 ? 'MSFT US' : String(2000 + i), name: 'stock' + i, weights: 4.8, qty: 3000,
      })),
    },
  };
}

function cathayData(url, shares = '2,000') {
  const params = new URL(url).searchParams;
  assert.equal(params.get('FundCode'), 'EA');
  const day = params.get('SearchDate');
  if (url.includes('GetETFAssets')) return {
    success: true, result: { preDate: day < date ? prior : date, fundNav: '1,000,000', fundOutstandingShares: '100,000', fundPerNav: '10' },
  };
  assert.ok(url.includes('GetETFDetailStockList'));
  assert.ok(day === date || day === prior);
  return {
    success: true,
    result: Array.from({ length: 20 }, (_, i) => ({
      stockCode: String(2000 + i), stockName: 'stock' + i, volumn: day === prior || i ? '1,000' : shares, weights: '4.80',
    })),
  };
}

test('元大申贖日可跨年，持股採淨值日，按公告日向前跳過休市與相同持股日', async () => {
  const latest = await getYuantaPortfolio(yuanta, today, async () => yuantaData());
  assert.equal(latest.disclosureDate, date);
  assert.equal(latest.pcfDate, '2026-01-05');
  assert.equal(latest.holdings[0].code, 'MSFT US');
  const requests = [];
  const previous = await getYuantaPortfolio(yuanta, today, async url => {
    const params = new URL(url).searchParams;
    assert.equal(params.has('ndate'), false);
    const announced = params.get('date');
    requests.push(announced);
    if (announced === '20260101') return { PCF: null, FundWeights: null };
    return yuantaData(announced === '20260102' ? '20251230' : '20251229', announced);
  }, latest);
  assert.deepEqual(requests, ['20260102', '20260101', '20251231']);
  assert.equal(previous.disclosureDate, prior);
  assert.equal(usableDatedPortfolio(yuanta, { ...latest, disclosureDate: latest.pcfDate }, today), false);
  assert.equal(usableDatedPortfolio(yuanta, { ...latest, retrievalTransport: undefined }, today), false);
});

test('元大拒收未來淨值日、未核對公告日、重複代號、錯基金和截斷明細', async () => {
  const source = yuantaData();
  const latest = await getYuantaPortfolio(yuanta, today, async () => source);
  await assert.rejects(getYuantaPortfolio(yuanta, prior, async () => source));
  await assert.rejects(getYuantaPortfolio(yuanta, today, async () => source, latest));
  for (const mutate of [
    data => { data.PCF.markcd = '0056'; },
    data => { data.PCF.trandate = '20250229'; },
    data => { data.FundWeights.StockWeights[1].code = 'MSFT US'; },
    data => { data.FundWeights.StockWeights.pop(); },
  ]) {
    const data = yuantaData();
    mutate(data);
    await assert.rejects(getYuantaPortfolio(yuanta, today, async () => data));
  }
});

test('國泰使用資產日與有股數的明細，權重版快取無法參與異動', async () => {
  const latest = await getCathayPortfolio(cathay, today, cathayData);
  const previous = await getCathayPortfolio(cathay, today, cathayData, latest);
  assert.equal(latest.disclosureDate, date);
  assert.equal(previous.disclosureDate, prior);
  assert.equal(latest.holdings[0].shares, 2000);
  await assert.rejects(getCathayPortfolio(cathay, today, url => cathayData(url, null)));
  await assert.rejects(getCathayPortfolio({ ...cathay, providerConfig: { fundCode: 'CN' } }, today, cathayData));
  latest.holdings[0].shares = null;
  assert.equal(usableDatedPortfolio(cathay, latest, today), false);
});

test('同日刷新保留實際前期，舊格式快取不能覆蓋，斷線僅採有股數的兩期', async t => {
  const work = await mkdtemp(path.join(tmpdir(), 'dated-active-etf-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const dir = path.join(work, 'public/data/etfs', cathay.code);
  await mkdir(dir, { recursive: true });
  const old = { code: cathay.code, disclosureDate: today, holdings: [{ code: '2000', name: 'stock0', shares: null, weight: 4.8 }] };
  await writeFile(path.join(dir, 'latest.json'), JSON.stringify(old));
  const cwd = process.cwd();
  const original = globalThis.fetch;
  let available = true;
  let shares = '2,000';
  let updateSingleEtf;
  try {
    process.chdir(work);
    globalThis.fetch = async url => Response.json(String(url).includes('cwapi.cathaysite.com.tw')
      ? available ? cathayData(url, shares) : { success: false }
      : old);
    ({ updateSingleEtf } = await import('../update-data.mjs?dated-active-fixture'));
  } finally {
    process.chdir(cwd);
    globalThis.fetch = original;
  }
  const first = await updateSingleEtf(cathay);
  assert.equal(first.snapshot.disclosureDate, date);
  assert.equal(first.diff.fromDisclosureDate, prior);
  assert.equal(first.diff.increased[0].sharesDelta, 1000);
  shares = '2,500';
  const second = await updateSingleEtf(cathay);
  assert.equal(second.diff.fromDisclosureDate, prior);
  assert.equal(second.diff.increased[0].sharesDelta, 1500);
  available = false;
  const fallback = await updateSingleEtf(cathay);
  assert.equal(fallback.snapshot.sourceHealth.source, 'checkout-cache');
  assert.equal(fallback.diff.increased[0].sharesDelta, 1500);
  assert.equal(JSON.parse(await readFile(path.join(dir, 'previous.json'), 'utf8')).disclosureDate, prior);
});
