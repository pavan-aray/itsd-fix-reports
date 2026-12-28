const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {runInNewContext} = require('node:vm');

const source = readFileSync(join(__dirname, '../apps-script/KBIndex.gs'), 'utf8');
const KBIndex = runInNewContext(source + '\nKBIndex');
const page = (id, body, title = 'Synthetic manual') =>
  ({id, title, url:'https://kb.example.invalid/wiki?pageId=' + id, body});

test('finds a procedure by its body, including nested Confluence table headings', () => {
  const index = KBIndex.build([
    page('A', 'A profile export can be copied into a spreadsheet.', 'Nimbus settings export'),
    page('B', '# Troubleshooting\r\n| ### **Sign in** | |\n| --- | --- |\n' +
      '| Open Nimbus and sign in with the work account. | |\n| Restart the application. | |\n' +
      '## Remove account\nDelete the old profile.', 'Desktop tools')
  ]);
  const hit = index.search('Nimbus login reboot app')[0];
  assert.equal(hit.id, 'B');
  assert.equal(hit.heading, 'Troubleshooting › Sign in');
  assert.match(hit.text, /sign in with the work account\.\nRestart the application\./);
  assert.doesNotMatch(hit.text, /Delete/);
  assert.ok(Number.isFinite(hit.score) && hit.score > 0);
  assert.equal(index.stats.pages, 2);
  assert.equal(index.stats.sections, 3);
  assert.equal(index.search('delete')[0].heading, 'Troubleshooting › Remove account');
});

test('passages are bounded, overlap consecutive steps and never spill over into other sections', () => {
  const body = '# Mac\n' + 'Step. '.repeat(160) + 'Approve connection.\n' +
    'launch '.repeat(60) + 'Complete setup.\n# Windows\nUninstall client.';
  const index = KBIndex.build([page('A', body)]);
  const mac = index.search('Mac');
  assert.ok(mac.length >= 2);
  assert.ok(mac.every(doc => doc.text.length <= 1200 && !doc.text.includes('Uninstall')));
  assert.ok(mac.some(doc => doc.text.includes('Approve connection.') && doc.text.includes('launch')));
  assert.ok(mac.some(doc => doc.text.includes('Complete setup.')));
  assert.equal(index.search('Windows')[0].text, 'Uninstall client.');
});

test('never uses body links, images or scripts as search terms or citation targets', () => {
  const doc = page('A', 'Select [Nimbus](https://other.invalid/bogus). <script>malware</script>' +
    '\n![irrelevant](https://example.invalid/other) [Start](javascript:alert)\n' +
    '<a href="https://spam.invalid">Finish</a> mailto:hidden@example.invalid');
  const index = KBIndex.build([doc]);
  const result = index.search('Nimbus')[0];
  assert.equal(result.url, doc.url);
  assert.match(result.text, /Select Nimbus/);
  assert.match(result.text, /Start/);
  assert.match(result.text, /Finish/);
  assert.doesNotMatch(result.text, /https?:|mailto:|javascript:|hidden|malware/);
  assert.equal(index.search('other bogus malware hidden irrelevant spam').length, 0);
  assert.equal(index.search('https://other.invalid/Nimbus').length, 0);
});

test('catalog failures reject the entire snapshot and never echo inputs', () => {
  const p = page('one', 'Private input for validation');
  const other = page('two', 'Private input for validation');
  for (const invalid of [[], {}, [null], [p, p], [p, {...other,url:p.url}],
    ...[{id:1}, {id:''}, {title:'\t'}, {body:' '}, {body:1}, {id:'one\n'}, {title:'A\nB'},
      {url:'http://kb.example.invalid'}, {url:'https://kb.example.invalid@evil.invalid'},
      {url:'https://bad.invalid\\evil.invalid'}, {url:'https://bad.invalid/%0d%0a'},
      {url:'https://bad.invalid\n'}, {url:'=HYPERLINK("https://kb.example.invalid")'}]
      .map(change => [p, {...other,...change}])]) {
    assert.throws(() => KBIndex.build(invalid), /^Error: Invalid or incomplete KB index input\.$/);
  }
  const index = KBIndex.build([p]);
  for (const limit of [0,-1,NaN,101,3.5,'8']) assert.throws(() => index.search('input',limit));
  assert.throws(() => index.search(null));
});

test('image-only pages cannot count as indexed guidance', () => {
  const image = page('photo', '# Picture\n![Nimbus](https://example.invalid/app.png)');
  const index = KBIndex.build([image, page('steps', 'Open the dashboard.')]);
  assert.equal(index.stats.pages, 2);
  assert.equal(index.stats.indexedPages, 1);
  assert.equal(index.stats.skippedPages, 1);
  assert.equal(index.search('Nimbus').length, 0);
  assert.throws(() => KBIndex.build([image]), /Invalid or incomplete/);
});

test('stable ties and repeated queries produce independent results on a large catalog', () => {
  const pages = Array.from({length:300}, (_, n) => page('p' + String(n).padStart(3, '0'),
    '# Open\nSelect the tile.\n# Clean up\nClose the window.'));
  const index = KBIndex.build(pages.slice().reverse());
  const matches = index.search('tile');
  assert.equal(matches.length, 8);
  assert.equal(index.stats.sections, 600);
  assert.equal(matches[0].id, 'p000');
  matches[0].title = 'modified';
  pages[0].title = 'mutated';
  const again = index.search('tile tile', 1);
  assert.equal(again.length, 1);
  assert.equal(again[0].title, 'Synthetic manual');
  assert.equal(again[0].score, matches[0].score);
  assert.equal(index.search('notfound').length, 0);
  assert.equal(index.search('how do I').length, 0);
  assert.equal(index.search('').length, 0);
});
