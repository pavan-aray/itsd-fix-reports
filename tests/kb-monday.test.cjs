'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {runInNewContext} = require('node:vm');
const Daily = require('../connectors/kb-daily.cjs');
const Catalog = require('../connectors/kb-source.cjs');
const Digest = require('../connectors/kb-digest.cjs');
const Monitor = require('../connectors/kb-monitor.cjs');
const Review = require('../connectors/kb-review.cjs');
const Sheet = require('../connectors/kb-sheet.cjs');
const Weekly = require('../connectors/kb-weekly.cjs');
const load = (file,name) => runInNewContext(readFileSync(join(__dirname,'..',file),'utf8') + '\n' + name);
const Index = load('apps-script/KBIndex.gs','KBIndex');

// Run the production adapters with synthetic raw envelopes. exec just models
// ledger replies in memory, including an already-current prior generation.
function fixture() {
  const Monday = load('connectors/kb-monday.cjs','KBMonday');
  const site = 'example.atlassian.net', space = 'LAB', privateId = 'privateBook', week = '2031-01-06';
  const cfg = {site,space,privateId,week,firstRow:2,sheetId:31,
    source:{label:'Draft',spreadsheetId:privateId,sheetId:30}};
  const calls = [], commands = [], indexed = [], run = 'cd'.repeat(16);
  const modified = '2020-01-01T12:00:00.000Z', stamp = new Date().toISOString();
  const html = '<a href="https://hidden.invalid">Synthetic text</a>';
  const markdown = '## Photoshop\nOpen Self Service and click install once. secret@example.invalid LAB-410 https://hidden.invalid';
  const source = Monitor.sourceKey(site,space,Digest.sha256);
  const entries = ['1','2'].map(id => ({spaceKey:space,type:'page',id,lastModified:modified,title:'Photoshop '+id}));
  const prior = entries.map(({id,title}) => ({key:Monitor.pageKey(source,id,Digest.sha256),
    title:Digest.sha256(title),body:Monitor.bodyDigest(html,Digest.sha256),modified,version:2,misses:0}));
  const counts = {added:0,renamed:0,changed:0,versionOnly:0,missing:0,returned:0,unchanged:2,visible:2,unseen:0};
  const meta = {initialized:true,lastSuccess:stamp,lastFull:stamp};
  const control = {status:{},snapshot:{},doc:doc => doc,list:entries => entries};
  let saved, full, staged = [], committed;
  const reply = data => ({exit_code:0,output:JSON.stringify({ok:true,...data})});
  async function exec({cmd}) {
    commands.push(cmd);
    if (cmd.startsWith('[guid]')) return {exit_code:0,output:run};
    const [,op,arg] = /state\.sqlite3' (\w+)(?: '(.*)')?$/.exec(cmd);
    calls.push(op);
    if (op === 'snapshot') return reply(committed ?
      {...meta,source,revision:6,rows:staged.map(r => ({...r,misses:0})),...control.snapshot} :
      {...meta,source,revision:5,rows:prior});
    if (op === 'begin') {
      full = JSON.parse(arg).full;
      return reply({run});
    }
    if (op === 'stage') {
      staged = JSON.parse(arg).rows;
      return reply({staged:staged.length});
    }
    if (op === 'commit') {
      committed = {...meta,run,full,status:'committed',revision:6,counts};
      return reply(committed);
    }
    if (op === 'status') return reply({...meta,revision:6,visible:2,unseen:0,pending:0,
      lastRun:committed,...control.status});
    return reply({});
  }
  const search = async () => {
    calls.push('list');
    const results = committed ? control.list(entries.slice().reverse()) : entries;
    return {structuredContent:{data:{results,totalSize:results.length,hasMore:false}}};
  };
  const readPage = async ({contentId,content_format:format}) => {
    calls.push(format);
    const entry = entries.find(e => e.id === contentId);
    const doc = {...entry,status:'current',body:{format,value:format === 'html' ? html : markdown},
      metadata:{version:{number:2,createdAt:modified.replace('.000Z','.450Z')}}};
    const data = format === 'markdown' && contentId === '1' ? control.doc(doc) : doc;
    return {content:[{type:'text',text:JSON.stringify({data})}]};
  };
  const modules = {Monday,Daily,Catalog,Monitor,Digest,Review,Sheet,
    Index:{build(pages) {calls.push('build'); indexed.push(pages); return Index.build(pages);}}};
  const host = {
    snapshot:async () => ({id:privateId,ownerOnly:true,modified:'1',week,firstRow:2,sourceId:privateId,
      sourceGid:30,tabs:saved ? [saved.props] : [],
      rows:[['LAB-410','','','Photoshop application','Install Photoshop using Self Service','','','Yes','','','','','Employee','No','','']]}),
    write:async ({requests}) => {
      calls.push('write');
      saved = {props:requests[0].addSheet.properties,rows:requests[1].updateCells.rows};
      throw Error('Lost reply');
    },
    readTab:async () => ({safe:true,
      values:saved.rows.map(row => row.values.map(c => c.userEnteredValue.stringValue)),
      links:saved.rows.map(row => row.values.map(c => c.userEnteredFormat.textFormat.link?.uri || ''))})
  };
  const prepare = extra => Monday.prepare({...modules,site,space,privateId,week,exec,search,readPage,
    workdir:'synthetic workspace',...extra});
  const review = (prepared,extra) => Weekly.run({...cfg,...extra},host,modules,prepared);
  return {calls,commands,indexed,control,modules,cfg,host,prepare,review,exec,search,readPage};
}

test('complete Monday job uses the pre-scan index once and preserves Jira on incomplete KB',async () => {
  const Job = require('../connectors/kb-job.cjs');
  for (const mismatch of [false,true]) {
    const s = fixture();
    if (mismatch) s.control.doc = doc => ({...doc,truncated:true});
    const out = await Job.run({...s.cfg,workdir:'synthetic workspace',
      modules:{...s.modules, Weekly, Host:{connect:() => s.host}},
      exec:s.exec,search:s.search,readPage:s.readPage,runJira:async () => {
        s.calls.push('jira');
        return {verified:true,config:s.cfg,io:{}};
      }});
    assert.equal(s.calls.filter(v => v === 'jira').length,1);
    assert.equal(s.calls.filter(v => v === 'build').length,mismatch ? 0 : 1);
    assert.equal(s.calls.filter(v => v === 'write').length,mismatch ? 0 : 1);
    assert.equal(out.review.status,mismatch ? 'skipped' : 'verified');
    assert.equal(out.refresh.monitor.revision,6);
    assert.deepEqual(s.calls.slice(s.calls.indexOf('jira')),mismatch ? ['jira'] : ['jira','status','write']);
  }
});

test('full HTML reconciliation and scrubbed index precede Jira, then private retries reuse the same index',async () => {
  const s = fixture();
  const handle = await s.prepare();
  assert.deepEqual(s.calls,['snapshot','list','begin','html','html','list','stage','commit','status',
    'snapshot','list','markdown','markdown','build']);
  assert.equal(handle.summary.monitor.full,true);
  assert.equal(handle.summary.monitor.fetched,2);
  assert.equal(handle.summary.stats.indexedPages,2);
  assert.equal(s.indexed[0][0].body,'## Photoshop\nOpen Self Service and click install once. [login] [ref] [link]');
  assert.doesNotMatch(JSON.stringify([handle,s.commands]),/hidden|secret|LAB-410|example\.atlassian|Photoshop|Self Service/);
  s.calls.push('Jira draft');
  const result = await s.review(handle);
  assert.equal(result.status,'verified');
  assert.equal(result.counts.Covered,1);
  assert.equal((await s.review(handle)).status,'unchanged');
  assert.deepEqual(s.calls.slice(s.calls.indexOf('Jira draft')),['Jira draft','status','write','status']);
  s.modules.Monday.release(handle);
  await assert.rejects(s.review(handle));
});

test('failed monitor verification stops before Markdown or indexing',async () => {
  const s = fixture();
  s.control.status.revision = 7;
  await assert.rejects(s.prepare(),{code:'invalid_state'});
  assert.equal(s.calls.includes('markdown'),false);
  assert.equal(s.calls.includes('build'),false);
});

test('stale, incomplete or mismatched Markdown never yields a review handle',async () => {
  for (const overrides of [
    {snapshot:{revision:7}}, {snapshot:{source:'0'.repeat(64)}},
    {list:rows => rows.slice(1)}, {list:rows => rows.map(e => ({...e,lastModified:'2020-01-02T12:00:00.000Z'}))},
    {doc:d => ({...d,body:{...d.body,format:'html'}})}, {doc:d => ({...d,type:'blogpost'})},
    {doc:d => ({...d,isTruncated:true})}, {doc:d => ({...d,metadata:{}})},
    {doc:d => ({...d,metadata:{version:{...d.metadata.version,number:3}}})},
    {doc:d => ({...d,metadata:{version:{number:2,createdAt:'2020-01-01T12:00:01.000Z'}}})},
    {doc:() => {throw Error('secret connector reply');}}
  ]) {
    const s = fixture();
    Object.assign(s.control,overrides);
    await assert.rejects(s.prepare(),e => e.monitor?.revision === 6 && !String(e).includes('secret'));
    assert.equal(s.calls.includes('build'),false);
    assert.equal(s.calls.includes('write'),false);
  }
});

test('a missing, copied, wrong-source, stale or superseded handle cannot fall back to a fresh catalog',async () => {
  const s = fixture(), handle = await s.prepare();
  await assert.rejects(Weekly.run(s.cfg,s.host,s.modules));
  for (const bad of [undefined,null,JSON.parse(JSON.stringify(handle))]) await assert.rejects(s.review(bad));
  for (const change of [{week:'2031-01-13'},{site:'other.atlassian.net'},{space:'OTHER'},
    {privateId:'anotherBook'},{source:{label:'Intake',spreadsheetId:'other',sheetId:55}}])
    await assert.rejects(s.review(handle,change));
  s.control.status.revision = 7;
  await assert.rejects(s.review(handle));
  s.control.status.revision = 6;
  await assert.rejects(s.prepare({week:'invalid'}));
  await assert.rejects(s.review(handle));
  assert.equal(s.calls.filter(x => x === 'list').length,3);
  assert.equal(s.calls.includes('write'),false);
});

test('overlapping reviews and release during the last draft check cannot race a write',async () => {
  const s = fixture(), handle = await s.prepare();
  const snapshot = s.host.snapshot;
  let reads = 0;
  s.host.snapshot = async () => {
    if (++reads === 2) s.modules.Monday.release(handle);
    return snapshot();
  };
  const first = s.review(handle);
  await assert.rejects(s.review(handle));
  await assert.rejects(first);
  assert.equal(s.calls.includes('write'),false);
});
