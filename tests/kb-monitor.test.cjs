'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const Catalog = require('../connectors/kb-source.cjs');
const Digest = require('../connectors/kb-digest.cjs');
const Monitor = require('../connectors/kb-monitor.cjs');

const site = 'example.atlassian.net', space = 'LAB', run = 'ab'.repeat(16);
const now = Date.parse('2030-05-06T07:00:00.000Z');
const modified = '2030-04-12T07:23:45.000Z';
const html = '<a href="/one">Open</a>\r\nTest';
const entry = id => ({spaceKey:space, type:'page', id:String(id), title:'Example '+id, lastModified:modified});
const batch = results => ({results, hasMore:false, totalSize:results.length});
const page = e => ({...e, status:'current', body:{format:'html',value:html},
  metadata:{version:{number:3, createdAt:e.lastModified.replace('.000Z','.987Z')}}});
const empty = {revision:0, initialized:false, lastSuccess:null, lastFull:null, source:null, rows:[]};

test('ignore generated local IDs and equivalent mark nesting without hiding actual changes',() => {
  const hash = text => Monitor.bodyDigest(text,Digest.sha256);
  const first = '<p data-local-id="one"><a href="/help"><b>Read</b></a> this</p>';
  const repeat = '<p data-local-id="two"><b><a href="/help">Read</a></b> this</p>';
  assert.equal(hash(first),hash(repeat));
  for (const changed of [repeat.replace('/help','/faq'),repeat.replace('Read','Skip'),
    repeat.replace('this','that'),repeat.replace('</a></b> this','</a> this</b>'),
    repeat.replaceAll('<b>','<s>').replaceAll('</b>','</s>'),
    repeat.replace('<p ','<p id="target" ')])
    assert.notEqual(hash(first),hash(changed));
  assert.notEqual(hash('data-local-id="abc"'),hash('data-local-id="xyz"'));
});

test('macro JSON key order, mark order and rendered XML IDs do not obscure substantive edits',() => {
  function encoded(args) {
    const html = '<div data-parameters="' + JSON.stringify(args).replace(/&/g,'&amp;')
      .replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;') + '"></div>';
    return Monitor.bodyDigest(html,Digest.sha256);
  }
  const bold = {type:'strong'}, link = {type:'link',attrs:{href:'/read?one&two'}};
  const one = {content:[{text:'Read',marks:[bold,link]},{text:'Next'}]};
  const two = {content:[{marks:[link,bold],text:'Read'},{text:'Next'}]};
  const xml = '<ac:structured-macro ac:macro-id="random"><strong><span>Hi</span></strong></ac:structured-macro>';
  const hash = encoded({xml,adf:JSON.stringify(one),style:'dark'});
  const repeat = {style:'dark',adf:JSON.stringify(two),
    xml:'<ac:structured-macro ac:macro-id="other"><span><strong>Hi</strong></span></ac:structured-macro>'};
  assert.equal(hash,encoded(repeat));
  for (const delta of [{style:'light'},{xml:repeat.xml.replace('Hi','Bye')},
    {adf:repeat.adf.replace('/read','/other')},{adf:repeat.adf.replace('Read','Ignore')},
    {adf:JSON.stringify({content:two.content.slice().reverse()})}])
    assert.notEqual(hash,encoded({...repeat,...delta}));
  for (const literal of ['data-parameters="{}"','<div data-parameters="malformed"></div>',
    '<div data-parameters="&#999999999999;"></div>','<p>data-parameters="{  }"</p>'])
    assert.equal(Monitor.bodyDigest(literal,Digest.sha256),Digest.sha256(literal));
});

function fixture(snapshot = empty, entries = [entry(1)]) {
  const calls = [], rows = [], reads = [], delays = [];
  let begin;
  const state = async (op,data) => {
    calls.push(op);
    if (op === 'snapshot') return snapshot;
    assert.equal(data.run,run);
    if (op === 'begin') begin = data;
    if (op === 'stage') {
      rows.push(...data.rows);
      return {staged:rows.length};
    }
    if (op === 'commit') return {status:'committed',run,revision:snapshot.revision+1,
      counts:{visible:rows.length},full:begin.full};
  };
  const options = {site,space,run,now,Catalog,Digest,state,initialize:!snapshot.initialized,
    sleep:async ms => delays.push(ms), search:async () => batch(entries),
    readPage:async args => {
      reads.push(args);
      return page(entries.find(e => e.id === args.contentId));
    }};
  return {invoke:overrides => Monitor.run({...options,...overrides}),calls,rows,reads,delays,
    snapshot:() => ({revision:snapshot.revision+1,initialized:true,source:begin.source,
      rows:rows.map(r => ({...r,misses:0})),lastFull:new Date(now).toISOString(),
      lastSuccess:new Date(now).toISOString()})};
}

test('initial run, then a complete relist with zero body reads for unchanged pages',async () => {
  const initial = fixture();
  const stats = await initial.invoke();
  assert.equal(stats.fetched,1);
  assert.equal(stats.full,true);
  assert.deepEqual(initial.reads,[{cloudId:site, contentId:'1', detail:'full', content_format:'html'}]);
  const prior = initial.snapshot();
  const row = prior.rows[0];
  assert.equal(row.title,Digest.sha256(entry(1).title));
  assert.equal(row.body,Digest.sha256(html.replace('\r\n','\n')));
  assert.doesNotMatch(JSON.stringify(prior),/atlassian|LAB|Example|href|Open/);
  const daily = fixture(prior);
  let lists = 0;
  const next = await daily.invoke({search:async () => { lists++; return batch([entry(1)]); }});
  assert.equal(lists,2);
  assert.equal(next.fetched,0);
  assert.equal(next.reused,1);
  assert.equal(next.full,false);
  assert.deepEqual(daily.rows,initial.rows);
});

test('new, renamed, modified and returned pages are read, independent of list position',async () => {
  const old = fixture(empty,[1,2,3,4].map(entry));
  await old.invoke();
  const prior = old.snapshot();
  prior.rows[1].misses = 1;
  const updated = [entry(4),entry(5),{...entry(1),title:'New title'},entry(2),
    {...entry(3),lastModified:'2030-05-05T12:00:00.000Z'}];
  const f = fixture(prior,updated);
  const result = await f.invoke();
  assert.equal(result.reused,1);
  assert.deepEqual(f.reads.map(a=>a.contentId).sort(),['1','2','3','5']);
  assert.equal(f.rows[2].key,prior.rows[0].key);
  assert.notEqual(f.rows[2].title,prior.rows[0].title);
  assert.equal(f.rows[4].modified,updated[4].lastModified);
});

test('weekly full audit detects silent link changes even before the previous completion time',async () => {
  const f = fixture();
  await f.invoke();
  const old = f.snapshot();
  old.lastFull = '2030-04-29T07:05:00.000Z';
  const audit = fixture(old);
  const changed = page(entry(1));
  changed.body.value = html.replace('/one','/two');
  const stats = await audit.invoke({readPage:async () => changed});
  assert.equal(stats.full,true);
  assert.equal(stats.overdue,false);
  assert.equal(stats.fetched,1);
  assert.notEqual(audit.rows[0].body,old.rows[0].body);
  const onTime = await fixture(f.snapshot()).invoke({now:now+7*86400000+300000});
  assert.equal(onTime.overdue,false);
  assert.equal(onTime.full,true);
  const delayed = await fixture(f.snapshot()).invoke({now:now+9*86400000});
  assert.equal(delayed.overdue,true);
  assert.equal(delayed.full,true);
  assert.equal((await fixture(f.snapshot()).invoke({forceFull:true})).fetched,1);
});

test('an unstable response at the same revision cannot become an edit',async () => {
  const old = fixture();
  await old.invoke();
  const f = fixture(old.snapshot());
  let reads = 0;
  await assert.rejects(f.invoke({forceFull:true,readPage:async () => {
    const result = page(entry(1));
    result.body.value += ++reads;
    return result;
  }}), /Unstable/);
  assert.equal(reads,2);
  assert.deepEqual(f.calls,['snapshot','begin','fail']);
});

test('missing state, wrong source, damaged rows or clock regression block reads and writes',async () => {
  const f = fixture();
  await f.invoke();
  const prior = f.snapshot();
  for (const [snapshot,overrides] of [[empty,{initialize:false}],[prior,{initialize:true}],
    [prior,{space:'OTHER'}],[prior,{site:'other.atlassian.net'}],
    [prior,{now:now-120000}],[{...prior,rows:[]},{}],
    [{...prior,rows:[...prior.rows,...prior.rows]},{}],
    [{...prior,rows:[{...prior.rows[0],body:'plain'}]},{}]]) {
    const check = fixture(snapshot);
    await assert.rejects(check.invoke(overrides));
    assert.deepEqual(check.calls,['snapshot']);
    assert.equal(check.reads.length,0);
  }
});

test('refuses incomplete or inconsistent page revisions before staging anything',async () => {
  const doc = page(entry(1));
  for (const data of [null,{...doc,id:'7'},{...doc,status:'archived'},{...doc,title:'changed'},
    {...doc,spaceKey:'OTHER'},{...doc,truncated:true},{...doc,metadata:{}},
    {...doc,body:{...doc.body,truncated:true}},{...doc,body:{...doc.body,format:'markdown'}},
    {...doc,body:{...doc.body,value:'   '}},{...doc,body:{...doc.body,value:'a'.repeat(1000001)}},
    {...doc,metadata:{version:{number:2,createdAt:'2030-04-12T07:23:44.999Z'}}}]) {
    const f = fixture();
    await assert.rejects(f.invoke({readPage:async () => data}),/inconsistent/);
    assert.deepEqual(f.calls,['snapshot','begin','fail']);
  }
});

test('rejects malformed inventory and drift between reads, permits reordered listing',async () => {
  const a = entry(1), b = entry(2);
  for (const changed of [[b],[a,b],[{...a,title:'changed'}],[{...a,lastModified:'invalid'}],
    [{...a,lastModified:'2030-05-01T00:00:00.000Z'}]]) {
    let n = 0;
    const f = fixture();
    await assert.rejects(f.invoke({search:async () => batch(n++ ? changed : [a])}));
    assert.deepEqual(f.calls,['snapshot','begin','fail']);
  }
  const f = fixture(empty,[a,b]);
  let n = 0;
  await f.invoke({search:async () => batch(n++ ? [b,a] : [a,b])});
  assert.equal(f.calls.at(-1),'commit');
});

test('bounded retries on temporary failures only, with sanitized errors and no partial writes',async () => {
  const fail = status => { throw Object.assign(Error('sensitive error'),{status}); };
  const f = fixture();
  let lists = 0, bodies = 0;
  await f.invoke({search:async () => lists++ ? batch([entry(1)]) : fail(503),
    readPage:async () => ++bodies === 3 ? page(entry(1)) : fail(429)});
  assert.equal(f.delays.length,3);
  assert.ok(f.delays[2] > f.delays[1]);
  for (const status of [403,404,408,500]) {
    const bad = fixture();
    await assert.rejects(bad.invoke({readPage:async () => fail(status)}),{message:'KB read failed.'});
    assert.equal(bad.delays.length,[403,404].includes(status)?0:2);
    assert.deepEqual(bad.calls,['snapshot','begin','fail']);
  }
});

test('staging and ambiguous commit errors abort the run and never claim success',async () => {
  for (const stop of ['stage','commit']) {
    const calls = [];
    await assert.rejects(fixture().invoke({state:async op => {
      calls.push(op);
      if (op === 'snapshot') return empty;
      if (op === 'stage' && stop === 'commit') return {staged:1};
      return {};
    }}));
    assert.equal(calls.at(-2),stop);
    assert.equal(calls.at(-1),'fail');
  }
});
