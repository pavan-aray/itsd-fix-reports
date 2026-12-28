const {test} = require('node:test');
const assert = require('node:assert/strict');
const KBSheet = require('../connectors/kb-sheet.cjs');

function options() {
  const rows = ['Covered','Partial','IT review','Verify','Conflict','No match'].map((classification,i) => ({
    row:15+i, rank:i<2?'1':'', actor:i===2?'IT':'Employee', topic:'Nimbus preferences',
    classification, reason:'Review the documented settings.',
    article:i===5?null:{title:'Nimbus guide',url:'https://kb.example.invalid/pages/abc'},
    action:'Confirm the steps on a test device.'
  }));
  return {
    week:'2030-12-30', sheetId:123, title:'KB review',
    source:{spreadsheetId:'sample_catalog-123',sheetId:2,label:'Intake'},
    report:{rows,counts:{Covered:1},stats:{pages:12,indexedPages:11,sections:28,total:14,unreadable:2,skippedPages:1}}
  };
}

test('creates only the requested new review tab with literal typed cells and explicit links', () => {
  const input = options(), snapshot = structuredClone(input);
  const {requests,values,links} = KBSheet.plan(input);
  assert.deepEqual(input,snapshot);
  assert.deepEqual(requests[0].addSheet.properties,{
    sheetId:123,title:'KB review',gridProperties:{rowCount:9,columnCount:7,frozenRowCount:3}
  });
  assert.equal(values.length,9);
  assert.match(values[0][0],/Dec 30, 2030–Jan 5, 2031/);
  assert.match(values[0][0],/6 fixes.*1 covered.*1 partial.*1 it review.*1 verify.*1 conflict.*1 no match/i);
  assert.match(values[1][0],/11 of 14.*28 sections.*FAQ.*Dottie retrieval.*untested/);
  assert.equal(values[2][0],'Intake row');
  assert.equal(values[3][0],'15');
  assert.equal(values[3][1],'Rank 1 · Nimbus preferences');
  assert.equal(values[8][5],'No article selected');
  assert.equal(links[3][0],'https://docs.google.com/spreadsheets/d/sample_catalog-123/edit#gid=2&range=A15:P15');
  assert.equal(links[3][5], input.report.rows[0].article.url);
  assert.equal(links[8][5],'');
  assert.equal(links.flat().filter(Boolean).length,11);
  const cells = requests[1].updateCells;
  assert.equal(cells.rows.length,values.length);
  assert.deepEqual(cells.range,{sheetId:123,startRowIndex:0,endRowIndex:9,startColumnIndex:0,endColumnIndex:7});
  cells.rows.forEach(({values:row},i) => {
    assert.equal(row.length,7);
    row.forEach(({userEnteredValue,userEnteredFormat:style},j) => {
      assert.deepEqual(userEnteredValue,{stringValue:values[i][j]});
      assert.equal(style.textFormat.link?.uri||'',links[i][j]);
      assert.equal(style.textFormat.fontFamily,'Arial');
      assert.equal(style.textFormat.fontSize,10);
      assert.equal(style.wrapStrategy,'WRAP');
    });
  });
  assert.equal(new Set(cells.rows.slice(3).map(r=>JSON.stringify(r.values[3].userEnteredFormat.backgroundColorStyle))).size,6);
  for (const [i,r] of requests.entries()) {
    assert.equal(Object.keys(r).length,1);
    if (i===0) continue;
    const {range} = Object.values(r)[0];
    assert.equal(range.sheetId,input.sheetId);
    if (r.mergeCells) assert.ok(range.endRowIndex<=2 && range.endRowIndex===range.startRowIndex+1);
  }
});

test('supports dated tabs, owner-only draft links and long descriptions without stale heights', () => {
  const input = options();
  input.title = 'KB review ' + input.week;
  input.source.label = 'Draft';
  input.source.sheetId = 0;
  input.report.rows[0].reason = 'Review the complete steps carefully. '.repeat(9);
  const {requests,values,links} = KBSheet.plan(input);
  assert.equal(values[2][0],'Draft row');
  assert.match(links[3][0],/#gid=0&range=A15:P15$/);
  const heights = [];
  for (const {updateDimensionProperties:size} of requests) {
    if (size?.range.dimension==='ROWS') {
      for (let n=size.range.startIndex;n<size.range.endIndex;n++) heights[n]=size.properties.pixelSize;
    }
  }
  assert.equal(heights.length,values.length);
  assert.ok(heights[3]>heights[4]);
  assert.ok(heights.every(h=>h>=42));
});

test('an empty report has an unfrozen row available with no fabricated fixes', () => {
  const input = options();
  input.report.rows=[];
  input.report.counts={};
  const {requests,values,links} = KBSheet.plan(input);
  assert.equal(requests[0].addSheet.properties.gridProperties.rowCount,4);
  assert.match(values[0][0],/0 fixes/);
  assert.equal(values.length,3);
  assert.ok(links.flat().every(v=>!v));
});

test('rejects untrusted fields, bad totals, duplicate source rows and invalid dates', () => {
  for (const change of [
    x=>x.week='2030-12-31', x=>x.week='2030-02-30', x=>x.title='Weekly intake',
    x=>x.source.spreadsheetId='sample#gid=1', x=>x.source.sheetId=-3,
    x=>x.report.stats.unreadable=0, x=>x.report.counts.Covered=17,
    x=>x.report.rows[1].row=x.report.rows[0].row, x=>x.report.rows[0].rank='6',
    x=>x.report.rows[0].actor='Unknown', x=>x.report.rows[0].classification='Verified',
    x=>x.report.rows[0].article.url='https://kb.example.invalid@other.invalid/path',
    x=>x.report.rows[0].article.url='javascript:alert(1)', x=>x.report.rows[0].article.title='=UNKNOWN()',
    x=>x.report.rows[0].reason='See https://example.invalid', x=>x.report.rows[0].action=' @DANGEROUS()'
  ]) {
    const input = options();
    change(input);
    assert.throws(()=>KBSheet.plan(input),/^Error: Invalid KB review input\.$/);
  }
});
