'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const KBCatalog = require('../connectors/kb-source.cjs');

const site = 'example.atlassian.net', space = 'LAB';
const entry = id => ({spaceKey:space, id:String(id), title:'Example ' + id});
const page = id => ({...entry(id), status:'current', body:{value:'## Example\nSample content ' + id}});
const batch = (...ids) => ({totalSize:ids.length, hasMore:false, results:ids.map(entry)});
const source = {site, space, search:async () => batch(1), readPage:async ({contentId}) => page(contentId)};

test('V8 host reads use only the fixed query, opaque cursor and approved IDs', async () => {
  const code = fs.readFileSync(path.join(__dirname,'../connectors/kb-source.cjs'),'utf8');
  const api = vm.runInNewContext(code + '\nKBCatalog');
  const calls = [], cursor = 'opaque/a+b=';
  const got = await api.collect({...source, ticket:'private', search:async request => {
    calls.push(request);
    return request.cursor ? {...batch(11), totalSize:2} :
      {...batch(7), totalSize:2, hasMore:true, cursor, next:'https://other.invalid'};
  }, readPage:async request => {
    calls.push(request);
    return {...page(request.contentId), author:'private', url:'https://other.invalid'};
  }});
  const query = {cloudId:site, cql:'type = page AND space = "LAB" ORDER BY title ASC', limit:100};
  const load = contentId => ({cloudId:site, contentId, detail:'full', content_format:'markdown'});
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [query, {...query,cursor}, load('7'), load('11')]);
  assert.deepEqual(JSON.parse(JSON.stringify(got)), {
    complete:true, total:2, unreadable:0, pages:['7','11'].map(id => ({
      id, title:entry(id).title, body:page(id).body.value,
      url:'https://' + site + '/wiki/pages/viewpage.action?pageId=' + id
    }))
  });
});

test('invalid sources are rejected without reading', async () => {
  let calls = 0;
  for (const bad of [{site:site + '.invalid'}, {site:'https://' + site}, {site:'user@' + site},
    {site:site + '/path'}, {space:'LAB" OR type=blogpost'}, {space:' '}, {readPage:null}]) {
    await assert.rejects(KBCatalog.collect({...source, search:() => calls++, ...bad}), /Invalid knowledge/);
  }
  assert.equal(calls,0);
});

test('incomplete or unstable listing rejects before body reads, with a sanitized error', async () => {
  const one = {...batch(1), totalSize:2, hasMore:true, cursor:'a'};
  const end = {...batch(2), totalSize:2};
  let reads = 0;
  for (const steps of [
    [null], [batch()], [{...batch(1),hasMore:undefined}], [batch('1?args')], [batch(1,1)],
    [{...one,results:[{...entry(1),spaceKey:'OTHER'}]}], [{...one,results:[]}],
    [{...one,cursor:''}], [{...one,totalSize:2001}], [{...one,hasMore:false}],
    [one,{...end,totalSize:3}], [one,{...end,results:[entry(1)]}],
    [{...one,totalSize:3},{...one,totalSize:3,results:[entry(2)]}],
    [one,{...end,hasMore:true}], [one]
  ]) {
    await assert.rejects(KBCatalog.collect({...source, search:async () => {
      if (!steps.length) throw Error('private request');
      return steps.shift();
    },readPage:() => reads++}), {message:'Knowledge catalog unavailable or incomplete.'});
  }
  let pages = 0;
  await assert.rejects(KBCatalog.collect({...source, search:async () =>
    ({...batch(++pages), totalSize:21, hasMore:pages < 21, cursor:String(pages)}),readPage:() => reads++}));
  assert.equal(pages,20);
  assert.equal(reads,0);
});

test('changed, forbidden or incomplete pages stay explicitly unreadable', async () => {
  const docs = [page(1), {...page(2),status:'archived'}, {...page(3),title:'New'},
    page(42), {...page(5),spaceKey:'OTHER'}, {...page(6),space:{key:'OTHER'}},
    {...page(7),body:{value:'  '}}, {...page(8),body:{}}, {...page(9),truncated:true},
    {...page(10),body:{value:'partial',isTruncated:true}}, {...page(11),body:{value:'x'.repeat(1000001)}},
    null, undefined];
  let denied = 0;
  const result = await KBCatalog.collect({...source, search:async () => batch(...docs.map((_,i)=>i+1)),
    readPage:async ({contentId}) => {
      if (contentId === '12') {
        denied++;
        throw Object.assign(Error('private failure'),{status:403});
      }
      return docs[Number(contentId)-1];
    }});
  assert.deepEqual(result.pages.map(r=>r.id),['1']);
  assert.equal(result.total,docs.length);
  assert.equal(result.unreadable,docs.length-1);
  assert.equal(result.complete,false);
  assert.equal(denied,1);
  assert.doesNotMatch(JSON.stringify(result),/private failure|partial/);
  const none = await KBCatalog.collect({...source, readPage:async () => null});
  assert.deepEqual(none,{pages:[],total:1,complete:false,unreadable:1});
});

test('worker pool bounds retries and concurrency while retaining catalog order', async () => {
  const calls = {};
  let active = 0, peak = 0;
  const result = await KBCatalog.collect({...source, search:async () => batch(1,2,3,4,5,6),
    readPage:async ({contentId:id}) => {
      calls[id] = (calls[id] || 0) + 1;
      peak = Math.max(++active, peak);
      await new Promise(resolve => setTimeout(resolve, id === '1' ? 10 : 1));
      active--;
      if (id === '2' || (id === '3' && calls[id] === 1)) throw Error('private detail');
      return page(id);
    }});
  assert.equal(peak,3);
  assert.deepEqual(calls,{1:1,2:2,3:2,4:1,5:1,6:1});
  assert.deepEqual(result.pages.map(r=>r.id),['1','3','4','5','6']);
  assert.equal(result.unreadable,1);
  assert.equal(result.complete,false);
});

test('reject a combined catalog above the index memory budget', async () => {
  const value = 'a'.repeat(1000000);
  await assert.rejects(KBCatalog.collect({...source, search:async () =>
    batch(...Array.from({length:17},(_,n)=>n+1)), readPage:async ({contentId}) =>
    ({...page(contentId),body:{value}})}), /Knowledge catalog unavailable/);
});
