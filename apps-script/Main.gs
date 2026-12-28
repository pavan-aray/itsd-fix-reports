// Bind these files only to the reviewer's private spreadsheet.
// Scheduled entry points can prepare and verify drafts, never grant approval.
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Weekly review')
    .addItem('Prepare private workbook', 'prepareReview')
    .addItem('Confirm import and destination', 'enrollReview')
    .addSeparator()
    .addItem('Scan previous week', 'scanPreviousWeek')
    .addItem('Resume pending work', 'resumeReview')
    .addItem('Restart incomplete search', 'restartSearch')
    .addItem('Restore generated review tabs', 'restoreReview')
    .addItem('Hold selected Draft row', 'holdSelected')
    .addItem('Recheck selected Held row', 'releaseSelected')
    .addItem('Approve displayed draft and publish', 'approveReview')
    .addSeparator()
    .addItem('Install Monday schedule', 'installWeekly')
    .addItem('Remove schedule', 'removeWeekly')
    .addToUi();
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
    faqId: p.FAQ_ID || '', faqTab: p.FAQ_TAB || ''
  };
  WeeklyFlow.check(cfg.project && /^[A-Z][A-Z0-9_]*$/.test(cfg.project), 'Check project key.');
  cfg.identity = WeeklySheets.digest([cfg.privateId, cfg.targetId, cfg.gid, reviewer, cfg.site, cfg.project,
    cfg.cloudId, cfg.email, cfg.slackField, cfg.sourceField, cfg.analystIds]);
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
  const props = PropertiesService.getScriptProperties();
  if (WeeklyFlow.needsWork(state)) props.setProperty('WORK_PENDING', 'yes');
  WeeklySheets.save(cfg, state);
  if (!WeeklyFlow.needsWork(state)) props.deleteProperty('WORK_PENDING');
}

function process_(cfg, state) {
  const job = WeeklyFlow.active(state);
  if (!job || !WeeklyFlow.needsWork(state)) {
    PropertiesService.getScriptProperties().deleteProperty('WORK_PENDING');
    return;
  }
  if (job.phase === 'publish' || job.phase === 'verify') {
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
    const reader = JiraReader.create(cfg);
    const until = Date.now() + 210000;
    // Checkpoints cap repeated work after a network or time limit interruption.
    for (let i = 0; i < 100 && Date.now() < until && WeeklyFlow.step(state, reader); i++) {
      if ((i + 1) % 40 === 0) checkpoint_(cfg, state);
    }
    checkpoint_(cfg, state);
  }
  if (job.phase !== 'publish') return;
  // Persist the intent above before the cross-workbook write. A retry can
  // then reconcile a successful write whose response was lost.
  WeeklyFlow.check(WeeklySheets.reviewId(cfg, state) === job.receipt, 'Approval is out of date.');
  const result = WeeklyFlow.plan(state, job.coverage);
  const baseline = WeeklySheets.publish(cfg, state, result, job.receipt);
  WeeklyFlow.finish(state, result, job.receipt, baseline);
  checkpoint_(cfg, state);
}

function start_(manual) {
  locked_(manual, cfg => {
    const state = loaded_(cfg);
    const previous = state.jobs.length;
    WeeklyFlow.enqueue(state, WeeklyFlow.previousWeek(today_()));
    if (state.jobs.length !== previous) {
      const guidance = WeeklyGuidance.read(cfg);
      const index = WeeklySheets.coverage(cfg).concat(guidance.items);
      for (const job of state.jobs.slice(previous)) {
        job.coverage = index;
        job.guidanceStatus = guidance.status;
      }
      checkpoint_(cfg, state);
    }
    process_(cfg, state);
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

function approval_(cfg) {
  const state = loaded_(cfg), job = WeeklyFlow.active(state);
  WeeklyFlow.check(job && job.phase === 'draft', 'Wait for a complete draft.');
  WeeklyFlow.check(WeeklySheets.target(cfg).baseline === state.baseline,
    'Shared intake changed outside the scanner. Reconcile before publication.');
  return {state, job, receipt: WeeklySheets.reviewId(cfg, state)};
}

function approveReview() {
  const before = locked_(true, approval_), j = before.job;
  const prompt = 'Publish ' + j.week.start + ' through ' + j.week.end + ', revision ' + j.revision +
    ', with ' + j.current.length + ' tickets? ' + Object.keys(before.state.holds).length +
    ' held. This replaces the existing Weekly intake after evidence verification.' +
    (j.current.length ? '' : ' The new report will have only a header.');
  if (!confirm_(prompt)) return;
  locked_(true, cfg => {
    const {state, job, receipt} = approval_(cfg);
    WeeklyFlow.check(receipt === before.receipt, 'Draft changed. Review the latest revision.');
    WeeklyFlow.approve(state, receipt);
    job.approver = cfg.reviewer;
    job.approvedAt = new Date().toISOString();
    checkpoint_(cfg, state);
    process_(cfg, state);
  });
}

function removeTriggers_() {
  for (const trigger of ScriptApp.getProjectTriggers()) {
    if (['mondayScan', 'continueScan'].includes(trigger.getHandlerFunction())) {
      ScriptApp.deleteTrigger(trigger);
    }
  }
}

function removeWeekly() { locked_(true, () => removeTriggers_()); }

function installWeekly() {
  locked_(true, cfg => {
    loaded_(cfg);
    JiraReader.create(cfg); // validate settings without issuing a request
    removeTriggers_();
    ScriptApp.newTrigger('continueScan').timeBased().everyMinutes(5).create();
    ScriptApp.newTrigger('mondayScan').timeBased().inTimezone('America/New_York')
      .onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(9).everyWeeks(1).create();
  });
}
