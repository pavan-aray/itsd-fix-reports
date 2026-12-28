/**
 * Read-only Jira Cloud adapter for the weekly job. Do not log request URLs,
 * payloads, responses or exceptions from UrlFetchApp. Return only the two
 * evidence links, redacted wording and the fields needed for grouping.
 */
var JiraReader = (function () {
  'use strict';

  const CHANNEL = 'request.channel.type';
  const NY = 'America/New_York';
  const FIELD = /^customfield_\d+$/;
  const NUMERIC = /^[1-9]\d*$/;
  const HANDOFF = /\b(?:raised a private request for you|slack (?:link|thread|handoff|escalation)|atlassian assist|(?:sent|escalated|handed off|created|raised|reported|submitted|opened|started|synced|added|following up).{0,48}\b(?:from|via|through|in|on|using) slack)\b|slack\.com\/archives\/|^\s*\[slack\]/im;
  const BOT = /\b(?:automation for jira|atlassian assist|routing agent|resolution agent|rovo|auto[- ]?reply|automated (?:message|reply|response)|out of (?:the )?office)\b/i;
  const PROXY = /\bon behalf of\b|\bfor (another|my) (employee|coworker|manager|colleague|user)\b/i;
  const IMAGE = /\b(?:screen ?shots?|screen capture|attached (?:picture|image)|pictured steps|image below|see (?:the )?image)\b|\[media\]|!\S+\.(?:png|jpg|jpeg|gif)[!|]/i;
  const DONE = /\b(?:resolved|closed|done|complete[d]?)\b/i;
  const FAILURE = /\b(?:not|never|cannot|can't|didn't|doesn't|unable|failed|failing|(?:issue|problem|error) (?:is )?back|same (?:issue|problem|error)|stopped working|no longer|still (?:broken|stuck|getting|seeing|receiving))\b/i;
  const UNLINKED = /\b(?:fixed itself|another workaround|different solution|on my own|myself|over the phone|called me|on (?:our|the) call|someone else)\b/i;

  // Only constant diagnostics and validated HTTP status codes may reach the UI.
  function failure(message, status) {
    const error = new Error(message);
    error.weeklySafe = true;
    error.status = status;
    return error;
  }

  function requireRead(ok, message) {
    if (!ok) throw failure(message || 'Incomplete Jira response.');
  }

  function isoDate(value) {
    requireRead(typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) &&
      Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value);
    return value;
  }

  function time(value) {
    requireRead(typeof value === 'string' &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)$/.test(value));
    isoDate(value.slice(0, 10));
    const t = Date.parse(value.replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
    requireRead(Number.isFinite(t));
    return t;
  }

  function resolvedInNY(value) {
    return Utilities.formatDate(new Date(time(value)), NY, "yyyy-MM-dd'T'HH:mm:ss.SSSZ")
      .replace(/([+-]\d\d)(\d\d)$/, '$1:$2');
  }

  function adf(value) {
    if (typeof value === 'string') return value;
    if (!value || typeof value !== 'object') return '';
    switch (value.type) {
      case 'text':
        requireRead(typeof value.text === 'string');
        return value.text;
      case 'mention': return '[person]';
      case 'media': case 'mediaInline': return '[media]';
      case 'inlineCard': case 'blockCard': case 'embedCard': return '[link]';
      case 'hardBreak': return '\n';
      case 'blockquote': case 'codeBlock': return '\n';
    }
    requireRead(value.content == null || Array.isArray(value.content));
    const body = (value.content || []).map(adf).join('');
    return /^(paragraph|heading|listItem|tableCell)$/.test(value.type) ? body + '\n' : body;
  }

  function populated(v) {
    if (typeof v === 'string') return !!v.trim();
    if (v && v.type === 'doc') return !!adf(v).trim();
    if (v && typeof v === 'object') return Object.keys(v).some(k => populated(v[k]));
    return v != null;
  }

  function origin(v) {
    while (v && typeof v === 'object' && 'value' in v) v = v.value;
    return String(v || '').trim().toLowerCase();
  }

  function human(user) {
    return user && typeof user.accountId === 'string' && user.accountId &&
      user.accountType !== 'app' && !BOT.test(user.displayName);
  }

  function fresh(body) {
    return adf(body).replace(/\r\n?/g, '\n').replace(/[’‘]/g, "'")
      .split(/^\s*(?:>|On .{1,500} wrote:|From:|[- ]+Original Message[- ]+|Begin forwarded message:|--\s*$)/im)[0]
      .trim();
  }

  // A promise or a request for diagnostics is not a completed intervention.
  function action(body) {
    const employee = /^(?:(?:please|kindly|you can|you should|try to|then|next)\s+)*(?:open|launch|select|click|choose|go to|navigate to|search for|sign in|log in|type|enter|restart|reboot|reinstall|install|update|enable|disable|add|remove|clear|switch|run|paste|download|connect|submit|refresh|reset|replace|uninstall|approve|press|tap|check|change|set)\s+\S+/i;
    const completed = '(?:granted|assigned|added|removed|enabled|disabled|updated|restored|changed|corrected|reset|cleared|restarted|installed|reinstalled|unlocked|approved|provisioned|configured|reassigned|repaired|deployed|replaced|reconnected|revoked|synchronized|synced)';
    const it = new RegExp("^(?:i|we|it|support|the team)(?:'ve| have| has)? (?:just |already |now )?" +
      completed + '\\s+\\S+|\\b(?:access|permissions?|assignment|account|password|membership|license|role|settings?) (?:was|were|has been|have been|is now) ' + completed + '\\b', 'i');
    let assisted = false, advised = false;
    const steps = [], conditions = [];
    const clauses = body.split(/\n|;\s*|(?<=[.!?])\s+|,?\s+and\s+(?=please\s+)/i);
    for (let part of clauses.flatMap(c => it.test(c.trim()) ? c.split(/,\s+(?=then |please )/i) : [c])) {
      part = part.trim().replace(/^(?:[-*•]|\d+[.)])\s*/, '');
      if (!part || /\?|\b(?:do not|don't|never|cannot|can't|couldn't|haven't|did not|not yet|avoid|let me know|send me|your availability|if you can|will be|should be|might be)\b/i.test(part)) continue;
      const step = part;
      if (/^(?:when|if|after|before|on|for)\s+/i.test(part)) {
        conditions.push(part.split(',')[0].trim());
        if (!part.includes(',')) continue;
        part = part.replace(/^[^,]{1,120},\s*/, '');
      }
      if (it.test(part)) assisted = true;
      else if (employee.test(part) && !IMAGE.test(part) &&
               !/\b(?:the link|the attachment|your request|your ticket|the instructions)\b/i.test(part)) advised = true;
      else continue;
      steps.push(step);
    }
    if (!steps.length) return null;
    return {
      solution: steps.join('\n'), conditions: conditions.join('\n'),
      actor: assisted ? (advised ? 'Shared' : 'IT') : 'Employee',
      screenshot: IMAGE.test(body) && !advised ? 'Yes' : 'No'
    };
  }

  function terms(s) {
    return (s.toLowerCase().match(/[a-z][a-z0-9_-]{3,}/g) || [])
      .filter(w => !/^(?:open|access|able|after|everything|from|issue|please|working|worked|that|this|with|your|thanks|steps|sign|successfully|have|into|again|user|instructions|link)$/.test(w))
      .map(w => w.length > 5 ? w.replace(/(?:ers?|ing|ed|s)$/, '') : w);
  }

  function confirms(reply, context) {
    if (/\?|\b(?:if|when|once|hope|hopefully|probably|might|maybe|but|however|briefly|initially|except|think|seems?|still|will try|for now|used to|you said|before)\b/i.test(reply)) return false;
    if (/\b(?:it|that|this|the fix|the steps|those steps|the instructions|everything)(?: (?:worked|works now|fixed (?:it|the issue)|did the trick)|(?: is|'s) (?:now )?working)\b/i.test(reply)) return true;
    if (!/\bi(?: can (?:now )?| (?:am|was) (?:now )?able to |'m (?:now )?able to | successfully )(?:open|access|sign in|log in|see|connect|use|print|send|find|download|install|submit|launch|update|sync|edit|join|save|share|create|upload|approve)\w*\b/i.test(reply)) return false;
    if (/\b(?:instructions?|link|screenshot|guide|article)\b/i.test(reply)) return false;
    const subject = new Set(terms(context));
    return terms(reply).some(w => subject.has(w));
  }

  function lastReopen(history) {
    let reopened = -Infinity;
    for (const change of history) {
      requireRead(Array.isArray(change.items));
      for (const item of change.items) {
        const field = String(item.fieldId || item.field).toLowerCase();
        // Missing Jira "toString" must not resolve to Object.prototype.toString.
        const next = typeof item.toString === 'string' ? item.toString : '';
        if ((field === 'resolution' && (item.from || item.fromString) && !(item.to || next)) ||
            (field === 'status' && DONE.test(item.fromString) && !DONE.test(next))) {
          reopened = Math.max(reopened, time(change.created));
        }
      }
    }
    return reopened;
  }

  function select(fields, comments, history, analysts) {
    const reporter = fields.reporter;
    if (!human(reporter) || PROXY.test(adf(fields.description))) return null;
    const permitted = new Set(analysts);
    if (human(fields.assignee)) permitted.add(fields.assignee.accountId);
    permitted.delete(reporter.accountId);
    const reopen = lastReopen(history);
    let pending = null, pair = null, imageOnly = false;
    for (const c of comments) {
      if (time(c.created) <= reopen) continue;
      const body = fresh(c.body);
      if (!body) continue;
      if (c.jsdPublic === false || c.visibility || !human(c.author) || BOT.test(body) ||
          /^(?:routing recommendation|suggested resolution|automated message)\b/i.test(body)) {
        // A private intervention can break attribution, but can never be evidence.
        if (action(body) || UNLINKED.test(body)) pending = pair = null;
        continue;
      }
      const id = c.author.accountId;
      if (id === reporter.accountId) {
        if (FAILURE.test(body) || UNLINKED.test(body)) {
          pending = pair = null;
          continue;
        }
        if (pending && time(pending.analyst.updated || pending.analyst.created) < time(c.created) &&
            confirms(body, fields.summary + '\n' + pending.solution)) {
          pair = Object.assign({}, pending, {
            employee: c, explicit: !/^(?:thanks[,.! ]+)?(?:that|this|it|those steps) (?:worked|works now|did the trick)\b/i.test(body)
          });
        }
        continue;
      }
      // A new intervention supersedes any earlier instructions. Do not credit
      // an employee restart if the analyst subsequently restored access.
      const fix = action(body);
      if (fix || IMAGE.test(body) || UNLINKED.test(body) ||
          /\b(?:i|we)(?:'ll| will| can| need to| plan to)\b|\b(?:remote session|on a call)\b/i.test(body)) {
        pair = pending = null;
        imageOnly = !fix && IMAGE.test(body);
        if (fix && permitted.has(id)) pending = Object.assign({analyst: c}, fix);
      }
    }
    return pair || (imageOnly ? {imageOnly: true} : null);
  }

  function clean(text, participants) {
    let out = text.replace(/(?:https?:\/\/|mailto:|www\.)\S+/gi, '[link]')
      .replace(/[^\s<>@]{1,128}@[^\s<>@]+/g, '[email]').replace(/@[\w.-]+/g, '[person]')
      .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b|(?:\+?\d[\d ().-]{7,}\d)/g, '[number]')
      .replace(/\b[A-Za-z0-9_=-]{24,}\b/g, '[identifier]');
    const names = new Set();
    participants.forEach(u => {
      if (u && typeof u.displayName === 'string') {
        names.add(u.displayName);
        u.displayName.split(/\s+/).forEach(n => { if (n.length >= 2) names.add(n); });
      }
    });
    Array.from(names).sort((a,b) => b.length - a.length).forEach(n => {
      const literal = n.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp('(^|[^\\w])' + literal + '(?=$|[^\\w])', 'gi'), '$1[person]');
    });
    return out.replace(/[^\S\n]+/g, ' ').trim();
  }

  function sensitive(text) {
    return text.length > 4000 || /^\s*[=+\-]/m.test(text) ||
      /\b(?:password|api[ _-]?key|secret|token|passcode|pin|verification code|otp)\s*(?:[:=]|\b(?:is|to)\b)\s*\S+|\bbearer\s+\S+|\b(?:private key|AKIA[A-Z0-9]{16})\b/i.test(text);
  }

  function stamp(value) {
    // Object field order is not a reliable signal that an issue changed.
    function canonical(v) {
      if (Array.isArray(v)) return v.map(canonical);
      if (!v || typeof v !== 'object') return v;
      const out = Object.create(null);
      Object.keys(v).sort().forEach(k => { out[k] = canonical(v[k]); });
      return out;
    }
    const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,
      JSON.stringify(canonical(value)), Utilities.Charset.UTF_8);
    return bytes.map(n => ('0' + (n & 255).toString(16)).slice(-2)).join('');
  }

  function create(cfg) {
    const site = (cfg.site || '').replace(/\/$/, '');
    requireRead(/^https:\/\/[a-z0-9][a-z0-9-]*\.atlassian\.net$/.test(site) &&
      (!cfg.cloudId || /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(cfg.cloudId)) &&
      /^[A-Z][A-Z0-9_]*$/.test(cfg.project || '') &&
      FIELD.test(cfg.slackField) && (!cfg.sourceField || FIELD.test(cfg.sourceField)) &&
      cfg.slackField !== cfg.sourceField && cfg.email && cfg.token &&
      (!cfg.analystIds || Array.isArray(cfg.analystIds)), 'Invalid Jira configuration.');
    const base = cfg.cloudId ? 'https://api.atlassian.com/ex/jira/' + cfg.cloudId : site;
    const authorization = 'Basic ' + Utilities.base64Encode(cfg.email + ':' + cfg.token);
    const keyPattern = new RegExp('^' + cfg.project + '-[1-9][0-9]*$');

    function read(path, searchBody) {
      const options = {
        method: 'get', followRedirects: false, muteHttpExceptions: true,
        headers: { Accept: 'application/json', Authorization: authorization }
      };
      // Enhanced search accepts a POST body and can return very long tokens.
      if (searchBody) {
        options.method = 'post';
        options.contentType = 'application/json';
        options.payload = JSON.stringify(searchBody);
      }
      for (let attempt = 0; attempt < 3; attempt++) {
        let response;
        try { response = UrlFetchApp.fetch(base + path, options); }
        catch (_) { throw failure('Jira transport failed. Retry the scan.'); }
        const status = response.getResponseCode();
        requireRead(Number.isInteger(status) && status >= 100 && status <= 599);
        if (status === 200) {
          try { return JSON.parse(response.getContentText()); }
          catch (_) { throw failure('Unreadable Jira response.'); }
        }
        if (attempt < 2 && [408, 429, 500, 502, 503, 504].includes(status)) {
          const headers = response.getHeaders();
          const delay = Number(headers['Retry-After'] || headers['retry-after'] || (1 << attempt));
          if (Number.isFinite(delay) && delay >= 0 && delay <= 5) {
            Utilities.sleep(delay * 1000);
            continue;
          }
        }
        throw failure('Jira read failed (HTTP ' + status + ').', status);
      }
    }

    function search(week, pageToken = '') {
      const start = isoDate(week.start), end = isoDate(week.end);
      requireRead(start <= end && typeof pageToken === 'string');
      // JQL uses the account timezone. Pad both ends, then test exact New York
      // calendar dates, including weeks with 23- or 25-hour Sundays.
      const shift = (day, n) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);
      const body = {
        jql: 'project = "' + cfg.project + '" AND resolutiondate >= "' + shift(start, -2) +
          '" AND resolutiondate < "' + shift(end, 3) + '" ORDER BY resolutiondate ASC, key ASC',
        fields: ['key', 'resolutiondate'], maxResults: 100
      };
      if (pageToken) body.nextPageToken = pageToken;
      const page = read('/rest/api/3/search/jql', body);
      requireRead(page && Array.isArray(page.issues) &&
        !(page.warningMessages && page.warningMessages.length), 'Incomplete Jira search.');
      const next = page.nextPageToken == null ? '' : page.nextPageToken;
      requireRead(typeof next === 'string' && (!next || (next !== pageToken && next.trim())) &&
        (page.isLast == null || page.isLast === !next), 'Invalid Jira search cursor.');
      const keys = [];
      for (const issue of page.issues) {
        requireRead(issue && typeof issue.key === 'string' && keyPattern.test(issue.key) && issue.fields,
          'Invalid Jira search record.');
        const day = resolvedInNY(issue.fields.resolutiondate).slice(0, 10);
        if (day >= start && day <= end) keys.push(issue.key);
      }
      return {keys, next};
    }

    function allPages(path, field) {
      let total;
      const rows = [], ids = new Set();
      do {
        const page = read(path + '?maxResults=100&startAt=' + rows.length +
          (field === 'comments' ? '&orderBy=created' : ''));
        requireRead(page && Array.isArray(page[field]) && Number.isSafeInteger(page.total) &&
          page.total >= 0 && page.startAt === rows.length && (total == null || total === page.total));
        total = page.total;
        for (const row of page[field]) {
          requireRead(row && (typeof row.id === 'string' || Number.isSafeInteger(row.id)) &&
            NUMERIC.test(row.id) && !ids.has(String(row.id)));
          ids.add(String(row.id));
          rows.push(row);
        }
        requireRead(rows.length <= total && (rows.length === total || page[field].length) &&
          (page.isLast == null || page.isLast === (rows.length === total)));
      } while (rows.length < total);
      return rows;
    }

    function proof(c) {
      return [c.id, c.author.accountId, c.created, c.updated || c.created, c.body];
    }

    function verified(key, expected) {
      const c = read('/rest/api/3/issue/' + key + '/comment/' + expected.id);
      if (!c || !human(c.author) || c.visibility || c.jsdPublic === false ||
          stamp(proof(c)) !== stamp(proof(expected))) return false;
      if (c.jsdPublic === true) return true;
      // Some Jira Cloud sites expose visibility only on the JSM endpoint.
      const service = read('/rest/servicedeskapi/request/' + key + '/comment/' + c.id);
      return service && service.public === true && String(service.id) === String(c.id) &&
        service.author && service.author.accountId === c.author.accountId;
    }

    function assessIssue(key) {
      const path = '/rest/api/3/issue/' + key;
      const fields = ['summary', 'description', 'assignee', 'reporter', 'resolutiondate',
        'status', cfg.slackField, cfg.sourceField].filter(Boolean);
      const issue = read(path + '?properties=' + CHANNEL + '&fields=' + fields.join(','));
      requireRead(issue && issue.key === key && issue.fields, 'Issue key changed during scan.');
      const f = issue.fields;
      requireRead(typeof f === 'object' && cfg.slackField in f && (!cfg.sourceField || cfg.sourceField in f) &&
        f.status && f.status.statusCategory && f.status.statusCategory.key, 'Required Jira field missing.');
      if (f.status.statusCategory.key !== 'done') return {kind: 'excluded', reason: 'open'};
      if (populated(f[cfg.slackField])) return {kind: 'excluded', reason: 'slack_link'};
      let channel = issue.properties && issue.properties[CHANNEL];
      if (channel == null) {
        const property = read(path + '/properties/' + CHANNEL);
        if (!property || !property.value) return {kind: 'hold', reason: 'unknown_channel'};
        channel = property.value;
      }
      const via = origin(channel), source = origin(f[cfg.sourceField]);
      if (!['email', 'portal'].includes(via) || (source && source !== via))
        return {kind: 'excluded', reason: 'origin'};
      const resolved = resolvedInNY(f.resolutiondate);
      const comments = allPages(path + '/comment', 'comments');
      for (const c of comments) {
        if (!c.body || (typeof c.body !== 'string' && c.body.type !== 'doc') ||
            (c.jsdPublic != null && typeof c.jsdPublic !== 'boolean') ||
            time(c.updated || c.created) < time(c.created)) return {kind: 'hold', reason: 'incomplete_comment'};
      }
      comments.sort((a,b) => time(a.created) - time(b.created) || Number(a.id) - Number(b.id));
      // ADF can hide a Slack thread URL in a link mark or inline card.
      const fromSlack = value => HANDOFF.test(adf(value)) ||
        /slack\.com\/archives\//i.test(JSON.stringify(value));
      if (fromSlack(f.description) || comments.some(c => fromSlack(c.body) ||
          /atlassian assist/i.test((c.author || {}).displayName)))
        return {kind: 'excluded', reason: 'slack_handoff'};
      const history = allPages(path + '/changelog', 'values');
      const pair = select(f, comments, history, cfg.analystIds || []);
      if (!pair) return {kind: 'excluded', reason: 'unconfirmed'};
      if (pair.imageOnly) return {kind: 'hold', reason: 'screenshot_only'};
      try {
        if (!verified(key, pair.analyst) || !verified(key, pair.employee))
          return {kind: 'hold', reason: 'evidence_changed'};
      } catch (error) {
        if (error.status === 403) return {kind: 'hold', reason: 'unavailable_evidence'};
        throw error;
      }

      const people = [f.reporter, f.assignee].concat(comments.map(c => c.author));
      const wording = [adf(f.summary), pair.solution, pair.conditions];
      if (wording.some(sensitive)) return {kind: 'hold', reason: 'redaction_review'};
      const [problem,solution,conditions] = wording.map(s => clean(s, people));
      if (!problem || !solution || [problem,solution,conditions].some(s => s.includes('@') || sensitive(s)))
        return {kind: 'hold', reason: 'redaction_review'};
      const link = c => site + '/browse/' + key + '?focusedCommentId=' + c.id + '#comment-' + c.id;
      const candidate = {
        key, resolved, problem, solution, conditions,
        analystLink: link(pair.analyst), employeeLink: link(pair.employee),
        actor: pair.actor, screenshot: pair.screenshot, explicit: pair.explicit
      };
      candidate.stamp = stamp([candidate, proof(pair.analyst), proof(pair.employee), via, source]);
      return {kind: 'eligible', candidate};
    }

    function assess(key) {
      requireRead(typeof key === 'string' && keyPattern.test(key), 'Invalid Jira issue key.');
      try {
        return assessIssue(key);
      } catch (error) {
        if (error.status === 404) return {kind: 'hold', reason: 'unavailable_evidence'};
        // Configuration errors, authorization failures and incomplete page
        // reads must never be mistaken for a week with zero confirmed fixes.
        if (error && error.weeklySafe) throw error;
        throw failure('Incomplete Jira response.');
      }
    }

    return {search, assess};
  }

  return {create};
})();
