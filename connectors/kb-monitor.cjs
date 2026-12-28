'use strict';

// Use the complete HTML representation here. Filtering links for weekly keyword
// search would also erase real edits, e.g. a changed sign-in destination.
const KBMonitor = (() => {
  const DAY = 86400000, HEX = /^[0-9a-f]{64}$/;
  const timestamp = value => typeof value === 'string' &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

  async function retry(operation, args, sleep) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await operation(args);
      } catch (error) {
        const code = Number(error?.status ?? error?.statusCode);
        if (attempt === 2 || !(code === 408 || code === 429 || (code >= 500 && code < 600)))
          throw Error('KB read failed.');
        await sleep((code === 429 ? 3000 : 500) * (2 ** attempt) + Math.floor(Math.random() * 250));
      }
    }
  }

  // Confluence can regenerate local editor IDs and reverse the nesting of
  // simultaneous marks, e.g. bold inside a link vs link inside bold. Sort
  // only adjacent opening (or closing) inline marks, retaining the full
  // destination, formatting scope, content order and structural tags.
  function normalizeMarks(html) {
    const inline = /<\/?(?:a|b|i|u|s|del|strike|strong|em|code|span|sub|sup)(?:\s[^<>]*)?>/gi;
    const cleaned = html.replace(/\r\n?/g, '\n').replace(/<[a-z][^<>]*>/gi,
      tag => tag.replace(/\s(?:data-local-id|ac:local-id|ac:macro-id)="[^"]*"/gi, ''));
    const parts = [];
    let end = 0, marks = [], closing;
    for (const match of cleaned.matchAll(inline)) {
      const tag = match[0], close = tag[1] === '/';
      if (end !== match.index || close !== closing) {
        parts.push(marks.sort().join(''),cleaned.slice(end,match.index));
        marks = [];
      }
      marks.push(tag);
      closing = close;
      end = match.index + tag.length;
    }
    parts.push(marks.sort().join(''),cleaned.slice(end));
    return parts.join('');
  }

  // Macro arguments can contain nested ADF JSON and equivalent XML markup.
  // Preserve content arrays in order. Inline marks are an unordered set.
  function canonicalParameters(attr, text) {
    const escapes = {'&quot;':'"', '&amp;':'&', '&lt;':'<', '&gt;':'>', '&apos;':"'"};
    const decode = () => text.replace(/&(?:quot|amp|lt|gt|apos|#x[0-9a-fA-F]+|#\d+);/g, e =>
      escapes[e] ?? String.fromCodePoint(Number(e[2] === 'x' ? '0x' + e.slice(3,-1) : e.slice(2,-1))));
    function normalize(v, depth, key) {
      if (depth > 50) throw Error('Too deeply nested');
      if (Array.isArray(v)) {
        const items = v.map(x => normalize(x,depth+1));
        if (key === 'marks') items.sort((a,b) => JSON.stringify(a) < JSON.stringify(b) ? -1 :
          JSON.stringify(a) > JSON.stringify(b) ? 1 : 0);
        return items;
      }
      if (v && typeof v === 'object')
        return Object.fromEntries(Object.keys(v).sort().map(k => [k,normalize(v[k],depth+1,k)]));
      if (typeof v === 'number' && !Number.isSafeInteger(v)) throw Error('Unsafe number');
      if (typeof v === 'string' && v.startsWith('{') && v.endsWith('}')) {
        try { return JSON.stringify(normalize(JSON.parse(v),depth+1)); } catch (_) { return v; }
      }
      if (typeof v === 'string' && v.includes('<')) return normalizeMarks(v);
      return v;
    }
    try {
      const value = JSON.parse(decode());
      if (!value || typeof value !== 'object') return attr;
      const canonical = JSON.stringify(normalize(value,0)).replace(/&/g,'&amp;')
        .replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
      return 'data-parameters="' + canonical + '"';
    } catch (_) { return attr; }
  }

  function bodyDigest(html,sha256) {
    const cleaned = html.replace(/<[a-z][^<>]*>/gi,
      tag => tag.replace(/\bdata-parameters="([^"]*)"/g,canonicalParameters));
    return sha256(normalizeMarks(cleaned));
  }

  function fingerprint(doc, entry, space, sha256) {
    const body = doc?.body, version = doc?.metadata?.version;
    if (doc?.id !== entry.id || doc.type !== 'page' || doc.status !== 'current' ||
        doc.title !== entry.title || (doc.spaceKey != null && doc.spaceKey !== space) ||
        (doc.space?.key != null && doc.space.key !== space) ||
        doc.truncated || doc.isTruncated || body?.truncated || body?.isTruncated ||
        body?.format !== 'html' || typeof body.value !== 'string' ||
        !body.value.trim() || body.value.length > 1000000 ||
        !Number.isSafeInteger(version?.number) || version.number < 1 ||
        !timestamp(version.createdAt) ||
        Math.floor(Date.parse(version.createdAt) / 1000) !== Math.floor(Date.parse(entry.lastModified) / 1000))
      throw Error('Incomplete or inconsistent KB page.');
    return {version:version.number, body:bodyDigest(body.value, sha256)};
  }

  const sourceKey = (site,space,sha256) => sha256(JSON.stringify(['kb-html-v3',site,space]));
  const pageKey = (source,id,sha256) => sha256(JSON.stringify([source,id]));

  async function run(options) {
    const {site, space, Catalog, Digest, state, run, search, readPage,
      initialize = false, forceFull = false, now = Date.now(), sleep = pause} = options;
    const {sha256} = Digest;
    if (!/^[a-f0-9]{32}$/.test(run) || typeof initialize !== 'boolean' ||
        typeof forceFull !== 'boolean' || !Number.isSafeInteger(now)) throw Error('Invalid KB settings.');
    const source = sourceKey(site,space,sha256);
    const snapshot = await state('snapshot');
    if ((!snapshot.initialized && !initialize) || (initialize && snapshot.initialized))
      throw Error('KB baseline initialization mismatch.');
    if ((snapshot.source !== null || snapshot.initialized) && snapshot.source !== source)
      throw Error('KB source mismatch.');
    const prior = new Map();
    for (const row of snapshot.rows) {
      if (prior.has(row.key) || ![row.key,row.body,row.title].every(v => HEX.test(v)) ||
          !timestamp(row.modified) || !Number.isSafeInteger(row.misses) || row.misses < 0 ||
          !Number.isSafeInteger(row.version) || row.version < 1)
        throw Error('Invalid KB snapshot.');
      prior.set(row.key, row);
    }
    if (snapshot.initialized && (!prior.size || !timestamp(snapshot.lastFull) ||
        !timestamp(snapshot.lastSuccess) || snapshot.lastFull > snapshot.lastSuccess ||
        Date.parse(snapshot.lastSuccess) > now + 60000))
      throw Error('Check KB state or local clock.');
    // Compare calendar days. Last week's completion may be several minutes
    // later than today's scheduled start. Reconcile fully after missed runs.
    // A Monday run can start a little later than the previous week's job.
    const overdue = snapshot.initialized && now - Date.parse(snapshot.lastSuccess) > 8 * DAY;
    const full = initialize || forceFull || overdue ||
      Math.floor(now / DAY) - Math.floor(Date.parse(snapshot.lastFull) / DAY) >= 7;
    async function inventory() {
      const entries = await Catalog.inventory({site,space,search:args => retry(search, args, sleep)});
      if (entries.some(e => e.type !== 'page' || !timestamp(e.lastModified)))
        throw Error('Incomplete KB inventory.');
      return entries;
    }

    const entries = await inventory();
    await state('begin', {run,revision:snapshot.revision,source,full,expected:entries.length});
    let fetched = 0, next = 0, failure;
    const rows = new Array(entries.length);
    async function worker() {
      while (!failure && next < entries.length) {
        const i = next++, entry = entries[i];
        try {
          const key = pageKey(source,entry.id,sha256);
          const title = sha256(entry.title), modified = entry.lastModified;
          let value = prior.get(key);
          if (full || !value || value.misses || value.title !== title || value.modified !== modified) {
            const args = {cloudId:site, contentId:entry.id, detail:'full', content_format:'html'};
            const read = async () => fingerprint(await retry(readPage,args,sleep),entry,space,sha256);
            const current = await read();
            // A silent edit must reproduce before it can replace a known digest.
            if (value && value.version === current.version && value.body !== current.body) {
              const repeat = await read();
              if (repeat.version !== current.version || repeat.body !== current.body)
                throw Error('Unstable KB rendering. Verify the page before retrying.');
            }
            value = current;
            fetched++;
          }
          rows[i] = {key,title,modified,version:value.version,body:value.body};
        } catch (error) {
          failure = error;
        }
      }
    }
    try {
      await Promise.all([worker(), worker(), worker()]);
      if (failure) throw failure;
      const check = new Map((await inventory()).map(item => [item.id,item]));
      if (entries.length !== check.size || entries.some(({id,title,lastModified}) =>
        check.get(id)?.title !== title || check.get(id)?.lastModified !== lastModified))
        throw Error('KB inventory changed during scan.');
      for (let i = 0; i < rows.length; i += 32) {
        const part = rows.slice(i,i+32);
        const result = await state('stage', {run,rows:part});
        if (result.staged !== i + part.length) throw Error('KB staging count mismatch.');
      }
      const result = await state('commit', {run});
      if (result.status !== 'committed' || result.run !== run ||
          result.revision !== snapshot.revision + 1 || result.counts?.visible !== rows.length)
        throw Error('Verify KB commit status.');
      return {...result, fetched, reused:rows.length - fetched, overdue};
    } catch (error) {
      try { await state('fail', {run}); } catch (_) { /* A stale staging run will expire. */ }
      throw error;
    }
  }
  return {run,bodyDigest,sourceKey,pageKey};
})();
if (typeof module !== 'undefined') module.exports = KBMonitor;
