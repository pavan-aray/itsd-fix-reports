'use strict';

const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {runInNewContext} = require('node:vm');

const source = readFileSync(join(__dirname, '../apps-script/KBIndex.gs'), 'utf8');
const KBIndex = runInNewContext(source + '\nKBIndex');
const MAX_HITS = 100; // KBIndex.search caps results at 100 passages.
const TOP_PAGES = 10;

function rankFixtures({pages, queries}) {
  const catalog = pages.map(({id, title, body}) => {
    if (typeof id !== 'string' || !/^p\d{2}$/.test(id)) throw Error('Invalid synthetic page ID.');
    return {id, title, body, url: 'https://kb.example.invalid/' + id};
  });
  const index = KBIndex.build(catalog, {includePassages: true});
  const chunks = index.passages();
  const rankings = {};
  for (const {id, text} of queries) {
    if (typeof id !== 'string' || !/^[qh]\d{3}$/.test(id) || Object.hasOwn(rankings, id)) {
      throw Error('Invalid or duplicate synthetic query ID.');
    }
    // Hits are positive matches in descending score order. Each page's first
    // hit is its best passage, with ties resolved by KBIndex.
    const hits = index.search(text, MAX_HITS);
    const unique = new Set(hits.map(hit => hit.id));
    if (chunks.length > MAX_HITS && hits.length === MAX_HITS && unique.size < TOP_PAGES) {
      throw Error('Passage limit prevents a complete page ranking.');
    }
    rankings[id] = [...unique].slice(0, TOP_PAGES);
  }
  return {chunks, rankings};
}

if (require.main === module) {
  if (process.argv.length > 2) throw Error('This benchmark accepts no arguments.');
  const fixtures = JSON.parse(readFileSync(join(__dirname, 'fixtures.json'), 'utf8'));
  process.stdout.write(JSON.stringify(rankFixtures(fixtures)) + '\n');
}

module.exports = {rankFixtures};
