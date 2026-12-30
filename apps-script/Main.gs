// Bind these files only to the reviewer's private spreadsheet.
// Scheduled entry points can prepare and verify drafts, never grant approval.
function onOpen() {
  const hosted = typeof WEEKLY_HOSTED !== 'undefined' && WEEKLY_HOSTED;
  const menu = SpreadsheetApp.getUi().createMenu('Weekly review')
    .addItem('Prepare private workbook', 'prepareReview')
    .addItem('Confirm import and destination', 'enrollReview')
    .addItem('Check hosted connections', 'checkHostedConnections')
    .addItem('Refresh private KB review', 'refreshPrivateKB')
    .addSeparator()
    .addItem('Scan previous week', 'scanPreviousWeek')
    .addItem('Resume pending work', 'resumeReview')
    .addItem('Restart incomplete search', 'restartSearch')
    .addItem('Restore generated review tabs', 'restoreReview')
    .addItem('Hold selected Draft row', 'holdSelected')
    .addItem('Recheck selected Held row', 'releaseSelected')
    .addItem('Close empty week without publishing', 'closeEmptyWeek')
    .addItem('Approve displayed draft and publish', 'approveReview')
    .addSeparator()
    .addItem(hosted ? 'Enable Monday private drafts' : 'Install Monday schedule', 'installWeekly')
    .addItem('Check schedule', 'checkWeeklySchedule')
    .addItem('Remove schedule', 'removeWeekly');
  if (hosted) menu.addSeparator()
    .addItem('Run both private tests', 'runPrivateTests')
    .addItem('Cancel private tests', 'cancelPrivateTests');
  menu.addToUi();
}

function settings_(manual) {
  const p = PropertiesService.getScriptProperties().getProperties();
  const reviewer = (p.REVIEWER_EMAIL || '').trim().toLowerCase();
  WeeklyFlow.check(reviewer && Session.getEffectiveUser().getEmail().toLowerCase() === reviewer &&
    (!manual || Session.getActiveUser().getEmail().toLowerCase() === reviewer), 'Reviewer identity unavailable.');
  WeeklyFlow.check(p.PRIVATE_ID && p.TARGET_ID && p.PRIVATE_ID !== p.TARGET_ID &&
    /^\d+$/.test(p.TARGET_GID) && p.REVIEW_QUEUE_ID && p.TARGET_ID !== p.REVIEW_QUEUE_ID &&
    p.PRIVATE_ID !== p.REVIEW_QUEUE_ID && ![p.PRIVATE_ID, p.TARGET_ID, p.REVIEW_QUEUE_ID].includes(p.FAQ_ID) &&
    (!manual || SpreadsheetApp.getActiveSpreadsheet().getId() === p.PRIVATE_ID),
    'Check the private and shared workbook settings.');
  // A hidden tab in the shared intake would expose held cases to other editors.
  const access = Drive.Permissions.list(p.PRIVATE_ID, {
    fields: 'nextPageToken,permissions(type,role,emailAddress)', pageSize: 100
  });
  const owners = access.permissions || [];
  WeeklyFlow.check(!access.nextPageToken && owners.length === 1 &&
    owners[0].type === 'user' && owners[0].role === 'owner' &&
    (owners[0].emailAddress || '').toLowerCase() === reviewer, 'Private workbook must be reviewer-only.');
  const cfg = {
    privateId: p.PRIVATE_ID, targetId: p.TARGET_ID, gid: Number(p.TARGET_GID), reviewer,
    site: p.JIRA_SITE, email: p.JIRA_EMAIL, token: p.JIRA_API_TOKEN, project: p.JIRA_PROJECT,
    cloudId: p.JIRA_CLOUD_ID || '', slackField: p.SLACK_LINK_FIELD, sourceField: p.SOURCE_FIELD || '',
    analystIds: (p.ANALYST_IDS || '').split(',').map(s => s.trim()).filter(Boolean),
    spaceId: p.CONFLUENCE_SPACE_ID || '', confluenceToken: p.CONFLUENCE_API_TOKEN || '',
    faqId: p.FAQ_ID || '', faqTab: p.FAQ_TAB || '',
    fullKB: p.KB_MODE === 'FULL' || typeof WEEKLY_HOSTED !== 'undefined' && WEEKLY_HOSTED === true,
    publishEnabled: p.PUBLISH_APPROVED_DRAFTS === 'yes'
  };
  WeeklyFlow.check(!p.KB_MODE || p.KB_MODE === 'FULL', 'Unknown KB mode.');
  WeeklyFlow.check(!cfg.fullKB || (cfg.spaceId && typeof HostedKB !== 'undefined' &&
    typeof KBReview !== 'undefined' && typeof KBIndex !== 'undefined'), 'Check the full KB deployment and space.');
  WeeklyFlow.check(cfg.project && /^[A-Z][A-Z0-9_]*$/.test(cfg.project), 'Check project key.');
  cfg.identity = WeeklySheets.digest([cfg.privateId, cfg.targetId, cfg.gid, reviewer, cfg.site, cfg.project,
    cfg.cloudId, cfg.email, cfg.slackField, cfg.sourceField, cfg.analystIds]);
  if (cfg.fullKB) cfg.identity = WeeklySheets.digest([cfg.identity,'full-kb-v1',cfg.spaceId,cfg.faqId,cfg.faqTab]);
  return cfg;
}

function today_() {
  return Utilities.formatDate(new Date(), 'America/New_York', 'yyyy-MM-dd');
}

function locked_(manual, operation) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) throw new Error('A scan is running. Try again after the next checkpoint.');
  try {
    return operation(settings_(manual));
  } catch (error) {
    // Third-party exceptions can contain credentials, issue URLs or cell data.
    // Only surface fixed diagnostics that our own checks have classified.
    const message = error && error.weeklySafe ? error.message :
      'Weekly review paused. Check setup, access, service availability and quotas, then resume.';
    throw new Error(message);
  } finally {
    lock.releaseLock();
  }
}

function prepareReview() {
  locked_(true, cfg => WeeklySheets.setup(cfg));
}

function confirm_(message) {
  const ui = SpreadsheetApp.getUi();
  return ui.alert('Weekly review', message, ui.ButtonSet.YES_NO) === ui.Button.YES;
}

function enrollment_(cfg) {
  WeeklyFlow.check(!WeeklySheets.load(cfg), 'The scanner is already initialized.');
  const target = WeeklySheets.target(cfg);
  WeeklyFlow.check(!target.owner, 'Use the original review workbook for this enrolled destination.');
  const seed = WeeklySheets.seed(cfg);
  const state = WeeklyFlow.initialize(cfg.identity, seed, cfg.project, target.baseline, today_());
  WeeklyFlow.check(target.keys.every(key => state.published[key]),
    'Include every existing intake key in the verified import.');
  return {state, count: seed.length, token: WeeklySheets.digest([cfg.identity, target.baseline, seed]),
    url: 'https://docs.google.com/spreadsheets/d/' + cfg.targetId + '/edit#gid=' + cfg.gid};
}

function enrollReview() {
  // A modal suspends Apps Script and releases locks. Re-read everything after confirmation.
  const before = locked_(true, enrollment_);
  if (!confirm_('Confirm ' + before.count + ' distinct previously published keys and the recommendation evidence. ' +
      'Authorize the scanner to manage columns A–P of Weekly intake at ' + before.url +
      ' only after you approve a draft. Is the import complete and this the correct destination?')) return;
  locked_(true, cfg => {
    const after = enrollment_(cfg);
    WeeklyFlow.check(before.token === after.token, 'Import or destination changed. Check again.');
    WeeklySheets.save(cfg, after.state);
  });
}

function loaded_(cfg) {
  const state = WeeklySheets.load(cfg);
  WeeklyFlow.check(state, 'First prepare the workbook and confirm the history import.');
  return state;
}

function checkpoint_(cfg, state) {
  if (cfg.fullKB) WeeklyFlow.check(settings_(false).identity === cfg.identity, 'Private review settings changed.');
  const props = PropertiesService.getScriptProperties();
  const pending = WeeklyFlow.needsWork(state) || (cfg.fullKB && HostedKB.pending(WeeklyFlow.active(state)));
  if (pending) props.setProperty('WORK_PENDING', 'yes');
  WeeklySheets.save(cfg, state);
  if (!pending) props.deleteProperty('WORK_PENDING');
}

function checkHostedConnections() {
  const summary = locked_(true, cfg => {
    WeeklyFlow.check(cfg.fullKB, 'Set KB_MODE to FULL before checking the hosted review.');
    const jira = JiraReader.create(cfg);
    let prepared;
    try {
      prepared = HostedKB.prepare(cfg,Date.now() + 120000);
    } catch (_) {
      WeeklyFlow.check(false, 'Confluence check failed. Verify the numeric space ID, read token, cloud ID, page access and catalog limits.');
    }
    jira.search(WeeklyFlow.previousWeek(today_()));
    const target = WeeklySheets.target(cfg);
    return prepared.stats.indexedPages + ' of ' + prepared.stats.total +
      ' Confluence pages indexed. Jira search and destination checks passed. ' +
      target.keys.length + ' current intake keys. Publication ' + (cfg.publishEnabled ? 'requires approval.' : 'disabled.');
  });
  SpreadsheetApp.getUi().alert(summary);
}

function reviewKB_(cfg,state,prepared,refresh) {
  const job = WeeklyFlow.active(state);
  WeeklyFlow.check(cfg.fullKB && job && job.phase === 'draft', 'Wait for a completed draft.');
  const receipt = WeeklySheets.reviewId(cfg,state);
  const draft = WeeklyFlow.plan(state,job.coverage).rows;
  let kb = {...job.kb};
  try {
    // A resumed job has no cached document text. Rebuild against the exact
    // original snapshot or require an explicit refresh if the corpus changed.
    const source = prepared || HostedKB.prepare(cfg,Date.now() + 120000);
    if (refresh) kb = HostedKB.snapshot(state,source);
    if (source.fingerprint !== kb.fingerprint) {
      kb.error = 'Source changed. Refresh private KB review.';
    } else {
      kb.rows = source.review(draft,job.current);
      kb.rowKeys = draft.map(row => row[0]);
      delete kb.error;
    }
  } catch (_) {
    kb.error = 'KB unavailable. Check access and refresh private KB review.';
  }
  if (kb.error) {
    delete kb.rows;
    delete kb.rowKeys;
  }
  kb.revision = job.revision;
  kb.routingVersion = 1;
  // Validate the old review before replacing it. The next checkpoint saves
  // the private details and its derived draft suggestions in one batch.
  WeeklyFlow.check(WeeklySheets.reviewId(cfg,state) === receipt,
    'Settings or draft changed during KB review.');
  job.kb = kb;
  checkpoint_(cfg,state);
}

function refreshPrivateKB() {
  locked_(true, cfg => reviewKB_(cfg,loaded_(cfg),null,true));
}

function draftReader_(cfg, state) {
  const reader = JiraReader.create(cfg);
  if (!cfg.fullKB || cfg.publishEnabled) return reader;
  return {search: reader.search, assess(key) {
    // A previous week may already be waiting for approval.
    const job = state.jobs.find(j => j.phase !== 'draft');
    if (!job || job.phase !== 'assess') return reader.assess(key);
    try {
      const result = reader.assess(key);
      job.consecutiveIncomplete = 0;
      return result;
    } catch (error) {
      if (!error || !error.weeklySafe || !error.holdReason) throw error;
      // A run of bad records may indicate a schema or permission change.
      WeeklyFlow.check((job.consecutiveIncomplete || 0) < 2 && (job.incomplete || 0) < 8,
        'Multiple Jira records are incomplete. Check read access and field settings.');
      job.consecutiveIncomplete = (job.consecutiveIncomplete || 0) + 1;
      job.incomplete = (job.incomplete || 0) + 1;
      return {kind: 'hold', reason: error.holdReason};
    }
  }};
}

function process_(cfg, state, prepared, until) {
  const job = WeeklyFlow.active(state);
  if (cfg.fullKB && HostedKB.pending(job)) {
    reviewKB_(cfg,state,null,false);
    return;
  }
  if (!job || !WeeklyFlow.needsWork(state)) {
    PropertiesService.getScriptProperties().deleteProperty('WORK_PENDING');
    return;
  }
  if (job.phase === 'publish' || job.phase === 'verify') {
    WeeklyFlow.check(!cfg.fullKB || cfg.publishEnabled, 'Publication is disabled.');
    if (cfg.fullKB) WeeklySheets.checkReview(cfg,state);
    WeeklyFlow.check(job.approver === cfg.reviewer &&
      WeeklySheets.reviewId(cfg, state) === job.receipt, 'Approved draft changed. Check the private workbook.');
  }
  if (job.phase === 'publish') {
    // A previous invocation stopped between persisting intent and recording
    // success. If it did not commit, the evidence may now be stale.
    const target = WeeklySheets.target(cfg);
    if (!target.receipt || target.receipt.metadataValue !== job.receipt) {
      WeeklyFlow.check(target.baseline === state.baseline, 'Shared intake changed. Verify the last publication.');
      job.phase = 'verify';
      job.verifyIndex = 0;
    }
  }
  if (job.phase !== 'publish') {
    const reader = draftReader_(cfg, state);
    until = until || Date.now() + 210000;
    // Verification freshness is local to this execution, even on a retry.
    const pass = {until};
    // Checkpoints cap repeated work after a network or time limit interruption.
    for (let i = 0; i < 100 && Date.now() < until && WeeklyFlow.step(state, reader, pass); i++) {
      if ((i + 1) % 40 === 0) checkpoint_(cfg, state);
    }
    checkpoint_(cfg, state);
    WeeklyFlow.check(!pass.expired, 'Evidence verification timed out. Review and approve the draft again.');
    if (cfg.fullKB && prepared && HostedKB.pending(job) && Date.now() < until) {
      reviewKB_(cfg,state,prepared,false);
    }
  }
  if (job.phase !== 'publish') return;
  // Persist the intent above before the cross-workbook write. A retry can
  // then reconcile a successful write whose response was lost.
  WeeklyFlow.check(WeeklySheets.reviewId(cfg, state) === job.receipt, 'Approval is out of date.');
  const result = WeeklyFlow.plan(state, job.coverage);
  if (cfg.fullKB) {
    const current = settings_(false);
    WeeklyFlow.check(current.identity === cfg.identity && current.publishEnabled, 'Publication settings changed.');
  }
  const baseline = WeeklySheets.publish(cfg, state, result, job.receipt);
  WeeklyFlow.finish(state, result, job.receipt, baseline);
  checkpoint_(cfg, state);
}

function start_(manual) {
  locked_(manual, cfg => {
    const until = Date.now() + 210000;
    let prepared, snapshot;
    const state = loaded_(cfg);
    const previous = state.jobs.length;
    WeeklyFlow.enqueue(state, WeeklyFlow.previousWeek(today_()));
    if (state.jobs.length !== previous) {
      if (cfg.fullKB) {
        try {
          prepared = HostedKB.prepare(cfg,Date.now() + 120000);
          snapshot = HostedKB.snapshot(state,prepared);
        } catch (_) {
          prepared = null;
          snapshot = {error:'KB unavailable. Check access and refresh private KB review.'};
        }
      }
      // In FULL mode the catalog is private. Public coverage continues to
      // use explicitly curated references, never raw KB bodies.
      const guidance = WeeklyGuidance.read(cfg.fullKB ? {...cfg,spaceId:''} : cfg);
      const index = WeeklySheets.coverage(cfg).concat(guidance.items);
      for (const job of state.jobs.slice(previous)) {
        job.coverage = index;
        job.guidanceStatus = cfg.fullKB ? guidance.status.replace('Confluence off','Private KB review') : guidance.status;
        if (cfg.fullKB) job.kb = {...snapshot, routingVersion:1};
      }
      checkpoint_(cfg, state);
    }
    process_(cfg, state, prepared, until);
  });
}

function scanPreviousWeek() { start_(true); }
function mondayScan() { start_(false); }
function resumeReview() { locked_(true, cfg => process_(cfg, loaded_(cfg))); }

// Search cursors may expire during an outage. No ticket assessment has run
// in a job that is still searching. Keep all holds and other jobs intact.
function restartSearch() {
  locked_(true, cfg => {
    const state = loaded_(cfg);
    const job = state.jobs.find(j => j.phase !== 'draft');
    WeeklyFlow.check(job && job.phase === 'search', 'No incomplete search to restart.');
    job.tokens = [];
    job.keys = [];
    checkpoint_(cfg, state);
    process_(cfg, state);
  });
}

function restoreReview() {
  if (!confirm_('Replace manual edits to Draft, Held and Run with the saved scanner state?')) return;
  locked_(true, cfg => {
    const state = loaded_(cfg);
    checkpoint_(cfg, state);
  });
}

function continueScan() {
  if (PropertiesService.getScriptProperties().getProperty('WORK_PENDING') === 'yes') {
    locked_(false, cfg => process_(cfg, loaded_(cfg)));
  }
}

function selectedKey_(tab) {
  const range = SpreadsheetApp.getActiveRange();
  WeeklyFlow.check(range && range.getSheet().getName() === tab && range.getRow() > 1 &&
    range.getNumRows() === 1, 'Select one data row on the expected tab.');
  return range.getSheet().getRange(range.getRow(), 1).getDisplayValue();
}

function holdSelected() {
  locked_(true, cfg => {
    const state = loaded_(cfg);
    WeeklySheets.reviewId(cfg, state);
    WeeklyFlow.hold(state, selectedKey_('Draft'));
    checkpoint_(cfg, state);
  });
}

function releaseSelected() {
  locked_(true, cfg => {
    const state = loaded_(cfg);
    WeeklySheets.reviewId(cfg, state);
    WeeklyFlow.clear(state, selectedKey_('Held'));
    checkpoint_(cfg, state);
  });
}

// When a rehearsal only saw previously reported keys, advance the private
// cursor without replacing the public intake with an empty table.
function closeEmptyWeek() {
  const inspect = cfg => {
    const state = loaded_(cfg), job = WeeklyFlow.active(state);
    WeeklyFlow.check(job && job.phase === 'draft' && !job.current.length &&
      (!cfg.fullKB || !HostedKB.pending(job)), 'Only a completed empty draft can be closed.');
    if (cfg.fullKB) WeeklySheets.checkReview(cfg,state);
    return {state, week:job.week.start, receipt:WeeklySheets.reviewId(cfg,state)};
  };
  const before = locked_(true, inspect);
  if (!confirm_('Close the empty week starting ' + before.week +
      ' without publishing? Existing holds and the shared report stay unchanged.')) return;
  locked_(true, cfg => {
    const after = inspect(cfg);
    WeeklyFlow.check(before.receipt === after.receipt, 'The draft changed. Review again.');
    after.state.closedEmpty = after.week;
    after.state.jobs.shift();
    checkpoint_(cfg,after.state);
  });
}

function approval_(cfg) {
  const state = loaded_(cfg), job = WeeklyFlow.active(state);
  WeeklyFlow.check(job && job.phase === 'draft', 'Wait for a complete draft.');
  WeeklyFlow.check(!cfg.fullKB || (cfg.publishEnabled && !HostedKB.pending(job)),
    'Publication is disabled or the KB review is still pending.');
  WeeklyFlow.check(!cfg.fullKB || job.current.length > 0, 'Close the empty week without publishing.');
  if (cfg.fullKB) WeeklySheets.checkReview(cfg,state);
  WeeklyFlow.check(WeeklySheets.target(cfg).baseline === state.baseline,
    'Shared intake changed outside the scanner. Reconcile before publication.');
  return {state, job, receipt: WeeklySheets.reviewId(cfg, state),
    kbReceipt: cfg.fullKB ? WeeklySheets.digest(job.kb) : ''};
}

function approveReview() {
  const before = locked_(true, approval_), j = before.job;
  const prompt = 'Publish ' + j.week.start + ' through ' + j.week.end + ', revision ' + j.revision +
    ', with ' + j.current.length + ' tickets? ' + Object.keys(before.state.holds).length +
    ' held. This replaces the existing Weekly intake after evidence verification.' +
    (j.current.length ? '' : ' The new report will have only a header.') +
    (j.kb && j.kb.error ? ' Private KB check unavailable. ' + j.kb.error : '');
  if (!confirm_(prompt)) return;
  locked_(true, cfg => {
    const {state, job, receipt, kbReceipt} = approval_(cfg);
    WeeklyFlow.check(receipt === before.receipt && kbReceipt === before.kbReceipt, 'Draft changed. Review the latest revision.');
    WeeklyFlow.approve(state, receipt);
    job.approver = cfg.reviewer;
    job.approvedAt = new Date().toISOString();
    checkpoint_(cfg, state);
    process_(cfg, state);
  });
}

function weeklyTimers_() {
  return ScriptApp.getProjectTriggers().filter(t =>
    ['mondayScan', 'continueScan'].includes(t.getHandlerFunction()));
}

function timersReady_(timers) {
  return timers.length === 2 && timers.every(t => t.getEventType() === ScriptApp.EventType.CLOCK) &&
    new Set(timers.map(t => t.getHandlerFunction())).size === 2;
}

// Run A:B belongs to the scanner. The timer receipt survives later checkpoints.
function scheduleStatus_(cfg, timers) {
  const ready = timersReady_(timers);
  const status = ready ? 'Enabled' : timers.length ? 'Check triggers' : 'Off';
  const tab = SpreadsheetApp.openById(cfg.privateId).getSheetByName('Run');
  const when = cfg.fullKB ? 'Monday around 7:30 PM IST' : 'Monday during the 9 AM hour in New York';
  tab.getRange('D1:E6').setValues([
    ['Google schedule', status],
    ['Configured start', ready ? when : status],
    ['Weekly order', cfg.fullKB ? 'Confluence refresh, Jira scan, private draft' : 'Jira scan, private draft'],
    ['Verified timers', ready ? '1 Monday start and 1 five-minute continuation' : String(timers.length)],
    ['Publishing at check', cfg.fullKB && !cfg.publishEnabled ? 'Disabled' : 'Requires owner approval'],
    ['Checked UTC', new Date().toISOString()]
  ]);
  SpreadsheetApp.flush();
}

function checkWeeklySchedule() {
  locked_(true, cfg => {
    loaded_(cfg);
    scheduleStatus_(cfg, weeklyTimers_());
  });
}

function removeWeekly() {
  locked_(true, cfg => {
    for (const timer of weeklyTimers_()) ScriptApp.deleteTrigger(timer);
    const remaining = weeklyTimers_();
    if (WeeklySheets.load(cfg)) scheduleStatus_(cfg, remaining);
    WeeklyFlow.check(!remaining.length, 'Check the remaining Google clock triggers.');
  });
}

// Only advance a first, completed rehearsal for a week already present in
// both the dated import and the unchanged intake. Keep every hold and digest.
function closeImportedRehearsal_(cfg, state) {
  const job = WeeklyFlow.active(state);
  if (state.last || state.closedEmpty || state.jobs.length !== 1 || job.phase !== 'draft' ||
      job.current.length || job.cursor !== job.keys.length || !job.skipped ||
      !job.kb || !job.kb.rows || job.kb.error || HostedKB.pending(job)) return;
  const dated = Object.keys(state.published).filter(key => state.published[key] === job.week.start);
  if (!dated.length) return;
  const target = WeeklySheets.target(cfg);
  const seen = new Set(job.keys), shared = new Set(target.keys);
  WeeklyFlow.check(target.baseline === state.baseline && dated.every(key => seen.has(key) && shared.has(key)),
    'Check the imported week against the shared intake before enabling the schedule.');
  WeeklySheets.reviewId(cfg, state);
  WeeklySheets.checkReview(cfg, state);
  state.closedEmpty = job.week.start;
  state.jobs.shift();
  checkpoint_(cfg, state);
}

function installWeekly() {
  const hosted = locked_(true, cfg => {
    const state = loaded_(cfg);
    WeeklyFlow.check(!cfg.fullKB || (!cfg.publishEnabled &&
      !state.jobs.some(job => ['verify', 'publish'].includes(job.phase))),
      'Enable private drafts only with publication disabled and no pending approvals.');
    WeeklyFlow.check(!cfg.fullKB || ![cfg.token, cfg.confluenceToken].includes('REPLACE_IN_GOOGLE'),
      'Finish configuring the read credentials before enabling private drafts.');
    JiraReader.create(cfg); // validate settings without issuing a request
    const existing = weeklyTimers_();
    if (existing.length) {
      scheduleStatus_(cfg, existing);
      WeeklyFlow.check(timersReady_(existing), 'Remove the incomplete schedule before enabling it again.');
      return cfg.fullKB;
    }
    const created = [];
    try {
      created.push(ScriptApp.newTrigger('continueScan').timeBased().everyMinutes(5).create());
      const clock = ScriptApp.newTrigger('mondayScan').timeBased();
      const monday = ScriptApp.WeekDay.MONDAY;
      created.push(cfg.fullKB
        ? clock.inTimezone('Asia/Kolkata').onWeekDay(monday).atHour(19).nearMinute(30).everyWeeks(1).create()
        : clock.inTimezone('America/New_York').onWeekDay(monday).atHour(9).everyWeeks(1).create());
      const current = weeklyTimers_();
      WeeklyFlow.check(timersReady_(current) &&
        created.every(t => current.some(c => c.getUniqueId() === t.getUniqueId())),
        'Google could not verify both clock triggers.');
      if (cfg.fullKB) closeImportedRehearsal_(cfg, state);
      scheduleStatus_(cfg, current);
      return cfg.fullKB;
    } catch (error) {
      for (const timer of created) ScriptApp.deleteTrigger(timer);
      throw error;
    }
  });
  if (hosted) SpreadsheetApp.getUi().alert(
    'Monday private drafts enabled. See Run columns D and E. Publication is disabled.');
}
