'use strict';

// Offline Apps Script host. No credentials, web calls or live workbooks.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {createHash} = require('node:crypto');
const {gzipSync, gunzipSync} = require('node:zlib');

function sandbox() {
  const props = {REVIEWER_EMAIL: 'user@example.invalid', PRIVATE_ID: 'private', TARGET_ID: 'shared',
    TARGET_GID: '32', REVIEW_QUEUE_ID: 'decisions', JIRA_SITE: 'https://example.atlassian.net',
    JIRA_PROJECT: 'SD', SLACK_LINK_FIELD: 'customfield_10010'};
  const control = {owner: props.REVIEWER_EMAIL, yes: true, writes: 0, calls: 0, selected: '', row: 2,
    private: true, triggers: [], pages: [], records: {}};
  let metaId = 1;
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
      openById: id => ({getSheets: () => books[id].map(t => ({
        getName: () => t.properties.title, getSheetId: () => t.properties.sheetId, getLastRow: () => t.data.length
      }))}),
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
      deleteTrigger: t => control.triggers.splice(control.triggers.indexOf(t), 1),
      newTrigger(handler) {
        return {getHandlerFunction: () => handler, timeBased() {return this;},
          everyMinutes(n) {this.minutes = n; return this;}, inTimezone(tz) {this.zone = tz; return this;},
          onWeekDay(day) {this.day = day; return this;}, atHour(h) {this.hour = h; return this;},
          everyWeeks(w) {this.weeks = w; return this;}, create() {control.triggers.push(this);}};
      }
    }
  });
  for (const file of ['Workflow','Ranking','Sheets','Main']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../apps-script', file + '.gs'), 'utf8'), context);
  }
  control.app = context;
  context.WeeklyGuidance = {read: () => ({items: [], status: 'No external sources'})};
  context.JiraReader = {create: () => ({
    search: () => ({keys: Object.keys(control.records), next: ''}),
    assess(key) {control.calls++; return structuredClone(control.records[key]);}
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
  app.continueScan();
  assert.equal(t.writes, 1);
  assert.equal(t.state().published['SD-1'], '2029-12-31');
  assert.equal(t.state().publications.length, 1);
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
  app.continueScan();
  assert.equal(t.writes, 1);
  assert.equal(t.shared().data.length, 102);
});
