'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');

const source = readFileSync(join(__dirname, '../apps-script/Guidance.gs'), 'utf8');
const site = 'https://example.atlassian.net';
const space = {site,email:'reader@example.org',token:'synthetic',spaceId:'17'};
const faq = {faqId:'example_index',faqTab:'Approved FAQ'};
const path = '/wiki/api/v2/spaces/17/pages';
const head = ['Title','URL','Keywords'];
const item = ['Printing', 'https://example.org/print', 'printer,paper'];
const page = {id:'21',spaceId:'17',title:'How to restart Nimbus',status:'current'};
const next = path+'?limit=100&cursor=abc%2F%3D';
const first = {results:[page], _links:{next}};

function run(config, {pages=[],rows=[head,item],formula='',last=rows.length}={}) {
  const calls = [], sheets = [];
  const api = {
    UrlFetchApp: {fetch(url,options) {
      const response = pages[calls.length];
      calls.push({url,options});
      if (!response) throw Error('sensitive response');
      return {
        getResponseCode:()=>response.code || 200,
        getContentText:()=>JSON.stringify(response),
        getHeaders:()=>response.headers || {}
      };
    }},
    Utilities: {base64Encode:v=>Buffer.from(v).toString('base64')},
    SpreadsheetApp: {openById(id) {
      sheets.push(id);
      return {getSheetByName(name) {
        sheets.push(name);
        return {
          getName:()=>faq.faqTab, getLastRow:()=>last,
          getRange(...args) {
            sheets.push(args);
            return {getValues:()=>rows.slice(),getFormulas:()=>[[formula]]};
          }
        };
      }};
    }}
  };
  vm.runInNewContext(source,api);
  const result = JSON.parse(JSON.stringify(api.WeeklyGuidance.read(config)));
  return {...result,calls,sheets};
}

test('optional sources require explicit destinations before any read',()=>{
  assert.deepEqual(run({}),{items:[],status:'Confluence off · FAQ off',calls:[],sheets:[]});
  for (const cfg of [{...space,site:site+'.invalid'}, {...space,spaceId:'17&more'}, {...space,cloudId:'../'},
                     {faqId:faq.faqId},{faqTab:faq.faqTab},{...faq,targetId:faq.faqId},{...faq,privateId:faq.faqId}]) {
    const result = run(cfg);
    assert.match(result.status,/skipped/);
    assert.deepEqual([...result.calls,...result.sheets],[]);
  }
});

test('cursor from Link or JSON is re-encoded on the approved endpoint, only title index retained',()=>{
  for (const start of [first,{results:[page],headers:{link:'<'+next+'>; rel="next"'}}]) {
    const cloudId='00000000-0000-4000-8000-000000000001';
    const cfg = {...space,cloudId,confluenceToken:'space-reader'};
    const second={results:[{...page,id:'22',body:{value:'sensitive'},authorId:'sensitive'}]};
    const {items,calls,status} = run(cfg,{pages:[start,second]});
    assert.equal(status,'Confluence loaded · FAQ off');
    assert.equal(items.length,2);
    assert.deepEqual(items[1],{title:page.title,keywords:'restart,nimbus',url:site+'/wiki/pages/viewpage.action?pageId=22'});
    const base = 'https://api.atlassian.com/ex/confluence/'+cloudId+path+'?status=current&limit=100';
    assert.deepEqual(calls.map(c=>c.url),[base,base+'&cursor=abc%2F%3D']);
    for (const {options} of calls) {
      assert.equal(options.followRedirects,false);
      assert.equal(options.method,'get');
      assert.equal(options.headers.Authorization,'Basic '+ Buffer.from(space.email+':space-reader').toString('base64'));
    }
  }
});

test('partial, looping, malformed or forbidden Confluence data does not suppress a good FAQ',()=>{
  for (const response of [undefined,{code:403},{code:302},{},first,
      {results:[{...page,id:'22'}],_links:{next}},
      {results:[{...page,id:'22',spaceId:'99'}]},
      {results:[{...page,id:'22'}],_links:{next:'https://elsewhere.invalid'+next}}]) {
    const result=run({...space,...faq},{pages:[first,response]});
    assert.equal(result.status,'Confluence skipped · FAQ loaded');
    assert.deepEqual(result.items,[{title:item[0],url:item[1],keywords:item[2]}]);
    assert.equal(result.calls.length,2);
    assert.deepEqual(result.sheets,[faq.faqId,faq.faqTab,[1,1,2,3]]);
  }
});

test('page limit discards all Confluence results and bounds outgoing calls',()=>{
  const pages = Array.from({length:7},(_,i)=>({
    results:[{...page,id:String(1+i)}],_links:{next:path+'?cursor='+i}
  }));
  const result=run(space,{pages});
  assert.equal(result.calls.length,5);
  assert.deepEqual(result.items,[]);
  assert.equal(result.status,'Confluence skipped · FAQ off');
});

test('FAQ is all-or-nothing, only columns A to C on one bounded named tab',()=>{
  for (const problem of [{rows:[item]}, {rows:[head,item,['Bad','http://example.org','unsafe']]},
                         {formula:'=1'}, {last:502}]) {
    const result = run({...space,...faq},{pages:[{results:[page]}],...problem});
    assert.equal(result.status,'Confluence loaded · FAQ skipped');
    assert.deepEqual(result.items.map(x=>x.title),[page.title]);
    if (problem.last) assert.equal(result.sheets.length,2);
  }
});
