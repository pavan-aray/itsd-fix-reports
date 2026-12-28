const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {runInNewContext} = require('node:vm');
const Daily = require('../connectors/kb-daily.cjs');
const Monitor = require('../connectors/kb-monitor.cjs');
const Catalog = require('../connectors/kb-source.cjs');
const Digest = require('../connectors/kb-digest.cjs');

// The injected exec only records strings. No commands or database are opened.
const guid = "[guid]::NewGuid().ToString('N')";
const cli = "py -3.12 -B connectors/kb_state.py --db '..\\..\\local-only\\kb-monitor\\state.sqlite3' ";
const run = 'ab'.repeat(16), workdir = 'fictional workspace', source = 'a'.repeat(64);
const modified = '2031-04-01T00:00:00.000Z';
const row = {key:'b'.repeat(64),title:'c'.repeat(64),body:'d'.repeat(64),version:2,modified};
const begin = {run,revision:0,source,full:true,expected:1};
const reply = data => ({exit_code:0,output:JSON.stringify({ok:true,...data}) + '\r\n'});
const text = data => ({content:[{type:'text',text:JSON.stringify(data)}]});

test('scheduled check requires a matching committed readback and exposes aggregate fields only',async () => {
  const counts = {added:0,changed:0,renamed:0,missing:0,returned:0,versionOnly:0,unchanged:2,
    visible:2,unseen:0};
  const result = {run,status:'committed',revision:4,full:false,overdue:false,fetched:0,reused:2,
    lastFull:modified,lastSuccess:modified,counts:{...counts,private:'sensitive'}};
  const saved = {initialized:true,revision:4,visible:2,unseen:0,pending:0,lastFull:modified,
    lastSuccess:modified,lastRun:result};
  async function check(overrides,forceFull=false) {
    const io = host(cmd => {
      assert.equal(cmd,cli+'status');
      return reply({...saved,...overrides});
    });
    return Daily.check({...io,initialize:true,forceFull,Monitor:{run:async options => {
      assert.equal(options.initialize,false);
      assert.equal(options.forceFull,forceFull);
      return result;
    }}});
  }
  const ok = await check();
  assert.deepEqual(ok.counts,counts);
  await assert.rejects(check({},true),{code:'invalid_state'});
  assert.doesNotMatch(JSON.stringify(ok),/sensitive|private|abababab/);
  for (const input of [{revision:5},{lastRun:null},{lastRun:{...result,counts:{...counts,changed:1}}},
    {initialized:false},{lastRun:{...result,status:'failed'}},{visible:1}])
    await assert.rejects(check(input),{code:'invalid_state'});
});
function host(answer) {
  const calls = [];
  const exec = async request => {
    calls.push(request);
    return request.cmd === guid ? {exit_code:0,output:run + '\r\n'} : answer(request.cmd);
  };
  const invoke = callback => Daily.run({exec,workdir,Monitor:{run:callback}});
  return {exec,workdir,calls,invoke};
}

test('isolated host sends only digest rows from a complete synthetic scan',async () => {
  const isolated = runInNewContext(readFileSync(join(__dirname,'../connectors/kb-daily.cjs'),'utf8') +
    '\nKBDaily');
  const answers = [
    reply({initialized:false,revision:0,source:null,rows:[]}),reply({run}),reply({staged:32}),
    reply({staged:33}),reply({run,status:'committed',revision:1,counts:{visible:33}})
  ];
  const io = host(() => answers.shift());
  const results = Array.from({length:33}, (_,i) => ({spaceKey:'LAB',type:'page',
    title:'Synthetic title ' + i,id:String(10000000+i),lastModified:modified}));
  const search = isolated.reader(async () => text({data:{results,totalSize:33,hasMore:false}}));
  const readPage = isolated.reader(async ({contentId}) => text({
    ...results.find(r => r.id === contentId), status:'current',
    body:{format:'html',value:'Synthetic body https://example.invalid/'},
    metadata:{version:{number:2,createdAt:modified}}
  }));
  const result = await isolated.run({...io,site:'sample.atlassian.net',space:'LAB',
    search,readPage,Monitor,Catalog,Digest,initialize:true});
  assert.equal(result.fetched,33);
  assert.equal(io.calls[0].cmd,guid);
  assert.equal(io.calls[1].cmd,cli + 'snapshot');
  assert.equal(io.calls[5].cmd,cli + 'commit \'' + JSON.stringify({run}) + "'");
  assert.ok(io.calls.every(c => c.workdir === workdir && Number.isInteger(c.max_output_tokens)));
  assert.doesNotMatch(JSON.stringify(io.calls),/Synthetic|example\.invalid|10000000|sample\.atlassian|LAB/);
  const data = io.calls.slice(2).map(c => JSON.parse(c.cmd.split("'")[3]));
  assert.equal(data[0].expected,33);
  assert.equal(data[1].rows.length,32);
  assert.equal(data[2].rows.length,1);
  assert.equal(data[1].rows[0].title,Digest.sha256(results[0].title));
});

test('on-demand review resolves links only for currently visible pages of the pinned source',async () => {
  const site = 'example.atlassian.net',space = 'LAB';
  const source = Monitor.sourceKey(site,space,Digest.sha256);
  const io = host(cmd => {
    assert.equal(cmd,cli + "events '{\"revision\":2}'");
    return reply({revision:2,source,events:[
      {key:Monitor.pageKey(source,'7',Digest.sha256),kind:'changed'},
      {key:Monitor.pageKey(source,'9',Digest.sha256),kind:'missing'}
    ]});
  });
  const options = {...io,revision:2,site,space,Monitor,Catalog,Digest,search:async () =>
    text({results:[{spaceKey:space,id:'7',title:'Synthetic',url:'https://wrong.invalid'}],
      totalSize:1,hasMore:false})};
  assert.deepEqual(await Daily.changes(options),[
    {kind:'changed',url:'https://example.atlassian.net/wiki/pages/viewpage.action?pageId=7'},
    {kind:'missing',url:null}
  ]);
  await assert.rejects(Daily.changes({...options,space:'BAD'}),{code:'source_mismatch'});
  await assert.rejects(Daily.changes({...options,revision:'7'}),{code:'invalid_payload'});
  assert.equal(io.calls.length,2);
});

test('invalid commands, payloads, timestamps and batches never reach exec',async () => {
  const io = host(() => reply({}));
  await io.invoke(async ({state,initialize,forceFull}) => {
    assert.equal(initialize,false);
    assert.equal(forceFull,false);
    await assert.rejects(state("snapshot'; secret"),{code:'invalid_command'});
    const invalid = (cmd,data) => assert.rejects(state(cmd,data),{code:'invalid_payload'});
    await invalid('snapshot',{run});
    await invalid('commit',{run,title:'secret'});
    await invalid('commit',{get run() { throw Error('secret'); }});
    await invalid('fail',{run:'a'.repeat(32)});
    for (const bad of [{source:'space'},{revision:'0'},{expected:2001},{expected:0},{full:1},{id:42}])
      await invalid('begin',{...begin,...bad});
    for (const bad of [{title:'secret'},{body:"'; secret"},{key:42},{key:['a'.repeat(64)]},
      {modified:'2031-02-30T00:00:00.000Z'},{version:0},{version:1.1},{version:2**53},
      {url:'https://example.invalid'},{toJSON:() => 'secret'}])
      await invalid('stage',{run,rows:[{...row,...bad}]});
    for (const rows of [[],[null],new Array(1),Array(33).fill(row)]) await invalid('stage',{run,rows});
  });
  assert.equal(io.calls.length,1);
});

test('only an ambiguous commit retries the identical command with the same run',async () => {
  for (const failure of [() => { throw Error('secret'); },() => ({exit_code:0,output:'secret'}),
    () => reply({run:'other',status:'committed'})]) {
    const io = host(() => io.calls.length === 2 ? failure() : reply({run,status:'committed'}));
    assert.equal((await io.invoke(({state}) => state('commit',{run}))).status,'committed');
    assert.equal(io.calls[1].cmd,io.calls[2].cmd);
  }
  const io = host(() => { throw Error('secret'); });
  await assert.rejects(io.invoke(({state}) => state('stage',{run,rows:[row]})),
    {code:'storage_error',message:'KB storage request failed.'});
  assert.equal(io.calls.length,2);
  await assert.rejects(io.invoke(({state}) => state('commit',{run})),{code:'storage_error'});
  assert.equal(io.calls.length,5);
});

test('offline reports and storage failures use only the fixed command and error vocabulary',async () => {
  const io = host(() => reply({revision:5}));
  assert.equal((await Daily.status(io)).revision,5);
  assert.equal((await Daily.snapshot(io)).revision,5);
  assert.deepEqual(io.calls.map(c => c.cmd),[cli+'status',cli+'snapshot']);
  for (const error of ['visibility_drop','invalid_timestamp','secret']) {
    const bad = host(() => ({exit_code:1,output:JSON.stringify({ok:false,error})}));
    await assert.rejects(bad.invoke(({state}) => state('commit',{run})),{
      message:'KB storage request failed.',code:error === 'secret' ? 'storage_error' : error});
    assert.equal(bad.calls.length,2);
  }
  await assert.rejects(Daily.run({exec:async () => ({exit_code:0,output:'secret'})}),{code:'storage_error'});
});

test('connector responses unwrap data and preserve HTTP status without error details',async () => {
  const data = {id:'1',status:'current'};
  assert.deepEqual(await Daily.reader(async args => text(args))(data),data);
  assert.deepEqual(await Daily.reader(async () => ({structuredContent:{data}}))(),data);
  for (const [tool,status] of [
    [() => null],[() => text({data:null})],[() => text({error:'secret'})],
    [() => ({content:[{type:'text',text:'secret'}]})],
    [() => ({isError:true,...text({data})})],
    [() => ({isError:true,...text({statusCode:429,message:'secret'})}),429],
    [() => ({isError:true,content:[{type:'text',text:'HTTP 429 Too Many Requests secret'}]}),429],
    [() => text({error:{code:503,message:'secret'}}),503],
    [() => { throw Object.assign(Error('secret'),{response:{status:503}}); },503]
  ]) {
    await assert.rejects(Daily.reader(tool)(),error => error.status === status &&
      error.message === 'KB connector read failed.' && !error.stack.includes('secret'));
  }
});

test('a partial connector result is rejected at every level, including unwrapped data',async () => {
  const data = {id:'1',status:'current',body:{value:'secret'}};
  for (const flag of ['truncated','isTruncated']) {
    for (const reply of [
      {...text({data}),[flag]:true},
      {content:[{...text({data}).content[0],[flag]:true}]},
      text({data,[flag]:true}),
      text({data:{...data,[flag]:true}}),
      {structuredContent:{data,[flag]:true}},
      {structuredContent:data,content:[{type:'text',text:'secret',[flag]:true}]}
    ]) await assert.rejects(Daily.reader(async () => reply)(),{message:'KB connector read failed.'});
  }
});
