'use strict';

// The connected host supplies two read-only operations with parsed responses.
// Keep article bodies in memory for this run. No case text is sent to search.
const KBCatalog = (() => {
  const LIMIT = 100, MAX_BATCHES = 20, MAX_BODY = 1000000, MAX_TOTAL = 16000000;
  const valid = (s, max) => typeof s === 'string' && s.length <= max &&
    s.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(s);

  async function list(site, space, search) {
    const entries = [], ids = new Set(), seen = new Set();
    const cql = 'type = page AND space = "' + space + '" ORDER BY title ASC';
    let total, cursor;
    for (let i = 0; i < MAX_BATCHES; i++) {
      const data = await search({cloudId:site, cql, limit:LIMIT, ...(cursor ? {cursor} : {})});
      if (i === 0) total = data.totalSize;
      if (!Number.isSafeInteger(total) || total < 1 || total > LIMIT * MAX_BATCHES ||
          data.totalSize !== total || typeof data.hasMore !== 'boolean' ||
          !Array.isArray(data.results) || !data.results.length || data.results.length > LIMIT)
        throw Error('Invalid page list');
      for (const {spaceKey, id, title, type, lastModified} of data.results) {
        if (spaceKey !== space || !valid(id,256) || !/^[1-9]\d*$/.test(id) ||
            ids.has(id) || !valid(title,512)) throw Error('Invalid page');
        ids.add(id);
        entries.push({id,title,type,lastModified});
      }
      if (entries.length > total || data.hasMore !== (entries.length < total))
        throw Error('Count mismatch');
      if (!data.hasMore) return entries;
      cursor = data.cursor;
      if (!valid(cursor,4096) || seen.has(cursor)) throw Error('Invalid cursor');
      seen.add(cursor);
    }
    throw Error('Page limit');
  }

  async function fetchBody(site, space, readPage, entry, matchesVersion) {
    const {id,title} = entry;
    let doc;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        doc = await readPage({cloudId:site, contentId:id, detail:'full', content_format:'markdown'});
        break;
      } catch (error) {
        const status = Number(error?.status ?? error?.statusCode);
        if (attempt || (status >= 400 && status < 500 && status !== 408 && status !== 429)) return null;
      }
    }
    const body = doc?.body?.value;
    if (doc?.id !== id || doc.title !== title || doc.status !== 'current' ||
        (doc.spaceKey != null && doc.spaceKey !== space) ||
        (doc.space?.key != null && doc.space.key !== space) ||
        doc.truncated || doc.isTruncated || doc.body?.truncated || doc.body?.isTruncated ||
        typeof body !== 'string' || body.length > MAX_BODY || !body.trim() ||
        (matchesVersion && !matchesVersion(entry,doc))) return null;
    // Keep intranet destinations, ticket references and personal contact
    // details out of the search terms. Only the approved page ID is linked.
    const filtered = body.replace(/\b[A-Z][A-Z0-9_]{1,14}-\d{3,}\b/g,'[ref]')
      .replace(/(?:^|[^\w.+-])[\w.+-]{1,128}@[\w.-]+/g,' [login]').replace(/https?:\/\/[^\s)]+/g,'[link]')
      .replace(/\b\d{5,}\b|\b\d{3}[-. ]\d{3}[-. ]\d{4}\b/g,'[number]');
    return {id, title, url:'https://' + site + '/wiki/pages/viewpage.action?pageId=' + id, body:filtered};
  }

  function validate(site, space, search) {
    if (typeof site !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.atlassian\.net$/.test(site) ||
        typeof space !== 'string' || !/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,254}$/.test(space) ||
        typeof search !== 'function')
      throw Error('Invalid knowledge source settings.');
  }

  async function inventory({site, space, search}) {
    validate(site, space, search);
    try {
      return await list(site, space, search);
    } catch (_) {
      throw Error('Knowledge catalog unavailable or incomplete.');
    }
  }

  async function collect(options) {
    const {site, space, search, readPage, matchesVersion} = options || {};
    validate(site, space, search);
    if (typeof readPage !== 'function') throw Error('Invalid knowledge source settings.');
    try {
      // Verify all IDs and cursors before dispatching any body reads.
      const entries = await list(site, space, search);
      const results = new Array(entries.length);
      let next = 0, size = 0;
      async function worker() {
        while (next < entries.length && size <= MAX_TOTAL) {
          const i = next++;
          const page = await fetchBody(site, space, readPage, entries[i], matchesVersion);
          if (page) size += page.body.length;
          results[i] = page;
        }
      }
      await Promise.all([worker(), worker(), worker()]);
      if (size > MAX_TOTAL) throw Error('Catalog too large');
      const pages = results.filter(Boolean);
      const unreadable = entries.length - pages.length;
      return {pages, total:entries.length, complete:unreadable === 0, unreadable};
    } catch (_) {
      // A connector exception can contain request URLs, credentials or content.
      throw Error('Knowledge catalog unavailable or incomplete.');
    }
  }

  return {collect, inventory};
})();

if (typeof module !== 'undefined' && module.exports) module.exports = KBCatalog;
