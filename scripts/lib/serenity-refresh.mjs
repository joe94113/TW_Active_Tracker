const summaryPath = 'data/influencers/serenity/summary.json';
const taipeiDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' });

function latestPost(payload) {
  if (!Array.isArray(payload?.recentPosts)) return NaN;
  return Math.max(...payload.recentPosts.map(post => Date.parse(post?.createdAt)));
}

export function usableSerenity(payload) {
  return payload?.source?.status === 'ready'
    && Number.isFinite(Date.parse(payload.generatedAt))
    && Number.isFinite(latestPost(payload))
    && Array.isArray(payload.timeframes?.quarter?.stocks)
    && payload.timeframes.quarter.stocks.length > 0
    && (payload.source.type !== 'trackserenity-public-feed' || Number.isFinite(Date.parse(payload.source.upstreamUpdatedAt)));
}

export function acceptSerenity(next, previous) {
  if (!usableSerenity(next)) return false;
  if (!usableSerenity(previous)) return true;
  if (Date.parse(next.generatedAt) < Date.parse(previous.generatedAt) || latestPost(next) < latestPost(previous)) return false;
  if (next.source.type === 'trackserenity-public-feed'
    && previous.performanceRows?.some(row => Number.isFinite(row.currentPrice))
    && !next.performanceRows?.some(row => Number.isFinite(row.currentPrice))) return false;
  const priorTime = Date.parse(previous.source.upstreamUpdatedAt);
  return !Number.isFinite(priorTime) || !next.source.upstreamUpdatedAt || Date.parse(next.source.upstreamUpdatedAt) >= priorTime;
}

async function loadPublicFeed() {
  const { buildTrackSerenityPayload } = await import('../fetch-serenity-radar.mjs');
  return buildTrackSerenityPayload();
}

export async function refreshSerenityIfNeeded({ read, write, generatedAt, load = loadPublicFeed }) {
  try {
    const cached = await read(summaryPath);
    const prior = usableSerenity(cached) ? cached : null;
    const now = new Date(generatedAt);
    const lastAttempt = prior?.lastRefreshAttemptAt ?? prior?.generatedAt;
    if (prior && taipeiDay.format(new Date(lastAttempt)) === taipeiDay.format(now)) {
      await write(prior);
      return 'cached';
    }

    let next;
    try {
      next = await load();
    } catch (error) {
      console.warn('[Serenity] 公開來源暫時無法更新', error.message);
    }
    if (acceptSerenity(next, prior)) {
      await write(next);
      return 'updated';
    }
    if (prior) {
      // Preserve the successful retrieval time even if this day's refresh failed.
      await write({ ...prior, lastRefreshAttemptAt: now.toISOString() });
      console.warn('[Serenity] 新資料缺漏或日期倒退，沿用先前快照。');
      return 'stale';
    }
  } catch (error) {
    console.warn('[Serenity] 保留現有檔案', error.message);
  }
  return 'unavailable';
}
