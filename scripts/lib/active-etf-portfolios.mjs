import { normalizeSnapshotDate } from './etf-snapshot-policy.mjs';
import { fetchCathayDividend, validDividendPortfolio } from './high-dividend-etfs.mjs';

const yuanta = 'yuanta-pcf-valuation';
const cathay = 'cathay-dated-stock-list';
const parseDate = value => normalizeSnapshotDate(String(value ?? '').replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3'));
const amount = value => Number(String(value ?? '').replaceAll(',', '').trim() || NaN);

export function hasDatedPortfolio(etf) {
  return (etf.provider === 'yuanta' && etf.code === '00990A') ||
    (etf.provider === 'cathay' && etf.code === '00400A');
}

function validAssets(snapshot) {
  const { aum, units, nav } = snapshot;
  return [aum, units, nav].every(value => Number.isFinite(value) && value > 0)
    && Math.abs(aum / units - nav) <= 0.011;
}

function validYuanta(snapshot) {
  const { holdings, stockValue, pcfDate, disclosureDate } = snapshot;
  if (!pcfDate || normalizeSnapshotDate(pcfDate) !== pcfDate || pcfDate < disclosureDate
    || !Number.isFinite(stockValue) || stockValue <= 0 || holdings.length < 15
    || new Set(holdings.map(row => row?.code)).size !== holdings.length
    || !holdings.every(row => /^[A-Z0-9][A-Z0-9./-]*(?: [A-Z]{2,3})?$/.test(row?.code)
      && row.name && Number.isSafeInteger(row.shares) && row.shares > 0
      && Number.isFinite(row.weight) && row.weight >= 0 && row.weight <= 100)) return false;
  // Published weights are rounded individually to two decimals.
  return Math.abs(holdings.reduce((n, row) => n + row.weight, 0) - stockValue / snapshot.aum * 100)
    <= holdings.length * 0.005 + 0.01;
}

// Reject earlier snapshots that used a PCF effective date or index weights
// without share counts. A guessed date shift would fail around holidays.
export function usableDatedPortfolio(etf, snapshot, today) {
  if (!snapshot || !hasDatedPortfolio(etf) || snapshot.code !== etf.code
    || !snapshot.disclosureDate || normalizeSnapshotDate(snapshot.disclosureDate) !== snapshot.disclosureDate
    || snapshot.valuationDate !== snapshot.disclosureDate || snapshot.disclosureDate > today
    || !Array.isArray(snapshot.holdings) || snapshot.holdingsCount !== snapshot.holdings.length
    || !validAssets(snapshot)) return false;
  if (etf.provider === 'yuanta') return snapshot.retrievalTransport === yuanta && validYuanta(snapshot);
  return snapshot.retrievalTransport === cathay && validDividendPortfolio(snapshot, today);
}

function verified(etf, data, today) {
  const snapshot = { ...data, code: etf.code, valuationDate: data.disclosureDate, holdingsCount: data.holdings.length };
  if (!usableDatedPortfolio(etf, snapshot, today)) throw new Error(etf.code + ' 持股日、淨值或明細不完整');
  return snapshot;
}

export function previousWeekday(date) {
  const day = new Date(date + 'T00:00:00.000Z');
  do { day.setUTCDate(day.getUTCDate() - 1); } while ([0, 6].includes(day.getUTCDay()));
  return day.toISOString().slice(0, 10);
}

export async function getYuantaPortfolio(etf, today, get, before = null) {
  const params = new URLSearchParams({
    APIType: 'ETFAPI', CompanyName: 'YUANTAFUNDS', PageName: '/tradeInfo/pcf/' + etf.code,
    DeviceId: 'null', FuncId: 'PCF/Daily', ticker: etf.code,
  });
  // The site's "ndate" parameter echoes closed-market dates with the latest
  // positions. Use its PCF date picker and independently check the NAV date.
  let date = before ? previousWeekday(before.pcfDate) : null;
  for (let attempt = 0; attempt < 12; attempt++) {
    if (date) params.set('date', date.replaceAll('-', ''));
    const data = await get('https://etfapi.yuantaetfs.com/ectranslation/api/bridge?' + params);
    if (date && data?.PCF === null && data.FundWeights === null) {
      date = previousWeekday(date);
      continue;
    }
    const { PCF: pcf, FundWeights: weights } = data ?? {};
    const pcfDate = parseDate(pcf?.anndate);
    const disclosureDate = parseDate(pcf?.trandate);
    if (!pcf || pcf.markcd !== etf.code || !pcfDate || !disclosureDate || (date && pcfDate !== date)
      || !Array.isArray(weights?.StockWeights) || !pcf.fundid || weights.Summary?.code !== pcf.fundid
      || weights.Summary.fundsize !== pcf.totalav || (before && disclosureDate > before.disclosureDate)) {
      throw new Error('元大基金代號、資產或持股日不符');
    }
    if (before && disclosureDate === before.disclosureDate) {
      date = previousWeekday(date);
      continue;
    }
    return verified(etf, {
      disclosureDate, pcfDate, retrievalTransport: yuanta, stockValue: weights.Summary.stkvalues,
      aum: pcf.totalav, nav: pcf.nav, units: pcf.osunit,
      holdings: weights.StockWeights.map(row => ({
        code: row.code?.trim(), name: (row.name || row.ename)?.trim(), shares: row.qty, weight: row.weights,
      })),
    }, today);
  }
  throw new Error('元大前期投資組合查無資料');
}

export async function getCathayPortfolio(etf, today, get, before = null) {
  if (etf.code !== '00400A' || etf.providerConfig?.fundCode !== 'EA') throw new Error('國泰基金代號不符');
  const date = before ? previousWeekday(before.disclosureDate) : today;
  let assets;
  const result = await fetchCathayDividend(etf.code, date, async url => {
    const response = await get(url);
    if (response?.result?.preDate) assets = response.result;
    return response;
  });
  return verified(etf, {
    disclosureDate: result.disclosureDate, holdings: result.holdings, retrievalTransport: cathay,
    aum: amount(assets?.fundNav), nav: amount(assets?.fundPerNav), units: amount(assets?.fundOutstandingShares),
  }, today);
}
