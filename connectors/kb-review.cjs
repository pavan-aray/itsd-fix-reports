'use strict';

// A private, post-ranking check. It has no writer, network, ticket keys or model.
// Scores select passages. A match still has to satisfy the procedure's checklist.
const KBReview = (() => {
  const statuses = ['Covered', 'Partial', 'IT review', 'Verify', 'Conflict', 'No match'];
  const valid = ok => { if (!ok) throw Error('Check KB review inputs.'); };
  const norm = s => s.normalize('NFKC').toLowerCase().replace(/[’']/g, "'")
    .replace(/[-_\s]+/g, ' ').replace(/\s+/g, ' ').trim();
  const testAll = (text, rules) => rules.every(re => re.test(text));

  // Only fixed vocabulary may enrich an abbreviated display summary. Extract
  // from the verified problem and final action in the same run, never replies.
  function signals(input) {
    valid(typeof input === 'string' && input.length <= 20000);
    const s = norm(input);
    return {
      portal: /\bcompany portal\b/.test(s),
      webhook: /\bwebhooks?\b/.test(s),
      vndly: /\bvndly\b/.test(s),
      workerProfile: /\bworker profile management\b/.test(s) && /\bmore\b/.test(s),
      windows: /\bwindows\b/.test(s),
      mac: /\b(?:mac|macbook|macos)\b/.test(s),
      pager: /\bpager ?duty\b/.test(s)
    };
  }

  function fromDraft(rows, firstRow, context = new Map()) {
    valid(Array.isArray(rows) && Number.isSafeInteger(firstRow) && firstRow >= 2);
    const seen = new Set();
    return rows.map((r, i) => {
      valid(Array.isArray(r) && r.length === 16 && r[7] === 'Yes' && ['Yes','No','Unknown'].includes(r[13]) &&
        typeof r[0] === 'string' && !!r[0] && !seen.has(r[0]));
      seen.add(r[0]);
      return {row:firstRow + i, rank:r[8] === 'Late addition' ? '' : r[8], actor:r[12],
        screenshot:r[13], problem:r[3], solution:r[4],
        scope:context.get(r[0]) || {}};
    });
  }

  function classify(row, index, partial) {
    const {actor,rank} = row;
    const x = norm(row.problem + ' ' + row.solution), step = norm(row.solution);
    const scope = signals(x);
    for (const name of Object.keys(scope)) scope[name] ||= row.scope?.[name] === true;
    const base = {row:row.row, rank, actor};
    const out = (topic, classification, reason, action, hit = null) => ({
      ...base, topic, classification, reason, action,
      article:hit ? {title:hit.title, url:hit.url} : null
    });
    const lookup = terms => index.search(terms, 40).map(p => ({
      title:p.title, url:p.url, section:norm(p.title + ' ' + p.heading), text:norm(p.text)
    }));
    const negative = s => /\b(?:do not|don't|avoid|never|must not|should not|cannot|no longer)\b[^.?!;]{0,45}\b(?:use|install|reinstall|sign ?in|okta|credentials?|click|submit|request|ticket|open|select|access|clear|delete|add|create|assign|enable|authorize|restart|change|permissions?)\b|\bwithout (?:your )?(?:okta|credentials?|access|permission|a license)\b/.test(s);
    const find = (hits, topic, ...rules) => {
      const best = hits.filter(p => topic.test(p.section) && testAll(p.text, rules));
      return best.find(p => negative(p.text)) || best[0];
    };
    const conflict = (topic, hit) => out(topic, 'Conflict',
      'A relevant passage warns against the proposed action. Its scope needs review.',
      'Check the conditions and current policy with the article owner before reuse.', hit);
    function unknown(topic, reason, action, hit = null) {
      return out(topic, 'Verify', reason, action, hit);
    }
    function noMatch(topic) {
      if (partial) return unknown(topic, 'Some article text was unavailable. Coverage is undetermined.',
        'Recheck the missing sources and the FAQ before proposing an edit.');
      return out(topic, 'No match', 'No passage met the action and scope checks in the accessible articles.',
        'Check the FAQ and confirm the procedure with the owner before proposing new guidance.');
    }
    if (row.screenshot && row.screenshot !== 'No') return unknown('Check written instructions',
      'The written evidence may depend on an image.', 'Confirm the full procedure in text before assessing coverage.');
    if (actor === 'Unclear') return unknown('Confirm who acted', 'The actor is uncertain.',
      'Verify whether support or the employee completed the action.');
    if (negative(step)) return unknown('Check the action and limits',
      'The procedure contains a restriction or exception.', 'Check its scope and compare the written instructions manually.');

    if (actor === 'IT' && /\bokta\b/.test(x) && /\btile\b/.test(step) && /\b(assign\w*|added|grant\w*)\b/.test(step)) {
      const topic = 'Okta app tile assignment';
      const hit = find(lookup('request application access form missing tile ticket'), /application access/,
        /request access|access request/, /form/, /submit|ticket/);
      if (hit && negative(hit.text)) return conflict(topic,hit);
      if (hit) return out(topic, 'Partial',
        'The guide explains how to request access. It does not confirm the IT assignment or the missing-tile follow-up.',
        'Clarify when to request access and when IT should check an existing assignment. Keep provisioning with IT.', hit);
      return out(topic,'IT review','IT assigned access. No matching request procedure was verified.',
        'Confirm the request path with the access owner.');
    }

    if (actor === 'Employee' && /\bphotoshop\b/.test(x) && /self service/.test(step) && /\b(?:re)?install\b/.test(step)) {
      const topic = 'Photoshop reinstall';
      if (scope.windows) return unknown(topic, 'The operating system and installation source need reconciliation.',
        'Confirm the applicable catalog and platform.');
      const hits = lookup('Adobe Mac applications install Self Service Photoshop once restart missing update');
      const hit = find(hits, /\b(?:adobe (?:applications|apps|software)|photoshop)\b/, /self service/, /\binstall\b/, /once/);
      if (!hit) return noMatch(topic);
      if (negative(hit.text) || /\b(?:never|do not|cannot) reinstall\b/.test(hit.text)) return conflict(topic, hit);
      const recovery = /restart|reboot/.test(step) || /missing|update/.test(x);
      if (recovery && !testAll(hit.text,[/restart|reboot/,/missing|update|reinstall/]))
        return out(topic,'Partial','The Mac catalog and single install click are documented. Recovery after an update is not covered by those steps.',
          'Test a missing-app question. Verify when restarting is necessary before adding a recovery note.',hit);
      return out(topic,'Covered','The same Mac catalog and installation steps appear in the Adobe guide.',
        'Reuse the installation section and test the employee wording.',hit);
    }

    if (actor === 'Employee' && /\b(?:word|excel|powerpoint)\b/.test(x) &&
        /\b(?:microsoft 365|m365|o365)\b/.test(step) && /\bsign ?in\b/.test(step) && /user ?name/.test(step)) {
      const app = /\bexcel\b/.test(x) ? 'Excel' : /\bpowerpoint\b/.test(x) ? 'PowerPoint' : 'Word';
      const topic = app + ' desktop sign-in';
      if (/personal|browser|web only|password reset|sign out|license repair|guest/.test(x))
        return unknown(topic,'The account type or extra operation falls outside the desktop sign-in check.',
          'Verify platform, account type and license before using the desktop guide.');
      const hits = lookup('Microsoft 365 desktop applications sign in Okta username credentials');
      const hit = find(hits, /o365|microsoft 365|office 365/, /sign ?in/, /user ?name/, /okta/, /credential|authenticate/);
      if (!hit) return noMatch(topic);
      if (negative(hit.text) || /\b(?:personal|guest) account\b/.test(hit.text)) return conflict(topic, hit);
      if (!/desktop/.test(hit.section+' '+hit.text) || !/user ?name.*(?:credential|authenticate)/.test(hit.text))
        return out(topic,'Partial','Related account guidance is available. The ordered desktop sign-in steps are incomplete.',
          'Confirm the desktop prompt and second sign-in before reuse.',hit);
      return out(topic,'Covered','The desktop instructions cover the work username and subsequent Okta sign-in for a licensed user.',
        'Test a synthetic '+app+' activation question. Check for the desktop instructions before creating another FAQ.',hit);
    }

    if (actor === 'Shared' && /\bacrobat\b/.test(x) && /licen[cs]/.test(x) && /install/.test(step)) {
      const topic = 'Acrobat license and installation';
      const hits = lookup('Adobe Acrobat license assigned IT Company Portal Windows install');
      const license = find(hits,/adobe (?:apps|applications|licenses)|acrobat|company portal/,/licen[cs]/,/ticket|request/,/\bit\b|support/);
      const install = find(hits.filter(p => p.url === license?.url), /./, /company portal/, /install/);
      if (license && negative(license.text)) return conflict(topic,license);
      if (install && negative(install.text)) return conflict(topic,install);
      if (license && install && scope.portal && !scope.mac)
        return out(topic,'Covered','The guide separates license assignment by IT from the employee installation through Company Portal.',
          'Keep both steps in the answer. Verify the license before recommending a Windows installation.',license);
      if (license) return out(topic,'Partial','The IT license request is documented. The installation path still needs checking.',
        'Check the catalog for the employee’s device and keep the IT prerequisite explicit.',license);
      return noMatch(topic);
    }

    if (actor === 'Employee' && /\bchrome\b/.test(x) && /cache|cookie/.test(step)) {
      const topic = 'Chrome cookies and cache';
      if (!testAll(step,[/all time/,/cookies/,/cached (?:images|files)/,/(?:restart|reopen|close|quit)/]) ||
          /last (?:hour|day|week)|past (?:hour|day|week)|passwords|history|site only/.test(step))
        return unknown(topic,'The affected data or time range differs from the standard browser procedure.',
          'Check the exact time range and categories. Do not expand what the user clears.');
      const hit = find(lookup('Chrome cache cookies site data all time delete restart login'),/cache|chrome/,
        /all time/,/cookies/,/cached images/,/(?:clear|delete) data/);
      if (!hit) return noMatch(topic);
      if (negative(hit.text)) return conflict(topic,hit);
      if (!/(?:clear|delete) data.*(?:restart|reopen|close)/.test(hit.text))
        return out(topic,'Partial','The data categories are covered. Restarting the browser is not verified in this section.',
          'Confirm the final browser restart and retry instructions.',hit);
      return out(topic,'Covered','The browser guide specifies the time range, cookies, cached files and browser restart.',
        'Use the browser troubleshooting article. Keep the data selection narrow and verify the symptom first.',hit);
    }

    if (actor === 'Employee' && scope.vndly && scope.workerProfile && /tile/.test(step)) {
      const topic = 'VNDLY worker profile navigation';
      const hit = find(lookup('VNDLY tile Okta More Worker Profile Management'),/vndly/,
        /okta.*vndly.*tile.*more.*worker profile management/);
      if (!hit) return noMatch(topic);
      if (negative(hit.text)) return conflict(topic,hit);
      return out(topic,'Covered','The guide gives the Okta tile and menu path to Worker Profile Management.',
        'Use only the navigation steps. Do not assume the employee needs to change an end date.',hit);
    }

    if (actor === 'IT' && /\bslack\b/.test(x)) {
      if (scope.webhook && /collaborator/.test(step)) {
        const topic = 'Slack webhook access';
        const hits = lookup('Slack app incoming webhook collaborator service account authorize');
        const hit = find(hits,/webhook/,/collaborator|service account/);
        if (!hit) return noMatch(topic);
        if (negative(hit.text)) return conflict(topic,hit);
        return out(topic,'Partial','The setup guide covers a service account and installation. It does not establish the repair for an existing integration.',
          'Confirm who needs collaborator access and add a delivery test if the app owner approves. Keep webhook URLs private.',hit);
      }
      if (/channel manager|channel management/.test(x) && /grant|assign|add/.test(step)) {
        const topic = 'Slack channel manager role';
        const hit = find(lookup('Slack admin only channel manager changes ticket'),/slack/,
          /ticket/,/channel manager changes/);
        if (!hit) return noMatch(topic);
        if (negative(hit.text)) return conflict(topic,hit);
        return out(topic,'Covered','The admin-only section directs channel manager changes to a ticket. IT grants the role.',
          'Route the request to IT. Do not describe changing permissions as employee self-service.',hit);
      }
      if (/\bgroups?\b/.test(x) && /creat|deactivat/.test(step) && !scope.pager) {
        const topic = 'Slack user group changes';
        const hit = find(lookup('Slack admin create user groups ticket deactivate'),/slack/,/ticket/,/create user groups/);
        if (!hit) return noMatch(topic);
        if (negative(hit.text)) return conflict(topic,hit);
        if (/deactivat/.test(step) && !/deactivat.*group|group.*deactivat/.test(hit.text))
          return out(topic,'Partial','The admin section covers creating groups. It does not describe retiring the old group.',
            'Confirm the retirement and membership checks with the Slack admin. Keep these as IT actions.',hit);
        return out(topic,'Covered','The request route for the documented group operation is available.',
          'Use the admin request route and verify the group owner.',hit);
      }
    }

    if (actor === 'Employee' && /sign ?in|log ?in/.test(x)) {
      if (/\bmac(?:book|os)?\b/.test(x) && /restart|reboot/.test(step) && !/reset/.test(step)) {
        const hit = find(lookup('Mac device login restart network sign in username'),/mac|device login/,
          /(?:restart|reboot)/,/sign ?in|log ?in/,/user ?name/,/network|wi fi/);
        return unknown('Mac device sign-in',hit ? 'A related device sign-in procedure needs verification against the approved rule.' :
          'The device sign-in procedure was not verified in Confluence. A password reset is a different action.',
          'Check the device-login FAQ and prompt rule before suggesting an edit. Avoid sending a login retry to password recovery.',hit);
      }
      if (/\bmicrosoft\b/.test(x)) return unknown('Microsoft account sign-in',
        'The app and prompt are not specific enough to apply the desktop activation procedure.',
        'Confirm the application and required account format. Keep this separate from desktop activation.');
    }

    // No matching checklist. A ranked passage is a lead only, never proof.
    const tokens = s => [...new Set(s.match(/[\p{L}\p{N}]{4,}/gu) || [])].filter(w =>
      !/^(?:application|request|access|employee|confirmed|please|missing|change|using|account|could|after|issue|working|support|service|problem|fixed|worked|needed|user|added|able|successfully|profile|granted|should|sign|updated|opened|with|from|this|that|into|their|work|your|they|before|other|only|then|there|have|were|which|again|when|assigned|complete|action|correct|completed|available|assigned)$/.test(w));
    const subject = tokens(norm(row.problem)), steps = tokens(step);
    const hits = lookup(x);
    const related = hits.find(p => subject.some(w => p.section.includes(w)) &&
      steps.filter(w => p.text.includes(w)).length >= 3);
    if (actor === 'IT' || actor === 'Shared') {
      let topic = 'Service configuration', follow = 'Confirm the request path and owner. Keep privileged steps out of employee guidance.';
      if (/reporting|access to a report/.test(x)) {
        topic = 'Reporting permission';
        follow = 'Ask the reporting owner which role is required and where to request it.';
      } else if (/resource definition/.test(x)) {
        topic = 'Resource definitions';
        follow = 'Have the service owner check configuration defaults and the intake checklist.';
      } else if (/validation table|account validation/.test(x)) {
        topic = 'Account validation';
        follow = 'Have the system owner check the mapping and define when the employee should escalate.';
      }
      return out(topic,'IT review',related ?
        'A related passage needs owner review. It does not establish an employee procedure.' :
        'The resolution requires a service-side change. No specific employee procedure was established.', follow,related);
    }
    if (related) return unknown('Review the procedure','The article shares relevant terms but the action and conditions have not been verified.',
      'Compare the source steps with the draft and check platform and prerequisites.',related);
    return noMatch('Check for documentation');
  }

  function build({site, catalog, rows, index}) {
    valid(typeof site === 'string' && /^[a-z0-9-]+\.atlassian\.net$/.test(site) && catalog &&
      Number.isSafeInteger(catalog.total) && catalog.total > 0 && Array.isArray(catalog.pages) &&
      catalog.pages.length > 0 && catalog.total === catalog.pages.length + catalog.unreadable &&
      catalog.unreadable >= 0 && catalog.complete === (catalog.unreadable === 0));
    const prefix = 'https://' + site + '/wiki/pages/viewpage.action?pageId=';
    valid(catalog.pages.every(p => /^[1-9]\d*$/.test(p.id) && p.url === prefix + p.id));
    valid(Array.isArray(rows) && rows.length <= 10000 && typeof index?.build === 'function');
    const engine = index.build(catalog.pages);
    const stats = {...engine.stats,total:catalog.total, unreadable:catalog.unreadable};
    const counts = Object.fromEntries(statuses.map(name => [name,0]));
    const seen = new Set();
    const result = rows.map(r => {
      valid(r && Number.isSafeInteger(r.row) && r.row >= 2 && !seen.has(r.row) &&
        [r.problem,r.solution].every(x => typeof x === 'string' && x.trim() && x.length <= 4000) &&
        ['IT','Employee','Shared','Unclear'].includes(r.actor) &&
        typeof r.rank === 'string' && /^[1-5]?$/.test(r.rank) &&
        (!r.scope || Object.values(r.scope).every(v => typeof v === 'boolean')));
      seen.add(r.row);
      const item = classify(r, engine, !catalog.complete || stats.skippedPages > 0);
      counts[item.classification]++;
      return item;
    });
    return {rows:result,counts,stats};
  }
  return {signals, fromDraft, build};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KBReview;
