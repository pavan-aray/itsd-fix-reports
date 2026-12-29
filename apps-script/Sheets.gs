// The private review workbook and shared destination are different spreadsheets.
// Use typed strings throughout: a cell starting with '=' must never become a formula.
var WeeklySheets = (function () {
  'use strict';
  const STATE = 'Scanner state', DRAFT = 'Draft', HELD = 'Held', RUN = 'Run';
  const IMPORT = 'Import', GUIDANCE = 'Coverage', REVIEW = 'KB review';
  const REVIEW_OWNER = 'weekly_private_kb_v1';
  const OWNER = 'itsd_weekly_v2', RECEIPT = 'itsd_weekly_receipt';
  const FIELDS = 'sheets(properties(sheetId,title,gridProperties),developerMetadata(metadataId,metadataKey,metadataValue))';
  const SEED = ['Ticket key','Resolved date','Redacted problem','Redacted solution','Conditions',
    'Actor','Detailed confirmation','Recommended week','Recommendation source','First publication week'];
  const KB = ['Title','URL','Keywords'];
  const HOLD = ['Ticket key','Reason','Resolved date','Held in week','Status'];

  function requireSheet(ok) {
    WeeklyFlow.check(ok, 'Verify workbook, tab identity, ownership, headers, contents and permissions.');
  }

  function digest(value) {
    return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,
      JSON.stringify(value), Utilities.Charset.UTF_8).map(b => ('0' + (b & 255).toString(16)).slice(-2)).join('');
  }

  function properties(id) {
    return Sheets.Spreadsheets.get(id, {fields: FIELDS}).sheets;
  }

  function grid(id, name) {
    const result = Sheets.Spreadsheets.Values.get(id, "'" + name.replace(/'/g, "''") + "'",
      {valueRenderOption: 'FORMULA', dateTimeRenderOption: 'FORMATTED_STRING'});
    return (result.values || []).map(row => row.map(v => String(v)));
  }

  function rectangular(rows, width) {
    return rows.map(row => {
      requireSheet(row.length <= width);
      return row.concat(Array(width - row.length).fill(''));
    });
  }

  function replace(tab, rows, width, linked) {
    const p = tab.properties, g = p.gridProperties;
    const id = p.sheetId;
    requireSheet(g && rows.length > 0);
    const requests = [];
    const height = Math.max(g.rowCount, rows.length);
    if (height > g.rowCount || width > g.columnCount) {
      requests.push({updateSheetProperties: {
        properties: {sheetId: id, gridProperties: {rowCount: height, columnCount: Math.max(width, g.columnCount)}},
        fields: 'gridProperties(rowCount,columnCount)'
      }});
    }
    const data = rectangular(rows, width).map((row, i) => ({
      values: row.map((text, column) => {
        requireSheet(typeof text === 'string' && text.length < 50000);
        const cell = {userEnteredValue: {stringValue: text}};
        if (linked && i > 0 && [5,6,14].includes(column) && /^https:\/\/[^\s]+$/.test(text)) {
          cell.userEnteredFormat = {textFormat: {link: {uri: text}}};
        }
        return cell;
      })
    }));
    requests.push({updateCells: {
      range: {sheetId: id, startRowIndex: 0, endRowIndex: height, startColumnIndex: 0, endColumnIndex: width},
      rows: data, fields: 'userEnteredValue,userEnteredFormat.textFormat.link'
    }});
    return requests;
  }

  function write(id, requests) {
    if (requests.length) Sheets.Spreadsheets.batchUpdate({requests}, id);
  }

  function marker(tab, name) {
    const list = (tab.developerMetadata || []).filter(item => item.metadataKey === name);
    requireSheet(list.length <= 1);
    return list[0];
  }

  function target(cfg, includeRows = false) {
    requireSheet(cfg.privateId !== cfg.targetId);
    const access = Drive.Files.get(cfg.targetId, {fields: 'capabilities(canEdit)', supportsAllDrives: true});
    requireSheet(access.capabilities && access.capabilities.canEdit === true);
    const tab = properties(cfg.targetId).find(t => t.properties.sheetId === cfg.gid);
    requireSheet(tab && tab.properties.title === 'Weekly intake' && tab.properties.gridProperties);
    const owner = marker(tab, OWNER), receipt = marker(tab, RECEIPT);
    requireSheet(!owner || owner.metadataValue === 'intake');
    requireSheet(Boolean(receipt) === Boolean(owner));
    const values = grid(cfg.targetId, tab.properties.title);
    const header = values[0] || [];
    const normalize = s => s.trim().toLowerCase().replace(/, redacted$| \(yes\/no\)$/g, '');
    // A human must enroll the exact existing tab. Never provision a substitute.
    requireSheet(owner ? header.length === 16 : header.length === 8 ||
      (cfg.fullKB && header.length === 16));
    requireSheet(header.every((v, i) => normalize(v) === normalize(WeeklyRanking.headers[i])));
    const normalized = rectangular(values, header.length);
    requireSheet(normalized.every(row => row.every(cell => !cell.startsWith('='))));
    const keys = normalized.slice(1).filter(row => row.some(Boolean)).map(row => row[0]);
    const keyPattern = new RegExp('^' + cfg.project + '-[1-9][0-9]*$');
    requireSheet(keys.every(k => keyPattern.test(k)) && keys.length === new Set(keys).size);
    return {tab, keys, owner, receipt, header, rows: includeRows ? normalized : undefined, hash: digest(normalized),
      baseline: digest([cfg.targetId, cfg.gid, owner ? owner.metadataId : null,
        receipt ? receipt.metadataValue : null, normalized])};
  }

  function createMarker(gid, name, value) {
    return {createDeveloperMetadata: {developerMetadata: {
      metadataKey: name, metadataValue: value, visibility: 'DOCUMENT', location: {sheetId: gid}
    }}};
  }

  // Recovery after an ambiguous write: look for the exact receipt *and* the
  // expected output before touching history. Never retry over a foreign edit.
  function publish(cfg, state, plan, receipt) {
    const job = WeeklyFlow.active(state);
    requireSheet(job && job.phase === 'publish' && receipt && job.receipt === receipt);
    let current = target(cfg);
    const headers = current.header.slice(0, 8).concat(WeeklyRanking.headers.slice(8));
    const rows = [headers].concat(plan.rows);
    if (!current.receipt || current.receipt.metadataValue !== receipt) {
      requireSheet(current.baseline === state.baseline);
      const requests = replace(current.tab, rows, 16, true);
      if (!current.owner) requests.push(createMarker(cfg.gid, OWNER, 'intake'));
      if (current.receipt) {
        requests.push({deleteDeveloperMetadata: {dataFilter: {
          developerMetadataLookup: {metadataId: current.receipt.metadataId}
        }}});
      }
      requests.push(createMarker(cfg.gid, RECEIPT, receipt));
      write(cfg.targetId, requests);
      current = target(cfg);
    }
    requireSheet(current.receipt && current.receipt.metadataValue === receipt && current.hash === digest(rows));
    return current.baseline;
  }

  function setup(cfg) {
    const ss = SpreadsheetApp.openById(cfg.privateId);
    const names = [DRAFT, HELD, RUN, STATE, IMPORT, GUIDANCE];
    if (cfg.fullKB) names.push(REVIEW);
    // Only use a new, empty, private workbook. No preexisting tab is adopted.
    requireSheet(ss.getSheets().length === 1 && !names.includes(ss.getSheets()[0].getName()) &&
      ss.getSheets()[0].getLastRow() === 0);
    // Explicit IDs let us initialize all tabs and both headers atomically.
    const existing = ss.getSheets()[0].getSheetId();
    const tabs = names.map((name, index) => ({addSheet: {properties: {
      sheetId: index + 1 === existing ? names.length + 1 : index + 1,
      title: name, hidden: name === STATE, gridProperties: {rowCount: 100,
        columnCount: 16, frozenRowCount: name === RUN || name === STATE ? 0 : 1}
    }}}));
    const requests = tabs.concat(replace(tabs[4].addSheet, [SEED], SEED.length),
      replace(tabs[5].addSheet, [KB], KB.length));
    if (cfg.fullKB) requests.push(createMarker(tabs[6].addSheet.properties.sheetId, REVIEW_OWNER, cfg.identity));
    write(cfg.privateId, requests);
  }

  function input(cfg, name, header) {
    const rows = grid(cfg.privateId, name);
    requireSheet(digest(rows.shift()) === digest(header));
    return rectangular(rows.filter(r => r.some(Boolean)), header.length).map(row => {
      requireSheet(row.every(c => !c.startsWith('=')));
      return row.map(c => c.trim());
    });
  }

  function seed(cfg) {
    return input(cfg, IMPORT, SEED).map(row => {
      const [key,resolved,problem,solution,conditions,actor,explicit,recommendedWeek,source,publishedWeek] = row;
      requireSheet(key && (!row.slice(1, 9).some(Boolean) || resolved) && Boolean(recommendedWeek) === Boolean(source));
      requireSheet(!explicit || ['Yes','No'].includes(explicit));
      return {key,resolved,problem,solution,conditions,actor,explicit: explicit === 'Yes',recommendedWeek,source,publishedWeek};
    });
  }

  function coverage(cfg) {
    return input(cfg, GUIDANCE, KB).map(([title,url,keywords]) => {
      requireSheet(title && /^https:\/\/[^\s]+$/.test(url) && keywords);
      return {title,url,keywords};
    });
  }

  function load(cfg) {
    const cells = grid(cfg.privateId, STATE);
    if (!cells.length) return null;
    const [checksum] = cells.shift();
    const packed = cells.map(r => r[0]).join('');
    requireSheet(checksum === digest(packed));
    const bytes = Utilities.base64Decode(packed);
    const json = Utilities.ungzip(Utilities.newBlob(bytes, 'application/gzip')).getDataAsString('UTF-8');
    const state = JSON.parse(json);
    requireSheet(state.version === 2 && state.identity === cfg.identity);
    return state;
  }

  function display(cfg, state) {
    const job = WeeklyFlow.active(state);
    const ready = job && ['draft','verify','publish'].includes(job.phase);
    const plan = ready ? WeeklyFlow.plan(state, job.coverage) : {rows: [], recommendations: []};
    const info = [
      ['Status', job ? job.phase : 'Waiting for next scan'],
      ['Week', job ? job.week.start + ' to ' + job.week.end : ''],
      ['Revision', job ? String(job.revision) : ''],
      ['Recommendation tracking', state.trackingStart || (job ? 'Starts on approval of ' + job.week.start : 'Pending first report')],
      ['Rolling window', job ? new Date(Date.parse(job.week.start) - 21 * 86400000)
        .toISOString().slice(0, 10) + ' to ' + job.week.end : ''],
      ['Published keys including imports', String(Object.keys(state.published).length)],
      ['Verified recommendation records', String(state.recommendations.length)],
      ['Guidance sources', job ? job.guidanceStatus || 'Unknown' : ''],
      ['Indexed links', job ? String(job.coverage.length) : '0'],
      ['Keys evaluated or skipped', job ? String(job.cursor) : '0'],
      ['Skipped (already reported or held)', job ? String(job.skipped) : '0'],
      ['Excluded by evidence or channel', job ? String(job.excluded) : '0'],
      ['Tickets in draft', String(plan.rows.length)],
      ['Groups to review', String(plan.recommendations.length)],
      ['Open holds', String(Object.keys(state.holds).length)],
      ['Pending weeks', state.jobs.map(j => j.week.start).join(', ')],
      ['Last published week', state.last ? state.last.start : 'None'],
      ['Last publication ID', state.last ? state.last.receipt : 'None'],
      ['Updated', new Date().toISOString()]
    ];
    if (state.closedEmpty) info.push(['Last empty week closed privately', state.closedEmpty]);
    if (cfg.fullKB && job && job.kb) {
      info.push(['Confluence snapshot', job.kb.summary || 'Unavailable'],
        ['Snapshot time', job.kb.at || ''],
        ['KB review', job.kb.error || (job.kb.rows && job.kb.revision === job.revision ?
          'Ready. Dottie response untested.' : 'Pending')],
        ['Publication', cfg.publishEnabled ? 'Requires approval' : 'Disabled']);
    }
    if (job && job.changes && job.changes.length) {
      info.push(['Last hold', 'Rank and ticket count changes'], ...job.changes);
    }
    const holds = [HOLD].concat(Object.values(state.holds).map(h =>
      [h.key, h.reason, h.resolved, h.week, h.released ? 'Awaiting verification' : 'Held']));
    return {plan, draft: [WeeklyRanking.headers].concat(plan.rows), holds, info};
  }

  // Persist each checkpoint, including rendered review rows, in a single batch.
  function save(cfg, state) {
    const tabs = properties(cfg.privateId);
    const getTab = title => {
      const t = tabs.find(item => item.properties.title === title);
      requireSheet(t);
      return t;
    };
    const packed = Utilities.base64Encode(Utilities.gzip(Utilities.newBlob(
      JSON.stringify(state), 'application/json')).getBytes());
    const cells = [[digest(packed)]].concat(packed.match(/.{1,30000}/g).map(chunk => [chunk]));
    const view = display(cfg, state);
    const requests = replace(getTab(STATE), cells, 1)
      .concat(replace(getTab(DRAFT), view.draft, 16, true),
        replace(getTab(HELD), view.holds, HOLD.length), replace(getTab(RUN), view.info, 2));
    if (cfg.fullKB) {
      const review = getTab(REVIEW);
      const owner = marker(review,REVIEW_OWNER);
      requireSheet(owner && owner.metadataValue === cfg.identity);
      const rows = HostedKB.view(WeeklyFlow.active(state));
      requests.push(...replace(review,rows,rows[0].length,true));
    }
    write(cfg.privateId, requests);
  }

  function reviewId(cfg, state) {
    const job = WeeklyFlow.active(state);
    const view = display(cfg, state);
    const visible = rectangular(grid(cfg.privateId, DRAFT), 16);
    requireSheet(digest(visible) === digest(view.draft));
    requireSheet(digest(rectangular(grid(cfg.privateId, HELD), HOLD.length)) === digest(view.holds));
    return digest([state.identity, state.baseline, job && job.week, job && job.revision, job && job.current, view.draft]);
  }

  function checkReview(cfg,state) {
    const rows = HostedKB.view(WeeklyFlow.active(state));
    const visible = rectangular(grid(cfg.privateId, REVIEW), rows[0].length);
    requireSheet(digest(visible) === digest(rows));
  }

  return {setup, load, save, seed, coverage, target, publish, digest, reviewId, checkReview};
})();
