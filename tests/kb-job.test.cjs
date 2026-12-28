'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const Job = require('../connectors/kb-job.cjs');

function scenario(stop) {
  const calls = [];
  const config = {week:'2030-05-06',site:'sample.atlassian.net',space:'LAB',privateId:'own',
    source:{label:'Draft'}};
  const handle = {summary:{stats:{pages:7}}};
  const modules = {
    Monday:{
      async prepare(options) {
        calls.push('refresh');
        assert.equal(options.week,config.week);
        if (stop === 'digest') throw Error('secret');
        if (stop === 'catalog') throw Object.assign(Error('secret'),{monitor:{revision:2}});
        return handle;
      },
      release(p) {
        assert.equal(p,handle);
        calls.push('release');
      }
    },
    Host:{connect() { calls.push('bind'); return {}; }},
    Weekly:{async run(cfg,host,m,p) {
      assert.equal(m,modules);
      assert.equal(p,handle);
      calls.push('review');
      if (stop === 'review') throw Error('secret');
      return {status:'verified'};
    }}
  };
  async function runJira() {
    calls.push('jira');
    if (stop === 'jira') return {verified:false};
    return {verified:true,config:stop === 'wrong' ? {...config,privateId:'other'} : config,io:{}};
  }
  return {calls,invoke:() => Job.run({...config,modules,runJira})};
}

test('refresh finishes before scanning and the verified private draft reuses that result',async () => {
  const f = scenario();
  assert.equal((await f.invoke()).review.status,'verified');
  assert.deepEqual(f.calls,['refresh','jira','bind','review','release']);
});
test('KB failure stops only the review and returns aggregate status without raw errors',async () => {
  for (const stage of ['digest','catalog']) {
    const f = scenario(stage);
    const out = await f.invoke();
    assert.equal(out.refresh.incomplete,stage);
    assert.equal(out.review.status,'skipped');
    assert.doesNotMatch(JSON.stringify(out),/secret/);
    assert.deepEqual(f.calls,['refresh','jira']);
  }
});
test('unverified draft, wrong workbook or ambiguous write cannot rerun Jira or publish',async () => {
  const f = scenario('jira');
  await assert.rejects(f.invoke(),/not verified/);
  assert.deepEqual(f.calls,['refresh','jira','release']);
  for (const stop of ['wrong','review']) {
    const g = scenario(stop);
    const result = await g.invoke();
    assert.equal(result.review.status,'unverified');
    assert.deepEqual(g.calls,stop === 'wrong' ? ['refresh','jira','release'] :
      ['refresh','jira','bind','review','release']);
  }
});
