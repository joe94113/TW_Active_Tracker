import test from 'node:test';
import assert from 'node:assert/strict';
import { recordSourceChecks, verifiesPcfDateCorrection, recoverMarketDays, mergeStored, markGaps, compactSearch, scanSummary } from './market-audit.mjs';
import { marketStatus, describeSources } from '../../src/lib/marketStatus.js';
import { collectResearch, normalizeRelease, parseAdjustments, backfillReleases } from './official-research.mjs';
import { buildThemeHistoryOverview } from '../../src/lib/themeHistory.js';
import { readFileSync } from 'node:fs';

test('restore both histories and prevent a 5-session comparison across a missing session', () => {
  const dates = ['01','02','03','04','07','08','09'].map(d => '2026-12-' + d);
  const snapshot = (marketDate, v) => ({marketDate, generatedAt:marketDate+'T00:00:00Z', topics:[{slug:'x',score:v}]});
  const local = { snapshots:dates.slice(0,4).map(snapshot) };
  const remote = { snapshots:[snapshot(dates[3],3),snapshot(dates[5],5),snapshot(dates[6],6)] };
  const history = markGaps(mergeStored(local,remote),dates.map(date=>({date})));
  assert.equal(history.snapshots.length,6);
  assert.deepEqual(history.gaps.missing,[dates[4]]);
  assert.equal(history.gaps.consecutiveFrom,dates[5]);
  assert.equal(buildThemeHistoryOverview(history,[{slug:'x',score:6}]).rows[0].deltas[5],null);
});

test('faster home search includes all symbols, keeps risk data, and omits detailed series', () => {
  const rows = compactSearch([{code:'2330',name:'台積電',hasLocalDetail:true,hasMarginSurge:true,sparkline20:[1]},{code:'6669',name:'緯穎'}]);
  assert.equal(rows.length,2);
  assert.equal(rows[0].hasMarginSurge,true);
  assert.equal(rows[0].sparkline20,undefined);
  assert.equal(scanSummary({items:[{confirmed:true},{}]}).confirmed,1);
});

test('stale source or delayed intraday snapshot prevents an all-clear label', () => {
  const marketDate='2026-12-31';
  const now=new Date(marketDate+'T02:00:00Z');
  const m={generatedAt:now.toISOString(), sourceHealth:{market:{status:'healthy',dataDate:'2026-12-30'},brokerBranches:{status:'healthy',dataDate:'2026-11-03'}}};
  assert.equal(marketStatus(m,marketDate,now).isWarning,true);
  assert.match(marketStatus(m,marketDate,now).reason,/11\/03/);
  m.sourceHealth.brokerBranches.dataDate='2026-12-30';
  assert.ok(describeSources(m).every(s=>s.status==='healthy'));
  assert.equal(marketStatus(m,marketDate,now).isWarning,false);
  assert.equal(marketStatus(m,marketDate,new Date(+now+46*60000)).label,'盤中更新延遲');
});

test('only dated official leads survive deduplication, and text matches cannot award points', async () => {
  const row=normalizeRelease({發言日期:'1151209',發言時間:'94218',公司代號:'2330','主旨 ':'董事會通過新廠擴建'},'twse');
  assert.equal(row.time,'09:42:18');
  assert.equal(row.date,'2026-12-09');
  const result=collectResearch([row,row,{...row,date:'2027-01-01'},{...row,date:'2025-01-01'}],'2026-12-31');
  assert.equal(result.length,1);
  assert.equal(result[0].supported,undefined);
  assert.equal(result[0].key,'trend');
  let calls=0;
  const data=await backfillReleases({today:'2026-12-31',stocks:[{code:'1101'},{code:'2330',confirmed:true}],limit:1,request:async (url,opt)=>{
    calls++;
    assert.equal(JSON.parse(opt.body).companyId,'2330');
    return {ok:true,json:async()=>({code:200,result:{data:[['2330','台積電','115/12/09','09:42:18','新廠擴建']]}})};
  }});
  assert.equal(calls,1);
  assert.equal(data.rows.length,1);
  assert.equal(data.scanned['2330'],'2026-12-31');
});

test('dividend reference prices require explicit positive price pairs and matching dates', () => {
  const table={fields:['除權息日期','代號','除權息前收盤價','除權息參考價'],data:[['115/10/01','1122','120','100']]};
  assert.deepEqual(parseAdjustments(table,'tpex','2026-10-01','2026-12-01'),[['1122','2026-10-01',1.2]]);
  table.data[0][3]='0';
  assert.throws(()=>parseAdjustments(table,'tpex','2026-10-01','2026-12-01'));
});

test('scheduled Taipei sessions cover the intraday, final price, institutional and evening windows', () => {
  const yaml=readFileSync(new URL('../../.github/workflows/refresh-data.yml',import.meta.url),'utf8');
  const hours = s => s.split(',').flatMap(item => {
    const [start,end]=item.split('-').map(Number);
    return Array.from({length:(end??start)-start+1},(_,i)=>i+start);
  });
  const slots=[...yaml.matchAll(/- cron: '([\d,]+) ([\d,-]+) \* \* 1-5'/g)].flatMap(([,minutes,raw]) =>
    hours(raw).flatMap(h=>hours(minutes).map(m=>(h+8)*60+m)));
  assert.deepEqual(slots.slice(0,18), Array.from({length:18},(_,i)=>547+i*15));
  for(const slot of [14*60+57,15*60+20,16*60+17,17*60+17,18*60+35,21*60+3]) assert.ok(slots.includes(slot));
  assert.equal(slots.length,new Set(slots).size);
  assert.match(yaml,/if: github.ref == 'refs\/heads\/main' && needs.refresh.outputs.data_changed/);
  assert.match(yaml,/github.event_name == 'schedule' && needs.refresh.outputs.data_changed/);
});

test('fill missing turnover only for known missing sessions without inserting a synthetic selection', async () => {
  const day='2026-12-10';
  const dest={ snapshots:[], gaps:{missing:[day]} };
  await recoverMarketDays([dest],async month=>{
    assert.equal(month,'20261201');
    return [day,'2026-12-09'].map(Date=>({Date, TAIEX:'32,000.23',TradeVolume:'9,000',TradeValue:'90,000'}));
  },d=>d);
  assert.deepEqual(dest.marketSessions,[{date:day,index:32000.23,shares:9000,turnover:90000}]);
  assert.deepEqual(dest.snapshots,[]);
});

test('legacy PCF dates require a matching dated portfolio and can only be corrected once', () => {
  const old = { code: '00990A', disclosureDate: '2026-12-31', aum: 26862402530, nav: 13.68, holdingsCount: 32 };
  const retrievalTransport = 'yuanta-pcf-valuation';
  const prev = { ...old, disclosureDate: '2026-12-29', valuationDate: '2026-12-29', pcfDate: old.disclosureDate, retrievalTransport };
  const next = { code: old.code, disclosureDate: '2026-12-30', sourceHealth: { retrievalTransport, valuationDate: '2026-12-30' } };
  assert.equal(verifiesPcfDateCorrection(old,next,prev),true);
  for (const patch of [{aum:1},{nav:1},{holdingsCount:1},{pcfDate:prev.valuationDate},{valuationDate:old.disclosureDate}]) {
    assert.equal(verifiesPcfDateCorrection(old,next,{...prev,...patch}),false);
  }
  assert.equal(verifiesPcfDateCorrection({...old,sourceHealth:{retrievalTransport}},next,prev),false);
  assert.equal(verifiesPcfDateCorrection(old,next,null),false);
});

test('retain last passing time on a cached response, missing feed or failed refresh', () => {
  const before = '2026-12-30T09:00:00Z', now = '2026-12-31T01:15:00Z';
  const sources = { a: {status:'healthy'}, b:{status:'healthy',cacheHit:true,fetchedAt:before},
    c:{status:'partial'},d:{status:'unavailable'} };
  recordSourceChecks(sources,{ c:{lastSuccessAt:before} },now);
  assert.deepEqual(Object.values(sources).map(s=>s.lastSuccessAt),[now,before,before,null]);
});
