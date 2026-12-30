const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {runInNewContext} = require('node:vm');

const scripts = ['Ranking.gs', 'Workflow.gs'].map(file => readFileSync(join(__dirname, '../apps-script', file), 'utf8'));
const flow = runInNewContext(scripts.join('\n') + '\nWeeklyFlow');
const week = flow.previousWeek('2030-03-11');
const init = (seed = []) => flow.initialize('private', seed, 'LAB', 'baseline', week.start);
const plan = state => flow.plan(state, flow.active(state).coverage);
const plain = value => JSON.parse(JSON.stringify(value));

function issue(key, fields = {}) {
  const base = 'https://example.atlassian.net/browse/' + key;
  return {
    key, resolved:'2030-03-09T15:00:00-05:00', actor:'IT', explicit:true, screenshot:'No',
    problem:'Missing Nimbus assignment', solution:'I granted Nimbus access.', conditions:'',
    analystLink:base + '?focusedCommentId=1#comment-1', employeeLink:base + '?focusedCommentId=2#comment-2',
    stamp:'evidence-' + key, ...fields
  };
}

function reader(records) {
  const byKey = new Map(records.map(record => [record.key, record]));
  return {
    search: () => ({keys:[...byKey.keys()], next:''}),
    assess(key) {
      const record = byKey.get(key);
      assert.ok(record, 'only listed fixtures should be requested');
      return {kind:'eligible', candidate:{...record}};
    }
  };
}

function run(state, source) {
  for (let i = 0; i < 200; ++i) if (!flow.step(state, source)) return;
  assert.fail('state failed to converge');
}

function publish(state, source) {
  const receipt = 'published-' + flow.active(state).week.start;
  flow.approve(state, receipt);
  run(state,source);
  assert.equal(flow.active(state).phase, 'publish');
  const output = plan(state);
  flow.finish(state, output, receipt, 'snapshot-' + receipt);
  return plain(output);
}

test('weekly boundaries use completed local calendar weeks, including Sunday and a year boundary', () => {
  assert.deepEqual(plain(week), {start:'2030-03-04',end:'2030-03-10'});
  assert.deepEqual(plain(flow.previousWeek('2030-03-10')), {start:'2030-02-25',end:'2030-03-03'});
  assert.deepEqual(plain(flow.previousWeek('2030-01-01')), {start:'2029-12-24',end:'2029-12-30'});
});

test('duplicate seed keys, wrong projects and unsupported recommendation claims are rejected', () => {
  assert.throws(() => init([{key:'LAB-1'}, {key:'LAB-1'}]));
  assert.throws(() => init([{key:'ALT-1'}]));
  assert.throws(() => init([issue('LAB-1', {recommendedWeek:'2030-02-25'})]), /evidence/);
});

test('keys-only history, page overlaps and repeated triggers cannot duplicate tickets or recommendations', () => {
  const state = init([{key:'LAB-1'}]);
  const source = reader([issue('LAB-2')]);
  source.search = (_, token) => token ? {keys:['LAB-2'],next:''} : {keys:['LAB-1','LAB-2'],next:'next'};
  flow.enqueue(state,week);
  flow.enqueue(state,week);
  assert.equal(state.jobs.length,1);
  flow.step(state,source);
  const resumed = plain(state);
  run(resumed,source);
  assert.equal(flow.active(resumed).skipped,1);
  assert.equal(flow.active(resumed).phase,'draft');
  assert.equal(flow.needsWork(resumed),false);
  assert.equal(resumed.last,null);
  assert.equal(resumed.published['LAB-2'],undefined);
  const result = publish(resumed,source);
  assert.deepEqual(result.rows.map(r => r[0]),['LAB-2']);
  assert.equal(result.rows[0][11],'1');
  assert.equal(resumed.recommendations.length,0);
  assert.equal(resumed.history.length,1);
  assert.equal(resumed.published['LAB-2'],week.start);
  assert.equal(resumed.last.count,1);
  flow.enqueue(resumed,week);
  assert.equal(resumed.jobs.length,0);
  assert.throws(() => flow.finish(resumed,result,resumed.last.receipt,'duplicate'));
});

test('a verified historical recommendation and one new ticket make one returning group', () => {
  const seed = issue('LAB-1',{resolved:'2030-02-24T14:00:00-05:00',
    recommendedWeek:'2030-02-25',source:'fictional shortlist'});
  const state = init([seed]);
  const source = reader([issue('LAB-2')]);
  flow.enqueue(state,week,[{title:'Nimbus access',keywords:'Nimbus,access',url:'https://example.org/help'}]);
  run(state,source);
  assert.equal(state.recommendations.length,1);
  const result = publish(state,source);
  assert.deepEqual(result.rows[0].slice(8,12),['1','Returning','1','2']);
  assert.equal(result.rows[0][14],'https://example.org/help');
  assert.equal(state.recommendations.length,2);
  assert.equal(state.recommendations[1].recommendedWeek,week.start);
  assert.equal(state.recommendations[1].groupId,seed.key);
});

test('repeated search cursor blocks approval; failed reads resume at the same ticket', () => {
  const state = init();
  const source = {search:() => ({keys:['LAB-1'], next:'loop'})};
  flow.enqueue(state,week);
  flow.step(state,source);
  assert.throws(() => flow.step(state,source), /Repeated/);
  assert.throws(() => flow.approve(state,'early'));
  assert.throws(() => plan(state));
  const healthy = reader([issue('LAB-1')]);
  flow.step(state,healthy);
  assert.throws(() => flow.step(state,{assess(){throw Error('offline');}}), /offline/);
  assert.equal(flow.active(state).cursor,0);
  run(state,healthy);
  assert.equal(plan(state).rows.length,1);
});

test('manual hold promotes another group and survives publication and retries', () => {
  const state = init();
  const cases = Array.from({length:12}, (_, i) => issue('LAB-' + (i+1),
    {problem:'Fixture ' + Math.floor(i/2), solution:'I corrected default ' + Math.floor(i/2)}));
  const source = reader(cases);
  flow.enqueue(state,week);
  run(state,source);
  const before = plain(plan(state));
  assert.equal(before.recommendations.length,5);
  const held = before.rows[0][0];
  const alternate = before.rows.at(-1)[0];
  flow.hold(state,held);
  flow.enqueue(state,week);
  assert.equal(flow.active(state).revision,2);
  const changes = plain(flow.active(state).changes);
  assert.equal(changes.length,6);
  assert.deepEqual(changes[0],[before.rows[0][2],held + ' held. Rank 1 → unranked, new 2 → 1, four weeks 2 → 1']);
  assert.deepEqual(changes.at(-1),[before.rows.at(-1)[2],'Rank unranked → 5, new 2 → 2, four weeks 2 → 2']);
  assert.throws(() => flow.hold(state,held));
  const after = publish(state,source);
  assert.equal(after.rows.length,11);
  assert.equal(after.recommendations.length,5);
  assert.equal(after.rows.find(r=>r[0]===alternate)[8],'5');
  assert.ok(state.holds[held]);
  assert.equal(state.published[held],undefined);
  assert.ok(!state.history.some(c => c.key === held));
});

test('a ticket that requires investigation does not block later tickets or bypass a recheck', () => {
  const state = init();
  const source = reader([issue('LAB-1'),issue('LAB-2'),issue('LAB-3')]);
  const assess = source.assess;
  source.assess = key => key === 'LAB-1' ? {kind:'hold',reason:'Evidence unclear'} :
    key === 'LAB-2' ? {kind:'excluded'} : assess(key);
  flow.enqueue(state,week);
  run(state,source);
  assert.equal(flow.active(state).excluded,1);
  assert.equal(state.holds['LAB-1'].reason,'Evidence unclear');
  assert.deepEqual(plain(plan(state).rows.map(row => row[0])),['LAB-3']);
  flow.clear(state,'LAB-1');
  run(state,source);
  assert.equal(state.holds['LAB-1'].released,false);
  assert.deepEqual(publish(state,source).rows.map(row => row[0]),['LAB-3']);
  assert.deepEqual(Object.keys(state.published),['LAB-3']);
});

test('automatic holds keep the first known resolution across rechecks and flag a reopening', () => {
  const state = init();
  const held = issue('LAB-1'), other = issue('LAB-2');
  const source = reader([held, other]);
  const assess = source.assess;
  source.assess = key => key === held.key ?
    {kind:'hold', reason:'screenshot_only', resolved:held.resolved} : assess(key);
  flow.enqueue(state,week);
  run(state,source);
  assert.equal(state.holds[held.key].resolved,held.resolved);
  assert.deepEqual(publish(state,source).rows.map(r=>r[0]),[other.key]);

  const reopened = issue(held.key,{resolved:'2030-03-14T12:00:00-04:00'});
  const later = reader([reopened]);
  flow.clear(state,held.key);
  flow.enqueue(state,flow.previousWeek('2030-03-18'));
  run(state,{...later, assess:()=>({kind:'hold',reason:'check_written_action',resolved:reopened.resolved})});
  assert.equal(state.holds[held.key].resolved,held.resolved);
  flow.clear(state,held.key);
  run(state,later);
  assert.equal(plan(state).rows.length,0);
  assert.match(state.holds[held.key].reason,/Resolution changed/);
  assert.equal(state.holds[held.key].released,false);
  assert.equal(state.holds[held.key].resolved,reopened.resolved);
  flow.clear(state,held.key);
  run(state,later);
  assert.deepEqual(publish(state,later).rows.map(r=>r.slice(0,2)),[[held.key,reopened.resolved]]);
});

test('an undated hold cannot silently become a fresh ticket in a later week', () => {
  const state = init(), key = 'LAB-1';
  const source = reader([issue(key)]);
  source.assess = () => ({kind:'hold',reason:'unavailable_evidence'});
  flow.enqueue(state,week);
  run(state,source);
  publish(state,source);
  flow.clear(state,key);
  flow.enqueue(state,flow.previousWeek('2030-03-18'));
  run(state,source);
  assert.equal(state.holds[key].week,week.start);
  flow.clear(state,key);
  run(state,reader([issue(key,{resolved:'2030-03-14T12:00:00-04:00'})]));
  assert.equal(plan(state).rows.length,0);
  assert.match(state.holds[key].reason,/Resolution changed/);
});

test('release of an unchanged automatic hold preserves its date and does not count as fresh', () => {
  const state = init(), held = issue('LAB-1');
  const source = reader([held]);
  flow.enqueue(state,week);
  run(state,{...source,assess:()=>({kind:'hold',reason:'check_written_action',resolved:held.resolved})});
  publish(state,source);
  flow.clear(state,held.key);
  source.search = () => ({keys:[],next:''});
  flow.enqueue(state,flow.previousWeek('2030-03-18'));
  run(state,source);
  const {rows} = publish(state,source);
  assert.deepEqual(rows.map(r=>[r[0],r[1],r[8],r[10],r[11]]),[[held.key,held.resolved,'Late addition','0','1']]);
  assert.equal(state.holds[held.key],undefined);
});

test('release by key after two and six weeks preserves original dates and publishes each once', () => {
  const state = init();
  const held = [issue('LAB-1'),issue('LAB-2')];
  const source = reader(held);
  flow.enqueue(state,week);
  run(state,source);
  held.forEach(c => flow.hold(state,c.key));
  assert.equal(publish(state,source).rows.length,0);
  source.search = () => ({keys:[],next:''}); // older resolutions absent from every later search
  for (let n=1; n<=7; ++n) {
    const today = new Date(Date.UTC(2030,2,11 + 7*n)).toISOString().slice(0,10);
    if (n === 2) flow.clear(state,'LAB-1'); // before that week's scan
    flow.enqueue(state,flow.previousWeek(today));
    run(state,source);
    if (n === 6) {
      flow.clear(state,'LAB-2'); // while reviewing a completed draft
      assert.throws(() => flow.approve(state,'stale'));
      run(state,source);
    }
    const {rows} = publish(state,source);
    if (n === 2 || n === 6) {
      const original = n === 2 ? held[0] : held[1];
      assert.deepEqual(rows[0].slice(0,2),[original.key,original.resolved]);
      assert.equal(rows.length,1);
      assert.deepEqual(rows[0].slice(8,12),['Late addition','No recorded recommendation','0',n===2?'1':'0']);
      assert.throws(() => flow.clear(state,original.key));
    } else assert.equal(rows.length,0);
  }
  assert.deepEqual(Object.keys(state.holds),[]);
  assert.deepEqual(Object.keys(state.published),['LAB-1','LAB-2']);
  assert.equal(state.history.length,0);
});

test('changed evidence invalidates approval and a wrong publication receipt cannot advance history', () => {
  const state = init();
  const source = reader([issue('LAB-1'),issue('LAB-2')]);
  flow.enqueue(state,week);
  run(state,source);
  flow.approve(state,'first');
  flow.active(state).approver = 'reviewer';
  flow.active(state).approvedAt = '2030-03-11T16:00:00Z';
  assert.throws(() => flow.hold(state,'LAB-1'));
  run(state,reader([issue('LAB-1'),issue('LAB-2',{stamp:'changed'})]));
  assert.equal(flow.active(state).phase,'draft');
  assert.equal(flow.active(state).receipt,undefined);
  assert.equal(flow.active(state).verifyIndex,undefined);
  assert.equal(flow.active(state).approver,undefined);
  assert.equal(flow.active(state).approvedAt,undefined);
  assert.equal(flow.active(state).revision,2);
  assert.equal(flow.active(state).changes[0][1],'LAB-2 held. Rank 1 → unranked, new 2 → 1, four weeks 2 → 1');
  assert.equal(plan(state).recommendations.length,0);
  assert.ok(state.holds['LAB-2']);
  flow.approve(state,'second');
  run(state,source);
  const snapshot = JSON.stringify(state);
  assert.throws(() => flow.finish(state,plan(state),'first','bad'));
  assert.equal(JSON.stringify(state),snapshot);
  flow.finish(state,plan(state),'second','good');
  assert.equal(state.baseline,'good');
  assert.deepEqual(Object.keys(state.published),['LAB-1']);
});

test('resumed verification checks the earlier keys against the exact approved evidence', () => {
  const state = init(), first = issue('LAB-1'), last = issue('LAB-2');
  const source = reader([first,last]);
  flow.enqueue(state,week);
  run(state,source);
  flow.approve(state,'receipt');
  assert.equal(flow.step(state,source),true);
  assert.equal(flow.active(state).verifyIndex,1);
  for (const change of [{stamp:'edited'}, {resolved:'2030-03-09T17:00:00-05:00'}, {key:last.key}]) {
    const resumed = plain(state);
    const result = key => key === first.key ? {...first,...change} : last;
    run(resumed,{assess:key=>({kind:'eligible',candidate:result(key)})});
    assert.equal(flow.active(resumed).phase,'draft');
    assert.equal(flow.active(resumed).receipt,undefined);
    assert.equal(resumed.holds[first.key].resolved,first.resolved);
    assert.deepEqual(Array.from(plan(resumed).rows,row=>row[0]),[last.key]);
    assert.equal(resumed.publications.length,0);
  }
});

test('a later hold reranks the active draft and repeated releases cannot double count', () => {
  const state = init();
  const original = reader([issue('LAB-1'),issue('LAB-2')]);
  flow.enqueue(state,week);
  run(state,original);
  const first = flow.active(state);
  const next = reader([issue('LAB-3',{resolved:'2030-03-15T09:00:00-04:00'})]);
  const assess = next.assess;
  next.search = () => ({keys:['LAB-1','LAB-3'],next:''});
  next.assess = key => key === 'LAB-1' ? {kind:'hold',reason:'Check reopening'} : assess(key);
  flow.enqueue(state,flow.previousWeek('2030-03-18'));
  run(state,next);
  assert.equal(first.revision,2);
  assert.equal(first.changes[0][1],'LAB-1 held. Rank 1 → unranked, new 2 → 1, four weeks 2 → 1');
  assert.equal(state.holds['LAB-1'].resolved,issue('LAB-1').resolved);
  assert.equal(state.holds['LAB-1'].week,'2030-03-11');
  assert.deepEqual(plain(plan(state).rows.map(row => row[0])),['LAB-2']);
  assert.deepEqual(plain(state.jobs[1].current.map(row => row.key)),['LAB-3']);
  for (let i=0; i<2; ++i) {
    if (i) flow.hold(state,'LAB-1');
    flow.clear(state,'LAB-1');
    assert.deepEqual(plain(first.changes),[]);
    run(state,original);
    assert.equal(first.cursor,2);
    assert.deepEqual(plain(first.keys).sort(),['LAB-1','LAB-2']);
    assert.deepEqual(plain(plan(state).rows.map(row => row[11])),['2','2']);
  }
  assert.equal(publish(state,original).rows.length,2);
  assert.deepEqual(publish(state,next).rows[0].slice(8,12),['1','Returning','1','3']);
  assert.equal(state.history.length,3);
});

test('a changed resolution belongs to its later report, even when that draft is already queued', () => {
  const state = init();
  const initial = reader([issue('LAB-1')]);
  const later = reader([issue('LAB-1',{resolved:'2030-03-16T12:00:00-04:00',stamp:'reopened'})]);
  flow.enqueue(state,week);
  run(state,initial);
  flow.enqueue(state,flow.previousWeek('2030-03-18'));
  run(state,later);
  assert.ok(state.holds['LAB-1']);
  assert.ok(state.jobs.every(job => !job.current.length));
  flow.clear(state,'LAB-1');
  run(state,later);
  assert.equal(state.holds['LAB-1'].released,false);
  assert.equal(publish(state,later).rows.length,0);
  flow.clear(state,'LAB-1');
  run(state,later);
  assert.equal(flow.active(state).cursor,1);
  const result = publish(state,later);
  assert.equal(result.rows.length,1);
  assert.equal(result.rows[0][1],'2030-03-16T12:00:00-04:00');
  assert.deepEqual(result.rows[0].slice(10,12),['1','1']);
});

test('releasing a key skipped in a later search corrects the scan totals', () => {
  const state = init();
  const source = reader([issue('LAB-1')]);
  flow.enqueue(state,week);
  run(state,source);
  flow.hold(state,'LAB-1');
  flow.enqueue(state,flow.previousWeek('2030-03-18'));
  run(state,source);
  assert.equal(publish(state,source).rows.length,0);
  assert.equal(flow.active(state).skipped,1);
  flow.clear(state,'LAB-1');
  run(state,source);
  assert.equal(flow.active(state).skipped,0);
  assert.equal(flow.active(state).cursor,1);
  assert.equal(publish(state,source).rows[0][8],'Late addition');
});

test('missed Mondays are queued oldest first and later drafts use newly published history', () => {
  const state = init();
  const cases = [issue('LAB-1'),issue('LAB-2'),issue('LAB-3',{resolved:'2030-03-15T09:00:00-04:00'})];
  const source = reader(cases);
  source.search = w => ({keys:cases.filter(c => c.resolved.startsWith('2030-03-09') ?
    w.start === week.start : w.start === '2030-03-11').map(c => c.key), next:''});
  flow.enqueue(state,week);
  run(state,source);
  flow.enqueue(state,flow.previousWeek('2030-03-25'));
  run(state,source);
  assert.deepEqual(plain(state.jobs.map(j=>j.week.start)),['2030-03-04','2030-03-11','2030-03-18']);
  assert.equal(state.last,null);
  assert.equal(publish(state,source).rows[0][9],'No recorded recommendation');
  const second = publish(state,source);
  assert.equal(second.rows.length,1);
  assert.deepEqual(second.rows[0].slice(8,12),['1','Returning','1','3']);
  assert.equal(publish(state,source).rows.length,0);
  assert.equal(state.jobs.length,0);
  assert.equal(state.recommendations.length,2);
  flow.enqueue(state,week);
  assert.equal(state.jobs.length,0);
});
