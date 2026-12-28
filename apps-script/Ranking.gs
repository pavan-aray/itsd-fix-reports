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
  const roles = /\b(?:viewer|editor|manager|contributor|owner|admin(?:istrator)?|read-only)\b/g;
  const platforms = /\b(?:mac|windows|ios|android|linux|aws|azure|gcp|salesforce|jira|github)\b/g;
  const negations = /\b(?:do not|don.t|never|without)\s+[a-z]+/g;

  function workflow(problem, text) {
    if (/\b(?:okta|sso)\b/.test(text) && /\bdashboard\b/.test(text) &&
        /missing|unavailable|unable.*find/.test(problem) && /\brefresh\b/.test(text) &&
        /provision|assign|restor|tile/.test(text) && !/admin|mapping|configure|approval request|install|reset/.test(text))
      return 'Find an already assigned app on the work dashboard';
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
    const steps = normalize(row.solution);
    const conditions = normalize(row.conditions || '');
    const context = conditions + '\n' + steps;
    const words = text => tokens(text).filter(w => !stop.has(w));
    const controls = [row.actor, words(conditions).join(' '), unique(context.match(platforms)),
      unique(context.match(negations)), unique(context.match(roles)), unique(context.match(parameters)),
      unique(steps.match(changes)), unique(context.match(/\bbefore\b/g))];
    const subject = words(problem);
    return {
      controls: JSON.stringify(controls), workflow: workflow(problem, steps),
      problem: subject.join(' '), topics: new Set(subject),
      steps: words(steps), actions: unique(steps.match(actions))
    };
  }

  function compatible(a, b) {
    if (a.controls !== b.controls || a.workflow !== b.workflow) return false;
    if (a.workflow) return true;
    if (a.actions !== b.actions) return false;
    const identical = a.steps.join(' ') === b.steps.join(' ');
    if (identical && a.problem === b.problem) return true;
    // A common subject must also appear in the instructions. Generic advice
    // alone (e.g. "restart the computer") cannot join unrelated problems.
    const generic = /^(account|access|app|application|browser|dashboard|email|link|portal|settings|sign|tile|unable|window|workspace|missing)$/;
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

  return {headers, build};
})();
