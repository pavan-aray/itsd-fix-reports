// Ephemeral lexical index of an approved catalog. Only the catalog supplies
// article URLs. Queries, passages and the BM25 postings stay in this run.
var KBIndex = (function () {
  'use strict';

  const MAX_TEXT = 1200, OVERLAP = 160;
  const stop = new Set(('a an and are as at be by can could do does for from have help how i in is it ' +
    'my of on or please the this to was what when where will with would you your').split(' '));

  function check(ok) {
    if (!ok) throw Error('Invalid or incomplete KB index input.');
  }

  function articleUrl(url) {
    if (typeof url !== 'string' || url.length > 2048 || /[\s\\<>"\x00-\x1f\x7f]|%(?![a-f\d]{2})|%0[ad]/i.test(url)) return false;
    const match = url.match(/^https:\/\/([a-z\d.-]+)(?:[/?#].*)?$/i);
    return !!match && match[1].length <= 253 && match[1].split('.').every(label =>
      /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label));
  }

  function clean(text) {
    // Drop image captions, markup and destinations. Preserve readable link
    // labels. Links embedded in articles must never become citation targets.
    return text.replace(/!\[[^\]\n]{0,1024}\]\([^)\n]*\)/g, ' ')
      .replace(/\[([^\]\n]{0,1024})\]\([^)\n]*\)/g, '$1')
      .replace(/<[^<>\n]{1,2048}>/g, ' ')
      .replace(/(?:\b(?:https?|mailto|javascript|data|ftp):|www\.)\S+/gi, ' ')
      .replace(/\\([_>#+*|])/g, '$1').replace(/\*{2}|__|\x60/g, '')
      .replace(/\s+/g, ' ').trim();
  }

  function terms(text) {
    const normalized = text.normalize('NFKC').toLowerCase()
      .replace(/\b(?:log(?:ging)?|sign(?:ing)?)[ -]?in(?:to)?\b/g, 'signin')
      .replace(/\b(?:log(?:ging)?|sign(?:ing)?)[ -]?out\b/g, 'signout')
      .replace(/\breboot\b/g, 'restart')
      .replace(/\b(?:applications?|apps)\b/g, 'app');
    return (normalized.match(/[\p{L}\p{N}]+/gu) || []).filter(t => t.length > 1 && t.length <= 64 && !stop.has(t));
  }

  // Prefer whole lines, then word boundaries. A short shared tail preserves
  // steps across long passages. Never carry it across a heading boundary.
  function split(text, emit) {
    let start = 0;
    while (text.length - start > MAX_TEXT) {
      const chunk = text.slice(start, start + MAX_TEXT);
      let end = chunk.lastIndexOf('\n');
      if (end < MAX_TEXT / 2) end = chunk.lastIndexOf(' ');
      if (end < MAX_TEXT / 2) end = MAX_TEXT;
      emit(chunk.slice(0, end).trim());
      const boundary = chunk.slice(end - OVERLAP, end).search(/\s/);
      start += boundary < 0 ? end : end - OVERLAP + boundary + 1;
    }
    emit(text.slice(start).trim());
  }

  function sections(markdown, emit) {
    const parents = [], lines = [];
    function flush() {
      if (lines.length) {
        const heading = parents.filter(Boolean).join(' › ');
        split(lines.join('\n'), part => emit(heading, part));
        lines.length = 0;
      }
    }
    const source = markdown.replace(/\r\n?/g, '\n')
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n');
    for (const raw of source.split('\n')) {
      // Confluence frequently emits a heading inside a one-row table.
      const line = clean(raw.replace(/^\s*(?:>\s*)?\|?/, '')).replace(/(?:\| ?)+$/, '').trim();
      if (!line || /^[-\s|:=]+$/.test(line)) continue;
      const heading = line.match(/^(#{1,6})\s+(.+)$/);
      if (heading) {
        flush();
        parents.length = heading[1].length;
        parents[parents.length - 1] = heading[2].replace(/\s#+$/, '').slice(0, 240);
      } else {
        lines.push(line);
      }
    }
    flush();
  }

  function build(pages, options = {}) {
    check(Array.isArray(pages) && pages.length && pages.length <= 2000);
    const ids = new Set(), urls = new Set(), docs = [], postings = new Map();
    let size = 0, totalTerms = 0, indexedPages = 0;
    for (const page of pages) {
      check(page && typeof page.id === 'string' && page.id.trim() && page.id === page.id.trim() &&
        page.id.length <= 256 && !ids.has(page.id) && articleUrl(page.url) && !urls.has(page.url) &&
        typeof page.title === 'string' && page.title.trim() && page.title.length <= 512 &&
        !/[\x00-\x1f\x7f]/.test(page.title + page.id) &&
        typeof page.body === 'string' && page.body.length <= 1000000 && page.body.trim());
      size += page.body.length;
      check(size <= 16000000);
      const {id, title, url} = page;
      ids.add(id);
      urls.add(url);
      const titleTerms = new Set(terms(title)), prior = docs.length;
      sections(page.body, (heading, text) => {
        const words = terms(text);
        if (!words.length) return;
        const idx = docs.length, counts = new Map();
        check(idx < 20000);
        for (const word of words) counts.set(word, (counts.get(word) || 0) + 1);
        for (const word of titleTerms) counts.set(word, (counts.get(word) || 0) + 1);
        for (const word of new Set(terms(heading))) counts.set(word, (counts.get(word) || 0) + 2);
        for (const [word, count] of counts) {
          if (!postings.has(word)) postings.set(word, []);
          postings.get(word).push([idx, count]);
        }
        docs.push({id, title, url, heading, text, length: words.length});
        totalTerms += words.length;
      });
      if (docs.length > prior) indexedPages++;
    }
    check(docs.length > 0);
    const mean = totalTerms / docs.length;
    const stats = Object.freeze({pages: ids.size, indexedPages, skippedPages: ids.size - indexedPages,
      sections: docs.length, terms: postings.size});

    // Scores rank candidates only. A title, common term or related section
    // alone cannot establish that the documented procedure covers a fix.
    function search(query, limit = 8) {
      check(typeof query === 'string' && query.length <= 20000 &&
        Number.isInteger(limit) && limit >= 1 && limit <= 100);
      const scores = new Map();
      for (const term of new Set(terms(clean(query)))) {
        const hits = postings.get(term);
        if (!hits) continue;
        const idf = Math.log(1 + (docs.length - hits.length + 0.5) / (hits.length + 0.5));
        for (const [index, count] of hits) {
          const norm = 1.2 * (0.25 + 0.75 * docs[index].length / mean);
          scores.set(index, (scores.get(index) || 0) + idf * (count * 2.2) / (count + norm));
        }
      }
      return [...scores.keys()].sort((a, b) => scores.get(b) - scores.get(a) ||
        (docs[a].id < docs[b].id ? -1 : docs[a].id > docs[b].id ? 1 : a - b))
        .slice(0, limit).map(index => {
          const {id, title, url, heading, text} = docs[index];
          return {id, title, url, heading, text, score: scores.get(index)};
        });
    }
    const index = {search, stats};
    // Let offline comparisons reuse the exact indexed passages, in corpus order.
    if (options.includePassages === true) {
      index.passages = () => docs.map(({id, title, heading, text}) => ({id, title, heading, text}));
    }
    return index;
  }

  return {build};
})();
