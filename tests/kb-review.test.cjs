const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {runInNewContext} = require('node:vm');
const KB = require('../connectors/kb-review.cjs');
const Index = runInNewContext(readFileSync(join(__dirname,'../apps-script/KBIndex.gs'),'utf8') + '\nKBIndex');
const site = 'example.atlassian.net';
const fixture = (title,body,id='1') => ({id,title,body,url:'https://'+site+'/wiki/pages/viewpage.action?pageId='+id});
const make = (problem,solution,actor='Employee',scope={}) => ({row:2,rank:'',actor,problem,solution,scope});
const classify = (r,article,missing=0) => KB.build({site,index:Index,rows:[r],catalog:{
  pages:[article],total:1+missing,unreadable:missing,complete:!missing}}).rows[0];
const sign = make('Excel desktop','Sign in with your Microsoft 365 username.');
const office = body => fixture('Microsoft 365 desktop',body);
const setup = 'Sign in with a work username. Confirm the Okta credentials.';
const sample = ['LAB-1','2031-01-06','','Excel desktop',sign.solution,'a','b','Yes','1','', '1','2','Employee','No','',''];

test('requires actual actions in a relevant section, not a title or bag of unrelated hits',()=>{
  assert.equal(classify(sign,office(setup)).classification,'Covered');
  for (const p of [office('Account policy only.'),office('## Step\nSign in with a username.\n## Appendix\nOkta credentials.'),
    fixture('Nimbus travel',setup),office('A browser link can use a personal account.')])
    assert.notEqual(classify(sign,p).classification,'Covered');
  assert.equal(classify(sign,office('Sign in with a personal account username without Okta credentials.')).classification,'Conflict');
  assert.equal(classify({...sign,actor:'IT'},office(setup)).classification,'IT review');
  assert.equal(classify({...sign,problem:'Excel in the browser'},office(setup)).classification,'Verify');
  assert.equal(classify(sign,office('Unrelated'),1).classification,'Verify');
});

test('do not conflate an ordinary installation, another product and recovery',()=>{
  const r=make('Photoshop missing','Restart. Install Photoshop from Self Service+.');
  const body='Mac users open Self Service+ and select Install once.';
  assert.equal(classify(r,fixture('Adobe applications',body)).classification,'Partial');
  assert.equal(classify(r,fixture('Adobe Reader',body)).classification,'No match');
  assert.equal(classify(r,fixture('Adobe applications',body+' Restart after the update.')).classification,'Covered');
  assert.equal(classify({...r,problem:'Windows Photoshop missing',scope:{windows:false}},fixture('Adobe applications',body)).classification,'Verify');
  const shared=make('Acrobat license','IT granted the license. Install from Company Portal.','Shared');
  const grant='Ask IT for a license via a ticket.';
  assert.equal(classify(shared,fixture('Adobe applications',grant)).classification,'Partial');
  assert.equal(classify(shared,fixture('Adobe applications',grant+' Install through Company Portal.')).classification,'Covered');
  assert.equal(classify(shared,fixture('Adobe applications',grant+' Do not install from Company Portal.')).classification,'Conflict');
});

test('IT administration remains a request and does not become a self-service grant',()=>{
  const r=make('Slack channel manager','IT granted the role.','IT');
  assert.equal(classify(r,fixture('Slack admin','Submit a ticket for channel manager changes.')).classification,'Covered');
  assert.equal(classify(r,fixture('Slack admin','Do not submit a ticket for channel manager changes.')).classification,'Conflict');
  const groups=make('Slack group','IT created a group and deactivated another group.','IT');
  assert.equal(classify(groups,fixture('Slack admin','Submit a ticket to create user groups.')).classification,'Partial');
  assert.equal(classify(groups,fixture('Pager schedules','Create the rotation.')).classification,'No match');
  const okta=make('Okta','IT assigned a tile.','IT');
  const request=fixture('Application access','Instead of posting a manual request, use the request access form and submit it.');
  assert.equal(classify(okta,request).classification,'Partial');
  const integration=make('Slack delivery','IT added a collaborator.','IT',KB.signals('Incoming webhook'));
  assert.equal(classify(integration,fixture('Incoming webhook','Add the service account.')).classification,'Partial');
});

test('scope of browser data deletion must be exact',()=>{
  const op='All time cookies and cached images. Delete data. Restart the browser.';
  const page=fixture('Chrome cache',op);
  assert.equal(classify(make('Chrome',op),page).classification,'Covered');
  for(const text of ['Clear the last hour of cache.','Do not clear cookies. '+op,op+' Clear passwords too.'])
    assert.equal(classify(make('Chrome',text),page).classification,'Verify');
});

test('context can verify a navigation path but never a change or a reversal',()=>{
  const r=make('Worker navigation','Use the VNDLY tile then More and Worker Profile Management.');
  const article=t=>fixture('VNDLY managers',t);
  const route='Open Okta, pick the VNDLY tile, then More and Worker Profile Management.';
  assert.equal(classify(r,article(route)).classification,'Covered');
  assert.equal(classify(r,article('Do not use the Okta VNDLY tile and More then Worker Profile Management.')).classification,'Conflict');
  assert.equal(classify(r,article('Worker Profile Management. More. Okta VNDLY tile.')).classification,'No match');
  assert.equal(classify(make('Microsoft sign in','Sign in with a work address.'),office(setup)).classification,'Verify');
  assert.equal(classify(make('Mac login','Restart the device and sign in.'),fixture('Mac','Reset a password.')).classification,'Verify');
});

test('one result per draft row including singles, late additions and uncertain evidence',()=>{
  const input=[sample,...['Yes','Unknown','No'].map((status,i)=>sample.map((v,k)=>
    k===0?'LAB-'+(i+2):k===8?'Late addition':k===13?status:v))];
  const original=JSON.stringify(input);
  const rows=KB.fromDraft(input,2);
  const args={site,index:Index,rows,catalog:{pages:[office(setup+' InternalSentinel.')],total:1,unreadable:0,complete:true}};
  const result=KB.build(args);
  assert.deepEqual(result.rows.map(r=>r.classification),['Covered','Verify','Verify','Covered']);
  assert.deepEqual(result.rows.map(r=>r.rank),['1','','','']);
  assert.equal(JSON.stringify(input),original);
  assert.doesNotMatch(JSON.stringify(result),/LAB-|InternalSentinel|your Microsoft/);
  assert.throws(()=>KB.fromDraft([sample,sample],2));
  assert.throws(()=>KB.build({...args,site:'other.atlassian.net'}));
  assert.throws(()=>KB.build({...args,rows:[rows[0],rows[0]]}));
  assert.throws(()=>KB.build({...args,catalog:{...args.catalog,total:2}}));
});
