import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchCtbcSnapshot } from '../update-data.mjs';

const today = '2026-12-31';
const etf = {
  code: '00995A',
  provider: 'ctbc',
  sourceUrl: 'https://www.ctbcinvestments.com.tw/CTWEB/Content/ETF/pcd.aspx?ETF_ID=00995A',
};
const holding = '<tr><td>2330</td><td>台積電</td><td>145,000.00</td><td>9.37</td></tr>';

function fixture({ code = etf.code, date = '2026/12/30', rows = holding } = {}) {
  return `
    <span id="Label_ETFNM">ETF基金(股票代號 : ${code})</span>
    <span id="Label_AUM01">${date}</span>
    <span id="Label_AUM02">3,361,315,369</span>
    <span id="Label_AUM03">291,035,000</span>
    <span id="Label_AUM04">11.55</span>
    <table id="Table_STOCK" rules="all">
      <tr><th>股票代碼</th><th>股票名稱</th><th>股數</th><th>權重(%)</th></tr>
      ${rows}
    </table>
    <table id="Table_OTHER"><tr><td>現金</td><td>TWD</td><td>150,926,748</td><td>4.49</td></tr></table>`;
}

test('CTBC prefers the official PCF, preserves genuine holdings and excludes the cash table', async () => {
  const snapshot = await fetchCtbcSnapshot(etf, {
    today,
    fetchDirectHtml: async url => {
      assert.equal(url, etf.sourceUrl);
      return fixture();
    },
    fetchReaderHtml: () => assert.fail('Reader is unnecessary for valid data'),
  });
  assert.equal(snapshot.retrievalTransport, 'pcf');
  assert.equal(snapshot.disclosureDate, '2026-12-30');
  assert.equal(snapshot.aum, 3361315369);
  assert.equal(snapshot.units, 291035000);
  assert.equal(snapshot.nav, 11.55);
  assert.deepEqual(snapshot.holdings, [{ code: '2330', name: '台積電', shares: 145000, weight: 9.37 }]);
});

test('CTBC retries the same source through Reader after network failure and preserves US symbols', async () => {
  const fund = { ...etf, code: '00983A', sourceUrl: etf.sourceUrl.replace(etf.code, '00983A') };
  const snapshot = await fetchCtbcSnapshot(fund, {
    today,
    fetchDirectHtml: async () => { throw new Error('socket closed'); },
    fetchReaderHtml: async url => {
      assert.equal(url, fund.sourceUrl);
      return fixture({ code: fund.code, rows: holding.replace('2330', 'SHOP US').replace('台積電', 'Shopify') });
    },
  });
  assert.equal(snapshot.retrievalTransport, 'reader-proxy');
  assert.equal(snapshot.sourceUrl, fund.sourceUrl);
  assert.equal(snapshot.holdings[0].code, 'SHOP US');
});

test('CTBC validates the date and identity before accepting either transport', async () => {
  const recovered = await fetchCtbcSnapshot(etf, {
    today,
    fetchDirectHtml: async () => fixture({ code: '00983A' }),
    fetchReaderHtml: async () => fixture(),
  });
  assert.equal(recovered.retrievalTransport, 'reader-proxy');

  for (const [invalid, expected] of [
    [fixture({ code: '00983A' }), /基金代號不符/],
    [fixture({ code: '' }), /基金代號不符/],
    [fixture({ date: '2026/02/30' }), /有效資料日期/],
    [fixture({ date: '2027/01/01' }), /未來日期/],
    [fixture({ rows: '' }), /持股解析失敗/],
    [fixture({ rows: holding + holding }), /代號重複/],
    [fixture().replace('11.55', '--'), /資產數值缺漏/],
  ]) {
    await assert.rejects(fetchCtbcSnapshot(etf, {
      today,
      fetchDirectHtml: async () => { throw new Error('socket closed'); },
      fetchReaderHtml: async () => invalid,
    }), expected);
  }
});
