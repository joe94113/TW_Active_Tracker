import { readFile } from 'node:fs/promises';
import path from 'node:path';

export function splitPotentialSeries({ marketDate, days }) {
  const groups = {};
  const dates = Object.keys(days).filter(date => /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= marketDate).sort().slice(-120);
  for (const date of dates) {
    for (const venue of ['twse', 'tpex']) {
      for (const row of days[date]?.[venue] ?? []) {
        if (!Array.isArray(row)) continue;
        const [id, open, high, low, close, volume, turnover] = row;
        const code = String(id);
        if (!/^[1-9]\d{3}$/.test(code) || ![open, high, low, close].every(n => Number.isFinite(n) && n > 0)) continue;
        if (high < Math.max(open, close) || low > Math.min(open, close)) continue;
        const group = groups[code.slice(0, 2)] ??= { marketDate, byCode: {} };
        const series = group.byCode[code] ??= [];
        if (series.at(-1)?.[0] !== date) series.push([date, open, high, low, close, volume, turnover]);
      }
    }
  }
  return groups;
}

export function potentialSeriesPlugin() {
  let publicDir;
  return {
    name: 'potential-series',
    apply: 'build',
    configResolved(config) { publicDir = config.publicDir; },
    async generateBundle() {
      const cache = JSON.parse(await readFile(path.join(publicDir, 'data/radar/potential-sources.json'), 'utf8'));
      for (const [prefix, group] of Object.entries(splitPotentialSeries(cache))) {
        this.emitFile({ type: 'asset', fileName: `data/radar/series/${prefix}.json`, source: JSON.stringify(group) });
      }
    },
  };
}
