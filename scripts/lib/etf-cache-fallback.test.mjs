import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('ETF provider failure selects the two latest eligible dates across checkout and deployment', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'etf-cache-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const code = '00400A';
  const stock = (disclosureDate, shares) => ({ code, disclosureDate, holdings: [{ code: '2330', shares, weight: 5 }] });
  const cache = path.join(dir, 'public', 'data', 'etfs', code);
  await mkdir(cache, { recursive: true });
  const put = (file, data) => writeFile(path.join(cache, file + '.json'), JSON.stringify(data));
  const get = async file => JSON.parse(await readFile(path.join(cache, file + '.json'), 'utf8'));
  const cwd = process.cwd();
  const originalFetch = globalThis.fetch;
  const deployed = {};
  let updateSingleEtf;
  try {
    // The updater binds its output directory and transport at module load.
    process.chdir(dir);
    globalThis.fetch = async url => Response.json(deployed[path.basename(new URL(url).pathname)] ?? null);
    ({ updateSingleEtf } = await import('../update-data.mjs?cache-fixture'));
  } finally {
    process.chdir(cwd);
    globalThis.fetch = originalFetch;
  }
  const refresh = () => updateSingleEtf({ code, provider: 'unavailable' });
  await put('latest', stock('2025-12-30', 100));
  await put('previous', stock('2025-12-07', 50));
  deployed['latest.json'] = stock('2025-12-07', 50);
  deployed['previous.json'] = stock('2025-12-04', 45);
  const first = await refresh();
  assert.equal(first.snapshot.sourceHealth.source, 'checkout-cache');
  assert.equal(first.snapshot.sourceHealth.dataDate, '2025-12-30');
  assert.equal((await get('previous')).disclosureDate, '2025-12-07');
  assert.equal(first.diff.increased[0].sharesDelta, 50);

  deployed['latest.json'] = stock('2025-12-31', 150);
  deployed['previous.json'] = stock('2025-12-29', 70);
  const second = await refresh();
  assert.equal(second.snapshot.sourceHealth.source, 'deployed-cache');
  assert.equal(second.snapshot.sourceHealth.dataDate, '2025-12-31');
  assert.equal((await get('previous')).disclosureDate, '2025-12-30');

  await put('latest', stock('2999-01-01', 200));
  deployed['latest.json'] = { ...stock('2025-12-31', 300), code: '00995A' };
  const third = await refresh();
  assert.equal(third.snapshot.sourceHealth.source, 'checkout-cache');
  assert.equal(third.snapshot.sourceHealth.dataDate, '2025-12-30');
  assert.equal((await get('previous')).disclosureDate, '2025-12-29');
});
