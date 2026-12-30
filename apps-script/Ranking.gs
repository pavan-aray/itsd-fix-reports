// Pure ranking of already verified, redacted cases. No service calls or mutations.
var WeeklyRanking = (function () {
  'use strict';

  const headers = Object.freeze([
    'Ticket key', 'Resolved date', 'Fix group', 'Problem, redacted', 'Solution, redacted',
    'Analyst comment link', 'Employee confirmation link', 'Evidence complete (Yes/No)',
    'Group rank', 'Recommendation history', 'New tickets this week', 'Distinct tickets in four weeks',
    'Who made the fix', 'Steps only in a screenshot', 'Possible existing coverage', 'Suggested improvement'
  ]);

  const compare = (a, b) => a === b ? 0 : a < b ? -1 : 1;
  const byKey = (a, b) => compare(a.key, b.key);
  const nonempty = text => typeof text === 'string' && text.trim().length > 0;
  const unique = items => [...new Set(items)].sort().join('|');
  const tokens = text => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const overlap = (a, b) => [...a].filter(item => b.has(item));

  // The collector supplies New York wall dates. Subtract calendar days in UTC
  // only after extracting that local date: a four-week window may cross DST.
  function calendarDay(date) {
    const n = Date.parse(date + 'T00:00:00Z');
    if (!Number.isFinite(n) || new Date(n).toISOString().slice(0, 10) !== date)
      throw Error('Invalid report date');
    return n / 86400000;
  }

  function resolvedDay(value) {
    if (!nonempty(value)) throw Error('Missing resolution date');
    if (value.length === 10) return calendarDay(value);
    if (!Number.isFinite(Date.parse(value)) || !/-0[45]:?00$/.test(value))
      throw Error('Expected a New York resolution timestamp');
    return calendarDay(value.slice(0, 10));
  }

  // Keep these normalizations and the shared synthetic cases in step with
  // itsd_report/grouping.py. A display name is never used as a matching key.
  function normalize(text) {
    return text.toLowerCase()
      .replace(/\breboot\b/g, 'restart')
      .replace(/\bapplication\b/g, 'app')
      .replace(/\bpreferences\b/g, 'settings')
      .replace(/\badministrator\b/g, 'admin')
      .replace(/\b(?:log(?:ging)?|sign(?:ing)?)\s*[- ]?\s*in(?:to)?\b/g, 'signin')
      .replace(/\b(?:log(?:ging)?|sign(?:ing)?)\s*[- ]?\s*out\b/g, 'signout')
      .replace(/\b(?:click(?: on)?|tap(?: on)?|choose|pick|select)\b/g, 'select')
      .replace(/\b(?:relaunch|reopen|launch|open)\b/g, 'open')
      .replace(/\b(?:look for|search for|locate|find)\b/g, 'find')
      .replace(/\b(?:check|confirm|verify)\b/g, 'verify')
      .replace(/\breload\b/g, 'refresh').replace(/\binbox\b/g, 'mailbox')
      .replace(/\bturn on\b/g, 'enable').replace(/\bturn off\b/g, 'disable')
      .replace(/\b(?:does not appear|did not appear|not visible|not showing)\b/g, 'missing')
      .replace(/\b(?:could not|couldn.t|cannot|can.t|unable to)\b/g, 'unable')
      .replace(/\b(?:macos|os x)\b/g, 'mac').replace(/\b(?:iphone|ipad)\b/g, 'ios');
  }

  const stop = new Set('a an the and or to with from on in for of as then via that this it your you my work company please'.split(' '));
  const changes = /\b(?:add|allow|approve|assign|block|change|configure|create|delete|disable|enable|grant|install|remove|reset|restart|revoke|signout|uninstall|update|granted|assigned|added|removed|enabled|disabled|updated|restored|changed|corrected|cleared|restarted|installed|reinstalled|unlocked|approved|provisioned|configured|reassigned|repaired|deployed|replaced|reconnected|revoked|synchronized|synced)\b/g;
  const actions = /\b(?:connect|find|open|refresh|report|select|signin|submit|verify)\b/g;
  const parameters = /\b(?:[\w-]+\.)+(?:[a-z]{2,}|\d+)\b|\b\d+(?:\.\d+)*\b|\x60[^\x60]+\x60/g;
  const roles = /\b(?:content manager|channel manager|viewer|editor|manager|contributor|commenter|reader|owner|admin|read-only)\b/g;
  const products = /\b(?:slack|teams|gmail|outlook|onedrive|dropbox|zoom|chatgpt|adobe|acrobat|photoshop|chrome|safari|firefox|excel|word|powerpoint|workday|jira|github)\b/g;
  const platforms = /\b(?:mac|windows|ios|android|linux|aws|azure|gcp|salesforce|jira|github)\b/g;
  const negations = /\b(?:do not|don.t|never|without)\s+[a-z]+/g;
  // Keep ordered switch values before stop-word filtering drops "on".
  // "To on" and "from on" carry a value even when more instructions follow.
  // An ordinary preposition such as "on the desktop" can still be ignored.
  const directions = /\boff\b|(?<=\b(?:to|from) )on\b|\bon(?=[.!?,;\n]|$)/g;

  const desktop = 'Sign in to a Microsoft 365 desktop app with a company username';
  const tileGrant = 'IT assigned an app tile in Okta';
  const dashboard = 'Find an already assigned app on the work dashboard';
  const generic = /^(account|access|app|application|browser|dashboard|email|link|portal|settings|sign|signin|tile|unable|window|workspace|missing|person|name|identifier|redacted|domain|number|system|service|site|permission|permissions)$/;

  // Compare the actual sign-in operation. The application can differ, but
  // access grants, credential changes and other repairs are different fixes.
  function desktopSignIn(problem, steps, conditions) {
    const text = conditions + '\n' + steps;
    if (!/\b(?:word|excel|powerpoint)\b/.test(steps) ||
        !/\b(?:prompt|prompts|prompted)\b/.test(text) || !/\bsignin\b/.test(text) ||
        !/\b(?:enter|type|use|using)\b/.test(steps) ||
        !/\b(?:(?:company|work|corporate) microsoft 365 user ?name|microsoft 365 user ?name ending in)\b/.test(steps))
      return false;
    if (/\b(?:before|after|unless|requires?|approval|grant|granted|password|reset|personal|guest|license|licence|unlock|clear|delete|uninstall|install|repair|configure|admin|vpn|offline|only|without|signout|restart|disable|enable|never|not|don't|update|switch|create|remove|reinstall|add|run|download|change)\b/.test(text)) return false;
    if (/\b(?:outlook|teams|onedrive|sharepoint|browser|web|mobile|android|ios)\b/.test(problem + '\n' + text)) return false;
    const prompts = conditions.replace(/\bif (?:word|excel|powerpoint) prompts you to signin\b/g, '')
      .replace(/\bif you(?:'re| are) redirected to okta\b/g, '')
      .replace(/\b(?:if|when) prompted(?: to signin)?\b/g, '')
      .replace(/\bat the signin prompt\b/g, '');
    return !prompts.trim();
  }

  function operation(actor, problem, steps, conditions) {
    if (actor === 'Employee' && desktopSignIn(problem, steps, conditions)) return desktop;
    // A second operation cannot disappear when two verbs are normalized.
    const edits = steps.match(changes) || [];
    // Granting a tile and navigating to an existing tile are different.
    if (actor === 'IT' && !conditions && /\bokta\b/.test(steps) &&
        /\b(?:added [^.!?\n]{0,96}tile to (?:your |the )?(?:okta )?dashboard|tile (?:has been|was) assigned to)\b/.test(steps) &&
        edits.length === 1 && /^(?:assigned|added)$/.test(edits[0]) &&
        !/\b(?:and|also|role|approval|permissions?|group|license|instead|without|before|after|if|unless)\b/.test(steps))
      return tileGrant;
    // Require the same named app and managed catalog, not just a download.
    if (actor === 'Employee' && /\bself service\+/.test(steps) &&
        /\b(?:install|reinstall)\b/.test(steps) && /\b(?:search|searching|find)\b/.test(steps) &&
        /^(?:|once open)$/.test(conditions) &&
        edits.every(edit => edit === 'install') &&
        !/\b(?:upgrade|license|approval|admin|before|if|without|unless|vendor|website|portal|catalog|https?|repair|run|switch|download|clear)\b/.test(steps)) {
      // A removed name can consume a preposition. Match a retained, named
      // package in both the issue and the instruction, never a placeholder.
      const targets = new Set();
      const pattern = /\b(?:find|search(?:ing)?(?: for| \[person\])?) (?:the )?(?:adobe )?([a-z][a-z0-9-]{2,})(?=[.,!;\n]| and | then | title in |$)/g;
      for (const [,target] of steps.matchAll(pattern)) {
        if (!/^(?:app|software|install|item|title|name|person|adobe|package|version|service|installer|client|update)$/.test(target) &&
            tokens(problem).includes(target)) targets.add(target);
      }
      if (targets.size === 1) return 'Reinstall ' + [...targets][0] + ' from Self Service+';
    }
    return workflow(problem, steps);
  }

  // Only a standalone grant with an explicit target can change word order.
  function grantTarget(steps) {
    const text = steps.trim().replace(/[.!]+$/, '');
    if (/[.!?;\n\[\]]|\b(?:and|or|if|unless|before|after|once|not|never)\b/.test(text)) return '';
    const active = text.match(/^(?:(?:i|we)(?:'ve| have)? )?granted (?:you )?(.+)$/);
    const passive = text.match(/^(.+) (?:has been|was|is now) granted$/);
    const target = (active || passive || [])[1];
    const m = target && target.match(/^(?:your )?(?:access to (.+)|(.+) access)$/);
    const name = m ? (m[1] || m[2]).trim() : '';
    return tokens(name).some(w => !stop.has(w) && !generic.test(w)) ? name : '';
  }

  function workflow(problem, text) {
    if (/\b(?:okta|sso)\b/.test(text) && /\bdashboard\b/.test(text) &&
        /missing|unavailable|unable.*find/.test(problem) && /\brefresh\b/.test(text) &&
        /provision|assign|restor|tile/.test(text) && !/admin|mapping|configure|approval request|install|reset/.test(text))
      return dashboard;
    if (/phish|suspicious/.test(problem) && /\b(?:phish alert|fish[- ]hook)\b/.test(text) &&
        !/\b(?:open|select|follow)\b[^.!?]{0,24}\b(?:links?|attachments?)\b/.test(text))
      return 'Report a suspicious email with the phishing control';
    if (/gmail|workspace mail/.test(text) && /account (?:photo|icon|initial|menu|picture|avatar)/.test(text) &&
        /(?:select|switch to).*delegated/.test(text))
      return 'Open an already delegated mailbox';
    if (/\bshared drives?\b/.test(text) && text.includes('manage members') &&
        /\badd\b/.test(text) && /\b(?:role|level|permission)\b/.test(text))
      return 'Add a member through shared drive membership settings';
    if (/\b(?:it|support) request\b/.test(text) &&
        ['project', 'owner', 'budget', 'environment'].every(word => text.includes(word)))
      return 'Provide the requirements for an IT project request';
    return '';
  }

  function describe(row) {
    if (![row.problem, row.solution].every(nonempty) || (row.conditions != null && typeof row.conditions !== 'string') ||
        !['Employee', 'IT', 'Shared', 'Unclear'].includes(row.actor))
      throw Error('Missing fix evidence or actor');
    const problem = normalize(row.problem);
    let steps = normalize(row.solution);
    const grant = row.actor === 'IT' && grantTarget(steps);
    if (grant) steps = 'granted access ' + grant;
    const conditions = normalize(row.conditions || '');
    const context = conditions + '\n' + steps;
    const scope = problem + '\n' + context;
    const routine = operation(row.actor, problem, steps, conditions);
    const catalog = routine.startsWith('Reinstall ');
    const words = text => tokens(text).filter(w => !stop.has(w));
    const controls = [row.actor, routine === desktop || catalog ? routine : tokens(conditions).join(' '),
      unique(scope.match(platforms)), unique(context.match(negations)),
      unique(problem.match(roles)), context.match(roles) || [], unique(context.match(parameters)),
      routine === tileGrant ? 'assign tile' : catalog ? 'install' : unique(steps.match(changes)), unique(context.match(/\bbefore\b/g)),
      steps.match(directions) || []];
    if (routine !== dashboard)
      controls.push(unique((scope.match(products) || []).filter(name =>
        !(catalog && name === 'adobe') && !(routine === desktop && /^(word|excel|powerpoint)$/.test(name)))));
    const subject = words(problem);
    return {
      controls: JSON.stringify(controls), workflow: routine, grant: grant || '',
      problem: subject.join(' '), topics: new Set(subject),
      steps: words(steps), actions: unique(steps.match(actions))
    };
  }

  function compatible(a, b) {
    if (a.controls !== b.controls || a.workflow !== b.workflow) return false;
    if (a.grant || b.grant) return !!a.grant && a.grant === b.grant;
    if (a.workflow) return true;
    if (a.actions !== b.actions) return false;
    const identical = a.steps.join(' ') === b.steps.join(' ');
    if (identical && a.problem === b.problem) return true;
    // A common subject must also appear in the instructions. Generic advice
    // alone (e.g. "restart the computer") cannot join unrelated problems.
    const common = overlap(a.topics, b.topics);
    if (!common.some(w => !generic.test(w) && a.steps.includes(w) && b.steps.includes(w))) return false;
    if (identical) return true;
    // Require ordered shared steps, permitting a small number of extra words.
    const [shorter, longer] = a.steps.length <= b.steps.length ? [a.steps, b.steps] : [b.steps, a.steps];
    if (shorter.length < 3 || shorter.length < 0.8 * longer.length) return false;
    let pos = 0;
    for (const word of longer) if (word === shorter[pos]) ++pos;
    return pos === shorter.length;
  }

  function indexByKey(rows) {
    const index = new Map();
    for (const row of rows) {
      if (!row || !/^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(row.key)) throw Error('Invalid ticket key');
      const previous = index.get(row.key);
      if (previous && row.resolved && previous.resolved &&
          ['resolved', 'actor', 'problem', 'conditions', 'solution', 'stamp', 'late', 'explicit',
           'analystLink', 'employeeLink', 'screenshot'].some(field => previous[field] !== row[field]))
        throw Error('Conflicting duplicate ticket');
      if (!previous || row.resolved) index.set(row.key, row);
    }
    return index;
  }

  function coverageIndex(sources) {
    return sources.filter(item => item && nonempty(item.title) && nonempty(item.keywords) &&
      /^https:\/\/[a-z0-9.-]+(?::\d+)?(?:[/?#][^\s]*)?$/i.test(item.url))
      .map(item => ({url: item.url, terms: [...new Set(item.keywords.split(',')
        .map(s => tokens(s).join(' ')).filter(Boolean))]}));
  }

  function possibleCoverage(row, index) {
    const text = ' ' + tokens(row.problem + ' ' + row.solution).join(' ') + ' ';
    let best = 1, link = 'Unknown';
    for (const item of index) {
      const score = item.terms.filter(term => text.includes(' ' + term + ' ')).length;
      if (score > best) {
        best = score;
        link = item.url;
      } else if (score === best && link !== item.url) link = 'Unknown';
    }
    return link;
  }

  function suggestion(row, link) {
    if (row.screenshot === 'Yes') return 'Ask the analyst to document the steps in writing.';
    if (row.actor === 'Unclear') return 'Verify who performed the fix before reusing it.';
    if (link !== 'Unknown') return 'Compare the confirmed action with the linked guidance.';
    if (row.actor === 'Shared') return 'Document the handoff and permissions required at each step.';
    if (row.actor === 'IT') {
      if (/\b(access|granted|assigned|permissions?|membership)\b/i.test(row.solution))
        return 'Review provisioning rules and required approvals with the service owner.';
      return 'Check whether a shared default or analyst checklist could prevent repeat work.';
    }
    return 'Check whether the confirmed steps belong in employee guidance.';
  }

  // Public-safe, fixed wording only. A KB hit never establishes what the
  // assistant retrieved, answered or did for an employee.
  function route(actor, screenshot, classification) {
    const verify = action => ['Verify', action];
    if (screenshot !== 'No') return verify('Obtain the complete written steps before reuse.');
    if (!['IT','Employee','Shared'].includes(actor)) return verify('Confirm who performed each step.');
    if (classification === 'Conflict') return verify('Resolve conflicting instructions with the service owner.');
    if (!['Covered','Partial','No match','IT review'].includes(classification))
      return verify('Check the procedure and its prerequisites before recommending a change.');
    if (actor === 'Shared')
      return ['Platform improvement','Separate employee steps from the IT handoff and check permissions.'];
    if (actor === 'IT' || classification === 'IT review')
      return ['Platform improvement','Review the IT action, required access and automation options with the owner.'];
    if (classification === 'Covered')
      return ['Dottie evaluation','Test retrieval and the answer against the documented procedure.'];
    return ['Knowledge improvement', classification === 'Partial'
      ? 'Verify the missing steps or prerequisites before proposing an update.'
      : 'Check approved FAQs and the service owner’s guidance before proposing new content.'];
  }

  // One older description can fit two groups that don't fit each other.
  // Reuse an ID only for an unambiguous match, preferring shared tickets.
  function returningGroups(groups, references, recommendations) {
    const byId = new Map(), matched = new Map();
    for (const row of [...recommendations].sort(byKey)) {
      const id = row.groupId || row.key;
      if (!byId.has(id)) byId.set(id, []);
      byId.get(id).push({key:row.key, fix:describe(row)});
    }
    for (const [id, records] of byId) {
      const matches = group => records.every(prior => group.every(member => compatible(prior.fix, member.fix)));
      // Old releases may show a known recommendation but must never compete
      // for the identity, rank or recurrence count of an in-window group.
      for (const reference of references) if (matches(reference)) matched.set(reference, id);
      const candidates = groups.filter(matches);
      const shared = candidates.filter(group => group.some(member =>
        member.row.key === id || records.some(prior => prior.key === member.row.key)));
      const choices = shared.length ? shared : candidates;
      if (choices.length === 1 && !matched.has(choices[0])) matched.set(choices[0], id);
    }
    return matched;
  }

  // Prior recommendations carry the verified evidence that represented the
  // group. Prior *publication* of a ticket is a separate deduplication rule.
  function build({week, current, history, recommendations, coverage = []}) {
    const start = calendarDay(week.start), end = calendarDay(week.end);
    if (end !== start + 6 || new Date(week.start + 'T00:00:00Z').getUTCDay() !== 1)
      throw Error('Expected one completed Monday through Sunday week');
    const from = start - 21;
    const published = indexByKey(history);
    const incoming = indexByKey(current);
    const members = [], agedOut = [];
    for (const row of published.values()) {
      if (!row.resolved) continue; // A keys-only import prevents repeats but cannot prove recurrence.
      const day = resolvedDay(row.resolved);
      if (day >= from && day <= end) members.push({row, fix: describe(row), fresh: false, pending: false});
    }
    for (const row of incoming.values()) {
      if (published.has(row.key)) continue;
      const day = resolvedDay(row.resolved);
      if (day > end || (day < start && !row.late)) throw Error('Unexpected ticket outside current week');
      if (![row.analystLink, row.employeeLink].every(nonempty) || row.analystLink === row.employeeLink ||
          !['Yes', 'No', 'Unknown'].includes(row.screenshot))
        throw Error('Incomplete ticket evidence');
      const member = {row, fix: describe(row), fresh: day >= start && !row.late, pending: true};
      if (day < from) agedOut.push(member);
      else members.push(member);
    }

    const groups = [];
    // No transitive bridges: each member must fit every case already in its group.
    members.sort((a, b) => byKey(a.row, b.row));
    for (const item of members) {
      const match = groups.find(group => group.every(other => compatible(other.fix, item.fix)));
      if (match) match.push(item);
      else groups.push([item]);
    }
    const references = agedOut.map(item => [item]);
    const matched = returningGroups(groups, references, recommendations);
    const batches = [];
    for (const group of groups.concat(references)) {
      const pending = group.filter(m => m.pending);
      if (!pending.length) continue;
      const fresh = pending.filter(m => m.fresh);
      const count = resolvedDay(group[0].row.resolved) < from ? 0 : group.length;
      const eligible = count >= 2 && fresh.length > 0;
      const representative = (fresh[0] || pending[0]).row;
      const groupId = matched.get(group) || representative.key;
      const label = group[0].fix.workflow || group[0].row.problem.replace(/\s+/g, ' ').slice(0, 84);
      batches.push({
        eligible, pending, representative, label, groupId, count, fresh: fresh.length,
        returning: matched.has(group), explicit: group.filter(m => m.row.explicit).length
      });
    }
    batches.sort((a, b) => b.eligible - a.eligible || a.returning - b.returning ||
      b.count - a.count || b.explicit - a.explicit || compare(a.label, b.label) ||
      byKey(a.representative, b.representative));

    const rows = [], suggested = [], guidance = coverageIndex(coverage);
    for (const group of batches) {
      let rank = '';
      if (group.eligible && suggested.length < 5) {
        suggested.push({...group.representative, groupId: group.groupId});
        rank = String(suggested.length);
      }
      const label = group.count >= 2 ? group.label + ' [' + group.groupId + ']' : '';
      for (const {row} of group.pending) {
        const link = possibleCoverage(row, guidance);
        rows.push([row.key, row.resolved, label, row.problem, row.solution,
          row.analystLink, row.employeeLink, 'Yes', rank || (row.late ? 'Late addition' : ''),
          group.returning ? 'Returning' : 'No recorded recommendation',
          String(group.fresh), String(group.count), row.actor, row.screenshot, link, suggestion(row, link)]);
      }
    }
    return {rows, recommendations: suggested};
  }

  return {headers, build, route};
})();
