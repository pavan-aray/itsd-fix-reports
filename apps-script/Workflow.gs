// Weekly state transitions. The host persists a checkpoint before any public write.
// Dates here are local calendar dates, never 24-hour offsets from a local instant.
var WeeklyFlow = (function () {
  'use strict';

  function check(ok, message) {
    if (!ok) {
      const error = new Error(message || 'Invalid weekly state.');
      error.weeklySafe = true; // Fixed messages only, never include source values.
      throw error;
    }
  }

  function day(date, offset) {
    check(/^\d{4}-\d\d-\d\d$/.test(date) && new Date(date).toISOString().startsWith(date), 'Bad date.');
    return new Date(Date.parse(date) + offset * 86400000).toISOString().slice(0, 10);
  }

  function previousWeek(today) {
    const monday = day(today, -((new Date(today).getUTCDay() + 6) % 7));
    return {start: day(monday, -7), end: day(monday, -1)};
  }

  // Import verified keys independently of matching details and recommendation evidence.
  // Plain keys suppress duplicate publication but do not establish group membership.
  function initialize(identity, seed, project, baseline, trackingStart) {
    const state = {
      version: 2, identity, baseline, enrolled: trackingStart, trackingStart: '', published: {}, history: [],
      recommendations: [], holds: {}, jobs: [], publications: [], last: null
    };
    const pattern = new RegExp('^' + project + '-[1-9][0-9]*$');
    for (const item of seed) {
      check(pattern.test(item.key) && !state.published[item.key], 'Invalid or duplicate seed key.');
      if (item.publishedWeek) {
        check(day(item.publishedWeek, 0) && new Date(item.publishedWeek).getUTCDay() === 1,
          'First publication week must start on a Monday.');
      }
      state.published[item.key] = item.publishedWeek || 'imported';
      if (item.resolved) {
        check(/^\d{4}-\d\d-\d\dT.*-0[45]:00$/.test(item.resolved) &&
          Number.isFinite(Date.parse(item.resolved)) && item.problem && item.solution &&
          ['IT','Employee','Shared','Unclear'].includes(item.actor), 'Invalid matching record.');
        state.history.push(item);
      }
      if (item.recommendedWeek) {
        check(item.resolved && item.source && day(item.recommendedWeek, 0) &&
          new Date(item.recommendedWeek).getUTCDay() === 1, 'Recommendation needs evidence and a Monday start.');
        state.recommendations.push(item);
      }
    }
    return state;
  }

  function enqueue(state, week, coverage = []) {
    const latest = state.jobs.length ? state.jobs[state.jobs.length - 1].week.start :
      [state.last && state.last.start, state.closedEmpty].filter(Boolean).sort().pop();
    if (latest && latest >= week.start) return;
    // Catch up missed triggers. Publication is strictly oldest first.
    for (let start = latest ? day(latest, 7) : week.start; start <= week.start; start = day(start, 7)) {
      state.jobs.push({week: {start, end: day(start, 6)}, coverage, phase: 'search', keys: [],
        tokens: [], cursor: 0, current: [], skipped: 0, excluded: 0, revision: 1});
    }
  }

  function active(state) {
    return state.jobs[0];
  }

  function needsWork(state) {
    return state.jobs.some(job => job.phase !== 'draft');
  }

  function plan(state, coverage) {
    const job = active(state);
    check(job && ['draft','verify','publish'].includes(job.phase), 'A complete draft is required.');
    const result = WeeklyRanking.build({
      week: job.week, current: job.current, history: state.history,
      recommendations: state.recommendations, coverage
    });
    const expected = new Set(job.current.map(c => c.key));
    check(result.rows.length === expected.size && result.recommendations.length <= 5);
    const kb = job.kb;
    // A pre-upgrade approval hashes the original column P. Adopt routing
    // only for a new job or an explicit review, never mid-reconciliation.
    const routed = kb && kb.routingVersion === 1;
    const reviewed = routed && !kb.error && kb.revision === job.revision;
    if (reviewed) check(Array.isArray(kb.rowKeys) && kb.rows && kb.rows.length === result.rows.length &&
      kb.rowKeys.length === result.rows.length, 'Incomplete KB review. Refresh before approval.');
    for (const [i,row] of result.rows.entries()) {
      check(row.length === 16 && row.every(x => typeof x === 'string') &&
        !state.published[row[0]] && !state.holds[row[0]] && expected.delete(row[0]),
        'Invalid output or duplicate ticket.');
      if (reviewed) {
        const review = kb.rows[i];
        check(kb.rowKeys[i] === row[0] && review[0] === String(i + 2) &&
          review[1] === (row[8] === 'Late addition' ? '' : row[8]) && review[3] === row[12],
          'KB review no longer matches the draft.');
      }
      // Only the final classification selects a fixed recommendation in P.
      // Keep column O curated and never copy private text, scores or URLs.
      if (routed) row[15] = WeeklyRanking.route(row[12],row[13],reviewed ? kb.rows[i][2] : '').join(' — ');
    }
    return result;
  }

  function holdChanges(before, after, key) {
    // Join on surviving ticket keys. A group's label can change if its
    // representative is held, or disappear when only one member remains.
    const byKey = new Map(after.map(row => [row[0],row]));
    const groups = new Map(), changes = [];
    const label = row => row[2] || row[0];
    const rank = row => row && /^[1-5]$/.test(row[8]) ? row[8] : 'unranked';
    for (const row of before) {
      const name = label(row);
      if (!groups.has(name)) groups.set(name, {prior:row, next:new Map(), held:false});
      const group = groups.get(name);
      if (row[0] === key) group.held = true;
      else {
        const next = byKey.get(row[0]);
        group.next.set(label(next), next);
      }
    }
    for (const [name, group] of groups) {
      const prior = group.prior;
      for (const next of group.next.size ? group.next.values() : [null]) {
        const fresh = next ? next[10] : '0';
        const rolling = next ? next[11] : String(Math.max(0, Number(prior[11]) - 1));
        if (!group.held && rank(prior) === rank(next) && prior[10] === fresh && prior[11] === rolling) continue;
        const summary = 'Rank ' + rank(prior) + ' → ' + rank(next) + ', new ' + prior[10] +
          ' → ' + fresh + ', four weeks ' + prior[11] + ' → ' + rolling;
        if (group.held) changes.unshift([name, key + ' held. ' + summary]);
        else changes.push([name, summary]);
      }
    }
    return changes;
  }

  function recordHold(state, job, key, reason, resolved) {
    const first = active(state);
    const ready = ['draft','verify','publish'].includes(first.phase);
    const before = ready && first.current.some(c => c.key === key) ? plan(state, first.coverage).rows : null;
    // A reopened ticket may already be in another week's draft. Holds apply
    // across the backlog, while unrelated scans keep their current cursor.
    for (const queued of state.jobs) {
      const row = queued.current.find(c => c.key === key);
      if (!row && queued !== job) continue;
      if (row) {
        resolved = resolved || row.resolved;
        queued.current = queued.current.filter(c => c.key !== key);
      }
      invalidate(queued);
    }
    state.holds[key] = {key, reason, resolved: resolved || '', week: job.week.start, released: false};
    if (before) first.changes = holdChanges(before, plan(state, first.coverage).rows, key);
  }

  function hold(state, key) {
    const job = active(state);
    check(job && job.phase === 'draft', 'Review a completed draft first.');
    const row = job.current.find(c => c.key === key);
    check(row, 'Select a current ticket.');
    recordHold(state, job, key, 'Manual review', row.resolved);
  }

  function clear(state, key) {
    const entry = state.holds[key], job = active(state);
    check(entry && !entry.released && !state.published[key], 'Select a pending hold.');
    check(!job || job.phase === 'draft', 'Wait for the current run to finish.');
    entry.released = true;
    if (job) {
      // Move an already scanned key to the tail for a single re-read. It
      // remains one distinct key even after multiple hold/recheck cycles.
      job.keys = job.keys.filter(k => k !== key);
      job.cursor = job.keys.length;
      if (job.skippedHolds && job.skippedHolds[key]) {
        delete job.skippedHolds[key];
        job.skipped--;
      }
      job.keys.push(key);
      invalidate(job);
      job.changes = [];
      job.phase = 'assess';
    }
  }

  function assess(state, job, reader, key) {
    const pending = state.holds[key];
    if (state.published[key] || (pending && !pending.released)) {
      if (pending) {
        if (!job.skippedHolds) job.skippedHolds = {};
        job.skippedHolds[key] = true;
      }
      job.skipped++;
      return;
    }
    const evaluated = reader.assess(key);
    if (evaluated.kind === 'eligible') {
      const c = evaluated.candidate;
      check(c.key === key && c.stamp && c.resolved && c.analystLink && c.employeeLink);
      const date = c.resolved.slice(0, 10);
      // An inaccessible issue or an older saved hold can lack a timestamp.
      // A date after its original search week still proves it was re-resolved.
      if (pending && (pending.resolved ? pending.resolved !== c.resolved : date > day(pending.week, 6))) {
        recordHold(state, job, key, 'Resolution changed. Check reopening.', c.resolved);
        return;
      }
      if (date > job.week.end || (date < job.week.start && !pending)) {
        if (pending) recordHold(state, job, key, 'Resolution in a later week. Recheck then.', c.resolved);
        else job.excluded++;
        return;
      }
      for (const queued of state.jobs) {
        if (queued === job) continue;
        const prior = queued.current.find(row => row.key === key);
        if (!prior) continue;
        if (prior.resolved !== c.resolved || prior.stamp !== c.stamp) {
          recordHold(state, job, key, 'Evidence changed across weeks. Check reopening.', c.resolved);
        } else job.skipped++;
        return;
      }
      c.late = date < job.week.start;
      if (pending) delete state.holds[key];
      job.current.push(c);
    } else if (evaluated.kind === 'hold' || pending) {
      // Retain the original date across repeated investigations. A manual
      // hold or an earlier queued draft can already supply that timestamp.
      recordHold(state, job, key, evaluated.reason || 'Recheck evidence', pending && pending.resolved);
      const held = state.holds[key];
      if (!held.resolved && evaluated.resolved) held.resolved = evaluated.resolved;
      if (pending && !pending.resolved) held.week = pending.week;
    } else {
      check(evaluated.kind === 'excluded', 'Unknown evidence result.');
      job.excluded++;
    }
  }

  function approve(state, receipt) {
    const job = active(state);
    check(job && job.phase === 'draft' && receipt, 'No draft to approve.');
    job.receipt = receipt;
    job.verifyIndex = 0;
    job.phase = 'verify';
  }

  function invalidate(job) {
    delete job.receipt;
    delete job.verifyIndex;
    delete job.approver;
    delete job.approvedAt;
    job.revision++;
    if (job.phase === 'verify' || job.phase === 'publish') job.phase = 'draft';
  }

  function recheck(state, job, reader, candidate) {
    const result = reader.assess(candidate.key);
    if (result.kind === 'eligible' && result.candidate.key === candidate.key &&
        result.candidate.stamp === candidate.stamp && result.candidate.resolved === candidate.resolved) return true;
    recordHold(state, job, candidate.key, 'Evidence changed after review', candidate.resolved);
    return false;
  }

  // Only the current invocation's reads count toward publication. Continue
  // the saved cursor in ordinary batches, then recheck the entire saved
  // prefix before persisting write intent. Never checkpoint that final pass.
  function verify(state, job, reader, pass) {
    check(job === active(state) && Number.isSafeInteger(job.verifyIndex) &&
      job.verifyIndex >= 0 && job.verifyIndex <= job.current.length, 'Invalid verification cursor.');
    if (pass.from === undefined) pass.from = job.verifyIndex;
    const candidate = job.current[job.verifyIndex];
    if (candidate && !recheck(state, job, reader, candidate)) return false;
    if (job.verifyIndex + 1 < job.current.length) {
      job.verifyIndex++;
      return true;
    }
    let i = 0;
    for (; i < pass.from && Date.now() < pass.until; i++) {
      if (!recheck(state, job, reader, job.current[i])) return false;
    }
    if (i < pass.from || Date.now() >= pass.until) {
      invalidate(job);
      pass.expired = true;
      return false;
    }
    job.verifyIndex = job.current.length;
    job.phase = 'publish';
    return false;
  }

  // The host supplies a fresh in-memory pass for each invocation. A caller
  // taking a single step must recheck all earlier reads before publication.
  function step(state, reader, pass = {until: Infinity}) {
    const job = state.jobs.find(j => j.phase !== 'draft');
    if (!job || job.phase === 'publish') return false;
    if (job.phase === 'search') {
      const page = reader.search(job.week, job.tokens[job.tokens.length - 1] || '');
      check(Array.isArray(page.keys) && typeof page.next === 'string', 'Incomplete search.');
      check(!page.next || !job.tokens.includes(page.next), 'Repeated search cursor.');
      job.keys.push(...page.keys);
      if (page.next) job.tokens.push(page.next);
      else {
        if (job === active(state)) {
          for (const entry of Object.values(state.holds)) if (entry.released) job.keys.push(entry.key);
        }
        job.keys = Array.from(new Set(job.keys));
        delete job.tokens;
        job.phase = 'assess';
      }
    } else if (job.phase === 'assess') {
      if (job.cursor < job.keys.length) {
        assess(state, job, reader, job.keys[job.cursor]);
        job.cursor++;
      }
      if (job.cursor === job.keys.length) job.phase = 'draft';
    } else if (job.phase === 'verify') return verify(state, job, reader, pass);
    else throw new Error('Unknown scanner phase.');
    return true;
  }

  // Called only after the exact destination receipt and public rows have been read back.
  function finish(state, result, receipt, baseline) {
    const job = active(state);
    check(job && job.phase === 'publish' && receipt && job.receipt === receipt);
    check(!state.last || state.last.start < job.week.start, 'A newer report has already been published.');
    for (const c of job.current) {
      check(!state.holds[c.key] && !state.published[c.key]);
      state.published[c.key] = job.week.start;
      state.history.push(c);
    }
    for (const rep of result.recommendations) {
      state.recommendations.push(Object.assign({}, rep, {recommendedWeek: job.week.start}));
    }
    // The next report needs only three previous weeks, plus permanent key and suggestion history.
    const earliest = day(job.week.start, -14);
    state.history = state.history.filter(c => c.resolved.slice(0, 10) >= earliest);
    state.last = {start: job.week.start, receipt, count: job.current.length,
      approver: job.approver, approvedAt: job.approvedAt, revision: job.revision};
    state.publications.push(state.last);
    if (!state.trackingStart) state.trackingStart = job.week.start;
    state.baseline = baseline;
    state.jobs.shift();
    for (const later of state.jobs) {
      later.current = later.current.filter(c => !state.published[c.key] && !state.holds[c.key]);
      invalidate(later);
    }
  }

  return {check, previousWeek, initialize, enqueue, active, needsWork, plan,
    hold, clear, approve, invalidate, step, finish};
})();
