'use strict';

// Offline Apps Script host. No credentials, web calls or live workbooks.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {createHash} = require('node:crypto');
const {gzipSync, gunzipSync} = require('node:zlib');

function sandbox(hosted = false) {
  const props = {REVIEWER_EMAIL: 'user@example.invalid', PRIVATE_ID: 'private', TARGET_ID: 'shared',
    TARGET_GID: '32', REVIEW_QUEUE_ID: 'decisions', JIRA_SITE: 'https://example.atlassian.net',
    JIRA_PROJECT: 'SD', SLACK_LINK_FIELD: 'customfield_10010'};
  const control = {owner: props.REVIEWER_EMAIL, yes: true, writes: 0, calls: 0, selected: '', row: 2,
    private: true, triggers: [], pages: [], records: {}};
  let metaId = 1, timerId = 0;
  const tab = (title, sheetId, cols) => ({properties: {sheetId, title,
    gridProperties: {rowCount: 10, columnCount: cols}}, developerMetadata: [], data: []});
  const books = {private: [tab('Sheet1', 1, 26)], shared: [tab('Weekly intake', 32, 8), tab('Notes', 33, 8)]};
  books.shared[1].data = [['keep me']];
  const find = (id, name) => books[id].find(t => t.properties.title === name);
  control.privateTab = name => find('private', name);
  control.shared = () => books.shared[0];
  control.props = props;
  function batchUpdate({requests}, id) {
    const draft = structuredClone(books[id]);
    const get = sid => draft.find(t => t.properties.sheetId === sid);
    const replies = [];
    for (const req of requests) {
      if (req.addSheet) {
        const p = req.addSheet.properties;
        assert.ok(!get(p.sheetId));
        const t = tab(p.title, p.sheetId, p.gridProperties.columnCount);
        draft.push(t);
        replies.push({addSheet: t});
      } else if (req.updateSheetProperties) {
        const p = req.updateSheetProperties.properties;
        Object.assign(get(p.sheetId).properties.gridProperties, p.gridProperties);
      } else if (req.updateCells) {
        const {range, rows} = req.updateCells;
        const t = get(range.sheetId);
        assert.ok(range.endColumnIndex <= t.properties.gridProperties.columnCount);
        assert.ok(range.endRowIndex >= t.data.length);
        t.data = rows.map(row => row.values.map(cell => {
          assert.equal(typeof cell.userEnteredValue.stringValue, 'string');
          return cell.userEnteredValue.stringValue;
        }));
      } else if (req.createDeveloperMetadata) {
        const m = req.createDeveloperMetadata.developerMetadata;
        get(m.location.sheetId).developerMetadata.push({...m, metadataId: metaId++});
      } else if (req.deleteDeveloperMetadata) {
        const mid = req.deleteDeveloperMetadata.dataFilter.developerMetadataLookup.metadataId;
        for (const t of draft) t.developerMetadata = t.developerMetadata.filter(m => m.metadataId !== mid);
      } else assert.fail('Unexpected request');
    }
    if (id === 'shared') {
      if (control.rejectWrite) throw Error('private failure detail');
      control.writes++;
      assert.deepEqual(draft[1].data, [['keep me']]);
    }
    books[id] = draft;
    if (id === 'shared' && control.timeout) throw Error('private timeout detail');
    return {replies};
  }

  const selectedSheet = () => ({getName: () => control.selected,
    getRange: row => ({getDisplayValue: () => control.privateTab(control.selected).data[row-1][0]})});
  const user = () => ({getEmail: () => control.owner});
  const blob = value => ({getBytes: () => Buffer.from(value), getDataAsString: () => Buffer.from(value).toString('utf8')});
  const context = vm.createContext({
    Session: {getEffectiveUser: user, getActiveUser: user},
    PropertiesService: {getScriptProperties: () => ({
      getProperties: () => ({...props}), setProperty(key, value) {props[key] = value;},
      deleteProperty(key) {delete props[key];}, getProperty: key => props[key]
    })},
    Drive: {Files: {get: () => ({capabilities: {canEdit: !control.viewOnly}})},
      Permissions: {list: () => ({permissions: control.private
      ? [{type: 'user', role: 'owner', emailAddress: props.REVIEWER_EMAIL}] : [{type:'anyone'}]})}},
    Sheets: {Spreadsheets: {batchUpdate, get: id => ({sheets: books[id]}),
      Values: {get(id, range) {
        const tab = find(id, range.slice(1,-1));
        return {values: structuredClone(tab.data)};
      }}
    }},
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ({getId: () => 'private'}),
      flush() {},
      openById: id => ({getSheets: () => books[id].map(t => ({
        getName: () => t.properties.title, getSheetId: () => t.properties.sheetId, getLastRow: () => t.data.length
      })), getSheetByName(name) {
        assert.equal(id, 'private');
        assert.equal(name, 'Run');
        return {getRange(range) {
          assert.equal(range, 'D1:E6');
          return {setValues(values) {
            assert.ok(values.length === 6 && values.every(r => r.length === 2));
            find(id, name).timers = Object.fromEntries(values);
          }};
        }};
      }}),
      getActiveRange: () => ({getRow: () => control.row, getNumRows: () => 1, getSheet: selectedSheet}),
      getUi: () => ({Button: {YES: 1}, ButtonSet: {YES_NO: 1}, alert() {
        if (control.duringPrompt) control.duringPrompt();
        return Number(control.yes);
      }})
    },
    Utilities: {
      formatDate: () => control.today || '2030-01-07', newBlob: blob,
      DigestAlgorithm: {SHA_256: ''}, Charset: {UTF_8: ''},
      computeDigest: (_, input) => Array.from(createHash('sha256').update(input).digest()),
      base64Encode: value => Buffer.from(value).toString('base64'),
      base64Decode: value => Buffer.from(value, 'base64'),
      gzip: b => blob(gzipSync(b.getBytes())), ungzip: b => blob(gunzipSync(b.getBytes()))
    },
    LockService: {getScriptLock: () => ({tryLock: () => true, releaseLock() {}})},
    ScriptApp: {
      getProjectTriggers: () => control.triggers.slice(), WeekDay: {MONDAY: 'MONDAY'},
      EventType: {CLOCK: 'CLOCK'},
      deleteTrigger: t => control.triggers.splice(control.triggers.indexOf(t), 1),
      newTrigger(handler) {
        const id = String(++timerId);
        return {getHandlerFunction: () => handler, timeBased() {return this;},
          getUniqueId: () => id, getEventType: () => 'CLOCK',
          everyMinutes(n) {this.minutes = n; return this;}, inTimezone(tz) {this.zone = tz; return this;},
          onWeekDay(day) {this.day = day; return this;}, atHour(h) {this.hour = h; return this;},
          nearMinute(m) {this.minute = m; return this;},
          everyWeeks(w) {this.weeks = w; return this;}, create() {
            if (control.failTrigger === handler) throw Error('Service error with private details');
            control.triggers.push(this);
            return this;
          }};
      }
    }
  });
  if (hosted) {
    Object.assign(props,{KB_MODE:'FULL',CONFLUENCE_SPACE_ID:'37',JIRA_EMAIL:props.REVIEWER_EMAIL,
      JIRA_API_TOKEN:'fictional-test-token-for-reader'});
    vm.runInContext(require('../apps-script/bundle.cjs').build()['Code.gs'],context);
    control.reader = context.JiraReader;
    control.kbCalls = [];
    control.article = {spaceId:'37',id:'91',status:'current',title:'Microsoft 365 desktop',
      version:{number:1},body:{storage:{value:'<h2>Excel</h2><p>Sign in with a work username. ' +
        'Confirm the Okta credentials.</p><p>Private body marker.</p>'}}};
    control.fetch = () => ({results:[control.article]});
    context.UrlFetchApp = {fetch(url,options) {
      control.kbCalls.push({url,options});
      const data = control.fetch();
      return {getResponseCode:()=>data.code || 200,getHeaders:()=>data.headers || {},
        getContentText:()=>JSON.stringify(data)};
    }};
  } else {
    for (const file of ['Workflow','Ranking','Sheets','Main']) {
      vm.runInContext(fs.readFileSync(path.join(__dirname, '../apps-script', file + '.gs'), 'utf8'), context);
    }
    context.WeeklyGuidance = {read: () => ({items: [], status: 'No external sources'})};
  }
  control.app = context;
  context.JiraReader = {create: () => ({
    search: () => ({keys: Object.keys(control.records), next: ''}),
    assess(key) {
      control.calls++;
      if (control.fault) control.fault(key);
      return structuredClone(control.records[key]);
    }
  })};
  books.shared[0].data = [Array.from(context.WeeklyRanking.headers.slice(0,8))];
  control.state = () => context.WeeklySheets.load(context.settings_(true));
  control.add = (k, date = '2030-01-02') => {
    const key = 'SD-' + k;
    const link = 'https://example.atlassian.net/browse/' + key + '?focusedCommentId=';
    control.records[key] = {kind:'eligible',candidate: {key, resolved:date + 'T10:00:00-05:00',
      problem:'Cannot launch Nimbus', solution:'Open the Nimbus dashboard.', conditions:'',
      explicit:true, actor:'Employee', screenshot:'No', stamp:'verified' + k,
      analystLink:link + '11#comment-11', employeeLink:link + '12#comment-12'}};
  };
  context.prepareReview();
  return control;
}

function officeDraft(t) {
  t.add(1);
  Object.assign(t.records['SD-1'].candidate,{problem:'Excel desktop',
    solution:'Sign in with your Microsoft 365 username.'});
  t.app.enrollReview();
}

test('standalone bundle runs full private review once, schedules in India and keeps the public tab locked',()=>{
  const t = sandbox(true);
  const official = Array.from(t.app.WeeklyRanking.headers);
  t.shared().data[0] = official.slice(0,8).map(s=>s.toLowerCase()
    .replace(/, redacted$| \(yes\/no\)$/g,'')).concat(official.slice(8));
  officeDraft(t);
  t.app.installWeekly();
  t.app.installWeekly();
  const trigger = t.triggers.find(x=>x.day==='MONDAY');
  assert.deepEqual([t.triggers.length,trigger.zone,trigger.hour,trigger.minute],[2,'Asia/Kolkata',19,30]);
  t.app.mondayScan();
  t.app.mondayScan();
  t.app.continueScan();
  assert.equal(t.kbCalls.length,1);
  assert.match(t.kbCalls[0].url,/body-format=storage/);
  assert.equal(t.kbCalls[0].options.followRedirects,false);
  const tab=t.privateTab('KB review').data;
  assert.equal(tab.length,2);
  const row=tab[1];
  assert.equal(row[0],'2');
  assert.equal(row[2],'Covered');
  assert.equal(row[5],'https://example.atlassian.net/wiki/pages/viewpage.action?pageId=91');
  assert.ok(Number(row[8])>0 && Number(row[8])<=1 && Number(row[9])>0 && Number(row[9])<=1);
  assert.equal(row[10],'Untested');
  assert.doesNotMatch(JSON.stringify(tab),/SD-1|Private body marker/);
  assert.doesNotMatch(JSON.stringify(t.state()),/Private body marker|fictional-test-token-for-reader/);
  assert.equal(t.state().kbLedger['91'][1].length,64);
  assert.equal(t.props.WORK_PENDING,undefined);
  assert.throws(t.app.approveReview,/disabled/);
  assert.equal(t.writes,0);
  t.props.PUBLISH_APPROVED_DRAFTS='yes';
  t.yes=false; t.app.approveReview();
  assert.equal(t.writes,0);
  t.yes=true; t.app.approveReview();
  assert.equal(t.writes,1);
  assert.equal(t.shared().data[1].length,16);
  assert.doesNotMatch(JSON.stringify(t.shared().data),/pageId=91|Private body marker|Untested/);
  assert.equal(t.privateTab('KB review').data.length,1);
});

test('approval uses the current fixed advice without copying KB text or changing curated links',()=>{
  const t=sandbox(true);
  officeDraft(t);
  t.add(2);
  Object.assign(t.records['SD-2'].candidate,{problem:'Excel desktop',
    solution:'Sign in with your Microsoft 365 username.'});
  t.app.mondayScan();
  const draft = () => t.privateTab('Draft').data.slice(1);
  const before = draft().map(row=>row.slice(0,15));
  assert.equal(before.length,2);
  assert.ok(before.every(r=>r[8]==='1' && r[14]==='Unknown'));
  assert.ok(draft().every(r=>r[15].startsWith('Dottie evaluation')));
  assert.match(t.privateTab('KB review').data[1][7],/^Dottie evaluation/);
  const state=t.state();
  state.jobs[0].kb.rowKeys.reverse();
  assert.throws(()=>t.app.WeeklyFlow.plan(state,[]),/no longer matches/);
  const ok=t.fetch;
  t.fetch=()=>{throw Error('private marker');};
  t.app.refreshPrivateKB();
  assert.deepEqual(draft().map(r=>r.slice(0,15)),before);
  assert.ok(draft().every(r=>r[15].startsWith('Verify')));
  assert.equal(t.privateTab('KB review').data.length,1);
  t.fetch=ok;
  t.app.refreshPrivateKB();
  assert.deepEqual(draft().map(r=>r.slice(0,15)),before);
  assert.equal(t.calls,2);
  assert.equal(t.writes,0);
  const approved = draft().map(r=>Array.from(r));
  t.props.PUBLISH_APPROVED_DRAFTS='yes';
  t.app.approveReview();
  assert.deepEqual(t.shared().data.slice(1).map(r=>Array.from(r)),approved);
  assert.doesNotMatch(JSON.stringify(t.shared().data),/pageId=|private marker|Private body marker|Untested/);
  assert.equal(t.state().recommendations.length,1);
});

test('a hold invalidates KB advice until the reranked draft has its own review',()=>{
  const t=sandbox(true);
  officeDraft(t);
  t.add(2);
  Object.assign(t.records['SD-2'].candidate,{problem:'Excel desktop',
    solution:'Sign in with your Microsoft 365 username.'});
  t.app.mondayScan();
  t.selected='Draft';
  t.app.holdSelected();
  assert.match(t.privateTab('Draft').data[1][15],/^Verify/);
  assert.equal(t.privateTab('KB review').data.length,1);
  t.app.continueScan();
  const row=t.privateTab('Draft').data[1];
  assert.equal(row[0],'SD-2');
  assert.equal(row[8],'');
  assert.match(row[15],/^Dottie evaluation/);
  assert.equal(t.writes,0);
});

function rehearsal(dated = true, missing = false) {
  const t = sandbox(true);
  t.add(1);
  t.privateTab('Import').data.push(dated
    ? ['SD-1','','','','','','','','','2029-12-31'] : ['SD-1']);
  t.shared().data.push(['SD-1']);
  if (missing) {
    t.privateTab('Import').data.push(['SD-4','','','','','','','','','2029-12-31']);
    t.shared().data.push(['SD-4']);
  }
  t.records['SD-2'] = {kind:'hold', reason:'check_action_and_confirmation'};
  t.app.enrollReview();
  t.app.mondayScan();
  return t;
}

test('verified clocks advance only the imported rehearsal and keep the next week private', () => {
  const t = rehearsal(), app = t.app, before = t.state();
  const other = app.ScriptApp.newTrigger('other').timeBased().everyMinutes(10).create();
  app.installWeekly();
  const pair = t.triggers.slice(1);
  assert.equal(pair.length, 2);
  assert.equal(pair[0].minutes, 5);
  assert.equal(pair[1].weeks, 1);
  const current = t.state();
  assert.equal(current.closedEmpty, '2029-12-31');
  assert.equal(current.jobs.length, 0);
  for (const field of ['published','recommendations','holds','kbLedger','baseline']) {
    assert.deepEqual(current[field], before[field]);
  }
  app.installWeekly();
  assert.deepEqual(t.triggers, [other,...pair]);
  const receipt = t.privateTab('Run').timers;
  assert.equal(receipt['Google schedule'], 'Enabled');
  assert.equal(receipt['Publishing at check'], 'Disabled');
  assert.match(receipt['Verified timers'], /1 Monday.*1 five-minute/);
  t.today = '2030-01-14';
  t.add(3,'2030-01-09');
  app.mondayScan();
  assert.equal(t.state().jobs[0].week.start, '2030-01-07');
  assert.equal(t.privateTab('Draft').data[1][0], 'SD-3');
  assert.equal(t.privateTab('KB review').data.length, 2);
  assert.deepEqual(t.privateTab('Run').timers, receipt);
  assert.throws(app.approveReview, /disabled/);
  app.removeWeekly();
  assert.deepEqual(t.triggers, [other]);
  assert.equal(t.privateTab('Run').timers['Google schedule'], 'Off');
  assert.equal(t.writes, 0);
});

test('a failed timer install rolls back only new clocks and keeps the initial draft', () => {
  const t = rehearsal(), app = t.app, before = t.state();
  const other = app.ScriptApp.newTrigger('other').timeBased().everyMinutes(10).create();
  t.failTrigger = 'mondayScan';
  assert.throws(app.installWeekly, /Weekly review paused/);
  assert.deepEqual(t.triggers, [other]);
  assert.deepEqual(t.state(), before);
  t.failTrigger = '';
  t.shared().data.push(['SD-3']);
  assert.throws(app.installWeekly, /imported week/);
  assert.deepEqual(t.triggers, [other]);
  assert.deepEqual(t.state(), before);
  assert.equal(t.writes, 0);
});

test('existing partial or duplicate triggers are reported without adding more', () => {
  const t = sandbox(true), app = t.app;
  app.enrollReview();
  const timer = app.ScriptApp.newTrigger('continueScan').timeBased().everyMinutes(5).create();
  assert.throws(app.installWeekly, /incomplete schedule/);
  assert.deepEqual(t.triggers, [timer]);
  app.ScriptApp.newTrigger('continueScan').timeBased().everyMinutes(5).create();
  app.checkWeeklySchedule();
  assert.equal(t.privateTab('Run').timers['Google schedule'], 'Check triggers');
  assert.throws(app.installWeekly, /incomplete schedule/);
  app.removeWeekly();
  t.props.PUBLISH_APPROVED_DRAFTS = 'yes';
  assert.throws(app.installWeekly, /publication disabled/);
  delete t.props.PUBLISH_APPROVED_DRAFTS;
  t.props.CONFLUENCE_API_TOKEN = 'REPLACE_IN_GOOGLE';
  assert.throws(app.installWeekly, /read credentials/);
  delete t.props.CONFLUENCE_API_TOKEN;
  t.private = false;
  assert.throws(app.installWeekly, /reviewer-only/);
  assert.equal(t.triggers.length, 0);
  assert.equal(t.writes, 0);
});

test('undated history and nonempty or edited drafts cannot be silently closed', () => {
  const missing = rehearsal(true, true);
  assert.throws(missing.app.installWeekly, /imported week/);
  assert.equal(missing.state().jobs.length, 1);
  assert.equal(missing.triggers.length, 0);
  const t = rehearsal(false);
  t.app.installWeekly();
  assert.equal(t.state().jobs.length, 1);
  const other = rehearsal();
  other.privateTab('Draft').data.push(['SD-3']);
  assert.throws(other.app.installWeekly, /Verify workbook/);
  assert.equal(other.triggers.length, 0);
  assert.equal(other.privateTab('Draft').data.length, 2);
  const live = sandbox(true);
  officeDraft(live);
  live.app.mondayScan();
  live.app.installWeekly();
  assert.equal(live.state().jobs[0].current.length, 1);
  assert.equal(live.writes, 0);
});

function recordFault() {
  throw Object.assign(Error('Malformed field'), {weeklySafe:true, holdReason:'required_field_missing'});
}

test('one malformed record is held across continuations and later fixes reach private review', () => {
  const t = sandbox(true), app = t.app;
  for (let i = 1; i <= 105; i++) t.records['SD-' + i] = {kind:'excluded'};
  t.add(106);
  t.fault = key => {
    assert.ok(t.kbCalls.length > 0);
    if (key === 'SD-99') recordFault();
  };
  app.enrollReview();
  app.mondayScan();
  assert.equal(t.state().jobs[0].phase, 'assess');
  assert.equal(t.state().holds['SD-99'].reason, 'required_field_missing');
  app.continueScan();
  app.continueScan();
  assert.equal(t.state().jobs[0].incomplete, 1);
  assert.equal(t.privateTab('Draft').data[1][0], 'SD-106');
  assert.equal(t.privateTab('KB review').data.length, 2);
  assert.equal(t.writes, 0);
});

test('repeated bad records, failed pages and authorization errors stop private processing', () => {
  for (const [fault, message] of [
    [recordFault, /Multiple Jira records/],
    [key => { if (+key.slice(3) % 2) recordFault(); }, /Multiple Jira records/],
    [() => { throw Object.assign(Error('Incomplete Jira response.'), {weeklySafe:true}); }, /Incomplete Jira/],
    [() => { throw Object.assign(Error('Access denied'), {weeklySafe:true,status:403}); }, /Access denied/]
  ]) {
    const t = sandbox(true);
    for (let i = 1; i <= 20; i++) t.records['SD-' + i] = {kind:'excluded'};
    t.fault = fault;
    t.app.enrollReview();
    assert.throws(t.app.mondayScan, message);
    assert.equal(t.privateTab('Draft').data.length, 1);
    assert.equal(t.props.WORK_PENDING, 'yes');
    assert.equal(t.writes, 0);
  }
});

test('a record error during approval cannot be converted into a private hold or a public write', () => {
  const t = sandbox(true);
  officeDraft(t);
  t.app.mondayScan();
  t.props.PUBLISH_APPROVED_DRAFTS = 'yes';
  t.fault = recordFault;
  assert.throws(t.app.approveReview, /Malformed field/);
  assert.equal(t.state().jobs[0].phase, 'verify');
  assert.equal(Object.keys(t.state().holds).length, 0);
  assert.equal(t.writes, 0);
});

function pairedHost(closed = true) {
  const t = sandbox(true), app = t.app;
  const headers = Array.from(app.WeeklyRanking.headers);
  function reference(n) {
    const c = t.records['SD-' + n].candidate;
    return [c.key,c.resolved,'',c.problem,c.solution,c.analystLink,c.employeeLink,'Yes',
      '','','','',c.actor,c.screenshot,'',''];
  }
  t.add(1);
  t.shared().data = [headers, reference(1)];
  t.privateTab('Import').data.push(['SD-1','','','','','','','','','2029-12-31']);
  app.enrollReview();
  app.mondayScan();
  if (closed) app.installWeekly();
  assert.equal(!!t.state().closedEmpty, closed);
  t.add(2, '2029-12-26');
  const tabs = [];
  function insertSheet(name) {
    const id = 100 + tabs.length;
    const tab = {data: [], getName: () => name, getSheetId: () => id, getLastRow: () => tab.data.length,
      getRange: () => ({
        getValues: () => structuredClone(tab.data), getFormulas: () => [[t.formula || '']],
        setValues(rows) {
          assert.match(name, /^Private tests \d+$/);
          tab.data = structuredClone(rows);
        }
      })};
    tabs.push(tab);
    return tab;
  }
  const source = insertSheet('Older draft');
  source.data = [headers, reference(2)];
  app.SpreadsheetApp.getActiveSpreadsheet = () => ({getId: () => 'private', getActiveSheet: () => source});
  app.SpreadsheetApp.openById = id => {
    assert.equal(id, 'private');
    return {getId: () => id, getSheets: () => tabs, insertSheet,
      getSheetByName: name => tabs.find(tab => tab.getName() === name)};
  };
  app.LockService.getUserLock = () => ({tryLock: () => !t.busy, releaseLock() {}});
  const reader = app.JiraReader.create;
  app.JiraReader.create = cfg => ({...reader(cfg), search(week) {
    const keys = week.start === '2029-12-31' ? ['SD-1'] : ['SD-2'];
    return {keys: keys.concat(t.more || []), next: ''};
  }});
  const event = () => ({triggerUid: t.triggers.find(x =>
    x.getHandlerFunction() === 'continuePrivateTests').getUniqueId()});
  return Object.assign(t, {tabs, source, event, tick: () => app.continuePrivateTests(event())});
}

test('both references are scored independently before and after closing an empty rehearsal', () => {
  for (const closed of [false,true]) {
    const t = pairedHost(closed), app = t.app;
    const other = app.ScriptApp.newTrigger('other').timeBased().everyMinutes(10).create();
    const original = t.triggers.slice(), live = t.state(), shared = structuredClone(t.shared());
    const props = {...t.props};
    app.runPrivateTests();
    assert.throws(app.runPrivateTests, /already queued/);
    assert.equal(t.tabs.length, 2);
    assert.equal(t.triggers.length, original.length + 1);
    const event = t.event();
    app.continuePrivateTests({triggerUid: other.getUniqueId()});
    t.busy = true; t.tick(); t.busy = false;
    assert.equal(t.tabs[1].data[0][1], 'Queued');
    app.LockService.getScriptLock = () => assert.fail('test worker took the Monday lock');
    t.tick();
    assert.equal(t.tabs[1].data[0][1], 'Running');
    assert.doesNotMatch(t.props.PRIVATE_REPLAY_JOB, /SD-\d|https:|Nimbus|fictional|@/);
    t.tick();
    app.continuePrivateTests(event);
    const result = t.tabs[1].data;
    assert.equal(result[0][1], 'Matched');
    assert.equal(result[0][5], 'Unchanged');
    assert.equal(result[0][7], 'Removed');
    for (const row of result.slice(2)) assert.deepEqual(row.slice(1), ['1','1','1','1','1','1','1','0','0','0']);
    assert.doesNotMatch(JSON.stringify(result), /SD-\d|https:|Nimbus|fictional|@/);
    assert.deepEqual(t.triggers, original);
    assert.deepEqual(t.props, props);
    assert.deepEqual(t.state(), live);
    assert.deepEqual(t.shared(), shared);
    assert.equal(t.writes, 0);
  }
});

test('matching totals cannot mask a replacement fix or a changed evidence pair', () => {
  const t = pairedHost();
  t.add(3);
  t.more = ['SD-3'];
  t.records['SD-1'] = {kind:'hold',reason:'private'};
  const c = t.records['SD-2'].candidate;
  c.employeeLink = c.analystLink;
  c.actor = 'IT';
  c.screenshot = 'Yes';
  t.app.runPrivateTests();
  t.tick(); t.tick();
  const rows = t.tabs[1].data;
  assert.equal(rows[0][1], 'Review differences');
  assert.deepEqual(rows[2].slice(4,10), ['0','0','0','0','1','1']);
  assert.deepEqual(rows[3].slice(4,8), ['1','0','0','0']);
  assert.equal(t.writes, 0);
});

test('test setup rejects unlocked publication, missing clocks, pending work and unsafe references', () => {
  for (const change of [
    t => { t.props.PUBLISH_APPROVED_DRAFTS = 'yes'; },
    t => { t.private = false; },
    t => { t.props.WORK_PENDING = 'yes'; },
    t => { t.triggers.pop(); },
    t => { t.source.data[1][1] = '2030-01-01'; },
    t => { t.source.data[1][6] = t.source.data[1][5]; },
    t => { t.source.data.push(t.source.data[1]); },
    t => { t.formula = '=1'; }
  ]) {
    const t = pairedHost();
    change(t);
    const original = t.triggers.slice();
    assert.throws(t.app.runPrivateTests);
    assert.equal(t.tabs.length, 1);
    assert.deepEqual(t.triggers, original);
    assert.equal(t.props.PRIVATE_REPLAY_JOB, undefined);
  }
});

test('test cancellation and late events cannot delete another test or weekly timer', () => {
  const t = pairedHost(), timers = t.triggers.slice();
  t.app.runPrivateTests();
  const stale = t.event();
  t.app.cancelPrivateTests();
  assert.equal(t.tabs[1].data[0][1], 'Cancelled');
  assert.deepEqual(t.triggers, timers);
  t.app.runPrivateTests();
  t.app.continuePrivateTests(stale);
  assert.equal(t.tabs[2].data[0][1], 'Queued');
  t.tick(); t.tick();
  assert.equal(t.tabs[2].data[0][1], 'Matched');
  assert.deepEqual(t.triggers, timers);
});

test('replays stop on timer replacement, access loss, source or live changes and Jira failures', () => {
  for (const change of [
    t => { t.triggers.shift(); t.app.ScriptApp.newTrigger('continueScan').timeBased().everyMinutes(5).create(); },
    t => { t.private = false; },
    t => { t.props.PUBLISH_APPROVED_DRAFTS = 'yes'; },
    t => { t.source.data[1][4] = 'Changed'; },
    t => { t.shared().data[1][4] = 'Changed'; },
    t => { const live = t.state(); live.trackingStart = '2030-01-07';
      t.app.WeeklySheets.save(t.app.settings_(true), live); },
    t => { t.fault = () => { throw Error('private Jira diagnostics'); }; }
  ]) {
    const t = pairedHost();
    t.app.runPrivateTests();
    t.tick();
    change(t);
    const keep = t.triggers.filter(x => x.getHandlerFunction() !== 'continuePrivateTests');
    assert.throws(t.tick, /Private tests stopped/);
    assert.deepEqual(t.triggers, keep);
    assert.equal(t.props.PRIVATE_REPLAY_JOB, undefined);
    assert.doesNotMatch(JSON.stringify(t.tabs[1].data), /Matched|private Jira diagnostics/);
    assert.equal(t.writes, 0);
  }
});

test('a partial replay resumes by fingerprint without retaining tickets or double counting', () => {
  for (const drift of [false,true]) {
    const t = pairedHost();
    let now = 0;
    t.app.Date = class extends Date { static now() { return now; } };
    t.records['SD-3'] = {kind:'excluded'};
    t.more = ['SD-3'];
    t.fault = () => { now += 170000; };
    t.app.runPrivateTests();
    t.tick();
    assert.equal(t.tabs[1].data[2][2], '1');
    if (drift) {
      t.more = ['SD-4'];
      assert.throws(t.tick, /Private tests stopped/);
    } else {
      t.tick(); t.tick(); t.tick();
      assert.equal(t.tabs[1].data[0][1], 'Matched');
      assert.deepEqual(t.tabs[1].data[2].slice(1), ['1','2','2','1','1','1','1','0','0','1']);
    }
    assert.equal(t.triggers.length, 2);
    assert.equal(t.writes, 0);
  }
});

test('a duplicate-only cutover can close privately without erasing the intake or losing holds',()=>{
  const t=sandbox(true);
  t.add(1);
  t.privateTab('Import').data.push(['SD-1']);
  t.shared().data.push(['SD-1']);
  t.records['SD-2']={kind:'hold',reason:'check_action_and_confirmation'};
  t.app.enrollReview(); t.app.mondayScan();
  t.props.PUBLISH_APPROVED_DRAFTS='yes';
  assert.throws(t.app.approveReview,/empty week/);
  t.yes=false; t.app.closeEmptyWeek();
  assert.equal(t.state().jobs.length,1);
  t.yes=true; t.app.closeEmptyWeek();
  t.app.mondayScan();
  assert.equal(t.state().jobs.length,0);
  assert.equal(t.state().publications.length,0);
  assert.ok(t.state().holds['SD-2']);
  assert.equal(t.writes,0);
  assert.equal(t.shared().data[1][0],'SD-1');
  t.today='2030-01-14';
  t.add(3,'2030-01-09');
  t.app.mondayScan();
  assert.equal(t.state().jobs[0].week.start,'2030-01-07');
  assert.throws(t.app.closeEmptyWeek,/empty draft/);
  assert.equal(t.privateTab('Draft').data[1][0],'SD-3');
});

test('a failed, partial or regressed Confluence read cannot replace a good baseline',()=>{
  const t = sandbox(true);
  officeDraft(t);
  t.article.version.number=3;
  t.app.mondayScan();
  const digest = t.state().kbLedger['91'][1];
  const ok = t.fetch;
  for (const bad of [() => ({code:403}),()=>({results:[]}),
    ()=>({results:[t.article,t.article]}),
    ()=>({results:[t.article],_links:{next:'https://wrong.invalid/?cursor=token'}}),
    ()=>({results:[{...t.article,version:{number:1}}]}),
    ()=>({results:[{...t.article,spaceId:'123'}]}),
    ()=>({results:[{...t.article,body:{}}]})]) {
    t.fetch=bad;
    t.app.refreshPrivateKB();
    assert.equal(t.state().kbLedger['91'][1],digest);
    assert.match(t.state().jobs[0].kb.error,/unavailable/);
    assert.equal(t.privateTab('KB review').data.length,1);
    assert.equal(t.privateTab('Draft').data.length,2);
  }
  t.fetch=ok;
  t.article.body.storage.value+='<a href="https://example.invalid/guide">See guide</a>';
  t.app.refreshPrivateKB();
  assert.notEqual(t.state().kbLedger['91'][1],digest);
  assert.match(t.state().jobs[0].kb.summary,/1 changed/);
  assert.equal(t.privateTab('KB review').data.length,2);
  t.app.refreshPrivateKB();
  assert.match(t.state().jobs[0].kb.summary,/0 changed/);
  t.article.id='92';
  t.app.refreshPrivateKB();
  assert.match(t.state().jobs[0].kb.summary,/1 no longer visible/);
  assert.equal(t.state().kbLedger['91'],undefined);
  assert.match(t.privateTab('KB review').data[1][5],/pageId=92/);
  assert.ok(t.kbCalls.every(x=>x.url.startsWith(t.props.JIRA_SITE+'/wiki/api/v2/spaces/37/pages?')));
  assert.equal(t.writes,0);
});

test('an outage leaves the private Jira draft available and an explicit retry restores only KB review',()=>{
  const t=sandbox(true);
  officeDraft(t);
  const ok=t.fetch;
  t.fetch=()=>{throw Error('Sensitive service output');};
  assert.throws(t.app.checkHostedConnections, err=>
    /Confluence check failed/.test(err.message) && !/Sensitive/.test(err.message));
  assert.equal(t.state().jobs.length,0);
  t.app.mondayScan();
  assert.equal(t.privateTab('Draft').data.length,2);
  assert.match(t.state().jobs[0].kb.error,/unavailable/);
  assert.doesNotMatch(JSON.stringify(t.state()),/Sensitive/);
  assert.equal(t.state().kbLedger,undefined);
  t.fetch=ok;
  t.app.refreshPrivateKB();
  assert.equal(t.privateTab('KB review').data.length,2);
  assert.equal(t.calls,1);
  t.selected='Draft'; t.app.holdSelected();
  assert.equal(t.privateTab('KB review').data.length,1);
  t.app.continueScan();
  assert.equal(t.state().jobs[0].kb.rows.length,0);
  assert.equal(t.props.WORK_PENDING,undefined);
  t.private=false;
  assert.throws(t.app.refreshPrivateKB,/reviewer-only/);
  assert.equal(t.writes,0);
});

test('continuation refuses a changed snapshot and waits for private refresh without rerunning Jira',()=>{
  const t=sandbox(true);
  officeDraft(t);
  for (let i=2;i<=105;i++) t.records['SD-'+i]={kind:'excluded'};
  t.app.mondayScan();
  assert.equal(t.state().jobs[0].phase,'assess');
  assert.equal(t.props.WORK_PENDING,'yes');
  t.app.continueScan();
  assert.equal(t.state().jobs[0].phase,'draft');
  assert.equal(t.props.WORK_PENDING,'yes');
  t.article.version.number++;
  t.app.continueScan();
  assert.match(t.state().jobs[0].kb.error,/changed/);
  assert.equal(t.privateTab('KB review').data.length,1);
  assert.equal(t.props.WORK_PENDING,undefined);
  t.app.refreshPrivateKB();
  assert.equal(t.privateTab('KB review').data[1][2],'Covered');
  assert.equal(t.calls,105);
  assert.equal(t.writes,0);
});

test('an image-only page prevents a false gap without suppressing the rest of the catalog',()=>{
  const t=sandbox(true);
  t.add(1);
  t.fetch=()=>({results:[t.article,{...t.article,id:'93',body:{storage:{value:'<ac:image />'}}}]});
  t.app.enrollReview(); t.app.mondayScan();
  assert.match(t.state().jobs[0].kb.summary,/1 of 2 articles indexed/);
  assert.equal(t.privateTab('KB review').data[1][2],'Verify');
  assert.equal(t.writes,0);
});

test('a related section never proves a conditional capability or a Dottie response',()=>{
  const t=sandbox(true);
  officeDraft(t);
  t.records['SD-1'].candidate.problem='Excel desktop only when at home';
  t.app.mondayScan();
  const r=t.privateTab('KB review').data[1];
  assert.equal(r[2],'Verify');
  assert.equal(r[10],'Untested');
  assert.match(t.privateTab('Draft').data[1][15],/^Verify/);
  assert.match(r[7],/^Verify/);
  assert.equal(t.writes,0);
});

test('edits to the private review during resumed verification block a public write',()=>{
  const t=sandbox(true);
  officeDraft(t);
  for (let i=2;i<=101;i++) t.add(i);
  t.app.mondayScan();
  t.app.continueScan();
  t.app.continueScan();
  t.props.PUBLISH_APPROVED_DRAFTS='yes';
  t.app.approveReview();
  assert.equal(t.state().jobs[0].phase,'verify');
  t.privateTab('KB review').data[1][2]='Changed';
  assert.throws(t.app.continueScan,/Verify workbook/);
  assert.equal(t.writes,0);
});

test('the hosted path rejects unrecognized expanded headers and unmanaged review tabs',()=>{
  const t=sandbox(true);
  t.shared().data[0]=Array.from(t.app.WeeklyRanking.headers);
  t.shared().data[0][14]='Foreign data';
  assert.throws(t.app.enrollReview);
  t.shared().data[0]=Array.from(t.app.WeeklyRanking.headers);
  t.privateTab('KB review').developerMetadata=[];
  assert.throws(t.app.enrollReview);
  assert.equal(t.writes,0);
});

test('packaged program reads paginated storage, Jira evidence and both confirmations without the desktop host',()=>{
  const t=sandbox(true), app=t.app;
  delete t.props.KB_MODE;
  app.JiraReader=t.reader;
  const when='2030-01-02T10:00:00.000-0500';
  app.Utilities.formatDate=(_,zone,fmt)=>fmt==='yyyy-MM-dd'?'2030-01-07':when;
  const assignee={accountId:'a',accountType:'atlassian'},reporter={accountId:'r',accountType:'atlassian'};
  const comments=[
    {id:'1',author:assignee,body:'I granted Nimbus access.',jsdPublic:true,created:'2030-01-02T12:30:00Z'},
    {id:'2',author:reporter,body:'I can now access Nimbus.',jsdPublic:true,created:'2030-01-02T12:40:00Z'}
  ];
  const visited=[];
  const route='/wiki/api/v2/spaces/37/pages';
  const fakeKB=app.UrlFetchApp.fetch;
  t.fetch=()=>t.kbCalls.length%2 ?
    {results:[t.article],_links:{next:route+'?cursor=more%2Fpage'}} :
    {results:[{...t.article,id:'93',title:'Nimbus login',body:{storage:{value:
      '<h2>Nimbus</h2><p>Request Nimbus access from the owner before opening the app.</p>'}}}]};
  app.UrlFetchApp.fetch=(url,options)=>{
    const u=new URL(url), path=u.pathname;
    visited.push(path);
    if (path===route) return fakeKB(url,options);
    let data;
    if (path.endsWith('/search/jql')) {
      assert.equal(options.method,'post');
      data={isLast:true,issues:[{key:'SD-3',fields:{resolutiondate:when}}]};
    } else {
      assert.equal(options.method,'get');
      if (path.endsWith('SD-3')) data={key:'SD-3',properties:{'request.channel.type':{value:'portal'}},
        fields:{assignee,reporter,summary:'Nimbus access',description:'',resolutiondate:when,
          [t.props.SLACK_LINK_FIELD]:null,status:{statusCategory:{key:'done'}}}};
      else if (path.endsWith('/comment')) data={startAt:0,total:2,comments};
      else if (path.endsWith('/changelog')) data={startAt:0,total:0,values:[]};
      else data=comments.find(c=>path.endsWith('/comment/'+c.id));
    }
    return {getResponseCode:()=>200,getContentText:()=>JSON.stringify(data)};
  };
  app.checkHostedConnections();
  assert.equal(t.state(),null);
  assert.equal(t.writes,0);
  visited.length=0;
  app.enrollReview();
  app.mondayScan();
  assert.deepEqual(visited.slice(0,3),[route,route,'/rest/api/3/search/jql']);
  assert.match(t.kbCalls[1].url,/body-format=storage&cursor=more%2Fpage$/);
  assert.equal(visited.filter(s=>/\/comment\/\d+$/.test(s)).length,2);
  assert.deepEqual(Object.keys(t.state().kbLedger),['91','93']);
  assert.equal(t.privateTab('Draft').data[1][0],'SD-3');
  assert.equal(t.privateTab('KB review').data[1][2],'IT review');
  assert.match(t.privateTab('Draft').data[1][15],/^Platform improvement/);
  assert.throws(app.approveReview,/disabled/);
  assert.equal(t.writes,0);
});

test('a manual KB edit or a review change during approval cannot be published',()=>{
  const t=sandbox(true);
  officeDraft(t); t.app.mondayScan(); t.props.PUBLISH_APPROVED_DRAFTS='yes';
  t.privateTab('KB review').data[1][2]='Unknown';
  assert.throws(t.app.approveReview);
  t.app.restoreReview();
  t.duringPrompt=()=>{t.article.version.number++; t.app.refreshPrivateKB();};
  assert.throws(t.app.approveReview,/changed/);
  assert.equal(t.writes,0);
});

test('owner enrolls the private workbook, schedules once and publishes only after approval', () => {
  const t = sandbox(), app = t.app;
  t.add(1); t.add(2);
  app.enrollReview();
  app.installWeekly(); app.installWeekly();
  assert.equal(t.triggers.length, 2);
  const weekly = t.triggers.find(tr => tr.getHandlerFunction() === 'mondayScan');
  assert.equal(weekly.zone, 'America/New_York');
  assert.equal(weekly.day, 'MONDAY');
  app.mondayScan(); app.mondayScan();
  assert.equal(t.state().jobs.length, 1);
  assert.equal(t.privateTab('Draft').data.length, 3);
  assert.equal(t.writes, 0);
  t.yes = false;
  app.approveReview();
  assert.equal(t.writes, 0);
  t.yes = true;
  app.approveReview();
  assert.equal(t.writes, 1);
  assert.equal(t.state().jobs.length, 0);
  assert.equal(t.state().publications[0].approver, t.owner);
  assert.equal(t.shared().data[1].length, 16);
  assert.equal(t.shared().data[1][8], '1');
  assert.equal(t.shared().properties.gridProperties.columnCount, 16);
  app.mondayScan(); app.continueScan();
  assert.equal(t.writes, 1);
  t.today = '2030-01-14';
  t.add(3, '2030-01-09');
  app.mondayScan(); app.approveReview();
  assert.equal(t.writes, 2);
  assert.equal(t.shared().data.length, 2);
  assert.deepEqual(Array.from(t.shared().data[1].slice(8,12)), ['1','Returning','1','3']);
  assert.equal(t.shared().developerMetadata.length, 2);
  app.removeWeekly();
  assert.equal(t.triggers.length, 0);
});

test('manual hold survives approval, release rechecks it and preserves the original date', () => {
  const t = sandbox(), app = t.app;
  t.add(1); t.add(2); app.enrollReview(); app.scanPreviousWeek();
  t.selected = 'Draft'; app.holdSelected();
  assert.equal(t.privateTab('Draft').data[1][8], '');
  app.approveReview();
  assert.equal(t.shared().data.length, 2);
  assert.equal(t.state().published['SD-1'], undefined);
  t.selected = 'Held'; app.releaseSelected();
  // Advance the calendar without backdating the release into a missed week.
  t.today = '2030-01-14';
  app.scanPreviousWeek();
  assert.equal(t.privateTab('Draft').data[1][8], 'Late addition');
  assert.equal(t.privateTab('Draft').data[1][11], '2');
  app.approveReview();
  assert.match(t.shared().data[1][1], /^2030-01-02/);
  assert.equal(t.state().published['SD-1'], '2030-01-07');
});

test('destination changes, unapproved revision, access loss and private edits fail closed', () => {
  const t = sandbox(), app = t.app;
  t.add(1);
  t.private = false; assert.throws(app.enrollReview);
  t.private = true;
  t.viewOnly = true; assert.throws(app.enrollReview);
  t.viewOnly = false;
  t.owner = 'other@example.invalid'; assert.throws(app.enrollReview);
  t.owner = t.props.REVIEWER_EMAIL; app.enrollReview(); app.mondayScan();
  const draft = t.privateTab('Draft').data;
  const original = draft[1][4];
  draft[1][4] = '=1+1'; assert.throws(app.approveReview);
  app.restoreReview();
  assert.equal(t.privateTab('Draft').data[1][4], original);
  t.duringPrompt = () => {t.shared().data.push(['SD-9']);};
  assert.throws(app.approveReview);
  t.shared().data.pop();
  t.duringPrompt = null;
  t.records['SD-1'].candidate.stamp = 'changed';
  app.approveReview();
  assert.equal(t.state().jobs[0].phase, 'draft');
  assert.equal(t.privateTab('Held').data.length, 2);
  assert.equal(t.writes, 0);
});

test('missing history and unknown destination columns block enrollment', () => {
  const t = sandbox(), app = t.app;
  t.shared().data.push(['SD-7']);
  assert.throws(app.enrollReview);
  t.privateTab('Import').data.push(['SD-7']);
  t.shared().data[0].push('Private notes');
  assert.throws(app.enrollReview);
  t.shared().data[0].pop();
  app.enrollReview();
  t.add(7); app.mondayScan();
  assert.equal(t.calls, 0);
  assert.equal(t.writes, 0);
});

test('the complete script uses a prior singleton, verifies both comments twice and publishes one new row', () => {
  const t = sandbox(), app = t.app;
  for (const file of ['Jira','Guidance']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../apps-script', file + '.gs'), 'utf8'), app);
  }
  t.props.JIRA_EMAIL = 'analyst@example.invalid';
  t.props.JIRA_API_TOKEN = 'fictional';
  const seed = ['SD-1','2029-12-26T10:00:00-05:00','Nimbus access','I granted Nimbus access.','','IT',
    'Yes','','','2029-12-24'];
  t.privateTab('Import').data.push(seed);
  t.shared().data.push(['SD-1']);
  const resolved = '2030-01-02T10:00:00.000-0500';
  app.Utilities.formatDate = (_, zone, fmt) => fmt === 'yyyy-MM-dd' ? '2030-01-07' : resolved;
  const key = 'SD-2';
  const assignee = {accountId:'a',accountType:'atlassian'}, reporter = {accountId:'r',accountType:'atlassian'};
  const comments = [
    {author:assignee, id:'1', jsdPublic:true, body:'I granted Nimbus access.', created:'2030-01-02T13:00:00Z'},
    {author:reporter, id:'2', jsdPublic:true, body:'I can now access Nimbus.', created:'2030-01-02T14:00:00Z'}
  ];
  let proofReads = 0;
  app.UrlFetchApp = {fetch(url, opts) {
    const route = new URL(url).pathname;
    let result;
    if (route.endsWith('search/jql')) {
      assert.equal(opts.method,'post');
      result = {isLast:true,issues:[{key,fields:{resolutiondate:resolved}}]};
    } else {
      assert.equal(opts.method,'get');
      if (route.endsWith(key)) result = {key,properties:{'request.channel.type':{value:'portal'}},
        fields:{assignee,reporter, summary:'Nimbus access',description:'',resolutiondate:resolved,
          [t.props.SLACK_LINK_FIELD]:null,status:{statusCategory:{key:'done'}}}};
      else if (route.endsWith('/comment')) result = {startAt:0,total:2,comments};
      else if (route.endsWith('/changelog')) result = {startAt:0,total:0,values:[]};
      else {
        result = comments.find(c => route.endsWith('/comment/' + c.id));
        assert.ok(result);
        proofReads++;
      }
    }
    return {getResponseCode:() => 200, getContentText:() => JSON.stringify(result)};
  }};
  app.enrollReview(); app.mondayScan();
  assert.equal(proofReads, 2);
  assert.equal(t.writes, 0);
  assert.equal(t.state().published['SD-1'], '2029-12-24');
  app.approveReview();
  assert.equal(proofReads, 4);
  assert.equal(t.shared().data.length, 2);
  assert.equal(t.shared().data[1][0], key);
  assert.deepEqual(Array.from(t.shared().data[1].slice(8,14)), ['1','No recorded recommendation','1','2','IT','No']);
  assert.equal(t.state().trackingStart, '2029-12-31');
});

test('a lost response reconciles the same publication and never duplicates history', () => {
  const t = sandbox(), app = t.app;
  t.add(1); app.enrollReview(); app.mondayScan();
  t.timeout = true;
  assert.throws(app.approveReview, error => !error.message.includes('private timeout detail'));
  assert.equal(t.state().jobs[0].phase, 'publish');
  assert.equal(t.writes, 1);
  assert.equal(Object.keys(t.state().published).length, 0);
  t.fault = () => { throw Error('Jira unavailable after committed write'); };
  app.continueScan();
  assert.equal(t.writes, 1);
  assert.equal(t.state().published['SD-1'], '2029-12-31');
  assert.equal(t.state().publications.length, 1);
});

test('an older hosted receipt reconciles without silently replacing its original suggestion', () => {
  const t=sandbox(true);
  officeDraft(t);
  t.app.mondayScan();
  const state=t.state(), cfg=t.app.settings_(true);
  delete state.jobs[0].kb.routingVersion;
  delete state.jobs[0].kb.rowKeys;
  t.app.WeeklySheets.save(cfg,state);
  const suggestion=t.privateTab('Draft').data[1][15];
  assert.equal(suggestion,'Check whether the confirmed steps belong in employee guidance.');
  t.props.PUBLISH_APPROVED_DRAFTS='yes';
  t.timeout=true;
  assert.throws(t.app.approveReview);
  assert.equal(t.state().jobs[0].phase,'publish');
  t.app.continueScan();
  assert.equal(t.shared().data[1][15],suggestion);
  assert.equal(t.writes,1);
  assert.equal(t.state().publications.length,1);
});

test('a rejected write preserves the prior sheet, history and approved intent', () => {
  const t = sandbox(), app = t.app;
  t.add(1); app.enrollReview(); app.mondayScan();
  t.rejectWrite = true; assert.throws(app.approveReview);
  assert.equal(t.writes, 0);
  assert.equal(t.shared().data.length, 1);
  assert.equal(t.state().publications.length, 0);
  t.rejectWrite = false; app.resumeReview();
  assert.equal(t.writes, 1);
});

test('a failed write cannot be retried with stale evidence after the ticket reopened', () => {
  const t = sandbox(), app = t.app;
  t.add(1); app.enrollReview(); app.mondayScan();
  t.rejectWrite = true; assert.throws(app.approveReview);
  t.rejectWrite = false;
  t.records['SD-1'] = {kind:'excluded', reason:'open'};
  app.resumeReview();
  assert.equal(t.writes, 0);
  assert.equal(t.state().jobs[0].phase, 'draft');
  assert.equal(t.state().jobs[0].receipt, undefined);
  assert.equal(t.privateTab('Held').data.length, 2);
  assert.equal(t.state().publications.length, 0);
});

function interruptedApproval(hosted = false) {
  const t = sandbox(hosted);
  for (let i = 1; i <= 41; i++) t.add(i);
  t.app.enrollReview();
  t.app.mondayScan();
  if (hosted) t.props.PUBLISH_APPROVED_DRAFTS = 'yes';
  t.fault = key => { if (key === 'SD-41') throw Error('offline'); };
  assert.throws(t.app.approveReview, /Weekly review paused/);
  t.fault = null;
  const job = t.state().jobs[0];
  assert.equal(job.phase, 'verify');
  assert.equal(job.verifyIndex, 40);
  assert.equal(t.props.WORK_PENDING, 'yes');
  assert.equal(t.writes, 0);
  return t;
}

test('a reopened ticket before a saved verification cursor invalidates hosted approval', () => {
  const t = interruptedApproval(true);
  t.records['SD-1'] = {kind:'excluded', reason:'open'};
  delete t.props.PUBLISH_APPROVED_DRAFTS;
  assert.throws(t.app.continueScan, /Publication is disabled/);
  assert.equal(t.writes, 0);
  t.props.PUBLISH_APPROVED_DRAFTS = 'yes';
  t.app.continueScan();
  const state = t.state(), job = state.jobs[0];
  assert.equal(job.phase, 'draft');
  assert.equal(job.revision, 2);
  assert.equal(job.current.length, 40);
  for (const field of ['receipt','verifyIndex','approver','approvedAt']) assert.equal(job[field], undefined);
  assert.equal(state.holds['SD-1'].reason, 'Evidence changed after review');
  assert.equal(state.holds['SD-1'].resolved, '2030-01-02T10:00:00-05:00');
  assert.equal(t.privateTab('Held').data[1][0], 'SD-1');
  assert.equal(state.publications.length, 0);
  assert.equal(Object.keys(state.published).length, 0);
  t.app.continueScan(); // refresh KB for the revised draft
  assert.equal(t.writes, 0);
  assert.equal(t.shared().data.length, 1);
  t.app.approveReview();
  assert.equal(t.writes, 1);
  assert.equal(t.state().last.count, 40);
  assert.equal(t.state().published['SD-1'], undefined);
});

test('failed prefix reads never persist write intent and retry verifies every key', () => {
  const t = interruptedApproval();
  t.fault = key => { if (key === 'SD-20') throw Error('offline'); };
  assert.throws(t.app.resumeReview, /Weekly review paused/);
  assert.equal(t.writes, 0);
  assert.equal(t.state().jobs[0].phase, 'verify');
  assert.equal(t.state().jobs[0].verifyIndex, 40);
  const reads = [];
  t.fault = key => reads.push(key);
  t.app.continueScan();
  assert.deepEqual(reads.sort(), Object.keys(t.records).sort());
  assert.equal(t.writes, 1);
  assert.equal(t.state().last.count, 41);
});

test('running out of time during a final recheck returns the approval to draft', () => {
  const t = interruptedApproval();
  let now = Date.now();
  t.app.Date = class extends Date { static now() { return now; } };
  t.fault = key => { if (key === 'SD-1') now += 210000; };
  assert.throws(t.app.continueScan, /verification timed out/);
  const job = t.state().jobs[0];
  assert.equal(job.phase, 'draft');
  assert.equal(job.receipt, undefined);
  assert.equal(job.current.length, 41);
  assert.equal(Object.keys(t.state().holds).length, 0);
  t.app.continueScan();
  assert.equal(t.writes, 0);
  t.fault = null;
  t.app.approveReview();
  assert.equal(t.writes, 1);
});

test('review queue cannot be enrolled as a report or an index', () => {
  const t = sandbox(), app = t.app;
  t.props.REVIEW_QUEUE_ID = t.props.TARGET_ID;
  assert.throws(app.enrollReview);
  t.props.REVIEW_QUEUE_ID = 'decisions';
  t.props.FAQ_ID = t.props.REVIEW_QUEUE_ID;
  assert.throws(app.enrollReview);
  assert.equal(t.writes, 0);
});

test('the guidance snapshot stays fixed through retries and approval', () => {
  const t = sandbox(), app = t.app;
  const url = 'https://example.invalid/catalog';
  app.WeeklyGuidance = {read: () => ({items: [{title:'Nimbus', url, keywords:'Nimbus,dashboard'}], status:'Loaded'})};
  t.add(1); app.enrollReview(); app.mondayScan();
  app.WeeklyGuidance = {read: () => assert.fail('duplicate scan must reuse the original index')};
  app.mondayScan();
  assert.equal(t.privateTab('Draft').data[1][14], url);
  app.approveReview();
  assert.equal(t.shared().data[1][14], url);
});

test('expired search cursors can be restarted without publishing a partial report', () => {
  const t = sandbox(), app = t.app;
  t.add(1); app.enrollReview();
  const saved = app.JiraReader;
  let pages = 0;
  app.JiraReader = {create: () => ({search() {
    if (++pages > 100) throw Error('cursor expired');
    return {keys: ['SD-2'], next: String(pages)};
  }})};
  app.mondayScan(); assert.throws(app.resumeReview);
  assert.throws(app.approveReview);
  assert.equal(t.writes, 0);
  app.JiraReader = saved;
  app.restartSearch();
  assert.deepEqual(Array.from(t.state().jobs[0].keys), ['SD-1']);
  assert.throws(app.restartSearch);
  app.approveReview();
  assert.equal(t.writes, 1);
});

test('queued work resumes at the saved cursor with no early publication', () => {
  const t = sandbox(), app = t.app;
  for (let i = 1; i <= 101; ++i) t.add(i);
  app.enrollReview(); app.mondayScan();
  assert.equal(t.state().jobs[0].phase, 'assess');
  assert.equal(t.writes, 0);
  app.continueScan();
  assert.equal(t.state().jobs[0].phase, 'draft');
  app.approveReview();
  assert.equal(t.writes, 0);
  assert.equal(t.state().jobs[0].verifyIndex, 100);
  const reads = [];
  t.fault = key => reads.push(key);
  app.continueScan();
  assert.deepEqual(reads.sort(), Object.keys(t.records).sort());
  assert.equal(t.writes, 1);
  assert.equal(t.shared().data.length, 102);
  app.continueScan();
  assert.equal(t.writes, 1);
  assert.equal(t.state().publications.length, 1);
});
