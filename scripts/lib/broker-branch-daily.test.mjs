import assert from 'node:assert/strict';
import test from 'node:test';
import { parseBranchDay, assembleBranchDay, refreshBrokerBranchDay } from './broker-branch-daily.mjs';
import { mergeBrokerBranchHistory } from './broker-branch-history.mjs';

const date = '2026-12-30';
const branch = { bno: '8440', name: '摩根大通' };
const fetchedAt = '2026-12-31T06:14:00Z';
const closes = price => ({ twse: [['2330', 2100, 2200, 2090, price, 10000, 20000000]] });
const days = { [date]: closes(2175), '2026-12-31': closes(2150) };

function html({ start = '2026/12/30', end = start, title = start, bno = '8440', net = '-46' } = {}) {
  const fields = ['股票', '績效', '總損益(仟)', '已實現', '未實現', '買賣超', '買張', '賣張', '均價', '均買', '均賣', '現價'];
  const values = ['<a href="?no=2330&bno=' + bno + '">台積電</a>', '-0.34%', '-10,748', '-11203', '455.5',
    net, '1,413', '1,460', '2163.6', '2167.6', '2159.7', '2150'];
  return `<input value="${start}" id="CPHB1_bt1_tbxStartDate"><input value="${end}" id="CPHB1_bt1_tbxEndDate">
    <h3>券商獲利排行 - ${title}</h3><table id="CPHB1_bt1_g">
    <tr>${fields.map(v => '<th>' + v + '</th>').join('')}</tr>
    <tr align="center">${values.map(v => '<td>' + v + '</td>').join('')}</tr></table>`;
}

test('單日分點保留來源的四捨五入淨張數，現價與績效不可回填舊收盤', () => {
  const page = parseBranchDay(html(), branch, '2026-12-31', fetchedAt);
  assert.deepEqual(page.rows[0], { code: '2330', name: '台積電', buyLots: 1413000, sellLots: 1460000, netLots: -46000 });
  const radar = assembleBranchDay({ pages: [page], marketDate: '2026-12-31', days });
  assert.equal(radar.stale, true);
  assert.equal(radar.marketDate, date);
  assert.equal(radar.fetchedAt, fetchedAt);
  assert.equal(radar.recentSellFocus[0].currentPrice, 2175);
  assert.equal(radar.recentSellFocus[0].netLots, -46000);
  assert.equal(radar.summary.recommendedCount, 0);
});

test('排除多日、未來日、錯分點、買賣超異常與無日期報表', () => {
  for (const opts of [{ start: '2026/12/31' }, { end: '2026/12/31' }, { title: '2026/12/29' },
    { bno: '1480' }, { net: '-43' }, { start: '' }]) {
    assert.throws(() => parseBranchDay(html(opts), branch, date, fetchedAt));
  }
});

test('較新的部分交易優先展示，跨日快取不混算，無同日收盤仍保留交易', async () => {
  const page = parseBranchDay(html(), branch, date, fetchedAt);
  const existing = assembleBranchDay({ pages: [page], marketDate: date, days });
  const client = { fetchHiStockHtml: async url => {
    if (url.includes('1480')) return html({ start: '2026/12/31', bno: '1480' });
    throw new Error('unavailable');
  } };
  const newDay = await refreshBrokerBranchDay({ existing, marketDate: '2026-12-31', client, days: { [date]: closes(2175) } });
  assert.equal(newDay.sourceHealth.status, 'partial');
  assert.deepEqual(newDay.topBranches.map(b => b.bno), ['1480']);
  assert.equal(newDay.recentSellFocus[0].netLots, -46000);
  assert.equal(newDay.recentSellFocus[0].currentPrice, null);
  const noSource = await refreshBrokerBranchDay({ existing, marketDate: '2026-12-31', days,
    client: { fetchHiStockHtml: async () => { throw new Error('unavailable'); } } });
  assert.equal(noSource.marketDate, date);
  assert.equal(noSource.fetchedAt, fetchedAt);
  assert.equal(noSource.stale, true);
});

test('勝率只採用已核對的分點日和正確交易日收盤，停牌不順延，樣本不足不補零', () => {
  const page = parseBranchDay(html(), branch, date, fetchedAt);
  page.rows[0].netLots = 1000;
  const radar = assembleBranchDay({ pages: [page], marketDate: date, days });
  const historyDays = { ...days, '2027-01-04': closes(2000), '2027-01-05': {}, '2027-01-06': closes(2222), '2027-01-07': closes(2300) };
  const merge = asOf => mergeBrokerBranchHistory({
    marketDate: date, brokerRadar: radar, asOf, days: historyDays,
    existingHistory: { snapshots: [{ marketDate: '2026-11-03', branches: [{ ...branch, picks: [{ code: '2330', horizons: { 5: { returnPercent: -5 } } }] }] }] },
  });
  const pending = merge('2027-01-06');
  assert.equal(pending.verifiedSnapshotCount, 1);
  assert.equal(pending.branchSummaries[0].horizon5.sampleCount, 0);
  assert.equal(pending.branchSummaries[0].horizon5.winRate, null);
  const complete = merge('2027-01-07');
  assert.equal(complete.branchSummaries[0].horizon3.sampleCount, 0);
  assert.equal(complete.branchSummaries[0].horizon5.sampleCount, 1);
  assert.equal(complete.branchSummaries[0].horizon5.winRate, 100);
});
