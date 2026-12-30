'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');
const {createHash} = require('node:crypto');
const examples = require('./fixtures/evidence.json');

const source = readFileSync(join(__dirname, '../apps-script/Jira.gs'), 'utf8');
const config = {
  site: 'https://example.atlassian.net', project: 'LAB', email: 'agent@example.org',
  token: 'fictional', slackField: 'customfield_90001', sourceField: 'customfield_90002'
};
const week = {start:'2030-03-04', end:'2030-03-10'};
const key = 'LAB-17';

test('completed membership plus an explicit retry is IT work and needs employee success', () => {
  const d=sample();
  d.comments=[comment('analyst',"You've now been added. Try again!",0),
    comment('employee','This works now!',1)];
  const {reader}=sandbox(d);
  assert.equal(reader.assess(key).candidate.actor,'IT');
  d.comments[1].body='Thank you.';
  assert.notEqual(reader.assess(key).kind,'eligible');
  d.comments[1].body='That worked!';
  d.comments[0].body='Once you have been added, try again.';
  assert.notEqual(reader.assess(key).kind,'eligible');
});

test('a corrected report with an explicit title selector differs from a pending request', () => {
  const d=sample();
  d.comments=[comment('analyst','The report has been corrected and has "Awaiting Review" in its title. Use that report.',0),
    comment('employee','The corrected report is now working. Thanks!',1)];
  const {reader}=sandbox(d);
  assert.equal(reader.assess(key).candidate.actor,'Shared');
  assert.equal(reader.assess(key).candidate.solution, 'The report has been corrected and has "Awaiting Review" in its title.' +
    '\nUse that report.');
  d.comments[1].body='The updated report is working. But some pages are still broken.';
  assert.notEqual(reader.assess(key).kind,'eligible');
  d.comments[1].body='It works!';
  d.comments[0].body='The report is pending approval. Try that one.';
  assert.notEqual(reader.assess(key).kind,'eligible');
});

test('a single name after a report sign-off does not invalidate an explicit confirmation', () => {
  const d = sample();
  d.comments = [comment('analyst','The report has been corrected and has "Cobalt" in its title. Open this report.',0),
    comment('employee','Hello Jordan,\nThe corrected report is now working!\nThank you,\nAvery',1)];
  const {reader} = sandbox(d);
  const first = reader.assess(key).candidate;
  assert.equal(first.actor,'Shared');
  assert.equal(first.explicit,true);
  assert.doesNotMatch(first.solution,/Avery/);
  d.comments[1].body = 'Yes, the new report is working.\n\nMany thanks,  \nÉlodie';
  assert.equal(reader.assess(key).candidate.employeeLink,first.employeeLink);
  d.comments.push(comment('employee','The problem returned.',2));
  assert.notEqual(reader.assess(key).kind,'eligible');
});

test('a closing cannot hide a qualification, another sentence, or a third-party result', () => {
  const d = sample();
  d.comments = [comment('analyst','The report has been corrected and has "Cobalt" in its title. Open this report.',0),
    comment('employee','',1)];
  const {reader} = sandbox(d);
  for (const reply of [
    'The new report is working. Thanks,\nTemporarily',
    'The new report is working. Thanks,\nSometimes',
    'The new report is working. Thanks,\nAvery\nThere is a second problem.',
    'The new report is working. Thanks,\nAre all records included?',
    'The new report is working. Thanks,\nAvery thinks so.',
    'The new report is working.\nAvery',
    'Our partner says the updated report is working. Thanks,\nAvery',
    'I doubt the updated report is working. Thanks,\nAvery',
    'Thanks,\nAvery'
  ]) {
    d.comments[1].body = reply;
    assert.notEqual(reader.assess(key).kind,'eligible',reply);
  }
});

test('direct status verification must be requested and align with the completed IT change', () => {
  const d=sample();
  d.comments=[comment('analyst','I updated your Nimbus role. Please verify.',0),
    comment('employee','Confirmed, this has been updated!',1)];
  const {reader}=sandbox(d);
  assert.equal(reader.assess(key).candidate.actor,'IT');
  d.comments[1].body='Confirming it is updated, but I cannot use it.';
  assert.notEqual(reader.assess(key).kind,'eligible');
  d.comments[1].body='Confirmed, this has been updated!';
  d.comments[0].body='I reset your Nimbus access. Please verify.';
  assert.notEqual(reader.assess(key).kind,'eligible');
});

test('successful login survives a historical coworker aside and a routine closure only', () => {
  const d=sample();
  d.comments=[comment('analyst','Please logout and login again using Nimbus and let us know if there are errors.',0),
    comment('employee','The login worked! Other users on my team had the same problem.',1),
    comment('analyst',"We'll mark it as solved.",2)];
  const {reader}=sandbox(d);
  const candidate=reader.assess(key).candidate;
  assert.equal(candidate.actor,'Employee');
  assert.equal(candidate.solution,'log out and log in again using Nimbus');
  for(const extra of [' I still have the same issue.', ' It stopped working.', ' It only worked briefly.']) {
    const original=d.comments[1].body;
    d.comments[1].body+=extra;
    assert.notEqual(reader.assess(key).kind,'eligible');
    d.comments[1].body=original;
  }
  d.comments[2].body='I will mark it as solved and then reset your permissions.';
  assert.notEqual(reader.assess(key).kind,'eligible');
});

test('a coworker or partner is not evidence of the employee’s own recovery', () => {
  const d=sample();
  d.comments=[comment('analyst','Please login with Nimbus.',0),
    comment('employee',"My colleague's login worked. Other people on my team experienced the same issue.",1)];
  const {reader}=sandbox(d);
  assert.notEqual(reader.assess(key).kind,'eligible');
  d.comments[1].body='My login worked! Other people on my team experienced the same issue.';
  assert.equal(reader.assess(key).kind,'eligible');
  d.comments[0].body='The report has been updated and has "Indigo" in its title. Open this report.';
  for (const reply of ['I doubt the updated report is working.', 'Our partner says the updated report is working.',
    'Does anyone know whether the updated report is working?']) {
    d.comments[1].body=reply;
    assert.notEqual(reader.assess(key).kind,'eligible',reply);
  }
  d.comments[1].body='Hello Jordan,\nYes, the updated report is working. Many thanks!';
  assert.equal(reader.assess(key).kind,'eligible');
});

test('only the confirmed restart is credited when later steps remain untried', () => {
  const d=sample();
  d.comments=[comment('analyst',"If you haven't restarted your device since the upgrade, save your work and select Start > Power > Restart. Open Nimbus and update the client.",0),
    comment('employee','I restarted my laptop twice and that did the trick! If I have trouble again, I will follow the follow-up steps suggested. Thanks!',1)];
  const {reader}=sandbox(d);
  const candidate=reader.assess(key).candidate;
  assert.match(candidate.solution,/Restart\./);
  assert.doesNotMatch(candidate.solution,/Nimbus/);
  assert.match(candidate.conditions,/upgrade/);
  d.comments[1].body='I rebooted my device and that did the trick!';
  assert.equal(reader.assess(key).candidate.solution,candidate.solution);
  d.comments.push(comment('employee','The problem returned.',2));
  assert.notEqual(reader.assess(key).kind,'eligible');
  d.comments.pop();
  d.comments[1].body+=' Still having the same issue.';
  assert.notEqual(reader.assess(key).kind,'eligible');
});

test('unanswered images and ordinary thanks do not qualify as confirmed screenshot fixes', () => {
  const d=sample();
  d.comments=[comment('analyst','Follow the instructions in the screenshot.',0)];
  const {reader}=sandbox(d);
  assert.equal(reader.assess(key).kind,'excluded');
  d.comments.push(comment('employee','Thanks!',1));
  assert.equal(reader.assess(key).kind,'excluded');
  d.comments[1].body='That worked!';
  assert.equal(reader.assess(key).reason,'screenshot_only');
});

test('a confirmation next to a bot reopen stays on hold, even for a clear action', () => {
  const d=sample();
  d.comments=[comment('analyst','Could you try connecting to Nimbus?',0), comment('employee','This works!',1)];
  const {reader}=sandbox(d);
  assert.equal(reader.assess(key).candidate.actor,'Employee');
  d.history=[{id:'77',author:people.bot,created:'2030-03-09T20:01:01Z',items:[{field:'resolution',from:'1',to:null}]}];
  assert.equal(reader.assess(key).reason,'check_reopen_reply');
  d.comments.push(comment('employee','Thank you very much!',2));
  d.history[0].created='2030-03-09T20:02:01Z';
  assert.equal(reader.assess(key).reason,'check_reopen_reply');
  d.history[0].author=people.analyst;
  assert.equal(reader.assess(key).kind,'excluded');
});

test('custom completed status can explicitly reopen and invalidate old evidence', () => {
  const d = sample();
  d.history = [{id:'10', created:'2030-03-09T20:02:00Z',
    items:[{fieldId:'status', fromString:'Fulfilled', toString:'Reopened'}]}];
  assert.notEqual(sandbox(d).reader.assess(key).kind, 'eligible');
  d.comments.push(comment('analyst', 'I restored Nimbus permissions.', 3), comment('employee', 'That worked!', 4));
  assert.equal(sandbox(d).reader.assess(key).candidate.actor, 'IT');
});

test('the author of each action and confirmation must own the edit, including on recheck', () => {
  for (const i of [0, 1]) {
    const d = sample();
    const other = d.comments[1-i].author;
    d.comments[i].updateAuthor = other;
    const held = sandbox(d).reader.assess(key);
    assert.equal(held.reason, 'check_evidence_editor');
    assert.equal(held.resolved, '2030-03-10T23:59:59.999-04:00');
    d.comments[i].updateAuthor = d.comments[i].author;
    assert.equal(sandbox(d).reader.assess(key).kind, 'eligible');
    const checked = sandbox(d, path => path.endsWith('/comment/' + (i+1))
      ? {body:{...d.comments[i],updateAuthor:other}} : null);
    assert.equal(checked.reader.assess(key).reason, 'evidence_changed');
  }
});

test('partial and temporary results cannot establish or preserve confirmation', () => {
  for (const body of ['That worked until I logged out.', 'That worked for about a minute.',
    'That worked partially.', 'It only worked briefly.', 'That worked for a while.']) {
    const d = sample();
    d.comments.push(comment('employee', body, 2));
    assert.notEqual(sandbox(d).reader.assess(key).kind, 'eligible', body);
    d.comments.splice(1,1);
    assert.notEqual(sandbox(d).reader.assess(key).kind, 'eligible', body);
  }
});

test('neither a mistake nor a failed change is a completed intervention', () => {
  for (const body of ['Your Nimbus account was disabled by mistake.',
    'I restored your Nimbus access, but the update failed.']) {
    const d = sample();
    d.comments[0].body = body;
    assert.notEqual(sandbox(d).reader.assess(key).kind, 'eligible');
    d.comments[0].body += ' I reactivated your Nimbus account.';
    assert.equal(sandbox(d).reader.assess(key).candidate.solution, 'I reactivated your Nimbus account.');
  }
});

test('an employee confirmation cannot supply missing configuration values in a picture', () => {
  for (const step of [
    'Enter the values shown in the screenshot.',
    'Choose the option highlighted in the attached image.',
    'Select the option highlighted in this screenshot.',
    'Enter the values as shown below in the screenshot.',
    'Use the settings from the screen shot.',
    'Copy the code shown below: [media]',
    'Enter the value in the attachment.'
  ]) {
    const d = sample();
    d.comments = [comment('analyst','Open Nimbus settings. ' + step,0),
      comment('employee','That worked!',1)];
    const result = sandbox(d).reader.assess(key);
    assert.equal(result.kind,'hold',step);
    assert.equal(result.reason,'screenshot_only',step);
  }
});

test('written values and supporting pictures preserve the confirmed fix', () => {
  for (const step of [
    'Enter the value Blue as shown in the screenshot.',
    'Enter the value shown in the screenshot: Blue.',
    'Choose the Nimbus option highlighted in the screenshot.',
    'Enter the values listed below. Choose Blue. Attach a screenshot of the error.'
  ]) {
    const d = sample();
    d.comments = [comment('analyst','Open Nimbus settings. ' + step,0),
      comment('employee','That worked!',1)];
    const result = sandbox(d).reader.assess(key);
    assert.equal(result.kind,'eligible',step);
    assert.equal(result.candidate.screenshot,'No',step);
  }
});

test('explicit employee handoff after an IT action is independent of punctuation', () => {
  for (const subject of ['you need to', "you'll need to", 'you will need to', 'you must']) {
    const d = sample();
    const result = separator => {
      d.comments = [comment('analyst','I granted Nimbus access' + separator + subject +
        ' restart the Nimbus application.',0), comment('employee','That worked!',1)];
      return sandbox(d).reader.assess(key).candidate;
    };
    const separate = result('. ');
    for (const separator of [' and ', ', and ', ', then ', ' and then ']) {
      const joined = result(separator);
      assert.equal(joined.actor,'Shared',subject + separator);
      assert.equal(separate.actor,joined.actor);
      assert.match(joined.solution,/granted Nimbus access/i);
      assert.match(joined.solution,/restart the Nimbus application/i);
    }
  }
});

test('a request to confirm access does not transfer responsibility to the employee', () => {
  const d = sample();
  for (const step of ['confirm access.', 'check your access now.', 'verify permissions.']) {
    d.comments = [comment('analyst','I granted Nimbus access and you need to ' + step,0),
      comment('employee','That worked!',1)];
    assert.equal(sandbox(d).reader.assess(key).candidate.actor,'IT');
  }
});

test('an employee prohibition stays attached to IT work', () => {
  for (const sep of [' and ', '. ', ', then ']) {
    const d = sample();
    d.comments = [comment('analyst','I granted Nimbus access' + sep + 'you must not restart the app.',0),
      comment('employee','That worked!',1)];
    const fix = sandbox(d).reader.assess(key).candidate;
    assert.equal(fix.actor,'IT');
    assert.match(fix.solution,/must not restart/);
  }
});

test('opening an app does not supply missing steps shown only in a screenshot', () => {
  const d = sample();
  d.comments[0].body = 'Open Nimbus and follow the steps shown in the screenshot.';
  assert.equal(sandbox(d).reader.assess(key).reason, 'screenshot_only');
  d.comments[0].body = 'I restored Nimbus access. See the screenshot of the error.';
  assert.equal(sandbox(d).reader.assess(key).candidate.screenshot, 'No');
});

test('an IT grant followed by instructions from the same analyst verifies all three comments', () => {
  const d = sample();
  d.comments = [comment('analyst', 'I granted Nimbus access.', 0),
    comment('analyst', 'Please restart Nimbus.', 1), comment('employee', 'That worked!', 2)];
  const {candidate} = sandbox(d).reader.assess(key);
  assert.equal(candidate.actor, 'Shared');
  assert.match(candidate.solution, /granted Nimbus access[\s\S]*restart Nimbus/i);
  const edited = sandbox(d, path => path.endsWith('/comment/1')
    ? {body:{...d.comments[0],jsdPublic:false}} : null);
  assert.equal(edited.reader.assess(key).reason, 'evidence_changed');
});
const people = {
  analyst: {accountId:'a', displayName:'Jordan Example', accountType:'atlassian'},
  employee: {accountId:'e', displayName:'Avery Example', accountType:'atlassian'},
  other: {accountId:'o', displayName:'Kim Fiction', accountType:'atlassian'},
  bot: {accountId:'b', displayName:'Synthetic agent', accountType:'app'}
};

function comment(author, body, i) {
  return {id:String(i+1), author:people[author], body, jsdPublic:true,
    created:new Date(Date.parse('2030-03-09T20:00:00Z') + i * 60000).toISOString()};
}

function sample(example = examples[0]) {
  return {
    issue: {
      key, properties:{'request.channel.type':{value:'email'}},
      fields:{summary:example.summary, description:'', assignee:people.analyst, reporter:people.employee,
        resolutiondate:'2030-03-11T03:59:59.999+0000', status:{statusCategory:{key:'done'}},
        [config.slackField]:null, [config.sourceField]:{value:'email'}}
    },
    comments: example.comments.map((c,i) => comment(c.author, c.body, i)),
    history: []
  };
}

// Fetch is replaced before evaluating the module. No network, credentials or Apps Script account.
function sandbox(data = sample(), override = () => null, settings = config) {
  const calls = [];
  const UrlFetchApp = {
    fetch(url, opts) {
      const {pathname:path,searchParams:params} = new URL(url);
      calls.push({url, path, opts});
      const alt = override(path, params, opts);
      const page = (records, field) => {
        const startAt = Number(params.get('startAt'));
        // One record per page exercises the continuation logic.
        return {startAt, total:records.length, [field]:records.slice(startAt,startAt+1)};
      };
      let result;
      if (alt) result = alt.body;
      else if (path.endsWith('/' + key)) result = data.issue;
      else if (path.endsWith('/comment')) result = page(data.comments,'comments');
      else if (path.endsWith('/changelog')) result = page(data.history,'values');
      else if (/\/comment\/\d+$/.test(path)) result = data.comments.find(c => path.endsWith('/'+c.id));
      else throw Error('No fixture');
      return {getResponseCode:() => alt?.status || 200, getContentText:() => JSON.stringify(result),
        getHeaders:() => alt?.headers || {}};
    }
  };
  const Utilities = {
    DigestAlgorithm:{SHA_256:'sha256'}, Charset:{UTF_8:'utf8'}, sleep:() => {},
    base64Encode:s => Buffer.from(s).toString('base64'),
    computeDigest:(algorithm, s, charset) => [...createHash(algorithm).update(s, charset).digest()],
    formatDate(date, zone, pattern) {
      assert.equal(zone,'America/New_York');
      assert.equal(pattern,"yyyy-MM-dd'T'HH:mm:ss.SSSZ");
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US',{
        timeZone:zone, hourCycle:'h23', hour:'2-digit', minute:'2-digit', second:'2-digit',
        year:'numeric', month:'2-digit', day:'2-digit', fractionalSecondDigits:3, timeZoneName:'longOffset'
      }).formatToParts(date).map(p=>[p.type,p.value]));
      return parts.year+'-'+parts.month+'-'+parts.day+'T'+parts.hour+':'+parts.minute+':'+parts.second+'.'+
        parts.fractionalSecond+parts.timeZoneName.replace('GMT','').replace(':','');
    }
  };
  const context = {UrlFetchApp, Utilities};
  vm.runInNewContext(source, context);
  return {reader:context.JiraReader.create(settings), calls};
}

for (const entry of examples) test('shared evidence fixture: '+entry.name, () => {
  const {reader} = sandbox(sample(entry));
  const result = reader.assess(key);
  assert.equal(result.kind === 'eligible',entry.expected.eligible);
  if (entry.expected.eligible) {
    assert.equal(result.candidate.actor,entry.expected.actor);
    assert.equal(result.candidate.screenshot,entry.expected.screenshotOnly ? 'Yes' : 'No');
    assert.match(result.candidate.stamp,/^[a-f\d]{64}$/);
    assert.equal(result.candidate.resolved,'2030-03-10T23:59:59.999-04:00');
  } else if (entry.expected.screenshotOnly) {
    assert.equal(result.kind,'hold');
    assert.equal(result.reason,'screenshot_only');
  }
});

test('New York DST boundaries, opaque search tokens and a read-only Cloud gateway', () => {
  const rows = [
    '2030-03-04T04:59:59Z', '2030-03-04T05:00:00Z',
    '2030-03-11T03:59:59.999Z', '2030-03-11T04:00:00Z'
  ].map((resolutiondate,i) => ({key:'LAB-'+(i+1),fields:{resolutiondate}}));
  const cloudId = '00000000-0000-4000-8000-000000000001';
  const {reader,calls} = sandbox(sample(), (path, params, opts) => {
    const body = JSON.parse(opts.payload);
    return {body:body.nextPageToken ? {isLast:true,issues:[]} :
      {isLast:false,issues:rows,nextPageToken:'abc/=/+'}};
  }, {...config,cloudId});
  const page = reader.search(week,'');
  assert.deepEqual([...page.keys],['LAB-2','LAB-3']);
  assert.equal(reader.search(week,page.next).next,'');
  const {url,opts} = calls[1];
  assert.equal(url,'https://api.atlassian.com/ex/jira/'+cloudId+'/rest/api/3/search/jql');
  assert.equal(opts.followRedirects,false);
  assert.equal(opts.method,'post');
  assert.equal(JSON.parse(opts.payload).nextPageToken,'abc/=/+');
  assert.match(JSON.parse(opts.payload).jql,/resolutiondate >= "2030-03-02"/);
});

test('search gaps, invalid credentials and unsupported destinations fail closed', () => {
  for (const body of [{issues:[],isLast:false}, {issues:[],nextPageToken:'again'},
                        {issues:[{key:'OTHER-1'}]}, {warningMessages:['sensitive'],issues:[]}, {}]) {
    const {reader} = sandbox(sample(), () => ({body}));
    assert.throws(() => reader.search(week,'again'), /Jira/);
  }
  for (const patch of [{site:'http://example.atlassian.net'}, {site:'https://example.atlassian.net.evil.test'},
                        {project:'LAB OR key'}, {cloudId:'../../other'}, {token:''}, {slackField:'invalid'}]) {
    assert.throws(() => sandbox(sample(),undefined,{...config,...patch}), /configuration/);
  }
  const {reader} = sandbox();
  assert.throws(() => reader.assess('../other'), /issue key/);
});

test('rate limits retry within bounds; transport and response bodies stay private', () => {
  let n = 0;
  const a = sandbox(sample(), () => ++n === 1 ? {status:429} : null);
  assert.equal(a.reader.assess(key).kind,'eligible');
  const b = sandbox(sample(), () => ({status:503,body:'untrusted'}));
  assert.throws(() => b.reader.assess(key), /^Error: Jira read failed \(HTTP 503\)\.$/);
  assert.equal(b.calls.length,3);
  const c = sandbox(sample(), () => { throw new Error('private content'); });
  assert.throws(() => c.reader.assess(key), /^Error: Jira transport failed\. Retry the scan\.$/);
  assert.equal(c.calls.length,3);
});

test('a transient transport failure retries the same read and preserves the evidence', () => {
  let attempts=0;
  const fixture=sandbox(sample(),path=>{
    if (path.endsWith('/comment/2') && ++attempts < 3) throw Error('unavailable');
    return null;
  });
  assert.equal(fixture.reader.assess(key).kind,'eligible');
  assert.equal(attempts,3);
});

test('the original channel and Slack field are both required, including rich-text links', () => {
  for (const edit of [
    data => {data.issue.fields[config.slackField]='present';},
    data => {data.issue.fields[config.sourceField]={value:'portal'};},
    data => {data.issue.properties['request.channel.type']={value:'api'};},
    data => {data.issue.fields.description='Escalated through Slack';},
    data => {data.issue.fields.description={type:'doc',content:[{type:'inlineCard',attrs:{url:'https://example.slack.com/archives/abc'}}]};},
    data => {data.comments.unshift(comment('bot','Raised a private request for you',9));},
    data => {data.issue.fields.description='Filed on behalf of another user';},
    data => {data.issue.fields.status.statusCategory.key='open';}
  ]) {
    const data = sample();
    edit(data);
    assert.equal(sandbox(data).reader.assess(key).kind,'excluded');
  }
  const data = sample();
  delete data.issue.fields[config.slackField];
  assert.throws(() => sandbox(data).reader.assess(key), e =>
    /field missing/.test(e.message) && e.holdReason === 'required_field_missing');
  const changed = sample();
  changed.issue.key = 'LAB-998';
  assert.throws(() => sandbox(changed).reader.assess(key), e => e.holdReason === 'issue_changed');
});

test('missing property is read separately, empty ADF is blank, and portal is eligible', () => {
  const data = sample();
  delete data.issue.properties;
  data.issue.fields[config.sourceField]={value:'portal'};
  data.issue.fields[config.slackField]={type:'doc',content:[{type:'paragraph'}]};
  const {reader} = sandbox(data, path => path.endsWith('/properties/request.channel.type') ?
    {body:{value:{value:'portal'}}} : null);
  assert.equal(reader.assess(key).kind,'eligible');
});

test('reopened tickets, edited instructions, conflicting actions and quoted thanks do not qualify', () => {
  for (const edit of [
    d => { d.history=[{id:'12', created:'2030-03-09T20:02:00Z',items:[{field:'resolution',from:'1',to:null}]}]; },
    d => { d.comments[0].updated='2030-03-09T20:03:00Z'; },
    d => { d.comments[0].author=people.bot; },
    d => { d.comments[0].jsdPublic=false; },
    d => { d.comments[1].author=people.other; },
    d => { d.comments[1].body='Thanks\n> That worked!'; },
    d => { d.comments[1].body='If I can sign in to Nimbus I will let you know.'; },
    d => { d.comments[1].body='That worked but I still cannot sign in.'; },
    d => { d.comments[1].body='I can open the calendar now.'; },
    d => { d.comments[1].body='That worked!'; d.comments.splice(1,0,{...comment('other','I granted access.',3),created:'2030-03-09T20:00:20Z'}); }
  ]) {
    const data = sample(); edit(data);
    assert.notEqual(sandbox(data).reader.assess(key).kind,'eligible',String(edit));
  }
});

test('both evidence links are directly verified and bind approval to the evidence', () => {
  const data = sample(examples[2]);
  const {reader,calls} = sandbox(data);
  const first = reader.assess(key).candidate;
  assert.ok(!first.solution.includes('Restart'));
  assert.match(first.analystLink,/focusedCommentId=2#comment-2$/);
  assert.match(first.employeeLink,/focusedCommentId=3#comment-3$/);
  assert.deepEqual(calls.slice(-2).map(c=>c.path),['/rest/api/3/issue/LAB-17/comment/2','/rest/api/3/issue/LAB-17/comment/3']);
  assert.equal(reader.assess(key).candidate.stamp,first.stamp);
  data.comments[2].body='I can open Nimbus now.';
  assert.notEqual(reader.assess(key).candidate.stamp,first.stamp);
  for (const stale of [{body:{...data.comments[2],body:'Replaced'}}, {status:404}, {body:{...data.comments[2],jsdPublic:false}}]) {
    const row = sandbox(data,path => path.endsWith('/comment/3') ? stale : null).reader.assess(key);
    assert.equal(row.kind,'hold');
  }
});

test('without visibility flags verify the two public comments against JSM', () => {
  const data = sample();
  data.comments.forEach(c=>delete c.jsdPublic);
  for (const visible of [true,false]) {
    const {reader} = sandbox(data, path => path.startsWith('/rest/servicedeskapi/') ?
      {body:{...data.comments[Number(path.slice(-1))-1],public:visible}} : null);
    assert.equal(reader.assess(key).kind,visible ? 'eligible':'hold');
  }
});

test('malformed comment and history pages cannot silently truncate evidence', () => {
  for (const path of ['/comment','/changelog']) {
    const {reader} = sandbox(sample(), (p) => p.endsWith(path) ? {body:{
      startAt:0, total:2, comments:[], values:[]
    }} : null);
    assert.throws(() => reader.assess(key), e => /Incomplete/.test(e.message) && !e.holdReason);
  }
});

test('redacts names and addresses and holds unsafe wording', () => {
  const data = sample();
  data.issue.fields.summary='Avery Example: Nimbus issue for @help and a@example.org';
  data.comments[0].body='Open Nimbus settings for Avery and check https://example.invalid/secret';
  const {reader} = sandbox(data);
  const row = reader.assess(key);
  assert.equal(row.kind,'eligible');
  assert.doesNotMatch(JSON.stringify(row),/Avery|@help|example.org|example.invalid/);
  data.issue.fields.summary='=IMPORTXML("https://example.invalid", "Nimbus")';
  assert.equal(reader.assess(key).kind,'hold');
  data.issue.fields.summary='Nimbus password: 123456';
  assert.equal(reader.assess(key).kind,'hold');
});

test('private or intervening fixes cannot be credited to an earlier public suggestion', () => {
  for (const restriction of [{jsdPublic:false}, {visibility:{type:'role'}}]) {
    const data = sample(examples[2]);
    Object.assign(data.comments[1], restriction);
    assert.notEqual(sandbox(data).reader.assess(key).kind, 'eligible');
    const unverified = sample();
    Object.assign(unverified.comments[1],restriction);
    assert.notEqual(sandbox(unverified).reader.assess(key).kind, 'eligible');
  }
  const data = sample(examples[2]);
  data.comments[1].body='Your Nimbus access has been restored.';
  assert.equal(sandbox(data).reader.assess(key).candidate.actor,'IT');
});

test('a later failure or an unrelated fix invalidates earlier confirmation', () => {
  for (const text of ['The same issue is back.', 'Still getting an error.', 'It no longer works.',
                      'I figured it out myself.', 'Someone else helped on the call.']) {
    const data = sample();
    data.comments.push(comment('employee',text,2));
    assert.notEqual(sandbox(data).reader.assess(key).kind, 'eligible', text);
  }
});

test('malformed or unavailable evidence never leaks source material', () => {
  for (const change of [{body:null},{jsdPublic:'private'},{updated:'2030-03-09T19:00:00Z'}]) {
    const data = sample();
    Object.assign(data.comments[1],change);
    assert.equal(sandbox(data).reader.assess(key).kind,'hold');
  }
  const data = sample();
  data.comments[1].body={type:'doc', content:'private content'};
  assert.throws(() => sandbox(data).reader.assess(key),e =>
    e.weeklySafe && e.message === 'Incomplete Jira response.' && e.holdReason === 'incomplete_issue_data');
  const forbidden = sandbox(sample(),path=>path.endsWith('/comment/2') ? {status:403} : null);
  assert.equal(forbidden.reader.assess(key).kind,'hold');
  for (const status of [401,403]) {
    const denial = sandbox(sample(),()=>({status,body:'private content'}));
    assert.throws(() => denial.reader.assess(key), e => e.weeklySafe && e.status === status);
  }
});

test('ADF ignores quoted claims, redacts mentions and never publishes credentials', () => {
  const data = sample();
  data.comments[0].body={type:'doc',content:[{type:'paragraph', content:[
    {type:'text',text:'Open Nimbus settings for '},
    {type:'mention',attrs:{text:'@Private User'}},
    {type:'text',text:' to reconnect.'}
  ]}]};
  const {reader} = sandbox(data);
  assert.equal(reader.assess(key).candidate.solution,'Open Nimbus settings for [person] to reconnect.');
  data.comments[1].body={type:'doc',content:[{type:'blockquote',content:[{type:'text',text:'That worked!'}]}]};
  assert.notEqual(reader.assess(key).kind,'eligible');
  data.comments[1].body='That worked!';
  for (const summary of ['Nimbus password is hidden','Nimbus PIN to hidden',
                         'Nimbus API key = hidden', 'Nimbus\n=2+2', 'x'.repeat(4001)]) {
    data.issue.fields.summary=summary;
    assert.equal(reader.assess(key).reason,'redaction_review');
  }
});

test('native issue about Slack is distinct from a Slack handoff', () => {
  const data = sample();
  data.issue.fields.description = 'Unable to see Nimbus in Slack.';
  assert.equal(sandbox(data).reader.assess(key).kind, 'eligible');
});

test('a handoff marker in the summary excludes the issue, a product mention does not', () => {
  const data = sample();
  const {reader} = sandbox(data);
  data.issue.fields.summary = 'Nimbus in Slack fails';
  assert.equal(reader.assess(key).kind, 'eligible');
  data.issue.fields.summary = '[Slack] Nimbus sign-in fails';
  assert.equal(reader.assess(key).kind, 'excluded');
});

test('a greeting before written instructions is omitted from the confirmed employee fix', () => {
  const data = sample();
  data.comments[0].body = 'Hi Avery, please open Nimbus settings and clear the cache.';
  const result = sandbox(data).reader.assess(key);
  assert.equal(result.kind, 'eligible');
  assert.equal(result.candidate.actor, 'Employee');
  assert.match(result.candidate.solution, /^(?:please )?open Nimbus settings and clear the cache\.$/i);
});

test('contracted and passive completed IT interventions retain the actual fix', () => {
  for (const body of ['I’ve granted you access to Nimbus.', 'Your Nimbus account has been reactivated.']) {
    const data = sample(examples[1]);
    data.comments[0].body = body;
    const result = sandbox(data).reader.assess(key);
    assert.equal(result.kind, 'eligible', body);
    assert.equal(result.candidate.actor, 'IT');
    assert.match(result.candidate.solution, /granted|reactivated/i);
    assert.match(result.candidate.solution, /Nimbus/);
  }
});

test('terse positive replies establish success but courtesy and closure alone do not', () => {
  const data = sample();
  const {reader} = sandbox(data);
  for (const reply of ['Worked, thanks!', 'Working now, thank you!']) {
    data.comments[1].body = reply;
    const result = reader.assess(key);
    assert.equal(result.kind, 'eligible', reply);
    assert.equal(result.candidate.explicit, false);
    assert.match(result.candidate.employeeLink, /focusedCommentId=2#comment-2$/);
  }
  for (const reply of ['Thanks!', 'Please close this request.', 'Will try, thanks!']) {
    data.comments[1].body = reply;
    assert.notEqual(reader.assess(key).kind, 'eligible', reply);
  }
});

test('a recurrence overrides success in the same reply or a later reply', () => {
  for (const replies of [['That worked yesterday. Nimbus broke again.'], ['That worked!', 'Nimbus broke again.']]) {
    const data = sample();
    data.comments = [data.comments[0], ...replies.map((text, i) => comment('employee', text, i + 1))];
    assert.notEqual(sandbox(data).reader.assess(key).kind, 'eligible', replies.join(' '));
  }
});

test('reporting a coworker’s success or a different intervention is not employee confirmation', () => {
  for (const reply of ['That worked for my coworker.', 'That worked because a coworker fixed it.']) {
    const data = sample();
    data.comments[1].body = reply;
    assert.notEqual(sandbox(data).reader.assess(key).kind, 'eligible', reply);
  }
});

test('a screenshot request or proof of an IT action contains no image-only instructions', () => {
  for (const text of ['Can you send me a screenshot?', 'Attached screenshot confirms the new permissions.']) {
    const data = sample(examples[1]);
    data.comments[0].body = 'I granted Nimbus access. ' + text;
    const result = sandbox(data).reader.assess(key);
    assert.equal(result.kind, 'eligible', text);
    assert.equal(result.candidate.actor, 'IT');
    assert.equal(result.candidate.screenshot, 'No', text);
    assert.equal(result.candidate.solution, 'I granted Nimbus access.');
  }
});

test('written action referencing a screenshot is still an employee step', () => {
  const data = sample();
  data.comments[0].body = 'Click the Nimbus button shown in the screenshot.';
  const result = sandbox(data).reader.assess(key);
  assert.equal(result.kind, 'eligible');
  assert.equal(result.candidate.actor, 'Employee');
  assert.equal(result.candidate.screenshot, 'No');
  assert.equal(result.candidate.solution, data.comments[0].body);
});

test('administrative closure preserves an earlier confirmation, other work does not', () => {
  for (const body of ["I'll close this ticket now.", "We will be closing your request.", "I can mark this issue as resolved."]) {
    const data = sample();
    data.comments.push(comment('analyst', body, 3));
    const result = sandbox(data).reader.assess(key);
    assert.equal(result.kind, 'eligible', body);
    assert.match(result.candidate.analystLink, /comment-1$/);
  }
  for (const body of ["I'll close this and restart Nimbus.", "I will reassign the app."]) {
    const data = sample();
    data.comments.push(comment('analyst', body, 3));
    assert.notEqual(sandbox(data).reader.assess(key).kind, 'eligible');
  }
});

test('ambiguous progress stays in private review and courtesy is excluded', () => {
  const data = sample();
  data.comments[1].body = 'I clicked the button and the screen changed.';
  assert.equal(sandbox(data).reader.assess(key).kind, 'hold');
  data.comments[1].body = 'Thanks for helping!';
  assert.equal(sandbox(data).reader.assess(key).kind, 'excluded');
});

test('a human reply mentioning automation needs review, a bot cannot confirm success', () => {
  const data = sample();
  data.comments[1].body = 'That worked! The auto-reply is now enabled.';
  const row = sandbox(data).reader.assess(key);
  assert.equal(row.kind, 'hold');
  assert.equal(row.reason, 'check_automated_reply');
  data.comments[1].author = people.bot;
  assert.equal(sandbox(data).reader.assess(key).kind, 'excluded');
});

test('capability questions and access status do not establish employee instructions', () => {
  for (const text of ['Can you access Nimbus?', 'Can you open Nimbus now?', 'Access to Nimbus is pending.']) {
    const data = sample(examples[1]);
    data.comments[0].body = text;
    assert.notEqual(sandbox(data).reader.assess(key).kind, 'eligible', text);
  }
});

test('a polite request for a concrete employee step remains actionable', () => {
  const data = sample();
  data.comments[0].body = 'Could you please clear the Nimbus cache?';
  data.comments[1].body = 'That worked!';
  const result = sandbox(data).reader.assess(key);
  assert.equal(result.kind, 'eligible');
  assert.equal(result.candidate.actor, 'Employee');
  assert.match(result.candidate.solution, /clear the Nimbus cache/i);
});

test('a login check preserves credit for the latest completed IT intervention', () => {
  const fix = 'I restored your Nimbus assignment.';
  const check = 'Can you sign in to Nimbus now?';
  for (const sameComment of [true,false]) {
    const data = sample(examples[2]);
    data.comments = [comment('analyst','Restart the Nimbus client.',0),
      comment('analyst',sameComment ? fix + ' ' + check : fix,1)];
    if (!sameComment) data.comments.push(comment('analyst',check,2));
    data.comments.push(comment('employee','I can sign in to Nimbus now.',3));
    const result = sandbox(data).reader.assess(key);
    assert.equal(result.kind, 'eligible');
    assert.equal(result.candidate.actor, 'IT');
    assert.equal(result.candidate.solution, fix);
    assert.match(result.candidate.analystLink, /comment-2$/);
    assert.match(result.candidate.employeeLink, /comment-4$/);
  }
});

test('seeing or receiving a diagnostic with a matching product name is not success', () => {
  for (const reply of ['I can now see a Nimbus error.', 'I received the Nimbus error.']) {
    const data = sample();
    data.comments[1].body = reply;
    assert.notEqual(sandbox(data).reader.assess(key).kind, 'eligible', reply);
  }
});

test('temporary improvement and a different workaround cannot confirm the proposed fix', () => {
  for (const reply of ['That worked for ten minutes.', 'I used my phone instead and that worked.']) {
    const data = sample();
    data.comments[1].body = reply;
    assert.notEqual(sandbox(data).reader.assess(key).kind, 'eligible', reply);
  }
});

test('a later unresolved symptom cancels previously accepted success', () => {
  for (const reply of ['It isn’t fixed.', 'The error persists.', 'It won’t open.', 'I no longer have access.']) {
    const data = sample();
    data.comments.push(comment('employee',reply,2));
    assert.notEqual(sandbox(data).reader.assess(key).kind, 'eligible', reply);
  }
});

test('negating the symptom alongside explicit success confirms recovery', () => {
  const data = sample();
  data.comments[1].body = 'I no longer get the error. It works now.';
  assert.equal(sandbox(data).reader.assess(key).kind, 'eligible');
});

test('pre-reopen success cannot cause a hold or displace a fresh evidence pair', () => {
  const data = sample();
  data.history = [{id:'12',created:'2030-03-09T20:02:00Z',items:[{field:'resolution',from:'1',to:null}]}];
  const {reader} = sandbox(data);
  assert.equal(reader.assess(key).kind, 'excluded');
  data.comments.push(comment('analyst','I restored your Nimbus assignment.',3),
    comment('employee','I can sign in to Nimbus now.',4));
  const result = reader.assess(key);
  assert.equal(result.kind, 'eligible');
  assert.equal(result.candidate.actor, 'IT');
  assert.match(result.candidate.analystLink, /comment-4$/);
  assert.match(result.candidate.employeeLink, /comment-5$/);
});

test('an IT action survives a conditional check in the same sentence', () => {
  const data = sample();
  data.comments[0].body = 'I added your Nimbus membership, please let me know if you still need help.';
  data.comments[1].body = 'That worked!';
  const {candidate} = sandbox(data).reader.assess(key);
  assert.equal(candidate.actor, 'IT');
  assert.equal(candidate.solution, 'I added your Nimbus membership');
  data.comments[0].body = 'If I added your Nimbus membership, would that help?';
  assert.notEqual(sandbox(data).reader.assess(key).kind, 'eligible');
});

test('a completed search and close request establish an outcome together', () => {
  const data = sample();
  data.comments[0].body = 'Open the search panel and select Recent.';
  data.comments[1].body = 'Found the missing workspace. You can close the ticket.';
  assert.equal(sandbox(data).reader.assess(key).kind, 'eligible');
  for (const reply of ['Please close the ticket.', 'Found the error. You can close this ticket.',
    'Found the guide. You can close the ticket.', 'It looks good but I cannot log in.']) {
    data.comments[1].body = reply;
    assert.notEqual(sandbox(data).reader.assess(key).kind, 'eligible', reply);
  }
});

test('a conditional closure warning is distinct from a failed intervention', () => {
  const d = sample();
  const warning = 'Closing the request. If the case was closed in error, reply to reopen.';
  d.comments.push(comment('analyst', warning, 2));
  assert.equal(sandbox(d).reader.assess(key).kind, 'eligible');
  for (const failure of ['I removed the role in error.', 'The reset failed.']) {
    d.comments[2].body = failure + ' ' + warning;
    assert.notEqual(sandbox(d).reader.assess(key).kind, 'eligible');
  }
});

test('closing messages may offer a future reopening without promising new work', () => {
  for (const message of [
    'I am marking your ticket as resolved. If needed, we can reopen this ticket.',
    "Thanks for checking the change. I'll close this ticket. Please reply if you need assistance."
  ]) {
    const data = sample();
    data.comments.push(comment('analyst',message,2));
    assert.equal(sandbox(data).reader.assess(key).kind,'eligible',message);
  }
  for (const message of ["I'll close the ticket and reset the device.", 'We will update Nimbus then close the ticket.']) {
    const data = sample();
    data.comments.push(comment('analyst',message,2));
    assert.notEqual(sandbox(data).reader.assess(key).kind,'eligible',message);
  }
});

test('a user can confirm a mail feature without auto-responders qualifying', () => {
  const data = sample();
  data.comments[0].body = 'I enabled the mailbox rule.';
  data.comments[1].body = 'The out of office feature is working now!';
  assert.equal(sandbox(data).reader.assess(key).kind, 'eligible');
  for (const reply of ["I'm out of office. It worked.", "Out of office. That worked!",
    "That worked! I am currently out of the office until next Monday."]) {
    data.comments[1].body = reply;
    assert.notEqual(sandbox(data).reader.assess(key).kind,'eligible',reply);
  }
});

test('missing written steps, conflicting outcomes and unverified authors have distinct reasons', () => {
  const data = sample();
  data.comments[0].body = 'Can you open Nimbus now?';
  data.comments[1].body = 'That worked!';
  const {reader} = sandbox(data);
  assert.equal(reader.assess(key).reason, 'check_written_action');
  data.comments[0] = comment('other','I restored your Nimbus access.',0);
  assert.equal(reader.assess(key).reason, 'check_analyst_identity');
  data.comments[0].author = people.analyst;
  data.comments[1].body = 'I can now open Nimbus, but the folder is still broken.';
  assert.equal(reader.assess(key).reason, 'check_conflicting_outcome');
  data.comments[1].body = 'That worked!';
  data.comments.push(comment('analyst','I updated the Nimbus membership.',2));
  assert.equal(reader.assess(key).reason, 'check_intervention');
});

test('a pointer needs an operation and future testing cannot confirm it', () => {
  const data=sample();
  const {reader}=sandbox(data);
  data.comments[0].body = 'Please use this link to add the shared Nimbus workspace.';
  data.comments[1].body = 'That worked!';
  assert.equal(reader.assess(key).kind,'eligible');
  for (const reply of ["All good, I'll test tomorrow.", 'Looks good, we will verify later.']) {
    data.comments[1].body = reply;
    assert.notEqual(reader.assess(key).kind, 'eligible', reply);
  }
  data.comments[1].body = 'That worked!';
  data.comments[0].body = 'Please follow the link.';
  assert.notEqual(reader.assess(key).kind,'eligible');
});

test('a polite status question and an offer to reopen preserve the actual actor', () => {
  const data = sample();
  data.comments[0].body = 'I restored Nimbus access. Can you please sign in now?';
  data.comments[1].body = 'It works now.';
  data.comments.push(comment('analyst', 'I am marking your ticket as resolved. If you need more help, we can always re-open this ticket.', 2));
  assert.equal(sandbox(data).reader.assess(key).candidate.actor,'IT');
});

test('an explicit submission is distinct from opening a support ticket', () => {
  const data = sample();
  data.comments[0].body = 'Open the Nimbus invoice screen and choose Send.';
  data.comments[1].body = 'I was able to submit my invoice.';
  const {reader}=sandbox(data);
  assert.equal(reader.assess(key).kind,'eligible');
  data.comments[1].body = 'I was able to submit a support ticket.';
  assert.notEqual(reader.assess(key).kind,'eligible');
});

test('a proven previous assignee can supply evidence after a handoff', () => {
  const data = sample();
  data.comments[0].author = people.other;
  data.history = [{id:'18',created:'2030-03-09T20:10:00Z',
    items:[{fieldId:'assignee',from:'o',to:'a'}]}];
  const {reader} = sandbox(data);
  assert.equal(reader.assess(key).kind,'eligible');
  for (const time of ['2030-03-09T19:55:00Z','2030-03-09T20:00:00Z']) {
    data.history[0].created = time;
    assert.notEqual(reader.assess(key).kind,'eligible');
  }
  data.history[0].created = '2030-03-09T20:10:00Z';
  for (const item of [{from:'o',to:'someone-else'}, {from:null,to:'a'},
    {fromString:'Kim Fiction',to:'a'}]) {
    data.history[0].items = [{field:'assignee',...item}];
    assert.notEqual(reader.assess(key).kind,'eligible');
  }
});

test('a later reporter change must not retroactively grant employee identity', () => {
  const data=sample();
  data.history=[{id:'19',created:'2030-03-09T20:03:00Z',
    items:[{fieldId:'reporter',from:'o',to:'e'}]}];
  assert.notEqual(sandbox(data).reader.assess(key).kind,'eligible');
});

test('a separately verified analyst can establish an action but never self-confirm it', () => {
  const data=sample();
  data.comments[0].author=people.other;
  data.comments[0].body='Added the employee to the Nimbus team.';
  data.comments[1].body='That did it!';
  assert.notEqual(sandbox(data).reader.assess(key).kind,'eligible');
  const {reader}=sandbox(data,()=>null,{...config,analystIds:['o','e']});
  const result=reader.assess(key);
  assert.equal(result.candidate.actor,'IT');
  assert.equal(result.candidate.explicit,false);
  data.comments[0].author=people.employee;
  assert.notEqual(reader.assess(key).kind,'eligible');
});

test('creating a resource is different from opening a support request', () => {
  const data=sample();
  const {reader}=sandbox(data);
  data.comments[0].body='I created your Nimbus workspace.';
  data.comments[1].body='Problem resolved. Please close this ticket.';
  assert.equal(reader.assess(key).candidate.actor,'IT');
  for (const reply of ['Please mark this resolved. Please close the ticket.', 'I hope this is resolved.',
    'This should be resolved. Please close this ticket.', 'I will verify tomorrow.']) {
    data.comments[1].body=reply;
    assert.notEqual(reader.assess(key).kind,'eligible',reply);
  }
  data.comments[1].body='That worked!';
  data.comments[0].body='I created a new support ticket.';
  assert.notEqual(reader.assess(key).kind,'eligible');
});

test('accept positive verification after a completed IT action and reject a plan', () => {
  const data=sample();
  data.comments[0].body='I granted your Nimbus permissions. Can you verify the console?';
  data.comments[1].body='Everything looks good from here. Thank you!';
  const {reader}=sandbox(data);
  assert.equal(reader.assess(key).candidate.actor,'IT');
  for (const reply of ['The plan looks good.', 'Looks good. I will test later.',
    'Everything looks good, but I still cannot open Nimbus.', 'That did it for a few minutes.']) {
    data.comments[1].body=reply;
    assert.notEqual(reader.assess(key).kind,'eligible',reply);
  }
});

test('an inline image alone does not make a written IT action screenshot-only', () => {
  const d=sample();
  d.comments=[comment('analyst','I granted Nimbus access. Please confirm.\n[media]\n[media]',0),
    comment('employee','I can access Nimbus now.',1)];
  const result=sandbox(d).reader.assess(key);
  assert.equal(result.candidate.actor,'IT');
  assert.equal(result.candidate.screenshot,'No');
  d.comments[0].body='I granted Nimbus access. See below for steps.\n[media]';
  assert.equal(sandbox(d).reader.assess(key).candidate.screenshot,'Yes');
  d.comments[0].body='[media]';
  assert.notEqual(sandbox(d).reader.assess(key).kind,'eligible');
});

test('an inline image cannot supply the missing object of a fix or required settings', () => {
  for (const text of ['I granted ', 'I enabled Nimbus access. Apply these settings: ', 'Please use these values:\n']) {
    const d = sample();
    d.comments = [comment('analyst', {
      type: 'doc', content: [{type: 'paragraph', content: [
        {type: 'text', text}, {type: 'mediaInline'}
      ]}]
    }, 0), comment('employee', 'That worked!', 1)];
    assert.equal(sandbox(d).reader.assess(key).reason, 'screenshot_only', text);
  }
});

function unassignedWorkflow() {
  const d=sample();
  d.issue.fields.assignee=null;
  d.issue.fields.resolutiondate='2030-03-09T20:10:00.000Z';
  d.comments=[comment('analyst','I enabled Nimbus access. Please confirm.\n[media]',0),
    comment('employee','I can access Nimbus now.',2)];
  const status=(to,toString)=>({fieldId:'status',to,toString});
  d.history=[
    {id:'20',created:'2030-03-09T20:01:00Z',author:people.analyst,items:[status('2','Waiting for customer')]},
    {id:'21',created:'2030-03-09T20:02:05Z',author:people.bot,items:[status('3','Waiting for support')]},
    {id:'22',created:'2030-03-09T20:10:00.078Z',author:people.analyst,
      items:[{fieldId:'resolution',from:null,to:'1',toString:'Done'},status('4','Closed')]}
  ];
  return d;
}

test('an unassigned public fix requires the same human to request verification and resolve after confirmation', () => {
  const d=unassignedWorkflow();
  const original=sandbox(d).reader.assess(key);
  assert.equal(original.kind,'eligible');
  assert.equal(original.candidate.actor,'IT');
  assert.equal(original.candidate.screenshot,'No');
  d.history.reverse();
  assert.equal(sandbox(d).reader.assess(key).candidate.stamp,original.candidate.stamp);
  d.history[0].id='29';
  assert.notEqual(sandbox(d).reader.assess(key).candidate.stamp,original.candidate.stamp);
});

test('an unassigned ticket needs a positive, newly set resolution', () => {
  for (const change of [{fromString: 'Cancelled'}, {toString: "Won't fix"}, {toString: 'Not completed'},
    {toString: 'Duplicate'}, {toString: null}]) {
    const d = unassignedWorkflow();
    Object.assign(d.history[2].items[0], change);
    assert.notEqual(sandbox(d).reader.assess(key).kind, 'eligible', JSON.stringify(change));
  }
});

test('unassigned workflow cannot replace a confirmation, override another owner or rely on closure alone', () => {
  for(const change of [
    d=>d.history.shift(), d=>d.history.pop(), d=>d.history[2].items.shift(),
    d=>d.history[0].author=people.other, d=>d.history[2].author=people.bot,
    d=>d.history[2].author=people.other, d=>d.history[0].author=people.employee,
    d=>d.history[0].created='2030-03-09T20:03:00Z',
    d=>d.history[2].created='2030-03-09T20:01:50Z',
    d=>d.history[2].created='2030-03-09T21:10:00Z',
    d=>d.history[1].items.push({field:'assignee',to:'o'}),
    d=>d.issue.fields.assignee=people.other, d=>delete d.issue.fields.assignee,
    d=>d.comments[0].jsdPublic=false, d=>d.comments[1].jsdPublic=false,
    d=>d.comments[1].body='Thanks!', d=>d.comments[1].body='That did not work.',
    d=>d.comments[0].body='I enabled Nimbus access. See screenshot for steps.',
    d=>d.comments[0].body='I will enable Nimbus access tomorrow.',
    d=>d.comments[0].body='Please open Nimbus and sign in again.',
    d=>d.comments[1].updated='2030-03-09T20:11:00Z',
    d=>d.comments.push(comment('employee','It stopped working again.',5))
  ]){
    const d=unassignedWorkflow();
    change(d);
    assert.notEqual(sandbox(d).reader.assess(key).kind,'eligible',String(change));
  }
});

test('first reply on an unassigned issue requires assignment before confirmation', () => {
  const data=sample();
  data.history=[{id:'20',created:'2030-03-09T20:00:30Z',
    items:[{field:'assignee',from:null,to:'a'}]}];
  const {reader}=sandbox(data);
  assert.equal(reader.assess(key).kind,'eligible');
  data.history[0].created='2030-03-09T20:01:30Z';
  assert.notEqual(reader.assess(key).kind,'eligible');
  data.history[0].created='2030-03-09T20:00:30Z';
  data.history[0].items[0].from='o';
  assert.notEqual(reader.assess(key).kind,'eligible');
});

test('a handoff after confirmation preserves ownership at the time of the reply', () => {
  const data = sample();
  data.issue.fields.assignee = people.other;
  data.history = [
    {id:'20', created:'2030-03-09T20:00:30Z', items:[{field:'assignee',from:null,to:'a'}]},
    {id:'21', created:'2030-03-09T20:10:00Z', items:[{field:'assignee',from:'a',to:'o'}]}
  ];
  const {reader} = sandbox(data);
  assert.equal(reader.assess(key).kind, 'eligible');
  data.history[1].created = '2030-03-09T20:00:45Z';
  assert.notEqual(reader.assess(key).kind, 'eligible');
  data.history[1].created = '2030-03-09T20:10:00Z';
  data.history[0].items[0].to = 'someone-else';
  assert.notEqual(reader.assess(key).kind, 'eligible');
});

test('after failure require a fresh method before counting the later success', () => {
  const data=sample();
  data.comments[1].body='I still cannot sign in.';
  data.comments.push(comment('employee','That worked!',4));
  const {reader}=sandbox(data);
  assert.notEqual(reader.assess(key).kind,'eligible');
  data.comments.splice(2,0,comment('analyst','You should be able to add the workspace using the directory panel.',2));
  const result=reader.assess(key);
  assert.equal(result.candidate.actor,'Employee');
  assert.match(result.candidate.analystLink,/comment-3$/);
  data.comments[2].body='Can you confirm whether you are able to add the workspace using the directory panel?';
  assert.notEqual(reader.assess(key).kind,'eligible');
});

test('a private access change invalidates even a positive public follow-up', () => {
  const data=sample();
  data.comments=[comment('analyst','I restored access. Can you confirm?',0),
    {...comment('analyst','Added the employee to Nimbus.',1),jsdPublic:false},
    comment('employee','It looks good from here. Thanks!',2)];
  assert.notEqual(sandbox(data).reader.assess(key).kind,'eligible');
});

test('negated communication delay is separate from a negated fix or a later failure', () => {
  const data=sample();
  data.comments[1].body='Apologies for not replying sooner. It worked!';
  data.comments.push(comment('analyst','Thanks. We will get this request closed out.',2));
  const {reader}=sandbox(data);
  assert.equal(reader.assess(key).kind,'eligible');
  for (const reply of ['Sorry for not updating the client. It did not work.',
    'Apologies for not replying. That worked. The issue is back.', 'Sorry for not updating.']) {
    data.comments[1].body=reply;
    assert.notEqual(reader.assess(key).kind,'eligible',reply);
  }
  data.comments[1].body='It worked!';
  data.comments[2].body='I will get this closed out and reset the device.';
  assert.notEqual(reader.assess(key).kind,'eligible');
});

test('a question naming a specific path can be confirmed by successful use of that path', () => {
  const data=sample();
  const {reader}=sandbox(data);
  data.comments[0].body='Have you clicked the Projects tile in Nimbus?';
  data.comments[1].body='I can now open it through the tile in Nimbus. Everything seems restored.';
  const result=reader.assess(key);
  assert.equal(result.candidate.actor,'Employee');
  assert.equal(result.candidate.solution,'Click the Projects tile in Nimbus');
  for (const reply of ['I clicked the tile.', 'I can open it through the tile in Atlas. It seems restored.',
    'I can now open it through the tile in Atlas.', 'I can now open it through the Finance tile in Nimbus.',
    'I can now open it through the Projects menu in Nimbus.', 'I can now open it via a bookmark.',
    'I can now open it through the tile in Nimbus, but it still fails.', 'I can now see an error on the tile in Nimbus.']) {
    data.comments[1].body=reply;
    assert.notEqual(reader.assess(key).kind,'eligible',reply);
  }
  data.comments[0].body='Can you check your access now?';
  data.comments[1].body='It works now.';
  assert.notEqual(reader.assess(key).kind,'eligible');
});

test('a completed message report matches the employee task, not a mere acknowledgement', () => {
  const data=sample();
  const {reader}=sandbox(data);
  data.comments[0].body='Please report this message using the Shield button.';
  data.comments[1].body='I have reported the message using Shield.';
  assert.equal(reader.assess(key).kind,'eligible');
  for (const reply of ['I opened the message.', 'I reported a different message.',
    'I tried reporting the message but failed.', 'I will report the message.']) {
    data.comments[1].body=reply;
    assert.notEqual(reader.assess(key).kind,'eligible',reply);
  }
  data.comments[0].body='Open the Nimbus inbox.';
  data.comments[1].body='I reported the message.';
  assert.notEqual(reader.assess(key).kind,'eligible');
});

test('a direct positive answer to a resolution check is different from courtesy and partial relief', () => {
  const data=sample();
  const {reader}=sandbox(data);
  data.comments[0].body='If you select Reports in Nimbus you can open Exports via the menu. Confirm whether that solves the issue.';
  data.comments[1].body='This helped! Thanks.';
  const result=reader.assess(key);
  assert.equal(result.candidate.actor,'Employee');
  assert.equal(result.candidate.explicit,false);
  assert.match(result.candidate.solution,/select Reports in Nimbus, then open Exports/);
  for (const reply of ['Thanks.', 'This helped a bit.', 'That helped but only works on mobile.', 'It only works when plugged in.']) {
    data.comments[1].body=reply;
    assert.notEqual(reader.assess(key).kind,'eligible',reply);
  }
  data.comments[0].body='Select Reports in Nimbus.';
  data.comments[1].body='That helped!';
  assert.notEqual(reader.assess(key).kind,'eligible');
});

test('a third-party resolution cannot confirm an earlier intervention', () => {
  const data=sample();
  data.comments[1].body='The issue was resolved by our supplier.';
  assert.equal(sandbox(data).reader.assess(key).reason,'check_external_result');
  data.comments[1].body='The issue was resolved by following those steps. That worked!';
  assert.equal(sandbox(data).reader.assess(key).kind,'eligible');
});

test('a screenshot describing a prior failed grant does not supply the new steps', () => {
  const data=sample();
  data.comments=[comment('analyst','I granted the role. I saw the screenshot of the previous attempt.',1)];
  const result=sandbox(data).reader.assess(key);
  assert.equal(result.kind,'hold');
  assert.equal(result.reason,'check_after_change');
});

test('a milestone or provisional success cannot complete the requested task', () => {
  const d = sample();
  d.issue.fields.summary = 'Missing access to Nimbus';
  d.comments[0].body = 'Please submit the Nimbus access request through the portal.';
  const {reader} = sandbox(d);
  for (const body of ['I submitted my Nimbus access request. Approval is pending.',
    'I was able to submit my Nimbus access request.', 'That should work. I scheduled it for now.',
    'I found the email with the link. I am still trying to figure out how to continue.',
    'I submitted the form. Do I still need to contact the owner?']) {
    d.comments[1].body = body;
    assert.equal(reader.assess(key).reason, 'check_intermediate_step', body);
  }
  d.issue.fields.summary = 'Unable to submit the Nimbus access request';
  d.comments[1].body = 'I was able to submit my Nimbus access request.';
  assert.equal(reader.assess(key).kind, 'eligible');
});

test('a later support update invalidates the earlier milestone until the reporter confirms again', () => {
  const d = sample();
  d.comments = [comment('analyst','Submit the profile change in Nimbus.',0),
    comment('employee','I was able to submit my profile change.',1),
    comment('analyst','Everything is updated now.',2)];
  const {reader} = sandbox(d);
  assert.equal(reader.assess(key).reason, 'check_after_change');
  d.comments[1].body = 'I have already done so.';
  assert.equal(reader.assess(key).reason, 'check_after_change');
  d.comments[2].body = 'Your request is pending approval.';
  assert.equal(reader.assess(key).reason, 'check_intermediate_step');
  d.comments.push(comment('analyst','I updated the Nimbus profile.',3),
    comment('employee','That worked!',4));
  assert.equal(reader.assess(key).candidate.actor,'IT');
  assert.match(reader.assess(key).candidate.employeeLink, /#comment-5$/);
});

test('a retraction or indirect claim cannot leave an earlier success eligible', () => {
  const d = sample();
  const {reader} = sandbox(d);
  for (const body of ['I guess it worked.', 'My manager says it worked.', 'Our vendor fixed it. It works now.',
    'I fixed it on my own. It works now.', 'I figured it out by changing devices. That worked.']) {
    d.comments[1].body = body;
    assert.notEqual(reader.assess(key).kind,'eligible',body);
  }
  d.comments[1].body = 'That worked!';
  for (const body of ['I spoke too soon.', 'I am still waiting for access.', 'Approval is still pending.']) {
    d.comments[2] = comment('employee',body,2);
    assert.notEqual(reader.assess(key).kind,'eligible',body);
  }
});

test('a verified employee correction survives as a review item without crediting failed IT work', () => {
  const d = sample();
  d.comments = [comment('analyst','I updated the Nimbus profile.',0),
    comment('employee','It still fails.',1),
    comment('employee','I changed the destination and retried the export.',2),
    comment('analyst','Thanks for changing the destination. I verified that the export completed.',3),
    comment('employee','The data came through. You can close the ticket.',4),
    comment('analyst','Updated the scheduled job.',5)];
  const {reader} = sandbox(d);
  assert.equal(reader.assess(key).reason,'check_employee_correction');
  d.comments.push(comment('employee','That worked!',6));
  assert.equal(reader.assess(key).candidate.actor,'IT');
});

test('verification requests cannot replace provisioning or stand in for a missing fix', () => {
  for (const check of ['Please check now.', 'Could you please check again?', 'Please check and let us know.',
    'Please check it now.', 'Can you check again now?', 'Could you check now please?', 'Please verify access again, please.']) {
    const d = sample();
    d.comments[0].body = check;
    d.comments[1].body = 'That worked!';
    assert.equal(sandbox(d).reader.assess(key).reason, 'check_written_action');
    d.comments[0].body = 'The Nimbus tile was assigned to your account. ' + check;
    const {candidate} = sandbox(d).reader.assess(key);
    assert.equal(candidate.actor, 'IT');
    assert.equal(candidate.solution, 'The Nimbus tile was assigned to your account.');
  }
});

test('an earlier assignment cannot establish a new fix', () => {
  const d = sample();
  d.comments[0].body = 'The tile was assigned previously. Please check it now.';
  d.comments[1].body = 'That worked!';
  assert.notEqual(sandbox(d).reader.assess(key).kind, 'eligible');
});

test('a failed grant followed by a check needs the new action before reuse', () => {
  const d = sample();
  d.comments = [comment('analyst','I granted Nimbus access.',0),
    comment('employee','I still cannot see the dashboard.',1),
    comment('analyst','Please check now.',2), comment('employee','That worked!',3)];
  assert.equal(sandbox(d).reader.assess(key).reason, 'check_written_action');
});

test('a short first-person access confirmation needs a relevant completed grant', () => {
  const d = sample();
  d.comments = [comment('analyst','I added a Nimbus tile to your dashboard.',0),
    comment('employee','I will check now.',1),comment('employee','Yes, I have access!',2)];
  assert.equal(sandbox(d).reader.assess(key).candidate.actor, 'IT');
  for (const body of ['I have access to a different site.', 'Yes, I have access, but it fails again.']) {
    d.comments[2].body = body;
    assert.notEqual(sandbox(d).reader.assess(key).kind, 'eligible');
  }
  d.comments[2].body = 'Yes, I have access!';
  d.comments[0].body = 'I installed the printer driver.';
  assert.notEqual(sandbox(d).reader.assess(key).kind, 'eligible');
});

test('a successful reinstall can have an unknown original cause', () => {
  const d = sample();
  d.comments[0].body = 'Please reinstall Nimbus using the software catalog.';
  d.comments[1].body = 'I don’t know why it was uninstalled, but it worked!';
  assert.equal(sandbox(d).reader.assess(key).candidate.actor, 'Employee');
  d.comments[1].body += ' I still cannot access Nimbus.';
  assert.notEqual(sandbox(d).reader.assess(key).kind, 'eligible');
  d.comments[1].body = 'I don’t know why it was uninstalled, but I will try tomorrow.';
  assert.notEqual(sandbox(d).reader.assess(key).kind, 'eligible');
});

test('a signout instruction followed by sign-in is distinct from a login check', () => {
  const d = sample();
  d.comments[0].body = 'Please signout and sign in again with your work account.';
  d.comments[1].body = 'It worked!';
  assert.match(sandbox(d).reader.assess(key).candidate.solution,/sign out and sign in/i);
});

test('status checks with a greeting are not the fix and cannot claim an undocumented resolution', () => {
  const d = sample();
  d.comments[0].body = 'Avery, can you check your access now?';
  d.comments[1].body = 'It is enabled and the issue is resolved. Please close.';
  const {reader} = sandbox(d);
  assert.equal(reader.assess(key).reason,'check_outcome_only');
  d.comments[1].body = 'I can now see my boards. I am having trouble with the filters.';
  assert.equal(reader.assess(key).reason,'check_conflicting_outcome');
  d.comments.unshift({...comment('analyst','I restored permissions.',0),id:'90',created:'2030-03-09T19:59:59Z'});
  d.comments[2].body = 'That worked.';
  assert.equal(reader.assess(key).candidate.actor,'IT');
});

test('a private intervention breaks attribution even if the same analyst asks for verification', () => {
  const d = sample();
  d.comments = [comment('analyst','I granted the Nimbus role. Please verify access.',0),
    {...comment('analyst','The issue was resolved by our vendor.',1),jsdPublic:false},
    comment('employee','Looks good!',2)];
  const {reader} = sandbox(d);
  assert.equal(reader.assess(key).reason, 'check_intervention');
  d.comments[1].body = 'Assigned for follow-up.';
  assert.equal(reader.assess(key).kind,'eligible');
});

test('a failed intermediate step followed by new instructions needs a new result', () => {
  const d = sample();
  d.comments = [comment('analyst','Please install Nimbus.',0),
    comment('employee','I installed Nimbus, but it only allows me to read files.',1),
    comment('analyst','Please refresh the Nimbus profile.',2)];
  const {reader} = sandbox(d);
  assert.equal(reader.assess(key).reason,'check_after_change');
  d.comments.push(comment('employee','That worked!',3));
  assert.match(reader.assess(key).candidate.analystLink, /#comment-3$/);
});

test('delivery notices do not change email intake and real Slack handoffs remain excluded', () => {
  const d = sample();
  const note = {...comment('bot','A notification was sent to the requester via Slack.',0),jsdPublic:false};
  d.comments = [note,comment('analyst','I restored the workspace permissions.',1),comment('employee','That worked.',2)];
  const {reader} = sandbox(d);
  assert.equal(reader.assess(key).kind,'eligible');
  for (const body of ['This ticket was sent via Slack.', 'Ticket created via Slack.',
    'Escalated from Slack. A notice was sent via Slack.', 'Raised a private request for you']) {
    note.body=body;
    assert.equal(reader.assess(key).reason,'slack_handoff',body);
  }
  note.body='A notification was sent to the requester via Slack.';
  d.issue.fields[config.slackField]='external';
  assert.equal(reader.assess(key).kind,'excluded');
});

test('a channel used by an integration is distinct from a Slack message permalink', () => {
  const d = sample();
  d.issue.fields.summary = 'Configure a Slack app for the Nimbus notification channel';
  const base = 'https://example.slack.com/archives/C12345678';
  d.issue.fields.description = 'Target channel for the integration ' + base;
  const {reader} = sandbox(d);
  assert.equal(reader.assess(key).kind,'eligible');
  for (const body of ['See Slack thread ' + base, base + '/p1234567890123456',
    base + '?thread_ts=123.456', 'Raised via Slack ' + base, base + '/p123 ' + base]) {
    d.issue.fields.description = body;
    assert.equal(reader.assess(key).reason,'slack_handoff',body);
  }
  d.issue.fields.description = 'I need a channel added in Slack.';
  d.comments[0].body='I added the Nimbus channel in Slack.';
  assert.equal(reader.assess(key).kind,'eligible');
});

test('a confirmation recap preserves the completed access grant but a further change invalidates it', () => {
  const d = sample();
  d.comments = [comment('analyst','Collaborator access has now been added to your Nimbus account. Confirm the test.',0),
    comment('employee','The test notification is working now.',1),
    comment('analyst','Thanks for confirming it works. The app and access have been set up, so I am closing the case.',2)];
  const {reader} = sandbox(d);
  const result=reader.assess(key);
  assert.equal(result.candidate.actor,'IT');
  assert.match(result.candidate.analystLink,/#comment-1$/);
  d.comments[2].body='Thanks for confirming. I updated the role. I am closing the ticket.';
  assert.notEqual(reader.assess(key).kind,'eligible');
});

test('a sign-in success requires a concrete login action and a complete reply', () => {
  const d = sample();
  d.comments[0].body='Please try to log into the application using your work email address.';
  const {reader} = sandbox(d);
  for (const body of ["I'm in! Thanks so much!", 'I can sign in now.', 'That worked, thank you.']) {
    d.comments[1].body=body;
    assert.equal(reader.assess(key).candidate.actor,'Employee',body);
  }
  for (const body of ["I'm in the queue.", "I'm in! But I cannot open the app.", 'Thanks!', 'I will try.']) {
    d.comments[1].body=body;
    assert.notEqual(reader.assess(key).kind,'eligible',body);
  }
  d.comments[0].body='Please restart the printer.';
  d.comments[1].body="I'm in!";
  assert.notEqual(reader.assess(key).kind,'eligible');
});

test('reinstallation can be confirmed with a completed download after a concrete retry', () => {
  const d=sample();
  d.issue.fields.summary='Unable to download Nimbus';
  d.comments[0].body='Quit all applications and reboot the computer. Then, open the store and install Nimbus again.';
  d.comments[1].body='This helped, thank you! I was able to redownload Nimbus.';
  const {reader}=sandbox(d);
  assert.equal(reader.assess(key).candidate.actor,'Employee');
  for (const body of ['I will redownload Nimbus.', 'I was able to redownload Nimbus but it failed.', 'Thanks for the idea.']) {
    d.comments[1].body=body;
    assert.notEqual(reader.assess(key).kind,'eligible',body);
  }
});

test('an automated reopening beside a success is reviewed without recycling pre-reopen evidence', () => {
  const d=sample();
  d.comments=[comment('analyst','The aliases have been created.',0),
    comment('employee','Everything appears to be working.',1),comment('analyst','Glad to hear it!',3)];
  const transition={id:'80',author:people.bot,created:'2030-03-09T20:01:02Z',
    items:[{field:'resolution',from:'1',to:null},{field:'status',fromString:'Resolved',toString:'Open'}]};
  d.history=[transition];
  const {reader}=sandbox(d);
  assert.equal(reader.assess(key).reason,'check_reopen_reply');
  transition.author=people.analyst;
  assert.equal(reader.assess(key).kind,'excluded');
  transition.author=people.bot;
  transition.created='2030-03-09T20:02:00Z';
  assert.equal(reader.assess(key).kind,'excluded');
  transition.created='2030-03-09T20:01:02Z';
  d.comments[1].body='Thank you!';
  assert.equal(reader.assess(key).kind,'excluded');
});

test('a support suggestion generated by a bot cannot displace the real pair or become evidence', () => {
  const d=sample();
  const suggestion={...comment('bot','Suggested resolution: try another device instead of the current one.',1),jsdPublic:false};
  d.comments=[comment('analyst','Restart the Nimbus client.',0),suggestion,comment('employee','The steps worked.',2)];
  const {reader}=sandbox(d);
  assert.equal(reader.assess(key).kind,'eligible');
  suggestion.body='Access was restored by the vendor.';
  assert.notEqual(reader.assess(key).kind,'eligible');
  suggestion.body='Suggested resolution: try another device instead of the current one.';
  d.comments.shift();
  assert.notEqual(reader.assess(key).kind,'eligible');
});

test('a link in an email signature does not turn a successful reply into a question', () => {
  const d = sample();
  const {reader} = sandbox(d);
  const footer = '\n\nSupport team\nhttps://example.org/logo?version=4';
  d.comments[1].body='That worked, thank you!' + footer;
  assert.equal(reader.assess(key).kind,'eligible');
  for (const body of ['That worked?','That worked. Can you check again?', 'That worked. It broke again.']) {
    d.comments[1].body=body+footer;
    assert.notEqual(reader.assess(key).kind,'eligible',body);
  }
});

test('meeting availability cannot confirm a fix or trigger a false hold', () => {
  const d=sample();
  d.comments=[comment('analyst','When are you available for a call?',0),
    comment('employee','That works for me! I am in a different time zone.',1)];
  assert.equal(sandbox(d).reader.assess(key).kind,'excluded');
});

test('an employee substitution can signal a result without a documented analyst solution', () => {
  const d=sample();
  d.comments=[comment('analyst','Have you used Nimbus before?',0),
    comment('employee','The first tool was not working but the alternate is. Problem solved!',1)];
  assert.equal(sandbox(d).reader.assess(key).reason,'check_employee_correction');
});

test('a negative reply or additional intervention prevents accepting a tentative reopen', () => {
  const d=sample();
  d.history=[{id:'9',author:people.bot,created:'2030-03-09T20:01:03Z',items:[{field:'resolution',from:'1',to:null}]}];
  d.comments[1].body='The device is now working.\n\nhttps://example.org/logo?version=4';
  const {reader}=sandbox(d);
  assert.equal(reader.assess(key).reason,'check_reopen_reply');
  d.comments.push(comment('employee','It broke again.',3));
  assert.notEqual(reader.assess(key).reason,'check_reopen_reply');
});

test('preserve platform constraints on the solution and separately for matching', () => {
  const data = sample();
  data.comments[0].body='On macOS, please open Nimbus settings.';
  const {candidate} = sandbox(data).reader.assess(key);
  assert.equal(candidate.conditions, 'On macOS');
  assert.equal(candidate.solution, 'On macOS, please open Nimbus settings.');
});

test('one-page request budget includes both evidence reads and optional JSM fallback', () => {
  for (const hidden of [false,true]) {
    const data = sample();
    if (hidden) data.comments.forEach(c=>delete c.jsdPublic);
    const {reader,calls} = sandbox(data,path=>{
      if (path.endsWith('/comment')) return {body:{comments:data.comments,startAt:0,total:2}};
      if (path.startsWith('/rest/servicedeskapi/'))
        return {body:{...data.comments[Number(path.slice(-1))-1],public:true}};
    });
    assert.equal(reader.assess(key).kind, 'eligible');
    assert.equal(calls.length, hidden ? 7 : 5);
    assert.ok(calls.every(c=>c.opts.method==='get' && c.opts.followRedirects===false));
  }
});
