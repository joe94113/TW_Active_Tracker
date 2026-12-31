import * as XLSX from 'xlsx';
import { normalizeSnapshotDate } from './etf-snapshot-policy.mjs';

const number = (value) => {
  const text = String(value ?? '').trim().replaceAll(',', '').replace(/%$/, '');
  return text ? Number(text) : NaN;
};

export function isFhWorkbook(snapshot) {
  return snapshot?.code === '00991A' && snapshot.retrievalTransport === 'fh-assets-xlsx' &&
    [snapshot.aum, snapshot.units, snapshot.nav].every(v => Number.isFinite(v) && v > 0) &&
    snapshot.holdings?.length >= 20 && snapshot.holdings.every(row => /^\d{4}$/.test(row.code));
}

export function parseFhWorkbook(buffer, requestedDate, code = '00991A') {
  const bytes = Buffer.from(buffer);
  if (bytes.length < 100 && bytes.toString('utf8').includes('查無資料')) return null;
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error('復華未回傳 XLSX');
  const book = XLSX.read(bytes, { type: 'buffer' });
  const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], {
    header: 1, raw: false, defval: null, blankrows: false,
  });
  const date = normalizeSnapshotDate(String(rows[1]?.[0]).match(/\d{4}\/\d{1,2}\/\d{1,2}/)?.[0]);
  if (!String(rows[0]?.[0]).includes(code) || !date || date !== requestedDate) {
    throw new Error('復華資產表代號或日期不符');
  }
  const summary = (label) => {
    const index = rows.findIndex(row => row[0] === label);
    return index < 0 ? NaN : number(rows[index + 1]?.[0]);
  };
  const aum = summary('基金資產淨值');
  const units = summary('基金在外流通單位數');
  const nav = summary('基金每單位淨值');
  if (![aum, units, nav].every(v => Number.isFinite(v) && v > 0) || Math.abs(aum / units - nav) > 0.011) {
    throw new Error('復華資產表淨值資料異常');
  }
  const start = rows.findIndex(row => row[0] === '證券代號' && row[2] === '股數' && row[4]?.includes('權重'));
  if (start < 0) throw new Error('復華資產表未提供股票明細');
  const holdings = [];
  const derivatives = [];
  let futures = false;
  for (const [id, label, quantity, , percent] of rows.slice(start + 1)) {
    if (id === '期貨代號') {
      futures = true;
      continue;
    }
    const code = String(id ?? '').trim();
    const name = String(label ?? '').trim();
    const shares = number(quantity);
    const weight = number(percent);
    if (!code || !name || !Number.isInteger(shares) || !Number.isFinite(weight)) {
      throw new Error('復華資產表明細欄位異常');
    }
    if (futures) {
      derivatives.push({ type: '期貨', code, name, contracts: shares, weight });
    } else {
      if (!/^\d{4}$/.test(code) || shares <= 0 || weight < 0 || weight > 100) throw new Error('復華股票欄位異常');
      holdings.push({ code, name, shares, weight });
    }
  }
  if (holdings.length < 20 || new Set(holdings.map(row => row.code)).size !== holdings.length) {
    throw new Error('復華股票明細不足或重複');
  }
  return { disclosureDate: date, aum, nav, units, holdings, derivatives, retrievalTransport: 'fh-assets-xlsx' };
}

// The public HTML renders only ten stocks and also contains the next PCF date.
// Walk past explicit no-data responses, never past a malformed report or outage.
export async function fetchFhWorkbook(referenceDate, request, previous = false) {
  const day = new Date(referenceDate + 'T00:00:00Z');
  if (previous) day.setUTCDate(day.getUTCDate() - 1);
  for (let i = 0; i < 15; i++, day.setUTCDate(day.getUTCDate() - 1)) {
    if ([0, 6].includes(day.getUTCDay())) continue;
    const date = day.toISOString().slice(0, 10);
    const url = 'https://www.fhtrust.com.tw/api/assetsExcel/ETF23/' + date.replaceAll('-', '');
    const result = parseFhWorkbook(await request(url), date);
    if (result) return { ...result, workbookUrl: url };
  }
  throw new Error('復華近期無可驗證的基金資產表');
}
