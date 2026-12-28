'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {runInNewContext} = require('node:vm');
const {rankFixtures} = require('../benchmark/lexical.cjs');

const page = (id, body) => ({id, title: 'Synthetic manual', body});
const query = (id, text) => ({id, kind: 'literal', text, relevant: ['p01']});

test('passage snapshots are opt-in and changes cannot affect the live index', () => {
  const source = readFileSync(join(__dirname, '../apps-script/KBIndex.gs'), 'utf8');
  const KBIndex = runInNewContext(source + '\nKBIndex');
  const pages = [{...page('p01', 'Restart.'), url: 'https://kb.example.invalid/p01'}];
  assert.equal(KBIndex.build(pages).passages, undefined);
  const index = KBIndex.build(pages, {includePassages: true});
  const copy = index.passages();
  copy[0].text = 'Changed';
  copy.pop();
  assert.equal(index.passages()[0].text, 'Restart.');
  assert.equal(index.search('reboot')[0].text, 'Restart.');
});

test('returns cleaned chunks in corpus order, including passages with no hits', () => {
  const pages = [
    page('p02', '# Tools\n## Setup\n**Restart** app.\n## Removal\nUninstall client.'),
    page('p01', 'Open [dashboard](https://example.invalid/other).')
  ];
  const queries = [query('q001', 'reboot'), query('q002', 'absent')];
  const result = JSON.parse(JSON.stringify(rankFixtures({pages, queries})));
  assert.deepEqual(result, {
    chunks: [
      {id: 'p02', title: 'Synthetic manual', heading: 'Tools › Setup', text: 'Restart app.'},
      {id: 'p02', title: 'Synthetic manual', heading: 'Tools › Removal', text: 'Uninstall client.'},
      {id: 'p01', title: 'Synthetic manual', heading: '', text: 'Open dashboard.'}
    ],
    rankings: {q001: ['p02'], q002: []}
  });
});

test('takes ten distinct pages after ranking by best passage with stable ties', () => {
  const pages = [
    page('p11', 'Restart.'),
    page('p10', '# Steps\nRestart device.\n'.repeat(12)),
    ...Array.from({length: 9}, (_, i) => page('p0' + (9 - i), 'Restart device after setup.'))
  ];
  const {rankings} = rankFixtures({pages, queries: [query('q001', 'restart')]});
  assert.deepEqual(rankings.q001, ['p11', 'p10', 'p01', 'p02', 'p03', 'p04', 'p05', 'p06', 'p07', 'p08']);
});

test('fails when a page could hide other matches beyond the production search cap', () => {
  const pages = [page('p01', '# Steps\nRestart.\n'.repeat(100)), page('p02', 'Restart device.')];
  assert.throws(() => rankFixtures({pages, queries: [query('q001', 'restart')]}), /Passage limit/);
  assert.deepEqual(rankFixtures({pages, queries: [query('q002', 'device')]}).rankings.q002, ['p02']);
});

test('rejects invalid synthetic identifiers, duplicate queries and CLI input paths', () => {
  const pages = [page('p01', 'Restart device.')];
  const q = query('q001', 'restart');
  assert.throws(() => rankFixtures({pages: [page('../p01', 'Restart.')], queries: [q]}), /page ID/);
  assert.throws(() => rankFixtures({pages, queries: [{...q, id: '__proto__'}]}), /query ID/);
  assert.throws(() => rankFixtures({pages, queries: [q, q]}), /query ID/);
  const result = spawnSync(process.execPath, [require.resolve('../benchmark/lexical.cjs'), 'other.json'],
    {encoding: 'utf8'});
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /accepts no arguments/);
});
