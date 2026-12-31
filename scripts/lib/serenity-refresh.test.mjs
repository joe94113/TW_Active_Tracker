import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTrackSerenityPayload } from '../fetch-serenity-radar.mjs';
import { refreshSerenityIfNeeded } from './serenity-refresh.mjs';

const generatedAt = '2026-12-30T16:01:00Z';
const username = process.env.SERENITY_X_USERNAME?.trim() || 'aleabitoreddit';
const sourceTime = '2026-12-29T15:00:00Z';
const prior = {
  generatedAt: '2026-12-30T15:59:00Z',
  source: { status: 'ready', type: 'trackserenity-public-feed', upstreamUpdatedAt: sourceTime },
  timeframes: { quarter: { stocks: [{ symbol: 'TEST' }] } },
  recentPosts: [{ createdAt: sourceTime }],
  performanceRows: [{ symbol: 'TEST', currentPrice: 10 }],
};

test('TrackSerenity excludes reposts and other accounts, retaining the quote batch time', async () => {
  const post = { id: '1', username, createdAt: new Date().toISOString(), cashtags: ['TEST'] };
  const payload = await buildTrackSerenityPayload(async () => ({
    feed: {
      sources: [{ username }],
      tweets: [post, { ...post, id: '2', isRetweet: true }, { ...post, id: '3', username: 'other' }],
      updatedAt: sourceTime,
    },
    performanceRows: [{ symbol: 'TEST', mentionPrice: 20 }],
    quotes: { TEST: { price: null } },
    quotesFetchedAt: generatedAt,
  }));
  assert.deepEqual(payload.recentPosts.map(item => item.id), ['1']);
  assert.equal(payload.source.quotesFetchedAt, generatedAt);
  assert.equal(payload.performanceRows[0].returnSinceMention, null);
});

test('Serenity refreshes once per Taipei date across UTC midnight', async () => {
  let cached = prior;
  let attempts = 0;
  const options = {
    generatedAt,
    read: async () => cached,
    write: async data => { cached = data; },
    load: async () => { attempts++; return { ...prior, generatedAt }; },
  };
  assert.equal(await refreshSerenityIfNeeded(options), 'updated');
  assert.equal(await refreshSerenityIfNeeded({ ...options, generatedAt: '2026-12-31T08:00:00Z' }), 'cached');
  assert.equal(attempts, 1);
});

test('empty, regressed and failed responses retain the last successful feed and its original date', async () => {
  for (const load of [
    async () => ({ ...prior, recentPosts: [] }),
    async () => ({ ...prior, performanceRows: [] }),
    async () => ({ ...prior, source: { ...prior.source, upstreamUpdatedAt: '2026-11-01' } }),
    async () => ({ ...prior, recentPosts: [{ createdAt: '2026-11-02' }] }),
    async () => { throw new Error('timeout'); },
  ]) {
    let written;
    const result = await refreshSerenityIfNeeded({
      generatedAt, read: async () => prior, write: async payload => { written = payload; }, load,
    });
    assert.equal(result, 'stale');
    assert.deepEqual(written, { ...prior, lastRefreshAttemptAt: generatedAt.replace('Z', '.000Z') });
  }
});

test('an unavailable summary does not interrupt the market refresh', async () => {
  const result = await refreshSerenityIfNeeded({
    generatedAt, read: async () => null, write: () => assert.fail('empty summary'), load: async () => null,
  });
  assert.equal(result, 'unavailable');
});
