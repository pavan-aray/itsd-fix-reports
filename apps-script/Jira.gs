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
  const HANDOFF = /\b(?:raised a private request for you|slack (?:link|thread|handoff|escalation)|(?:ticket|request|issue) (?:was )?added (?:from|via|in|on) slack|atlassian assist|(?:sent|escalated|handed off|created|raised|reported|submitted|opened|started|synced|following up)[^.!?\n]{0,48}\b(?:from|via|through|in|on|using) slack)\b|slack\.com\/archives\/|^\s*\[slack\]/im;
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

  // Only faults in a single record can become draft holds. A bad page,
  // transport error or unexpected exception must still stop the scan.
  function requireRecord(ok, reason = 'incomplete_issue_data', message = 'Incomplete Jira response.') {
    if (ok) return;
    const error = failure(message);
    error.holdReason = reason;
    throw error;
  }

  function isoDate(value) {
    requireRead(typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) &&
      Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value);
    return value;
  }

  function time(value) {
    requireRecord(typeof value === 'string' &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)$/.test(value));
    isoDate(value.slice(0, 10));
    const t = Date.parse(value.replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
    requireRecord(Number.isFinite(t));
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
        requireRecord(typeof value.text === 'string');
        return value.text;
      case 'mention': return '[person]';
      case 'media': case 'mediaInline': return '[media]';
      case 'inlineCard': case 'blockCard': case 'embedCard': return '[link]';
      case 'hardBreak': return '\n';
      case 'blockquote': case 'codeBlock': return '\n';
    }
    requireRecord(value.content == null || Array.isArray(value.content));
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

  // A portal request can name the Slack channel an integration should
  // target. A message permalink, thread, handoff or populated source field
  // still excludes the issue. Check URLs in rich-text metadata as well.
  function fromSlack(fields, comments) {
    const context = adf(fields.summary) + '\n' + adf(fields.description);
    const destination = /\bchannel\b/i.test(context) &&
      /\b(?:webhooks?|apps?|integrations?|notifications?|destination|target)\b/i.test(context) &&
      !/\b(?:thread|conversation|handoff|dottie|escalated|as discussed)\b/i.test(context);
    function source(value, c) {
      let text = adf(value);
      let links = JSON.stringify(value || '');
      if (destination) {
        const target = /slack\.com\/archives\/[CG][A-Z0-9]{7,}\/?(?=$|[\s"<>|)\]])/gi;
        text = text.replace(target, '');
        links = links.replace(target, '');
      }
      if (/slack\.com\/archives\//i.test(links)) return true;
      // Outgoing delivery receipts are not how the employee filed the issue.
      if (c && c.jsdPublic === false && c.author?.accountType === 'app' &&
          /\bsent\b[^\n.!?]{0,48}\bvia slack\b/i.test(text) &&
          /\b(?:to|notifi\w*|message|alert|recipient|reporter|customer|employee|requester|assignee)\b/i.test(text) &&
          !/\b(?:raised|created|handed off|submitted|opened|from slack|escalated|reported|synced|(?:ticket|request|issue|case) (?:was |has been )?sent via slack)\b/i.test(text)) {
        text = text.replace(/\bsent\b[^\n.!?]{0,48}\bvia slack\b/ig, '');
      }
      return HANDOFF.test(text) ||
        /\b(?:sent|raised|started|created|escalated|handed off).{0,48}\b(?:from|via|on|in)\s+(?:dottie|#it-techsupport)/i.test(text);
    }
    return source(fields.summary) || source(fields.description) ||
      comments.some(c => source(c.body, c) || /atlassian assist/i.test(c.author?.displayName || ''));
  }

  function generatedSuggestion(c, body) {
    return c.jsdPublic === false && c.author?.accountType === 'app' &&
      (/^(?:suggested resolution|routing recommendation|automated suggestion)\b/i.test(body) ||
       (/\b(?:resolution|routing) agent\b/i.test(c.author?.displayName || '') &&
        /\b(?:proposed|suggested|recommended|suggestion|recommendation)\b/i.test(body))) &&
      !action(body) && !externalResult(body);
  }

  function fresh(body) {
    return adf(body).replace(/\r\n?/g, '\n').replace(/[’‘]/g, "'")
      .split(/^\s*(?:>|On .{1,500} wrote:|From:|[- ]+Original Message[- ]+|Begin forwarded message:|--\s*$|Sent from my )/im)[0]
      .replace(/\[([^\]\n]+)\]\(https?:\/\/[^)\n]*\)/g, '$1')
      .replace(/\*{2}|_{2}/g, '').replace(/[^\S\n]+/g, ' ').trim();
  }

  function automatic(body) {
    if (!BOT.test(body)) return false;
    // People can discuss the feature or somebody else's absence. Keep the
    // bot and absence checks on the rest of the message and on the author.
    if (/\b(?:i(?:'m| am|'ll| will be)|we(?:'re| are)) (?:currently |going to be )?(?:out|away)|\b(?:away from|limited access|returning on|will return|back on|on vacation)\b/i.test(body)) return true;
    const other = body.replace(/\bout of (?:the )?office\b(?=[^.!?\n]{0,45}\b(?:working|works|worked)\b)/gi, '')
      .replace(/^.*?\b(?:working|works|worked)\b[^.!?\n]{0,50}\bout of (?:the )?office\b/gim, line => line.replace(/\bout of (?:the )?office\b/i, ''))
      .replace(/\b(?:you|they|he|she|who|someone)(?:'re|'s| are| is| will be| may be)? (?:currently )?out of (?:the )?office\b/gi, '')
      .replace(/\bout of (?:the )?office(?= (?:is |was |now |message|reply|notification|setting|response|rule|working|works|assistan))/gi, '');
    return BOT.test(other);
  }

  function picturedSteps(body) {
    return body.split(/\n|(?<=[.!?]) +/).some(s => IMAGE.test(s) &&
      !/\b(?:screenshot|screen shot|image) (?:of|showing) (?:the |an? )?(?:error|failure|warning)\b/i.test(s) &&
      !/\b(?:see|saw|have|reviewed|checked) (?:the |your |a )?(?:screen ?shot|image) (?:of|showing)\b.{0,120}\b(?:attempt|adding|granting|assigning|error|failed|failure|previous|missing|didn't|wasn't|was not)\b/i.test(s) &&
      !/\b(?:send|take|share|provide|attach|upload)\b.{0,45}\b(?:screenshot|image|picture)|\b(?:screenshot|image)\b.{0,30}\b(?:confirms?|proof|shows? the error)\b/i.test(s));
  }

  // A generic object pointing straight to an image leaves the value
  // unspecified. A named value followed by an illustration can stand alone.
  const PICTURED_VALUE = new RegExp(
    String.raw`\b(?:apply|use|copy|enter|type|paste|select|choose|match) (?:the |these |those )?` +
    String.raw`(?:settings?|options?|values?|codes?|configuration|parameters?) (?:as )?` +
    String.raw`(?:(?:shown|highlighted|pictured|listed|specified) )?(?:below )?(?:` +
    String.raw`(?:in|on|from) (?:the |this |that )?(?:attached )?(?:screen ?shots?|screen capture|image|picture|attachment)\b` +
    String.raw`|(?:below\s*)?[:.-]?\s*\[media\])` +
    // A short explicit value after a colon can supply the missing object.
    String.raw`(?!\s*:\s*(?!(?:see|below|attached|here)\b)[\w-]+[.!]?(?=\n|$))`, 'i');

  function needsImage(body) {
    if (PICTURED_VALUE.test(body)) return true;
    if (!picturedSteps(body)) return false;
    return /\b(?:follow|use|repeat|complete|perform|apply) (?:the |these )?(?:steps|instructions|settings)\b[^.!?\n]{0,65}\b(?:screen ?shot|image|picture|attachment)\b/i.test(body) ||
      /\b(?:apply|use|copy|enter|select|choose|match) (?:these|those|the following) (?:settings|options|values|configuration)\s*[:.-]?\s*\[media\]/i.test(body);
  }

  // A reported mistake or unsuccessful intervention is not the remedy.
  const UNSUCCESSFUL = /\b(?:by mistake|in error|accidentally|mistakenly|unsuccessfully|without success|(?:but |and )?(?:it|that|this|the (?:update|change|reset|install|installation)) (?:has |had )?(?:failed|didn't work|did not work))\b/i;

  function failedIntervention(body) {
    // Only ignore a hypothetical administrative error. Keep any separate
    // failed intervention, even when both appear in one closing message.
    const rest = body.replace(/\bif\b[^.!?\n]{0,96}\b(?:closed|resolved|closure|resolution|closing) (?:in error|by mistake)\b/gi,
      phrase => phrase.replace(/(?:in error|by mistake)$/i, ''));
    return UNSUCCESSFUL.test(rest);
  }

  // Identify instructions independently of completed analyst work. A polite
  // request to perform a concrete action can end in a question mark.
  const EMPLOYEE = /^(?:(?:please|kindly|you can|you should|you need to|you'll need to|you will need to|try(?: to)?|then|next|first|finally|can you|could you|would you|would you mind|make sure to|be sure to|you may need to) +)*(?:open|launch|select|click|choose|go to|navigate to|search for|sign in(?:to)?|log in(?:to)?|log out|sign out|type|enter|restart|reboot|reinstall|install|update|enable|disable|add|remove|clear|switch|run|paste|download|connect|submit|refresh|reset|replace|uninstall|approve|press|tap|check|change|set|use|turn on|turn off|right[- ]click|visit|reconnect|sync|accept|move|close|save|follow|relaunch|access|reopen|disconnect|uncheck|uninstalling|clearing|restarting|rebooting|refreshing|signing in|logging in|opening|clicking|going to|updating|using|selecting)\s+\S+/i;
  const COMPLETED = '(?:granted|assigned|added|removed|enabled|disabled|updated|restored|changed|corrected|reset|cleared|restarted|installed|reinstalled|unlocked|approved|provisioned|configured|reassigned|repaired|deployed|replaced|reconnected|revoked|synchronized|synced|reactivated|created|fixed|adjusted|whitelisted|unblocked|re-enabled|reconfigured|recreated|reissued|refreshed|activated|set up)';
  const ACTIVE = new RegExp("^(?:i|we|it|support|the team)(?:'ve| have| has)? (?:just |already |now |successfully )*" +
    COMPLETED + '\\s+\\S+', 'i');
  const PASSIVE = new RegExp('\\b(?:access|permissions?|assignment|account|password|membership|license|role|settings?|profile|calendar|group|configuration|device|application|client|app|tile|policy|mailbox|folder|driver|software) (?:was|were|has (?:now )?been|have (?:now )?been|is now) (?:successfully |now )?' + COMPLETED + '\\b', 'i');

  // Extract a concrete instruction even when it follows a greeting or a
  // short introduction. Keep conditional qualifiers in the displayed step.
  function instruction(s) {
    s = s.replace(/\bsignout\b/ig, 'sign out')
      .replace(/\blogout(?= (?:and|then|from|of)\b)/ig, 'log out')
      .replace(/\blogin(?= (?:with|using|through|again|via|to)\b)/ig, 'log in')
      .replace(/\bgive (?:it |this )?a try by (?=(?:signing|logging|connecting|restarting|opening|clearing)\b)/i, 'try ')
      .replace(/\btry connecting to /i, 'try connect to ');
    // A past-tense prompt can identify a specific navigation route.
    // A capability question by itself supplies no reproducible action.
    const route = s.match(/(?:^|,\s*)have you (?:already )?clicked (?:on )?((?:the )?[^?!.]{1,80}\b(?:tile|button|menu|tab|icon|option)\b(?: (?:in|on|under|from) [^?!.]{1,55})?)\??$/i);
    if (route && !/\b(?:error|wrong|unavailable|failed|not|instead|yet|before)\b/i.test(route[1])) return 'Click ' + route[1];
    const path = s.match(/^if you (click|open|select|choose) (.{1,100}?)\s*,?\s*you (?:should be able to|can|will be able to) (go to|open|find|access|select|choose|navigate to) (\S+.*)$/i);
    if (path && !/\?|\b(?:not|never|error|failed|might|ticket|screenshot|send me|tried)\b/i.test(s)) {
      return path[1] + ' ' + path[2].replace(/,$/, '') + ', then ' + path[3] + ' ' + path[4];
    }
    // A check on the outcome of IT work is not a new employee step.
    if (/^(?:can|could|would) you (?:please )?(?:check|verify|confirm) (?:your |the )?(?:access|permissions?|login|status)(?: (?:now|again))?[?.!]*$/i.test(s)) return '';
    if (/^(?:access to|access (?:is|has)|(?:can|could|are) you (?:please )?(?:now )?(?:able to |access |see |log in|sign in|open |use |connect to )|(?:please )?(?:verify|check|confirm) (?:that|whether|if) )/i.test(s)) return '';
    if (/\b(?:what did you|share your screen|send (?:me|us)|(?:send|share|provide|take|attach|upload) (?:a |the |your )?(?:screen ?shot|image|logs?)|check (?:if|whether)|see if you can|close (?:the|this) (?:ticket|issue)|your availability|another ticket)\b/i.test(s)) return '';
    // A second explanation can include a concrete method without using
    // the imperative. Keep only the concrete operation and its method.
    const method = s.match(/\byou(?:'re|'ll)?\b[^.?!\n]{0,36}?\b(?:able to|can|should|need to) ((?:add|remove|update|change|edit|submit|open|install|use) [^.!?\n]{1,100}\b(?:using|by clicking|by selecting|via) \S+.*)$/i);
    if (method && !/\?|\b(?:if|whether|tell me|let me know|wondering|checking|confirm|unsure|not|tried|hope|might|you would|you said|you told|earlier|used to|previously|you tried|you did)\b/i.test(s)) return method[1];
    const part = s.replace(/^(?:step \d+|solution|workaround|instructions|next|first) *[:.)-] */i, '')
      .replace(/^(?:then )?you(?: must|'ll need to| will need to| need to) (?!not\b)/i, '')
      .replace(/^(?:you can|you should be able to|you should now be able to|you are able to) (?:now )?(?=(?:add|remove|edit|update|submit|install) .{1,95}\b(?:using|by|via) )/i, '')
      .replace(/^(?:for (?:this|that)|in this case|to (?:do|resolve|fix) (?:that|this)|as a workaround|alternatively),? +/i, '')
      .replace(/^you(?:(?: should| will) (?:now )?be|'re| are) (?:now )?able to (?=(?:add|edit|open|update|submit|install|remove) .{1,95}\b(?:by |using |through |via ))/i, '')
      .replace(/^(?:could|can|would) you (?:please )?(?:try to |try )?/i, '')
      .replace(/^.{1,95}?\b(?=(?:please|kindly|you can|you'll need to|you will need to|you need to|you should|could you|would you|can you|try to) )/i, '')
      .replace(/(?:,? (?:and )?(?:let (?:me|us) know|see if (?:it|that)|tell me if|if you can|to see if|to check if|and confirm if)\b.*)$/i, '')
      .replace(/^(?:please |can you |could you |would you |kindly |try (?:to )?|go ahead and |just |i suggest |i recommend |mind )+/i, '')
      .replace(/\?$/, '').trim();
    // Recheck after removing a salutation and polite request.
    if (/^(?:check|verify|confirm)(?: (?:it|this|that|(?:your |the )?(?:access|permissions?|login|status)))?(?:,? (?:now|again|once more|please)){0,4}(?: and (?:confirm|let (?:me|us) know)\b.*)?[,.!]*$/i.test(part)) return '';
    if (!part || (!EMPLOYEE.test(part) && !/^(?:look for|locate|find|scroll to|report|go into|head to|pick|copy|join|request access to|fill out|create|drag|uncheck|switch to|reinstalling|deleting|switching|removing|uninstalling|navigating to|signing out|logging out|adding|turning off|turning on) \S+/i.test(part))) return '';
    if (s.includes('?') && !/\b(?:can you|could you|would you|please|try)\b/i.test(s)) return '';
    if (/^(?:open|submit|create) (?:an? |the )?(?:new )?(?:ticket|request|support case)\b/i.test(part) &&
        !/\b(?:with|using|via|under|through)\b/i.test(part)) return '';
    // A pointer alone is not a step. Keep the stated operation when an
    // analyst gives a link as the way to perform that specific operation.
    if (/^(?:use|follow|click) (?:on )?(?:the |this )?(?:link|website|url)\b.{0,110}\bto (?:add|create|retrieve|edit|change|remove|request|apply|submit|update|open|configure|activate|install|connect|join|set up) \S+/i.test(part)) return part;
    if (/^(?:follow|open|click|use|see|check|download|select) (?:the |this |these |a |your |on )?(?:link|attachment|image|instructions|screenshot|steps|https?:\/\/|\[link\])/i.test(part) ||
        /\b(?:your ticket|the attachment|the instructions|the error message|what happens|whether)\b/i.test(part)) return '';
    return part;
  }

  const REPORT_SELECTOR = /^the report has been (?:fixed|corrected|updated) and has (?:'[\w -]{2,60}'|"[\w -]{2,60}"|“[\w -]{2,60}”) in (?:the|its) (?:name|title)[.!]$/im;
  const RETRY_REPORT = /^(?:please )?(?:try|use|open) (?:that|this) (?:one|report)[.!]?$/i;

  function action(body) {
    let assisted = false, advised = false;
    const steps = [], conditions = [];
    const clauses = body.split(/\n|;\s*|(?<=[.!?])\s+|,?\s+and\s+(?=please\s+)/i)
      .flatMap(s => ACTIVE.test(s.trim()) || PASSIVE.test(s)
        ? s.split(/,\s+(?=then |please )|,?\s+and\s+(?:then\s+)?(?=you(?:'ll need to| will need to| need to| must) (?!not\b|never\b))/i)
        : [s]);
    for (let index = 0; index < clauses.length; index++) {
      let part = clauses[index];
      // A media node is never the written object of an action.
      if (part.includes('[media]')) part = part.replace(/\[media\]/g, ' ').replace(/\s+[.!?,:;]*$/, '');
      part = part.trim().replace(/^(?:[-*•]|\d+[.)])\s*/, '')
        .replace(/^(?:hi|hey|hello|good (?:morning|afternoon))(?: [^,!\n]{1,60})?[,!] */i, '')
        .replace(/^(?:then|next|finally),\s+/i, '')
        .replace(/^(?:as discussed|as requested|for this|in order to [^,]{1,100}), */i, '')
        .replace(/^(?:i|we)(?:'ve| have)? (?:went|gone) ahead and /i, 'I ');
      // Scope a trailing status check to its own clause. Do not discard a
      // completed, attributed action just because a follow-up is conditional.
      if (ACTIVE.test(part)) {
        part = part.replace(/(?:[, –—-]+(?:and |so )?)(?=(?:please )?(?:let me know|can you (?:now |confirm)|you should|if you (?:still |have |need )|i can (?:close|resolve)|we can (?:close|resolve))\b).*$/i, '').trim();
      }
      if (/^once you(?:'re| are) back in,/i.test(part)) continue;
      // Preserve an explicit prohibition following a completed action.
      if (assisted && /^(?:then )?you must (?:not|never) \S+/i.test(part)) {
        conditions.push(part);
        steps.push(part);
        continue;
      }
      if (UNSUCCESSFUL.test(part)) continue;
      // A completed membership change plus a retry request is IT work.
      // Do not infer the target group or credit a proposed change.
      const next = (clauses[index + 1] || '').trim();
      const added = (/^you(?:'ve| have) (?:now )?been added[.!]$/i.test(part) ? part + ' ' + next : part)
        .match(/^(you(?:'ve| have) (?:now )?been added)[,.! ]+(?:please )?try again(?: and let (?:me|us) know)?[.!]*$/i);
      if (added) {
        assisted = true;
        steps.push(added[1] + '.');
        continue;
      }
      // A quoted title can be a selector, including words that would
      // otherwise describe a pending workflow. Require an explicit retry.
      if (REPORT_SELECTOR.test(part) && !/\b(?:not|failed|waiting|might|error)\b/i.test(part) &&
          RETRY_REPORT.test(next)) {
        assisted = advised = true;
        steps.push(part, next);
        index++;
        continue;
      }
      if (/\btile (?:was|has been) assigned\b/i.test(part) && /\b(?:previously|last week|earlier)\b/i.test(part)) continue;
      if (!part || /\b(?:do not|don't|never|cannot|can't|couldn't|haven't|did not|not yet|avoid|send me|your availability|will be|might be|plan to|i will|i'll|we will|we'll|would not|should not|shouldn't|tried to|you said|i tried)\b/i.test(part)) continue;
      if (/\b(?:created|submitted|opened|updated) (?:a |an |your |this |the )?(?:new )?(?:support |service )?(?:ticket|case|request|incident)\b/i.test(part)) continue;
      const step = part;
      let condition;
      if (/^(?:when|if|after|before|on|for|once|to)\s+/i.test(part) && part.includes(',')) {
        condition = part.split(',')[0].trim();
        part = part.replace(/^[^,]{1,120},\s*/, '');
      }
      if (!condition && !part.includes('?') && (ACTIVE.test(part) || PASSIVE.test(part) ||
          /^(?:(?:we |i )?(?:have )?added \S.{0,95} to \S|(?:i|we) (?:was|were|have been) (?:now |successfully )?able to (?:add|remove|enable|disable|update|assign|grant|reset|restore|create) \S+)/i.test(part) ||
          /^(?:granted|updated|reassigned|reconfigured|restored|unlocked|reactivated|provisioned|enabled|disabled|reinstalled|restarted) \S+/i.test(part)) &&
          !/\b(?:whether|if|when|once|looks like|appears|it seems|should|may have|ticket|request status|the issue|the problem)\b/i.test(part)) {
        assisted = true;
      } else {
        const written = instruction(part);
        if (!written) continue;
        advised = true;
        steps.push(condition ? condition + ', ' + (/^please /i.test(part) ? 'please ' : '') + written : written);
        if (condition) conditions.push(condition);
        continue;
      }
      steps.push(step);
    }
    if (!steps.length) return null;
    // An inline image can document a completed IT change. Without a
    // reference to pictured instructions, its presence alone says nothing
    // about missing steps. Keep image-only messages on the review path.
    const pictured = assisted && !/\b(?:steps?|instructions?|as shown|see below|follow|directions?|procedure|pictured|settings below)\b/i.test(body)
      ? body.replace(/\[media\]/g, '') : body;
    return {
      solution: steps.join('\n'), conditions: conditions.join('\n'),
      actor: assisted ? (advised ? 'Shared' : 'IT') : 'Employee',
      screenshot: picturedSteps(pictured) && !advised ? 'Yes' : 'No'
    };
  }

  function terms(s) {
    return (s.toLowerCase().match(/[a-z][a-z0-9_-]{3,}/g) || [])
      .filter(w => !/^(?:open|access|able|after|everything|from|issue|please|working|worked|that|this|with|your|thanks|steps|sign|successfully|have|into|again|user|instructions|link)$/.test(w))
      .map(w => w.length > 5 ? w.replace(/(?:ers?|ing|ed|s)$/, '') : w);
  }

  const RECURRED = /\b(?:broke again|broken again|has returned|(?:issue|problem|error) returned|came back|fails? again|still fails?|back to square one|worked (?:yesterday|before|earlier|briefly|at first)|(?:is|are) broken|yet again|no luck|no success|still an issue)\b/i;
  const INDIRECT = /\b(?:for (?:my|a|another) (?:coworker|colleague|manager|user|employee)|(?:coworker|colleague|someone else|another analyst) (?:fixed|resolved|helped|changed|restored)|different (?:fix|way|steps|solution))\b/i;
  const BRIEF = /^(?:thanks?[,.! ]+|thank you[,.! ]+)?(?:(?:that|this|it|those steps|everything) )?(?:worked|works now|did the trick|working now|now working|all set(?: now)?|fixed it|all good now)\b/i;
  const DIRECT = /\b(?:it|that|this|the fix|the steps|those steps|the instructions|everything|the solution|your suggestion)(?: (?:worked|works now|worked perfectly|fixed (?:it|the issue|the problem)|did the trick)|(?: is|'s) (?:now )?(?:working|fixed|resolved))\b|\b(?:the )?(?:issue|problem|error) (?:is|has been) (?:now )?(?:fixed|resolved|gone)\b/i;
  const SUCCESS = /\bi(?: can (?:now )?| (?:am|was) (?:now )?able to |'m (?:now )?able to | (?:successfully|managed to) )(?:open|access|sign in|log in|see|connect|use|print|send|find|download|install|submit|launch|update|sync|edit|join|save|share|create|upload|approve|add|change|remove|get|reset|complete)\w*\b/i;

  // Mask only the resolved symptom. A second, unresolved clause must still
  // invalidate the earlier claim, including on a later message.
  const TEAM_HISTORY = /\b(?:others|other people|other users) on my team (?:have )?(?:also )?(?:faced|had|experienced) the same (?:issue|problem)\b/i;
  const LOGIN_SUCCESS = /\b(?:login|sign[- ]?in|log[- ]in) worked[.!]/i;

  function contradiction(text) {
    const rest = text
      // A separate report about coworkers need not retract the writer's
      // login success. Leave all other failures and negations in place.
      .replace(TEAM_HISTORY, phrase => LOGIN_SUCCESS.test(text) ? '' : phrase)
      // The apology concerns delayed communication. Keep every other
      // negation, including "not updating the application".
      .replace(/\b(?:sorry|apologies) for not (?:updating|replying|responding|following up|getting back to you)(?: sooner| earlier)?(?=[.!?,\n]|$)/gi, '')
      .replace(/\bi no longer (?:see|get|receive|encounter) (?:the |that |an )?(?:error|issue|problem)(?=[.!?,]|$)/gi, '')
      .replace(/\b(?:the |that )?(?:error|issue|problem) (?:is gone|has disappeared|no longer (?:occurs|appears))\b/gi, '');
    return FAILURE.test(rest) || RECURRED.test(rest) ||
      /\b(?:(?:worked|works|working|fixed|resolved) (?:only )?(?:until|briefly|temporarily|partially|for (?:about |around |just |only )?(?:a (?:moment|while)|(?:a|an|a few|\d+|one|two|five|ten|several) (?:seconds?|minutes?|hours?|days?)))|(?:partially|temporarily|briefly) (?:worked|works|working|fixed|resolved))\b/i.test(rest) ||
      /\b(?:still (?:the )?same|only works? (?:on|when|at|if)|only allow(?:s)? me to|having (?:trouble|problems?) (?:with|getting|using))\b/i.test(rest) ||
      /\b(?:isn't|aren't|won't|wasn't|hasn't|couldn't|still failing|persists?|keeps? failing|stopped again)\b/i.test(rest) ||
      /\b(?:see|getting|got|received?|seeing|encountered|reporting)\b[^.!?\n]{0,55}\b(?:errors?|failure|exception|denied|warning)\b/i.test(rest);
  }

  // A submission or provisional workaround can precede the requested
  // outcome. Do not use it to confirm a later grant or an unrelated fix.
  const WAITING = /\b(?:approval (?:is )?(?:still )?pending|pending (?:review|approval)|(?:still )?(?:waiting|awaiting) (?:for )?(?:the |my )?(?:access|approval|activation|permission|provisioning))\b/i;
  const UNCERTAIN_RESULT = /\b(?:i (?:guess|suppose) (?:it|that|this) worked|i (?:doubt|question) (?:that |whether |if )?(?:the |this |it |my )|i spoke too soon|false alarm|i take (?:it|that) back|(?:my|our) (?:manager|colleague|coworker|teammate|partner) (?:says?|said|thinks?|reports?|confirmed)|(?:his|her|their|someone else's|[\w-]+'s) (?:\w+ )?(?:login|sign[- ]?in|log[- ]in) worked)\b/i;
  const SELF_CHANGE = /\bi(?:'ve| have)? (?:manually |just )?(?:updated|changed|corrected|replaced|added|fixed|reconfigured) (?:the |my |a )?\S+/i;
  const FOLLOWUP = /\b(?:everything|your (?:profile|account|settings?|permissions?)) (?:is|has been|are|have been) (?:now )?(?:updated|ready|provisioned|enabled)(?: now)?\b/i;

  function intermediate(body, summary) {
    if (WAITING.test(body)) return true;
    if (/\b(?:for now|temporarily|trying to figure out|still need to|still trying to)\b/i.test(body) &&
        /\b(?:should work|i (?:found|submitted|scheduled|managed|installed|downloaded)|i(?:'ve| have) (?:found|submitted|scheduled)|it (?:works|shows|is now showing)|link|form)\b/i.test(body)) return true;
    return /\b(?:submitted|able to submit) (?:my |the |a |an )?[^.!?\n]{0,55}\b(?:access|permission|role|license) request\b/i.test(body) &&
      !/\b(?:submit|submitting|submission|file|filing)\b/i.test(summary || '') &&
      !/\b(?:i (?:can now|now have|have) access|i can (?:now )?(?:open|sign in|log in)|access (?:is |was )?(?:granted|restored))\b/i.test(body);
  }

  function confirmsCorrection(body) {
    return /\b(?:thanks|thank you) for (?:adding|updating|changing|correcting|replacing|fixing) \S+/i.test(body) &&
      /\b(?:i|we)(?:'ve| have)? (?:now )?(?:verified|confirmed|validated|tested)\b/i.test(body);
  }

  function externalResult(text) {
    return /\b(?:vendor|provider|supplier|third party) (?:has |just )?(?:fixed|resolved|patched|corrected) (?:it|this|that|the (?:issue|problem|error))\b/i.test(text) ||
      /\b(?:issue|problem|it|this|that|request) (?:has been |was |is |got )?(?:now )?(?:resolved|fixed|solved) by (?!me\b|us\b|you\b|(?:the |a |an )?(?:steps?|reboot|restart|reset|update|change|instructions?|fix|solution)\b|\w+ing\b)(?:the )?[a-z][\w-]*/i.test(text);
  }

  function differentFix(text) {
    return UNLINKED.test(text) || INDIRECT.test(text) || externalResult(text) ||
      /\bi (?:figured it out|fixed it|solved it) by (?:changing|using|switching|replacing|adding|updating|removing)\b/i.test(text) ||
      /\b(?:used|tried|switched to|opened|connected (?:to|via))\b[^.!?\n]{0,70}\binstead\b|\b(?:instead of|another way|another device)\b/i.test(text);
  }

  function confirms(reply, context) {
    if (/\b(?:i'll|we'll|will|going to|plan to|need to|have to|yet to) (?:still |first |also )?(?:try|test|verify|confirm|check|give it a try)\b/i.test(reply)) return false;
    if (contradiction(reply) || differentFix(reply) ||
        /\?|\b(?:if|when|once|hope|hopefully|probably|might|maybe|but|however|briefly|initially|except|think|seems?|still|will try|for now|used to|you said|before|might have|should work|going to try)\b/i.test(reply)) return false;
    if (/\b(?:worked for (?:him|her|them)|working (?:on it|on this|on that)|all set to|in progress|hasn't|doesn't work|not fixed|not yet|hope to|have to try|plan to try|trying to|i will|i'll try)\b/i.test(reply)) return false;
    if (/\b(?:i (?:was|am|have been)|i've been|i'm|^was) (?:now )?able to (?:submit|complete) (?:my |the |that |a )?\S+/i.test(reply) &&
        !/\b(?:ticket|case|feedback|form for support|help request|log|logs|screen ?shot|error|issue|problem|question|test|example)\b/i.test(reply)) return true;
    if (/^(?:thanks?[,! ]+|thank you[,! ]+)?(?:that |it |everything )?looks good(?: now| to me| on my end)?[.,! ]*(?:(?:many )?thanks?|thank you)?[!. ]*$/i.test(reply)) return true;
    if (/\b(?:all good|good to go|looks good now|(?:we're|we are|i'm|i am) good now)\b(?=[.! ,]|$)/i.test(reply) &&
        !/\b(?:to try|to test|for (?:tomorrow|the meeting)|on (?:your|their) end|with (?:me|that))\b/i.test(reply)) return true;
    if (/\b(?:i |i've )?found (?:the|my|that|this) \S+/i.test(reply) &&
        /\b(?:can close|to close|close (?:this|the) (?:ticket|request|case))\b/i.test(reply) &&
        !/\b(?:issue|error|problem|link|article|guide|instructions?|workaround)\b/i.test(reply)) return true;
    if (DIRECT.test(reply) || BRIEF.test(reply) ||
        /\b(?:we(?:'re| are) all set|all set|i (?:finally )?found (?:it|them|what i needed|the (?:option|button|setting|file|folder|app|application|solution))|i (?:can|could) (?:now )?(?:see|use|open|access|find) (?:it|them)|(?:it's|it is|that's|that is) (?:all )?(?:good|sorted|resolved) now)\b/i.test(reply) ||
        /(?:^|[\n.!,:-]\s*|^thanks?[,! ]+)(?:that |this |it |everything )?(?:works|worked|working)(?: (?:perfectly|great|fine|again|now|well|like a charm|for me|as expected))*(?=[!.,\s]*$|[,!.])/im.test(reply) ||
        /\b(?:i(?:'m| am) (?:now )?all set|we're all set|all set now|(?:i )?found it|i (?:can|could) (?:now )?see it|i (?:can|was able to) (?:now )?access it|i got it to work|(?:this|it|that) (?:has )?(?:resolved|solved) (?:it|the issue|my issue)|(?:that|this|it) (?:all )?works|(?:it|this|that) (?:has |finally |now )?worked)\b/i.test(reply) ||
        /(?:^|[.!,:]\s*|\n)(?:all set|works|worked|all working|fixed|resolved)(?=\s*[,!.]|\s*$)/im.test(reply) ||
        /\b(?:i(?:'m| am) (?:back )?in (?:now|again)|i (?:can|was able to) (?:now )?get (?:back )?in(?: now| again)?(?=[.!,\s]*$)|(?:it's |it is )?working (?:now|again)|i got it (?:to work|working)|i got (?:back )?in(?: now)?[.!,]|i have access now|i now have access|all good now)\b/i.test(reply)) return true;
    if (!SUCCESS.test(reply) && !/\bi (?:found|installed|submitted|opened|logged in|signed in|connected|updated|added|received|completed)\b/i.test(reply) &&
        !/\b(?:works|worked|working|fixed|resolved|is back|can now|able to)\b/i.test(reply)) return false;
    if (/\b(?:instructions?|link|screenshot|guide|article|request to|try it)\b/i.test(reply)) return false;
    const subject = new Set(terms(context));
    return terms(reply).some(w => subject.has(w));
  }

  // Query strings in signature links can contain punctuation and text
  // unrelated to the reply. Preserve standalone question marks.
  function replyText(body) {
    return body.replace(/(?:https?:\/\/|mailto:|blob:|www\.)[^\s<>()]+/gi,
      link => link.endsWith('?') ? '[link]?' : '[link]');
  }

  function acceptsTime(body) {
    return /\b(?:works? for me|sounds good|that works)\b/i.test(body) &&
      /\b(?:time zone|meeting time|calendar invite|tomorrow|available at)\b/i.test(body);
  }

  // A reply can trigger an automatic transition. Surface the nearby
  // outcome for inspection without ever approving a pre-reopen pair.
  function nearReopen(fields, comments, history, reopen) {
    if (!Number.isFinite(reopen) || !history.some(h => time(h.created) === reopen &&
        (h.author?.accountType === 'app' || /^automation for jira$/i.test(h.author?.displayName || '')))) return false;
    const reply = comments.find(c => c.jsdPublic !== false && !c.visibility && human(c.author) &&
      c.author.accountId === fields.reporter.accountId &&
      time(c.created) <= reopen && reopen - time(c.created) <= 5000);
    if (!reply) return false;
    const body = replyText(fresh(reply.body));
    // A courtesy follow-up can also reopen a closed request. Preserve a
    // lead for manual review only. Never reuse the earlier evidence pair.
    const courtesy = /^(?:thanks|thank you|(?:so )?great (?:working|to work) with you)\b/i.test(body) &&
      comments.some(c => c.jsdPublic !== false && !c.visibility && c.author?.accountId === fields.reporter.accountId &&
        time(c.created) < time(reply.created) && confirms(replyText(fresh(c.body)), ''));
    return !automatic(body) && !contradiction(body) && !differentFix(body) && !UNCERTAIN_RESULT.test(body) &&
      !intermediate(body, fields.summary) && !/\?|\b(?:still|but|however|except|maybe|probably)\b/i.test(body) &&
      (courtesy || /\b(?:everything appears to be working|is (?:now )?working|that worked|(?:it|that|this) works|(?:issue|problem) (?:is )?resolved|access (?:is )?restored)\b/i.test(body)) &&
      !comments.some(c => time(c.created) > reopen &&
        (c.author?.accountId === fields.reporter.accountId || action(fresh(c.body)) || differentFix(fresh(c.body))));
  }

  // Keep a plausible result visible to the reviewer without turning it
  // into a verified fix or assigning it to the wrong person.
  function reviewReason(fields, comments, history = []) {
    if (!human(fields.reporter) || PROXY.test(adf(fields.description))) return '';
    const reopen = lastReopen(history);
    let seenSupport = false, owner = '', reason = '', employeeChange = false, limited = false;
    const employee = fields.reporter.accountId;
    for (const c of comments) {
      if (time(c.created) <= reopen) continue;
      const message = fresh(c.body);
      const body = c.author?.accountId === fields.reporter.accountId ? replyText(message) : message;
      if (!body || generatedSuggestion(c, body)) continue;
      if (c.jsdPublic === false || c.visibility || !human(c.author)) {
        if (action(body) || differentFix(body)) {
          if (reason || owner) reason = 'check_intervention';
          owner = '';
        }
        continue;
      }
      const id = c.author.accountId;
      if (changedAuthor(c) && (id === employee || action(body))) {
        reason = 'check_evidence_editor';
        owner = '';
        continue;
      }
      if (automatic(body)) {
        if (id === employee && owner && confirms(body, fields.summary || '')) reason = 'check_automated_reply';
        continue;
      }
      if (id !== employee) {
        const fix = action(body);
        if (employeeChange && confirmsCorrection(body)) {
          owner = '';
          reason = 'check_employee_correction';
          continue;
        }
        if (seenSupport && WAITING.test(body) && reason) reason = 'check_intermediate_step';
        if (seenSupport && FOLLOWUP.test(body) && reason) reason = 'check_after_change';
        if (!fix && closureOnly(body)) continue;
        if (id === fields.assignee?.accountId || fix) seenSupport = true;
        if (fix) {
          if (limited) reason = 'check_after_change';
          else if (reason && !['check_employee_correction','check_after_change'].includes(reason)) reason = 'check_intervention';
          owner = id;
          employeeChange = limited = false;
        } else if (owner && id !== fields.assignee?.accountId &&
            confirms(body, fields.summary || '')) reason = 'check_employee_identity';
        if (id === fields.assignee?.accountId && /\b(?:i|we)(?:'ve| have)? (?:just |now )?(?:granted|assigned|enabled)\b/i.test(body) && /\b(?:screenshot|screen shot)\b/i.test(body) && !picturedSteps(body)) reason = 'check_after_change';
        continue;
      }
      if (!seenSupport || acceptsTime(body)) continue;
      if (!owner && /\b(?:problem solved|issue resolved)\b/i.test(body) &&
          /\b(?:was not|wasn't|stopped) working\b.*\bbut\b/i.test(body)) {
        reason = 'check_employee_correction';
        continue;
      }
      if (SELF_CHANGE.test(body)) employeeChange = true;
      if (UNCERTAIN_RESULT.test(body)) {
        reason = 'check_conflicting_outcome';
        owner = '';
        continue;
      }
      if (intermediate(body, fields.summary)) {
        reason = 'check_intermediate_step';
        continue;
      }
      if (reason === 'check_employee_correction' && !owner && !contradiction(body) && !differentFix(body)) continue;
      if (differentFix(body)) {
        if (reason && /\byou sent (?:this|that|it) to me instead of\b/i.test(body)) {
          owner = '';
          reason = 'check_intervention';
          continue;
        }
        if (externalResult(body)) { owner = ''; reason = 'check_external_result'; continue; }
        owner = reason = '';
        continue;
      }
      if (contradiction(body)) {
        limited = /\b(?:only allow(?:s)? me to|i (?:downloaded|installed|submitted|completed) .{1,90} but)\b/i.test(body);
        reason = (owner || /\bi can now\b/i.test(body)) && /\b(?:i can now|now i can|worked|working now|able to|resolved|fixed|it works)\b/i.test(body)
          ? 'check_conflicting_outcome' : '';
        owner = '';
        continue;
      }
      const positive = confirms(body, fields.summary || '');
      const possible = /\b(?:worked|works|fixed|resolved|solved|working now|i (?:can (?:now )?(?:access|open|see|use|edit|view|sign in|log in)|found|managed|clicked|installed|submitted|did it)|able to|it shows|all set|all good|good to go|good now|looks good|successfully|back in|completed|submitted|i see it|that helped)\b/i.test(body);
      if (positive || (possible && !/\b(?:working on|will try|plan to|going to try)\b/i.test(body))) {
        if (!owner && !reason && /\b(?:resolved|fixed|restored|enabled|activated)\b/i.test(body) &&
            /\b(?:please close|can close|ok to close)\b/i.test(body)) reason = 'check_outcome_only';
        else if (owner && owner !== fields.assignee?.accountId) reason = 'check_analyst_identity';
        else if (!owner && !['check_intervention','check_evidence_editor'].includes(reason)) reason = 'check_written_action';
        else if (!owner) continue;
        else reason = positive ? 'check_action_and_confirmation' : 'check_employee_followup';
      } else if (!reason && owner && !/^(?:thank(?:s| you)|really appreciate|please close)\b/i.test(body) &&
          !/\?|\b(?:still|will|plan to|i'll|going to)\b/i.test(body) &&
          /\b(?:i(?:'m|'ve)?|it|that|this|my|now|we)\b/i.test(body) && body.split(/\s+/).length >= 4) {
        reason = 'check_employee_followup';
      }
    }
    return reason || (nearReopen(fields, comments, history, reopen) ? 'check_reopen_reply' : '');
  }

  function closureOnly(body) {
    // Remove only unambiguous administrative promises and invitations to
    // reopen. A promise to do something else still supersedes the fix.
    if (!/\b(?:clos(?:e|ed|ing)|resolv(?:e|ed|ing)|mark(?:ing)? (?:it as (?:closed|solved|resolved)|(?:this|the|your) (?:issue|case|ticket|request)))\b/i.test(body)) return false;
    const rest = body
      .replace(/\b(?:i|we)(?:'ll| will| am| are) (?:now )?mark(?:ing)? it as (?:closed|resolved|solved)\b/gi, '')
      .replace(/\b(?:i|we)(?:'ll| will| can) (?:now )?get (?:this|that|the|your)(?: (?:ticket|request|issue|case))? (?:closed|resolved)(?: out)?\b/gi, '')
      .replace(/\b(?:i|we)(?:'ll| will| can| need to| plan to) ((?:[\w'-]+ ){0,5})(re-?open|clos(?:e|ing)|resolv(?:e|ing)|mark(?:ing)? (?:this|the|your) (?:ticket|case|request|issue) as (?:closed|resolved))\b/gi,
        (phrase, between) => /\b(?:and|then|after|before|until|once|when|if|not|never|reset|update|change|install|restore|reassign|grant|remove|restart|add|fix)\b/i.test(between) ? phrase : '')
      .replace(/\b(?:i|we)(?:'ll| will| can| am| are| would| need to| plan to) (?:now |go ahead and |be |going to |proceed to |also |just |move forward with )*(?:clos(?:e|ing)|resolv(?:e|ing)|reopen|mark(?:ing)? (?:this|the|your) (?:ticket|case|request|issue) as (?:closed|resolved))\b/gi, '')
      .replace(/\b(?:i|we) can (?:help|assist|reopen|follow up)\b/gi, '');
    return !/\b(?:i|we)(?:'ll| will| can| need to| plan to)\b|\b(?:remote session|on a call|failed|unsolved|unresolved|still broken)\b/i.test(rest) &&
      !/\b(?:and|then|also|to|will|please|now) (?:reassign|reset|restore|grant|change|install|restart|update|adjust|remove|add|enable|disable|repair|deploy)\b/i.test(rest);
  }

  function lastReopen(history) {
    let reopened = -Infinity;
    for (const change of history) {
      requireRecord(Array.isArray(change.items));
      for (const item of change.items) {
        const field = String(item.fieldId || item.field).toLowerCase();
        // Missing Jira "toString" must not resolve to Object.prototype.toString.
        const next = typeof item.toString === 'string' ? item.toString : '';
        if ((field === 'resolution' && (item.from || item.fromString) && !(item.to || next)) ||
            (field === 'status' && (/\bre[ -]?opened\b/i.test(next) ||
              (DONE.test(item.fromString) && !DONE.test(next))))) {
          reopened = Math.max(reopened, time(change.created));
        }
      }
    }
    return reopened;
  }

  // Work back from the current account. Require a continuous chain of
  // assignments and fail closed on missing IDs or changes at the same time.
  function roleAt(fields, history, field, created) {
    let value = fields[field]?.accountId || null;
    const changes = [];
    for (const change of history) {
      for (const item of change.items) {
        if (String(item.fieldId || item.field).toLowerCase() !== field) continue;
        const at = time(change.created);
        if (at === created) return null;
        if (at > created) changes.push({at, item});
      }
    }
    changes.sort((a, b) => b.at - a.at);
    for (let i = 0; i < changes.length; i++) {
      const {at, item} = changes[i];
      if ((i && at === changes[i - 1].at) || (item.to || null) !== value ||
          (!item.from && item.fromString) ||
          (!item.to && typeof item.toString === 'string' && item.toString)) return null;
      value = item.from || null;
    }
    return value || '';
  }

  // Short responses can refer to a completed intervention. Require the
  // service desk to have asked for verification before accepting a visual
  // check. A plan or a general acknowledgement alone never suffices.
  // A reply can confirm just one of several proposed troubleshooting
  // steps. Never attribute success to the remaining, untried instructions.
  function confirmedRestart(body, pending) {
    if (!pending || pending.actor !== 'Employee' || pending.screenshot !== 'No' ||
        contradiction(body) || differentFix(body) || /\?|\b(?:but|except|still|however|partially|temporarily|briefly|only|until|again today|no luck|seems to be back)\b/i.test(body)) return null;
    const result = body.replace(/\bif i have trouble again,? i will follow the (?:[a-z-]+ ){0,3}steps (?:provided|suggested)[.!]+/gi, '');
    if (/\b(?:i will|i'll|have to|need to|plan to|waiting|if|trouble|maybe|might|issue|error|problem|failed|recurring|happened|for now)\b/i.test(result) ||
        !/^i (?:restarted|rebooted) (?:it|my (?:computer|laptop|device))(?: (?:last night|today|this morning|yesterday|twice|again|and)){0,4}[, ]+and (?:that|it) (?:did|seemed to do) the trick[.!]+(?:\s*(?:thanks|thank you)[!., ]*)?\s*$/im.test(result)) return null;
    const source = fresh(pending.analyst.body);
    const match = source.match(/(?:^|[.!?]\s+|\n)((if you (?:haven't|have not) restarted [^,?!.\n]{1,85}),\s*(?:please )?save your work and select start\s*(?:>|→)\s*power\s*(?:>|→)\s*restart[.!]?)(?=\s|$)/i);
    return match && !/\b(?:server|remote|service|router|application|app|browser)\b/i.test(match[2]) ?
      {solution:match[1], conditions:match[2]} : null;
  }

  function response(body, fields, pending) {
    const context = fields.summary + '\n' + pending.solution;
    if (/\b(?:test|try|verify|check) (?:it |that )?(?:later|tomorrow)\b|\b(?:plan|proposal|idea|schedule|draft|meeting|example|preview) (?:looks|sounds) good\b/i.test(body)) return '';
    const unresolved = /\b(?:still (?:the )?same|(?:only|just) works? (?:on|when|at|if)|still (?:waiting|unable|can't)|having (?:trouble|problems?)|trying to figure out|only allow(?:s)? me to|successful retest has not been confirmed)\b/i;
    if (unresolved.test(body)) return '';
    const success = body.trim();
    if (pending.actor === 'IT' && /\bupdated\b/i.test(pending.solution) &&
        /\b(?:check and confirm|please confirm|please verify)\b/i.test(fresh(pending.analyst.body)) &&
        /^(?:confirming|confirmed)[, ]+(?:it|this) (?:is|has been) (?:now )?updated[.!,\s]*(?:thanks?|thank you)?[.!,\s]*$/i.test(success)) return 'direct';
    if (REPORT_SELECTOR.test(pending.solution) && /\breport is (?:now )?working\b/i.test(success)) {
      const statement = success.replace(/^(?:hi|hey|hello)\b[^.!?\n]{0,45}[!,]?\s*\n+/i, '');
      // A standalone first name may follow a closing. Keep any extra
      // sentence, question or qualification in the text being checked.
      const signature = statement.match(/\b(?:thanks|thank you)(?: so much)?,[ \t]*\n[ \t]*([^\n]+)$/i);
      const signed = signature && /^\p{Lu}\p{Ll}{1,29}$/u.test(signature[1]) &&
        !/^(?:again|almost|barely|blocked|briefly|broken|doubtful|error|failed|failing|help|incorrect|intermittent(?:ly)?|maybe|mostly|never|no|nope|occasionally|only|partial(?:ly)?|pending|rarely|sometimes|still|stopped|temporary|temporarily|unavailable|uncertain|unreliable|unresolved|unsure|wrong)$/i.test(signature[1]);
      const confirmation = signed ? statement.slice(0, statement.lastIndexOf('\n')).trimEnd() : statement;
      return /^(?:yes[,! ]+)?(?:the )?(?:updated|corrected|new) report is (?:now )?working(?: as of this (?:morning|afternoon))?[.!]\s*(?:(?:many )?(?:thanks|thank you)(?: so much)?[.!, ]*)?$/i.test(confirmation) ? 'direct' : '';
    }
    if (/\b(?:log|sign) in\b/i.test(pending.solution) &&
        LOGIN_SUCCESS.test(success) && TEAM_HISTORY.test(success) &&
        !contradiction(body) && !differentFix(body) &&
        !/\?|\b(?:if|but|except|however|another|different|maybe|until|only|still|hope|think|thought|guess|partly|briefly|temporarily|yesterday|earlier|before)\b/i.test(body)) return 'direct';
    if (pending.actor === 'IT' && /\b(?:assigned|added|granted|restored|enabled)\b/i.test(pending.solution) &&
        /\b(?:access|tile|dashboard|permission|permissions|role|account)\b/i.test(pending.solution) &&
        /^(?:yes[,! ]+)?i (?:now )?have access(?: now)?[.!,\s]*(?:thanks?|thank you)?[.!,\s]*$/i.test(success)) return 'direct';
    // Uncertainty about the original cause can precede an explicit report
    // of a successful reinstall. Never ignore a remaining failure.
    if (pending.actor === 'Employee' && /\b(?:reinstall|install)\b/i.test(pending.solution) &&
        /\b(?:don't|do not) know (?:how|why) (?:it|the app) (?:got|was) uninstalled,? but (?:yes|yep|yeah)?[, ]*(?:it|that|this) worked[.!,\s]*(?:thanks?|thank you(?: so much)?)?[.!,\s]*$/i.test(success)) return 'direct';
    if (/\b(?:sign ?in|log ?in|login|unlock|access|sign into|log into)\b/i.test(pending.solution) &&
        /^(?:i'm in|i am in|i can (?:now )?(?:sign|log) in(?: now)?)[!. ,]*(?:(?:thanks|thank you)(?: so much| very much)?[!. ]*)?$/i.test(success)) return 'brief';
    if (/\b(?:install|installation|download|reinstall|reboot)\b/i.test(pending.solution) &&
        /\b(?:i )?was able to (?:re-?download|re-?install) \S+/i.test(body) &&
        /\b(?:this|that|it) (?:helped|worked)\b/i.test(body) &&
        !/\?|\b(?:maybe|but|except|failed|still|other|different|another|later|only|however|tried)\b/i.test(body) &&
        !contradiction(body) && !differentFix(body)) return 'direct';
    // A named route must match before generic success can be considered.
    // Compare only the navigation phrase, excluding later status commentary.
    const target = pending.solution.match(/^click .*?\b(tile|button|menu|tab|icon|option)\b/im);
    const via = body.match(/\bi can (?:now )?(?:access|open|sign in|log in|connect) (?:it |again )?(?:via|through|using|from|with) ([^.!?,;\n]+)/i);
    if (target && via) {
      const route = target[1].toLowerCase();
      const words = new Set(pending.solution.toLowerCase().match(/[a-z0-9_-]+/g));
      const actual = via[1].toLowerCase().split(/\s+and (?:it|everything|this|that) /)[0];
      const names = (actual.match(/[a-z0-9_-]+/g) || []).filter(w =>
        !/^(?:the|a|an|my|your|it|in|from|on|under|using|via|through|with|again|now)$/.test(w));
      if (!names.includes(route) || !names.some(w => w !== route) || !names.every(w => words.has(w))) return '';
      if (!/\?|\b(?:if|but|except|however|might|will|only|think|hope|instead|still|not)\b/i.test(body) &&
          !contradiction(body) && !differentFix(body)) return 'direct';
    }
    const reportTask = /^report (?:the |this |that |a |an )?(?:e-?mail|message)\b/im.test(pending.solution);
    if (reportTask && !/\breported\b/i.test(body) &&
        /\b(?:open(?:ed)?|read|saw|found|received|viewed|clicked|downloaded|can see)\b/i.test(body)) return '';
    if (confirms(body, context)) return BRIEF.test(body) || /\blooks good\b/i.test(body) ? 'brief' : 'direct';
    if (contradiction(body) || differentFix(body) ||
        /\?|\b(?:if|when|once|but|however|still|think|maybe|seems?|except|might|will|i'll|we'll|going to|hope|test later|plan|proposal|suggestion|tomorrow|try later|before|briefly|should|need to|ticket status)\b/i.test(body)) return '';
    if (/^(?:that did it|that took care of it|that sorted it|that solved it)[.!,\s]*(?:thanks?|thank you)?[.!\s]*$/i.test(body)) return 'brief';
    const agent = fresh(pending.analyst.body);
    // Completing the requested task is stronger evidence than acknowledging
    // an intermediate click. Reporting an error is not reporting a message.
    if (reportTask &&
        /\bi(?:'ve| have)? (?:just |now |successfully )?reported (?:the |this |that |a |an )?(?:e-?mail|message)\b/i.test(body) &&
        !/\b(?:error|failed|different|another|instead|unsure|pending|attempt|already|trying)\b/i.test(body)) return 'direct';
    if (pending.actor === 'Employee' && /\b(?:let me know|confirm) (?:if|whether) (?:this|it|that) (?:resolves|fixes|solves) (?:the |your )?(?:problem|issue)\b/i.test(agent) &&
        /^(?:that|this|it) helped[.!,\s]*(?:thanks?|thank you)?[.!\s]*$/i.test(body)) return 'brief';
    if (pending.actor === 'IT' && /\b(?:can you|are you|let me know|verify|confirm|check|please try)\b/i.test(agent) &&
        /^[^.!?\n]{0,22}\blooks good\b[^.!?\n]{0,21}(?:[.!]|$)/im.test(body) &&
        body.length <= 116 && !/\b(?:in theory|potential|preview|draft|version|not yet|later today|will check|to try|I can try|should work)\b/i.test(body) &&
        !/\b(?:later|idea|wording|example|design|schedule|timing|date|meeting|on paper|for now|so far|enough|probably)\b/i.test(body)) return 'brief';
    if (/^(?:[\w -]{1,38} )?(?:is |has been |was |now )*(?:resolved|fixed|solved)[.! ]*(?:\n|[!.] )/i.test(body) &&
        /\b(?:please (?:go ahead and )?close|you can close|can be closed)\b/i.test(body) &&
        !/\b(?:can|may|might|please|would|mark|consider|to|must|want|needs?|could|should|be)\b/i.test(body.split(/[.!\n]/)[0])) return 'brief';
    if (/\b(?:i|we)(?:'ve| have)? (?:just |now |successfully |already )*(?:completed|submitted|finished)\b/i.test(body) &&
        /\b(?:submit|complete|finish|fill out)\b/i.test(pending.solution) &&
        !/\b(?:support ticket|issue|error|problem|test|feedback|screenshot|survey|in progress|pending)\b/i.test(body)) {
      const subject = new Set(terms(context));
      if (terms(body).some(w => subject.has(w) && !/^(?:submit|complet|finish|request|form|detail|today|confirm|already|just|support|ticket)/.test(w))) return 'direct';
    }
    return '';
  }

  function changedAuthor(c) {
    return c.updateAuthor != null && c.updateAuthor.accountId !== c.author.accountId;
  }

  // Some queues leave the assignee blank. Require two independent workflow
  // events by the author, bracketing a verified employee reply. Neither a
  // later closure by itself nor a missing assignment ID proves ownership.
  function unassignedEvidence(fields, history, pending, reply) {
    if (fields.assignee !== null || pending.actor !== 'IT' || pending.screenshot !== 'No') return null;
    const id = pending.analyst.author.accountId;
    const actionAt = time(pending.analyst.updated || pending.analyst.created);
    const replyAt = time(reply.created), resolved = time(fields.resolutiondate);
    if (actionAt >= replyAt || time(reply.updated || reply.created) >= resolved) return null;
    let waiting = null, closing = null;
    for (const event of history) {
      const at = time(event.created);
      if (at < actionAt) continue;
      const items = event.items;
      const field = item => String(item.fieldId || item.field).toLowerCase();
      if (items.some(i => ['assignee','reporter'].includes(field(i)))) return null;
      const statuses = items.filter(i => field(i) === 'status');
      const resolutions = items.filter(i => field(i) === 'resolution');
      if (!statuses.length && !resolutions.length) continue;
      if (statuses.length !== 1 || !statuses[0].to || typeof statuses[0].toString !== 'string') return null;
      const status = statuses[0].toString.trim().toLowerCase();
      const sameAuthor = Boolean(event.id) && human(event.author) && event.author.accountType === 'atlassian' &&
        event.author.accountId === id;
      const resolution = resolutions[0];
      const successful = resolutions.length === 1 && !resolution.from && !resolution.fromString && resolution.to &&
        typeof resolution.toString === 'string' && /^(?:done|fixed|resolved|completed|solved)$/i.test(resolution.toString.trim());
      if (at < replyAt && status === 'waiting for customer' && !resolutions.length && sameAuthor && !waiting) {
        waiting = event.id;
      } else if (at > replyAt && /^(?:done|closed|resolved|completed)$/.test(status) && sameAuthor && !closing &&
          successful && Math.abs(at - resolved) <= 1000) {
        closing = event.id;
      } else if (!(at > replyAt && at < resolved && status === 'waiting for support' &&
          event.author?.accountType === 'app' && !resolutions.length)) return null;
    }
    return waiting && closing && waiting !== closing ? [waiting, closing] : null;
  }

  function select(fields, comments, history, analysts) {
    const reporter = fields.reporter;
    if (!human(reporter) || PROXY.test(adf(fields.description))) return null;
    const permitted = new Set(analysts);
    permitted.delete(reporter.accountId);
    const reopen = lastReopen(history);
    let pending = null, pair = null, imageOnly = false, imageReply = false;
    for (const c of comments) {
      if (time(c.created) <= reopen) continue;
      const message = fresh(c.body);
      const body = c.author?.accountId === fields.reporter.accountId ? replyText(message) : message;
      if (!body || generatedSuggestion(c, body)) continue;
      if (c.jsdPublic === false || c.visibility || !human(c.author) || automatic(body) ||
          /^(?:routing recommendation|suggested resolution|automated message)\b/i.test(body)) {
        // A private intervention can break attribution, but can never be evidence.
        if (action(body) || differentFix(body)) pending = pair = null;
        continue;
      }
      const id = c.author.accountId;
      if (changedAuthor(c)) {
        if (id === reporter.accountId || action(body) || picturedSteps(body) || differentFix(body)) pending = pair = null;
        continue;
      }
      if (id === reporter.accountId) {
        if (acceptsTime(body) && !contradiction(body)) continue;
        if (contradiction(body) || differentFix(body) || UNCERTAIN_RESULT.test(body)) {
          pending = pair = null;
          imageOnly = imageReply = false;
          continue;
        }
        if (intermediate(body, fields.summary)) {
          pair = null;
          continue;
        }
        if (imageOnly && confirms(body, fields.summary)) imageReply = true;
        const owner = pending && pending.awaitAssignment && roleAt(fields, history, 'assignee', time(c.created));
        const workflow = owner === '' ? unassignedEvidence(fields, history, pending, c) : null;
        const restart = confirmedRestart(body, pending);
        const result = pending && (!pending.awaitAssignment || owner === pending.analyst.author.accountId || workflow) &&
          roleAt(fields, history, 'reporter', time(c.created)) === id &&
          time(pending.analyst.updated || pending.analyst.created) < time(c.created) &&
          (restart ? 'direct' : response(body, fields, pending));
        if (result) {
          pair = Object.assign({}, pending, restart, {
            employee: c, explicit: result === 'direct', workflow
          });
        }
        continue;
      }
      if (needsImage(body)) {
        pending = pair = null;
        imageOnly = true;
        imageReply = false;
        continue;
      }
      if (failedIntervention(body)) pending = pair = null;
      // A resolution recap can repeat an already completed grant. Keep
      // its original public evidence only for a clear acknowledgment.
      if (pair && id === pair.analyst.author.accountId && closureOnly(body) &&
          /\b(?:thank you|thanks) for confirming\b/i.test(body) &&
          /\b(?:has|have) been set up\b/i.test(body) &&
          !/\b(?:now|just|additionally|also|another|i|we) (?:have |has )?(?:updated|changed|added|removed|granted|set up|reset|enabled|disabled|installed)\b/i.test(body) &&
          !differentFix(body) && !contradiction(body)) continue;
      // A new intervention supersedes any earlier instructions. Do not credit
      // an employee restart if the analyst subsequently restored access.
      const fix = action(body);
      if (confirmsCorrection(body) || WAITING.test(body) || FOLLOWUP.test(body)) {
        pending = pair = null;
      }
      if (pending && !fix && !differentFix(body) && closureOnly(body)) continue;
      if (fix || picturedSteps(body) || differentFix(body) ||
          /\b(?:i|we)(?:'ll| will| can| need to| plan to)\b|\b(?:remote session|on a call)\b/i.test(body)) {
        const prior = !pair && pending;
        pair = pending = null;
        imageOnly = !fix && picturedSteps(body);
        imageReply = false;
        if (!fix || roleAt(fields, history, 'reporter', time(c.created)) !== reporter.accountId) continue;
        const owner = roleAt(fields, history, 'assignee', time(c.created));
        // An analyst can answer an unassigned request and take ownership
        // before the employee replies. Do not infer this from a later handoff.
        const awaitAssignment = owner === '' && !permitted.has(id);
        if (permitted.has(id) || owner === id || awaitAssignment) {
          pending = Object.assign({analyst: c, awaitAssignment}, fix);
          // Consecutive instructions must not turn a required IT grant into
          // self-service. Verify both comments, or leave attribution for review.
          if (prior && prior.actor !== 'Employee' && fix.actor === 'Employee') {
            if (prior.analyst.author.accountId !== id || prior.awaitAssignment || prior.itAction ||
                time(prior.analyst.updated || prior.analyst.created) >= time(c.created)) {
              pending = null;
              continue;
            }
            pending.itAction = prior.analyst;
            pending.actor = 'Shared';
            pending.solution = prior.solution + '\n' + fix.solution;
            pending.conditions = [prior.conditions, fix.conditions].filter(Boolean).join('\n');
            if (prior.screenshot === 'Yes') pending.screenshot = 'Yes';
          }
        }
      }
    }
    return pair || (imageOnly && imageReply ? {imageOnly: true} : null);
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
        catch (_) {
          // This reader only issues GETs and read-only search POSTs. A
          // transport failure has no status code or safe response body.
          if (attempt === 2) throw failure('Jira transport failed. Retry the scan.');
          Utilities.sleep(1000 * (1 << attempt));
          continue;
        }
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
      if (!c || !human(c.author) || changedAuthor(c) || c.visibility || c.jsdPublic === false ||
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
      requireRecord(issue && issue.key === key, 'issue_changed', 'Issue key changed during scan.');
      const f = issue.fields;
      requireRecord(f && typeof f === 'object' && cfg.slackField in f && (!cfg.sourceField || cfg.sourceField in f) &&
        f.status && f.status.statusCategory && f.status.statusCategory.key,
        'required_field_missing', 'Required Jira field missing.');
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
      const hold = reason => ({kind: 'hold', reason, resolved});
      const comments = allPages(path + '/comment', 'comments');
      for (const c of comments) {
        if (!c.body || (typeof c.body !== 'string' && c.body.type !== 'doc') ||
            (c.jsdPublic != null && typeof c.jsdPublic !== 'boolean') ||
            time(c.updated || c.created) < time(c.created)) return hold('incomplete_comment');
      }
      comments.sort((a,b) => time(a.created) - time(b.created) || Number(a.id) - Number(b.id));
      // ADF can hide a Slack thread URL in a link mark or inline card.
      if (fromSlack(f, comments))
        return {kind: 'excluded', reason: 'slack_handoff'};
      const history = allPages(path + '/changelog', 'values');
      const pair = select(f, comments, history, cfg.analystIds || []);
      if (!pair) {
        const reason = reviewReason(f, comments, history);
        if (reason) return hold(reason);
        return {kind: 'excluded', reason: 'unconfirmed'};
      }
      if (pair.imageOnly) return hold('screenshot_only');
      try {
        if ((pair.itAction && !verified(key, pair.itAction)) ||
            !verified(key, pair.analyst) || !verified(key, pair.employee))
          return hold('evidence_changed');
      } catch (error) {
        if (error.status === 403) return hold('unavailable_evidence');
        throw error;
      }

      const people = [f.reporter, f.assignee].concat(comments.map(c => c.author));
      const wording = [adf(f.summary), pair.solution, pair.conditions];
      if (wording.some(sensitive)) return hold('redaction_review');
      const [problem,solution,conditions] = wording.map(s => clean(s, people));
      if (!problem || !solution || [problem,solution,conditions].some(s => s.includes('@') || sensitive(s)))
        return hold('redaction_review');
      const link = c => site + '/browse/' + key + '?focusedCommentId=' + c.id + '#comment-' + c.id;
      const candidate = {
        key, resolved, problem, solution, conditions,
        analystLink: link(pair.analyst), employeeLink: link(pair.employee),
        actor: pair.actor, screenshot: pair.screenshot, explicit: pair.explicit
      };
      const evidence = [candidate, proof(pair.analyst), proof(pair.employee), via, source];
      if (pair.itAction) evidence.push(proof(pair.itAction));
      if (pair.workflow) evidence.push(pair.workflow);
      candidate.stamp = stamp(evidence);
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
