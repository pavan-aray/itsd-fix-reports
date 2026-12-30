const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {runInNewContext} = require('node:vm');
const fixtures = require('./fixtures/weekly.json');

const script = readFileSync(join(__dirname, '../apps-script/Ranking.gs'), 'utf8');
const ranking = runInNewContext(script + '\nWeeklyRanking');
const week = {start: '2030-03-04', end: '2030-03-10'}; // Sunday daylight saving transition

function ticket(n, overrides = {}) {
  const key = 'LAB-' + n;
  const base = 'https://example.atlassian.net/browse/' + key;
  return {
    key, resolved: '2030-03-10T22:00:00-04:00',
    problem: 'Nimbus alerts are missing', solution: 'Open Nimbus settings. Enable desktop alerts.',
    conditions: '', actor: 'Employee', screenshot: 'No', explicit: true, stamp: 'example-' + n,
    analystLink: base + '?focusedCommentId=111#comment-111',
    employeeLink: base + '?focusedCommentId=222#comment-222',
    ...overrides
  };
}

function build(current, options = {}) {
  const result = ranking.build({week, current, history: [], recommendations: [], ...options});
  for (const row of result.rows) {
    assert.equal(row.length, 16);
    assert.ok(row.every(cell => typeof cell === 'string'));
  }
  // Remove vm-specific array prototypes before comparing with host fixtures.
  return JSON.parse(JSON.stringify(result));
}

test('suggestions follow the verified actor and final coverage with no private text', () => {
  for (const [actor,flag,coverage,category] of [
    ['Employee','No','Partial','Knowledge improvement'],
    ['Employee','No','No match','Knowledge improvement'],
    ['Employee','No','Covered','Dottie evaluation'],
    ['IT','No','Partial','Platform improvement'],
    ['IT','No','Covered','Platform improvement'],
    ['Shared','No','Covered','Platform improvement'],
    ['Employee','No','IT review','Platform improvement'],
    ['Employee','Yes','Covered','Verify'],
    ['Employee','Unknown','Covered','Verify'],
    ['Unclear','No','Partial','Verify'],
    ['IT','No','Conflict','Verify'],
    ['Employee','No','Verify','Verify'],
    ['Employee','No','Private information','Verify']
  ]) {
    const [label,next] = ranking.route(actor,flag,coverage);
    assert.equal(label,category,[actor,flag,coverage].join('/'));
    assert.doesNotMatch(next,/Private information|https?:|pageId=/);
  }
});

test('matches shared Python examples, with one rank per group and independent evidence', () => {
  const current = fixtures.map((f, i) => ticket(i + 1, f));
  const {rows, recommendations} = build(current);
  assert.equal(rows.length, current.length);
  assert.equal(recommendations.length, 2);
  assert.deepEqual(rows.map(r => r[8]), ['1', '1', '1', '2', '2', '', '', '']);
  for (const [i, fix] of fixtures.entries()) {
    const label = rows.find(row => row[0] === current[i].key)[2];
    assert.equal(Boolean(label), Boolean(fix.cluster));
    if (!label) continue;
    assert.deepEqual(rows.filter(r => r[2] === label).map(r => r[0]),
      current.filter(c => c.cluster === fix.cluster).map(c => c.key));
  }
});

test('uses distinct local dates across DST and keeps historical key membership separate', () => {
  const early = ticket(1, {resolved:'2030-02-11T00:00:00-05:00'});
  const old = ticket(2, {resolved:'2030-02-10T23:59:59-05:00'});
  const now = ticket(3);
  const history = [early, old, early, {key:'LAB-4'}];
  const {rows, recommendations} = build([now, now, ticket(4), early], {history});
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].slice(0, 2), [now.key, now.resolved]);
  assert.deepEqual(rows[0].slice(3, 15), [now.problem, now.solution, now.analystLink, now.employeeLink,
    'Yes', '1', 'No recorded recommendation', '1', '2', 'Employee', 'No', 'Unknown']);
  assert.deepEqual(recommendations.map(c => c.key), [now.key]);
  assert.equal(build([], {history}).rows.length, 0);
});

test('first-time suggestions precede high-volume returners, and unranked tickets stay visible', () => {
  const returning = {problem:'Old projector', solution:'Restart the projector.', actor:'IT'};
  const previous = ticket(99, {...returning, resolved:'2029-01-01T12:00:00-05:00', groupId:'LAB-70'});
  const current = [ticket(1, returning), ticket(2, returning), ticket(3, returning)];
  for (let i = 0; i < 5; i++) {
    const fix = {problem:'Problem ' + i, solution:'Restart the queue.', explicit:i === 4};
    current.push(ticket(10 + i * 2, fix), ticket(11 + i * 2, fix));
  }
  const result = build(current, {recommendations:[previous]});
  assert.equal(result.rows.length, 13);
  assert.equal(result.recommendations.length, 5);
  assert.equal(result.rows[0][3], 'Problem 4'); // descriptive confirmations break count ties
  for (const row of result.rows.slice(-3))
    assert.deepEqual(row.slice(8, 13), ['', 'Returning', '3', '3', 'IT']);
  const reranked = build(current.slice(0, -2), {recommendations:[previous]});
  assert.equal(reranked.recommendations[4].groupId, 'LAB-70');
  assert.deepEqual(reranked.rows.at(-1).slice(8, 10), ['5', 'Returning']);
});

test('matches a previously recommended fix despite changed members, phrasing and label', () => {
  const original = {key:'LAB-98', ...fixtures[0], group:'Unrelated display label', recommendedWeek:'2030-01-07'};
  const result = build([ticket(1, fixtures[1]), ticket(2, fixtures[2])], {recommendations:[original]});
  assert.equal(result.rows[0][9], 'Returning');
  assert.equal(result.recommendations[0].groupId, original.key);
});

test('a historical bridge cannot give separate fixes the same identity or group label', () => {
  const old = {key:'LAB-93', actor:'Employee', problem:'Nimbus alerts are missing',
    solution:'Open Nimbus settings. Enable desktop alerts.'};
  const first = {solution:'Open Nimbus settings. Enable red desktop alerts.'};
  const second = {solution:'Open Nimbus settings. Enable blue desktop alerts.'};
  const current = [ticket(1,first),ticket(2,first),ticket(3,second),ticket(4,second)];
  const result = build(current, {recommendations:[old]});
  assert.equal(result.recommendations.length, 2);
  assert.equal(new Set(result.recommendations.map(r => r.groupId)).size, 2);
  assert.equal(new Set(result.rows.map(row => row[2])).size, 2);
  assert.ok(result.rows.every(row => row[9] === 'No recorded recommendation'));
});

test('cleared holds count by resolution date; old fixes cannot take a slot', () => {
  const withinWindow = ticket(1, {late:true, resolved:'2030-02-20T09:30:00-05:00'});
  const beyondWindow = ticket(2, {late:true, resolved:'2030-01-22T09:30:00-05:00'});
  const pending = build([withinWindow, beyondWindow]);
  assert.deepEqual(pending.recommendations, []);
  assert.deepEqual(pending.rows.map(r => [r[1], r[8], r[10], r[11]]), [
    [withinWindow.resolved, 'Late addition', '0', '1'], [beyondWindow.resolved, 'Late addition', '0', '0']
  ]);
  const released = build([withinWindow, beyondWindow, ticket(3)]);
  assert.equal(released.recommendations.length, 1);
  assert.deepEqual(released.rows.map(row => [row[8], row[10], row[11]]),
    [['1','1','2'], ['1','1','2'], ['Late addition','0','0']]);
  assert.equal(released.recommendations[0].key, 'LAB-3');
  assert.equal(build([withinWindow], {history:[withinWindow]}).rows.length, 0);
  const returning = build([withinWindow, beyondWindow, ticket(3)], {recommendations:[ticket(20)]});
  assert.equal(returning.recommendations[0].groupId, 'LAB-20');
  assert.deepEqual(returning.rows.at(-1).slice(8,12), ['Late addition','Returning','0','0']);
});

test('matches only compatible actors, roles, platforms, settings and prerequisites', () => {
  const pairs = [
    [{actor:'IT'}, {actor:'Employee'}],
    [{conditions:'After manager approval'}, {conditions:'Before manager approval'}],
    [{solution:'Add a member in Shared drives. Select Manage members and select Viewer.'},
      {solution:'Add a member in Shared drives. Select Manage members and select Editor.'}],
    [{solution:'Enable Nimbus alerts on macOS.'}, {solution:'Enable Nimbus alerts on Windows.'}],
    [{solution:'Set Nimbus delay to 10 seconds.'}, {solution:'Set Nimbus delay to 30 seconds.'}],
    [{solution:'Turn off Nimbus alerts.'}, {solution:'Turn on Nimbus alerts.'}],
    [{problem:'Microphone does not work'}, {problem:'Printer needs a driver'}]
  ];
  for (const [a, b] of pairs)
    assert.deepEqual(build([ticket(1,a), ticket(2,b)]).recommendations, [], JSON.stringify([a,b]));
});

test('opposite settings mid-sentence cannot confer recurrence or recommendation history', () => {
  const setting = value => 'Set the Nimbus alert toggle to ' + value + ' in Settings.';
  for (const [oldValue, newValue] of [['off','on'], ['on','off']]) {
    const prior = ticket(9, {solution:setting(oldValue), resolved:'2030-02-28'});
    const past = {history:[prior], recommendations:[prior]};
    const fresh = ticket(1, {solution:setting(newValue)});
    const result = build([fresh], past);
    assert.equal(result.rows[0][2], '');
    assert.deepEqual(result.rows[0].slice(8,12), ['', 'No recorded recommendation', '1', '1']);
    assert.deepEqual(result.recommendations, []);

    const repeat = ticket(2, {solution:setting(oldValue.toUpperCase())});
    assert.deepEqual(build([repeat], past).rows[0].slice(8,12), ['1', 'Returning', '1', '2']);
    assert.deepEqual(build([fresh, repeat]).recommendations, []);
  }
});

test('an earlier paraphrase counts once without republishing its key', () => {
  const pairs = [
    ['Restart the Nimbus app.', 'Reboot Nimbus application.'],
    ['Open Nimbus on the desktop.', 'Open Nimbus from the desktop.'],
    ['Open Nimbus preferences and enable alerts.', 'Launch the Nimbus settings. Turn on alerts.'],
    ['I granted you access to Nimbus.', 'Nimbus access has been granted.', 'IT'],
    ['We granted Nimbus admin access.', 'Granted you access to Nimbus administrator.', 'IT']
  ];
  for (const [solution, prior, actor = 'Employee'] of pairs) {
    const historical = ticket(9, {solution:prior, actor, resolved:'2030-02-19'});
    const c = ticket(1, {solution, actor});
    const {rows} = build([c, historical], {history:[historical, historical]});
    assert.equal(rows.length, 1);
    assert.equal(rows[0][8], '1', solution);
    assert.deepEqual(rows[0].slice(10,12), ['1','2']);
  }
});

test('group a shared desktop sign-in workflow without pooling all office problems', () => {
  const excel = ticket(1, {problem:'Excel activation', conditions:'If Excel prompts you to sign in',
    solution:'If Excel prompts you to sign in, enter your company Microsoft 365 username.'});
  const word = ticket(2, {problem:'Word activation', solution:'Open Word. When prompted, sign in using your work Microsoft 365 username.'});
  const others = [
    {actor:'IT'}, {actor:'Shared'}, {conditions:'After security approval'},
    {solution:'Open Word and sign in to your personal account.'},
    {solution:'Restart the computer and try opening Word again.'},
    {solution:'Sign in to Microsoft using your email address.'},
    {solution:word.solution + ' Reset your password.'},
    {solution:word.solution + ' Run the license repair.'}
  ].map((delta,i)=>({...word,...delta,key:'LAB-'+(10+i)}));
  const result = build([excel, word, ...others]);
  assert.equal(result.recommendations.length, 1);
  assert.deepEqual(result.rows.filter(r => r[8]).map(r=>r[0]), ['LAB-1','LAB-2']);
  assert.equal(result.rows[0][11], '2');
});

test('reject matching generic wording across products, roles, directions and prerequisites', () => {
  const pairs = [
    [{problem:'Gmail alerts missing'}, {problem:'Outlook alerts missing'}],
    [{problem:'Access on Windows'}, {problem:'Access on macOS'}],
    [{conditions:'After IT approval'}, {conditions:'After approval'}],
    [{conditions:'If using VPN and SSO'}, {conditions:'If using VPN or SSO'}],
    [{solution:'Set Nimbus desktop notifications on.'}, {solution:'Set Nimbus desktop notifications off.'}],
    [{solution:'I granted Nimbus access.'}, {solution:'We granted Harbor access.'}],
    [{problem:'Nimbus login',actor:'IT',solution:'I granted access to the app.'},
      {problem:'Harbor login',actor:'IT',solution:'Access to the app was granted.'}],
    ...[['Manager','Content manager'],['Viewer to Editor','Editor to Viewer'],['Reader','Commenter']]
      .map(roles => roles.map(role => ({solution:'Open Shared drives. Select Manage members. Add a member with ' + role + ' role.'})))
  ];
  for (const [a,b] of pairs)
    assert.equal(build([ticket(1,a), ticket(2,b)]).recommendations.length, 0, JSON.stringify([a,b]));
});

test('managed catalog installs require the same target and service', () => {
  const fix = {problem:'Nimbus desktop missing',
    solution:'Open Self Service+. Find Nimbus and select Install.', conditions:'Once open'};
  const earlier = ticket(9, {problem:'Missing Nimbus',
    solution:'Reinstall using Self Service+, searching for Nimbus and selecting Install.', resolved:'2030-02-28'});
  const {rows} = build([ticket(1,fix)], {history:[earlier]});
  assert.equal(rows[0][11], '2');
  const edition = name => ({...fix,solution:fix.solution.replace('Find Nimbus','Find Nimbus ' + name)});
  assert.equal(build([ticket(1,edition('Pro')), ticket(2,edition('Lite'))]).recommendations.length, 0);
  assert.equal(build([ticket(1,edition('title in the list'))], {history:[earlier]}).rows[0][11], '2');
  for (const delta of [
    {problem:'Harbor missing', solution:'Open Self Service+. Find Harbor and select Install.'},
    {solution:'Open the vendor website. Find Nimbus and select Install.'},
    {solution:'Open Self Service+. Find Nimbus. Go to the vendor website to install.'},
    {solution:fix.solution + ' Disable automatic updates.'},
    {solution:fix.solution + ' Run repair.'},
    {solution:fix.solution + ' Remove the old license.'}, {conditions:'After IT approval'}
  ]) assert.equal(build([ticket(1,{...fix,...delta})], {history:[earlier]}).rows[0][11], '1');
});

test('assigning an Okta tile is distinct from opening it or changing permissions', () => {
  const earlier = ticket(8,{problem:'Missing entry', actor:'IT', resolved:'2030-02-20',
    solution:'I added the Nimbus Okta tile to your dashboard.'});
  const now = {problem:'Nimbus access', actor:'IT', solution:'The Nimbus Okta tile was assigned to your account.'};
  const rows = build([ticket(1,now)],{history:[earlier]}).rows;
  assert.equal(rows[0][11], '2');
  for (const delta of [{actor:'Employee'}, {solution:'Open the Nimbus tile on Okta.'},
    {solution:now.solution + ' I enabled the account.'},
    {solution:now.solution + ' I granted the Editor role.'}, {conditions:'After approval'}]) {
    assert.equal(build([ticket(1,{...now,...delta})],{history:[earlier]}).rows[0][11], '1');
  }
});

test('reordering inputs cannot change ranks, labels or recommendation identities', () => {
  const prior = [ticket(88, fixtures[0]), ticket(89, fixtures[1])];
  const old = (id, fix) => ticket(id, {...fix, resolved:'2030-02-20T16:00:00-05:00'});
  const history = [old(1, fixtures[6]), old(2, fixtures[0])];
  const current = [ticket(3, fixtures[7]), ticket(4, fixtures[1]), ticket(5, fixtures[4])];
  const snapshot = JSON.stringify({prior,history,current});
  const first = build(current, {history, recommendations:prior});
  assert.equal(JSON.stringify({prior,history,current}), snapshot);
  assert.deepEqual(build(current.reverse(), {history:history.reverse(), recommendations:prior.reverse()}), first);
  assert.deepEqual(first.rows.map(r => r[9]), ['No recorded recommendation','Returning','No recorded recommendation']);
});

test('coverage uses an unambiguous HTTPS hint and retains each actor and image flag', () => {
  const entry = {title:'Nimbus settings', url:'https://docs.example.org/nimbus', keywords:'Nimbus,desktop alerts'};
  const current = [ticket(1, {actor:'IT', screenshot:'Yes'}),ticket(2,{actor:'IT'})];
  const {rows} = build(current,{coverage:[entry]});
  assert.deepEqual(rows[0].slice(12,15), ['IT','Yes',entry.url]);
  assert.match(rows[0][15], /writing/);
  assert.match(rows[1][15], /guidance/);
  for (const coverage of [[{...entry,url:'javascript:alert(1)'}], [{...entry,keywords:'nimbus,Nimbus'}],
    [entry,{...entry,url:'https://docs.example.org/also'}]])
    assert.equal(build(current,{coverage}).rows[0][14], 'Unknown');
});

test('invalid evidence, malformed intervals, silent date drift and conflicting duplicates fail closed', () => {
  assert.throws(() => build([ticket(1,{analystLink:''})]), /evidence/);
  assert.throws(() => build([ticket(1,{resolved:'2030-03-03'})]), /outside/);
  assert.throws(() => build([ticket(1,{resolved:'2030-03-11',late:true})]), /outside/);
  assert.throws(() => build([],{week:{start:'2030-03-05',end:'2030-03-11'}}), /week/);
  assert.throws(() => build([ticket(1),ticket(1,{actor:'IT'})]), /duplicate/);
});
