// Owner-requested, read-only replays. Only a new private results tab, a
// dedicated checkpoint and its own temporary clock belong to this runner.
var PrivateTests = (function () {
  'use strict';
  const PROPERTY = 'PRIVATE_REPLAY_JOB', HANDLER = 'continuePrivateTests';
  const check = WeeklyFlow.check, digest = WeeklySheets.digest;
  const properties = () => PropertiesService.getScriptProperties();
  const workers = () => ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === HANDLER);

  function references(cfg, rows, week, shared) {
    const expected = new Map();
    const keyPattern = new RegExp('^' + cfg.project + '-[1-9][0-9]*$');
    for (const row of rows.slice(1)) {
      if (!row.some(Boolean)) continue;
      const [key, resolved, , , , analyst, employee, complete] = row;
      const date = String(resolved).slice(0, 10);
      if (shared && (date < week.start || date > week.end)) continue;
      const prefix = cfg.site.replace(/\/$/, '') + '/browse/' + key + '?focusedCommentId=';
      const valid = link => typeof link === 'string' && link.startsWith(prefix) &&
        /^([1-9]\d*)#comment-\1$/.test(link.slice(prefix.length));
      check(keyPattern.test(key) && !expected.has(key) && date >= week.start && date <= week.end &&
        /^\d{4}-\d\d-\d\d$/.test(date) && complete === 'Yes' && valid(analyst) && valid(employee) &&
        analyst !== employee && ['IT','Employee','Shared','Unclear'].includes(row[12]) &&
        ['Yes','No','Unknown'].includes(row[13]), 'Check the reference week, keys, evidence and flags.');
      expected.set(key, {analyst, employee, actor: row[12], screenshot: row[13]});
    }
    check(expected.size, 'Both weeks need confirmed reference rows.');
    return {week, expected};
  }

  // Accept the completed rehearsal on either side of initial schedule setup.
  // Never reopen the live queue or read candidates from a live job.
  function snapshot(cfg, book, sourceId) {
    check(cfg.fullKB && !cfg.publishEnabled && properties().getProperty('WORK_PENDING') !== 'yes',
      'Private tests require idle processing with publication disabled.');
    const live = loaded_(cfg), active = WeeklyFlow.active(live);
    const closed = live.closedEmpty && !live.jobs.length;
    const empty = !live.closedEmpty && live.jobs.length === 1 && active.phase === 'draft' &&
      !active.current.length && active.cursor === active.keys.length && active.kb &&
      active.kb.rows && !active.kb.error && !HostedKB.pending(active);
    check(!live.last && !live.publications.length && (closed || empty),
      'Complete the initial empty rehearsal before running private tests.');
    const clocks = weeklyTimers_();
    check(timersReady_(clocks) || (empty && !clocks.length), 'Check the weekly clock pair.');
    const clockIds = clocks.map(t => t.getHandlerFunction() + '/' + t.getUniqueId()).sort();
    const target = WeeklySheets.target(cfg, true);
    check(!target.owner && live.baseline === target.baseline && target.keys.every(k => live.published[k]),
      'The intake no longer matches the enrolled history.');
    const start = closed ? live.closedEmpty : active.week.start;
    const next = new Date(Date.parse(start) + 7 * 86400000).toISOString().slice(0,10);
    const history = references(cfg, target.rows, WeeklyFlow.previousWeek(next), true);
    const sheet = book.getSheets().find(s => s.getSheetId() === sourceId);
    check(sheet && !['Draft','Run','Held','Coverage','Import','Scanner state','KB review'].includes(sheet.getName()) &&
      sheet.getLastRow() > 1, 'Select a saved private draft for the preceding week.');
    const range = sheet.getRange(1, 1, sheet.getLastRow(), 16);
    check(!range.getFormulas().some(row => row.some(Boolean)), 'Use a plain-text reference draft.');
    const rows = range.getValues();
    check(rows[0][0] === WeeklyRanking.headers[0], 'Select a private draft with the scanner headers.');
    const prior = references(cfg, rows, WeeklyFlow.previousWeek(start), false);
    return {stamp: digest([live, clockIds, sourceId, rows]), clocks: clocks.length, cases: [history, prior]};
  }

  function counts(ref) {
    return {week: ref.week.start, expected: ref.expected.size, total: 0, cursor: 0, caught: 0,
      links: 0, actors: 0, flags: 0, extra: 0, held: 0, excluded: 0};
  }

  // Re-read the search on resume. Keep only a digest, cursor and counters
  // between executions. Reference keys are used solely to score the output.
  function assess(cfg, ref, score) {
    const until = Date.now() + 165000;
    const state = WeeklyFlow.initialize(cfg.identity, [], cfg.project, '', today_());
    WeeklyFlow.enqueue(state, ref.week);
    const job = WeeklyFlow.active(state), reader = draftReader_(cfg, state);
    while (job.phase === 'search') {
      check(Date.now() < until && job.tokens.length < 100, 'Private search limit reached.');
      WeeklyFlow.step(state, reader);
    }
    job.keys.sort();
    const fingerprint = digest(job.keys);
    check(!score.search || score.search === fingerprint, 'The replay search changed between batches.');
    score.search = fingerprint;
    score.total = job.keys.length;
    job.cursor = score.cursor;
    job.incomplete = score.incomplete || 0;
    job.consecutiveIncomplete = score.consecutive || 0;
    while (job.phase === 'assess' && Date.now() < until) WeeklyFlow.step(state, reader);
    check(!job.skipped && job.cursor - score.cursor ===
      job.current.length + job.excluded + Object.keys(state.holds).length);
    for (const c of job.current) {
      const row = ref.expected.get(c.key);
      if (!row) { score.extra++; continue; }
      score.caught++;
      if (row.analyst === c.analystLink && row.employee === c.employeeLink) score.links++;
      if (row.actor === c.actor) score.actors++;
      if (row.screenshot === c.screenshot) score.flags++;
    }
    score.held += Object.keys(state.holds).length;
    score.excluded += job.excluded;
    score.cursor = job.cursor;
    score.incomplete = job.incomplete;
    score.consecutive = job.consecutiveIncomplete;
    return job.phase === 'draft';
  }

  function display(book, run, status) {
    check(settings_(false).privateId === book.getId(), 'Check the private results destination.');
    const tab = book.getSheetByName(run.title);
    check(tab && tab.getSheetId() === run.sheet, 'The private results tab changed.');
    const finished = status === 'Matched' || status === 'Review differences';
    const rows = [
      ['Status', status, 'Weekly clocks at start', String(run.clocks),
        'Live state and clocks', finished ? 'Unchanged' : 'Unverified',
        'Test clock', finished || status === 'Cancelled' ? 'Removed' : 'Check status'],
      ['Week', 'Expected', 'Checked', 'Total', 'Caught', 'Both links', 'Actors', 'Flags', 'Extra', 'Held', 'Excluded'],
      ...run.scores.map(s => [s.week, s.expected, s.cursor, s.total, s.caught, s.links,
        s.actors, s.flags, s.extra, s.held, s.excluded].map(String))
    ];
    tab.getRange(1,1,rows.length,11).setValues(rows.map(r => r.concat(Array(11-r.length).fill(''))));
  }

  function finish(run) {
    for (const t of workers()) {
      if (t.getUniqueId() === run.timer) ScriptApp.deleteTrigger(t);
    }
    check(!workers().some(t => t.getUniqueId() === run.timer), 'Check the private test clock.');
    properties().deleteProperty(PROPERTY);
  }

  // Use the owner's lock for the test worker. A long Jira batch must never
  // hold the script lock needed by Monday processing.
  function manual(operation) {
    const lock = LockService.getUserLock();
    check(lock.tryLock(1000), 'A test batch is running. Retry after the next checkpoint.');
    try { locked_(true, operation); } finally { lock.releaseLock(); }
  }

  function start(cfg) {
    check(!properties().getProperty(PROPERTY) && !workers().length, 'A private test is already queued.');
    const book = SpreadsheetApp.openById(cfg.privateId);
    const source = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet().getSheetId();
    const before = snapshot(cfg, book, source);
    let n = 1;
    while (book.getSheetByName('Private tests ' + n)) n++;
    const title = 'Private tests ' + n;
    const run = {source, title, sheet: book.insertSheet(title).getSheetId(), stamp: before.stamp,
      clocks: before.clocks, scores: before.cases.map(counts), index: 0, attempts: 0};
    try {
      run.timer = ScriptApp.newTrigger(HANDLER).timeBased().everyMinutes(1).create().getUniqueId();
      properties().setProperty(PROPERTY, JSON.stringify(run));
      display(book, run, 'Queued');
    } catch (error) {
      if (run.timer) finish(run);
      throw error;
    }
  }

  function cancel(cfg) {
    const run = JSON.parse(properties().getProperty(PROPERTY) || 'null');
    check(run, 'No private test is queued.');
    finish(run);
    display(SpreadsheetApp.openById(cfg.privateId), run, 'Cancelled');
  }

  function tick(event) {
    const lock = LockService.getUserLock();
    if (!lock.tryLock(1000)) return;
    let run, book;
    try {
      const saved = JSON.parse(properties().getProperty(PROPERTY) || 'null');
      if (!saved || !event || String(event.triggerUid) !== saved.timer) return;
      run = saved;
      const cfg = settings_(false);
      book = SpreadsheetApp.openById(cfg.privateId);
      const verify = () => {
        const s = snapshot(settings_(false), book, run.source);
        check(s.stamp === run.stamp, 'Live state, reference data or weekly timers changed.');
        return s;
      };
      const before = verify();
      check(++run.attempts <= 30, 'Private test execution limit reached.');
      properties().setProperty(PROPERTY, JSON.stringify(run));
      if (assess(cfg, before.cases[run.index], run.scores[run.index])) run.index++;
      if (run.index === run.scores.length) {
        finish(run);
        verify();
        const match = run.scores.every(s => !s.extra &&
          [s.caught,s.links,s.actors,s.flags].every(n => n === s.expected));
        display(book, run, match ? 'Matched' : 'Review differences');
      } else {
        verify();
        properties().setProperty(PROPERTY, JSON.stringify(run));
        display(book, run, 'Running');
      }
    } catch (error) {
      if (run) {
        finish(run);
        if (book) {
          try { display(book, run, 'Stopped before verification'); }
          catch (_) { /* Lost access or a changed destination. Never redirect output. */ }
        }
      }
      throw new Error('Private tests stopped. Check the reference tabs, access, clocks and live state.');
    } finally {
      lock.releaseLock();
    }
  }
  return {start: () => manual(start), tick, cancel: () => manual(cancel)};
})();

function runPrivateTests() { PrivateTests.start(); }
function cancelPrivateTests() { PrivateTests.cancel(); }
function continuePrivateTests(event) { PrivateTests.tick(event); }
