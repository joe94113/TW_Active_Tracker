import { REQUIRED_FUTURES_IDENTITIES, getFuturesInstitutionIssues } from './futures-quality.mjs';

const CONTRACTS = {
  MXF: '小型臺指期貨',
  TMF: '微型臺指期貨',
};

// The OpenAPI and the website's MS950 download use the same Chinese headings.
const FIELDS = [
  ['交易多方口數', 'TradingVolume(Long)', '多方交易口數'],
  ['交易多方契約金額', 'TradingValue(Long)(Thousands)', '多方交易契約金額(千元)'],
  ['交易空方口數', 'TradingVolume(Short)', '空方交易口數'],
  ['交易空方契約金額', 'TradingValue(Short)(Thousands)', '空方交易契約金額(千元)'],
  ['交易淨口數', 'TradingVolume(Net)', '多空交易口數淨額'],
  ['交易淨契約金額', 'TradingValue(Net)(Thousands)', '多空交易契約金額淨額(千元)'],
  ['未平倉多方口數', 'OpenInterest(Long)', '多方未平倉口數'],
  ['未平倉多方契約金額', 'ContractValueofOpenInterest(Long)(Thousands)', '多方未平倉契約金額(千元)'],
  ['未平倉空方口數', 'OpenInterest(Short)', '空方未平倉口數'],
  ['未平倉空方契約金額', 'ContractValueofOpenInterest(Short)(Thousands)', '空方未平倉契約金額(千元)'],
  ['未平倉淨口數', 'OpenInterest(Net)', '多空未平倉口數淨額'],
  ['未平倉淨契約金額', 'ContractValueofOpenInterest(Net)(Thousands)', '多空未平倉契約金額淨額(千元)'],
];

function decode(input) {
  if (typeof input === 'string') return input.trim();
  if (!ArrayBuffer.isView(input) && !(input instanceof ArrayBuffer)) throw new Error('TAIFEX 資料格式不符');
  const raw = input instanceof ArrayBuffer ? new Uint8Array(input) : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  const bytes = raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf ? raw.subarray(3) : raw;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
  } catch {
    return new TextDecoder('big5', { fatal: true }).decode(bytes).trim();
  }
}

function csvRows(text) {
  const records = [];
  let row = [];
  let value = '';
  let quoted = false;
  for (let i = 0; i <= text.length; i++) {
    const char = text[i] ?? '\n';
    if (char === '"') {
      if (quoted && text[i + 1] === '"') {
        value += '"';
        i++;
      } else {
        quoted = !quoted;
      }
    } else if (!quoted && (char === ',' || char === '\n' || char === '\r')) {
      row.push(value.trim());
      value = '';
      if (char !== ',') {
        if (row.some(Boolean)) records.push(row);
        row = [];
      }
    } else {
      value += char;
    }
  }
  if (quoted) throw new Error('TAIFEX CSV 雙引號未閉合');
  const headers = records.shift();
  if (!headers?.some((key) => ['Date', '日期', '交易日期'].includes(key))) {
    throw new Error('TAIFEX CSV 缺少日期欄位');
  }
  return records.map((cells) => {
    if (cells.length !== headers.length) throw new Error('TAIFEX CSV 欄位數不符');
    return Object.fromEntries(headers.map((key, index) => [key, cells[index]]));
  });
}

function dateOf(value) {
  const match = /^(\d{4})([-/]?)(\d{2})\2(\d{2})$/.exec(String(value ?? '').trim());
  if (!match) return null;
  const iso = [match[1], match[3], match[4]].join('-');
  return Number.isFinite(Date.parse(iso)) && new Date(iso).toISOString().startsWith(iso) ? iso : null;
}

function integer(value) {
  const text = String(value ?? '').trim().replace('−', '-');
  if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(text)) return null;
  const parsed = Number(text.replaceAll(',', ''));
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function institution(row, code, identity) {
  const result = { 身份別: identity };
  for (const [key, english, chinese] of FIELDS) {
    result[key] = integer(row[english] ?? row[chinese] ?? row[key]);
  }
  // Only contract counts balance exactly. TAIFEX reports values rounded to thousands.
  for (const type of ['交易', '未平倉']) {
    const long = result[type + '多方口數'];
    const short = result[type + '空方口數'];
    const net = result[type + '淨口數'];
    if (long === null || short === null || net === null || long < 0 || short < 0) {
      throw new Error(`${code} ${identity} ${type}口數缺漏或無效`);
    }
    if (long - short !== net) throw new Error(`${code} ${identity} ${type}淨口數與多空差額不符`);
  }
  return result;
}

function contractsFor(rows) {
  return Object.entries(CONTRACTS).map(([code, name]) => {
    const items = new Map();
    for (const row of rows) {
      const contract = String(row.ContractCode ?? row.商品名稱 ?? row.契約名稱 ?? row.商品代碼 ?? '').trim().replace('台', '臺');
      if (contract !== name && contract !== code && !(code === 'MXF' && contract === 'MTX')) continue;
      const raw = String(row.Item ?? row.身份別 ?? row.身分別 ?? '').trim();
      const identity = raw === '外資及陸資' ? '外資' : raw;
      if (!REQUIRED_FUTURES_IDENTITIES.includes(identity)) continue;
      if (items.has(identity)) throw new Error(`${code} ${identity} 資料重複`);
      items.set(identity, institution(row, code, identity));
    }
    const institutions = REQUIRED_FUTURES_IDENTITIES.map((identity) => {
      if (!items.has(identity)) throw new Error(`${code} 缺少${identity}`);
      return items.get(identity);
    });
    const contract = { 商品代碼: code, 契約名稱: name, 法人資料: institutions };
    const issues = getFuturesInstitutionIssues(contract);
    if (issues.length) throw new Error(code + ' ' + issues.join('、'));
    return contract;
  });
}

export function parseTaifexInstitutions(bufferOrString, maxDate = null) {
  const text = decode(bufferOrString);
  if (!text || text.startsWith('<')) throw new Error('TAIFEX 法人報表為空或回傳 HTML');
  const format = /^[{\[]/.test(text) ? 'json' : 'csv';
  const data = format === 'json' ? JSON.parse(text) : csvRows(text);
  const rows = Array.isArray(data) ? data : data?.data;
  if (!Array.isArray(rows) || !rows.length) throw new Error('TAIFEX 法人報表缺少資料列');
  const limit = dateOf(maxDate);
  if (maxDate != null && !limit) throw new Error('TAIFEX 查詢日期無效');
  const days = new Map();
  for (const row of rows) {
    const date = dateOf(row?.Date ?? row?.日期 ?? row?.交易日期);
    if (!date || (limit && date > limit)) continue;
    if (!days.has(date)) days.set(date, []);
    days.get(date).push(row);
  }
  const dates = [...days.keys()].sort().reverse();
  if (!dates.length) throw new Error(`TAIFEX 沒有符合查詢日期的資料 ${limit ?? ''}`.trim());
  let latestIssue;
  for (const date of dates) {
    try {
      return {
        資料日期: date,
        契約列表: contractsFor(days.get(date)),
        source: 'taifex-openapi',
        fallbackFromDate: date === dates[0] ? null : dates[0],
        format,
      };
    } catch (error) {
      latestIssue ??= error.message;
    }
  }
  throw new Error(`TAIFEX ${dates[0]} 三大法人期貨資料不完整，${latestIssue}`);
}
