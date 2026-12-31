import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTaifexInstitutions } from './taifex-institutions.mjs';

const chinese = [
  '日期', '商品名稱', '身份別',
  '多方交易口數', '多方交易契約金額(千元)', '空方交易口數', '空方交易契約金額(千元)',
  '多空交易口數淨額', '多空交易契約金額淨額(千元)',
  '多方未平倉口數', '多方未平倉契約金額(千元)', '空方未平倉口數', '空方未平倉契約金額(千元)',
  '多空未平倉口數淨額', '多空未平倉契約金額淨額(千元)',
];
const english = [
  'Date', 'ContractCode', 'Item',
  ...['Long', 'Short', 'Net'].flatMap((side) => [
    `TradingVolume(${side})`, `TradingValue(${side})(Thousands)`,
  ]),
  ...['Long', 'Short', 'Net'].flatMap((side) => [
    `OpenInterest(${side})`, `ContractValueofOpenInterest(${side})(Thousands)`,
  ]),
];

// Same fields as the 2026-12-30 OpenAPI and futContractsDateDown releases.
const rows = [
  ['小型臺指期貨', '自營商', 4214, 8211420, 4684, 9135812, -470, -924393, 982, 1933411, 8984, 17614229, -8002, -15680818],
  ['小型臺指期貨', '投信', 0, 0, 0, 0, 0, 0, 106, 207707, 135, 264533, -29, -56826],
  ['小型臺指期貨', '外資及陸資', 90089, 175310924, 91064, 177237228, -975, -1926304, 3707, 7264102, 4299, 8432837, -592, -1168735],
  ['微型臺指期貨', '自營商', 13015, 5077283, 13186, 5142959, -171, -65676, 2148, 844763, 29871, 11725866, -27723, -10881103],
  ['微型臺指期貨', '投信', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  ['微型臺指期貨', '外資及陸資', 149449, 58166831, 156202, 60797571, -6753, -2630740, 11050, 4330495, 938, 367647, 10112, 3962848],
];

function records(date = '20261230', columns = english) {
  return rows.map((row) => Object.fromEntries(columns.map((key, idx) => [key, idx ? String(row[idx - 1]) : date])));
}

test('parses English and Chinese JSON, retaining zeros, rounded monetary amounts and identity order', () => {
  const result = parseTaifexInstitutions(JSON.stringify(records().reverse()));
  assert.equal(result.format, 'json');
  assert.equal(result.source, 'taifex-openapi');
  assert.equal(result.資料日期, '2026-12-30');
  assert.equal(result.fallbackFromDate, null);
  const [mxf, tmf] = result.契約列表;
  assert.deepEqual(mxf.法人資料.map((v) => v.身份別), ['自營商', '投信', '外資']);
  assert.deepEqual(mxf.法人資料.map((v) => v.未平倉淨口數), [-8002, -29, -592]);
  assert.deepEqual(tmf.法人資料.map((v) => v.未平倉淨口數), [-27723, 0, 10112]);
  assert.equal(mxf.法人資料[0].交易淨契約金額, -924393);
  assert.equal(tmf.法人資料[2].未平倉淨契約金額, 3962848);
  const chineseData = { data: records('2026/12/30', chinese) };
  assert.deepEqual(parseTaifexInstitutions(Buffer.from(JSON.stringify(chineseData))), result);
});

test('accepts BOM-prefixed Chinese CSV, quoted thousands and escaped quotes', () => {
  const quote = (v) => '"' + String(v).replaceAll('"', '""') + '"';
  const lines = [chinese, ...rows.map((row) => [20261230, ...row]), [20261230, '其他"商品', ...rows[0].slice(1)]];
  lines[1][13] = '-8,002';
  const csv = '\uFEFF' + lines.map((row) => row.map(quote).join(',')).join('\r\n') + '\r\n';
  const result = parseTaifexInstitutions(new TextEncoder().encode(csv).buffer);
  assert.equal(result.format, 'csv');
  assert.deepEqual(result.契約列表, parseTaifexInstitutions(JSON.stringify(records())).契約列表);
});

test('decodes Big5 data without depending on a Content-Type header', () => {
  // Encoded names from the MS950 download, alongside the English column aliases.
  const names = {
    小型臺指期貨: 'a470abacbb4fabfcb4c1b366',
    微型臺指期貨: 'b74cabacbb4fabfcb4c1b366',
    自營商: 'a6dbc0e7b0d3',
    投信: 'a7ebab48',
    外資及陸資: 'a57eb8eaa4ceb3b0b8ea',
  };
  const big5 = Buffer.concat([
    Buffer.from(english.join(',') + '\r\n'),
    ...rows.flatMap(([name, identity, ...values]) => [
      Buffer.from('2026/12/30,'), Buffer.from(names[name], 'hex'), Buffer.from(','),
      Buffer.from(names[identity], 'hex'), Buffer.from(',' + values.join(',') + '\r\n'),
    ]),
  ]);
  const expected = parseTaifexInstitutions(JSON.stringify(records())).契約列表;
  assert.deepEqual(parseTaifexInstitutions(big5).契約列表, expected);
  assert.deepEqual(parseTaifexInstitutions(Buffer.concat([Buffer.from('\uFEFF'), big5])).契約列表, expected);
});

test('selects the newest complete eligible date without merging contracts across dates', () => {
  const prior = records('2026-12-29');
  const partial = records().slice(0, 5);
  const newer = records('2026-12-31');
  const input = JSON.stringify([...prior, ...newer, ...partial]);
  const result = parseTaifexInstitutions(input, '2026-12-30');
  assert.equal(result.資料日期, '2026-12-29');
  assert.equal(result.fallbackFromDate, '2026-12-30');
  assert.equal(parseTaifexInstitutions(input, '20261231').資料日期, '2026-12-31');
  assert.throws(() => parseTaifexInstitutions(input, '2026-12-28'), /查詢日期/);
  assert.throws(() => parseTaifexInstitutions(JSON.stringify([...prior.slice(3), ...partial])), /TMF 缺少外資/);
});

test('rejects missing or malformed quantities, duplicates, invalid net positions and non-data responses', () => {
  for (const bad of ['--', '', null, '1.1', '0*', '1,23', undefined]) {
    const sample = records();
    sample[4]['OpenInterest(Short)'] = bad;
    assert.throws(() => parseTaifexInstitutions(JSON.stringify(sample)), /TMF 投信 未平倉口數/);
  }
  for (const key of ['OpenInterest(Net)', 'TradingVolume(Net)']) {
    const sample = records();
    sample[0][key] = '1';
    assert.throws(() => parseTaifexInstitutions(JSON.stringify(sample)), /MXF 自營商 .*多空差額/);
  }
  assert.throws(() => parseTaifexInstitutions(JSON.stringify([...records(), records()[1]])), /資料重複/);
  assert.throws(() => parseTaifexInstitutions(JSON.stringify(records('20260230'))), /查詢日期/);
  assert.throws(() => parseTaifexInstitutions('<html>503</html>'), /HTML/);
  assert.throws(() => parseTaifexInstitutions('日期,商品名稱\n"20261230,MXF'), /雙引號/);
  assert.throws(() => parseTaifexInstitutions('日期,商品名稱\n20261230,MXF,0'), /欄位數/);
});

test('reject preliminary OI placeholders and use the last published complete pair', () => {
  const early = records('20261231');
  for (const row of early) for (const key of ['Long','Short','Net']) row['OpenInterest(' + key + ')'] = '0';
  assert.throws(() => parseTaifexInstitutions(JSON.stringify(early)), /未平倉多空方均為零/);
  const result = parseTaifexInstitutions(JSON.stringify([...records(), ...early]));
  assert.equal(result.資料日期, '2026-12-30');
  assert.equal(result.fallbackFromDate, '2026-12-31');
  assert.equal(result.契約列表[1].法人資料[1].未平倉淨口數, 0);
});
