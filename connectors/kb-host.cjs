'use strict';

// Bind the private job to parsed connector responses. Never read from the
// optional shared source here. It is a verified link target for backfills only.
const KBHost = (() => {
  const check = ok => { if (!ok) throw Error('Private review source or layout changed.'); };
  const range = (name, cells) => "'" + name.replace(/'/g,"''") + "'!" + cells;
  const url = c => c?.hyperlink || c?.effectiveFormat?.textFormat?.link?.uri ||
    c?.userEnteredFormat?.textFormat?.link?.uri || '';
  const literal = c => c?.userEnteredValue?.stringValue ?? '';
  const plain = c => !c?.dataValidation && !c?.chipRuns?.length && !c?.textFormatRuns?.length &&
    (!c?.userEnteredValue || typeof c?.userEnteredValue?.stringValue === 'string');
  const cell_fields = 'userEnteredValue,formattedValue,effectiveValue,dataValidation,chipRuns,' +
    'textFormatRuns,userEnteredFormat,effectiveFormat,hyperlink';

  function connect(cfg, io) {
    const {privateId,owner,privateTitle,draft,source,week,firstRow} = cfg;
    check(owner && privateTitle && draft && draft.title && Array.isArray(draft.headers) &&
      draft.headers.length === 16 && Number.isInteger(draft.count) && draft.count >= 0 && draft.count <= 1000);
    if (source.label === 'Draft') check(firstRow === 2 && source.sheetId === draft.sheetId &&
      source.spreadsheetId === privateId && draft.title !== 'KB review');
    const getMeta = async () => {
      const file = await io.permissions(privateId);
      check(file.id === privateId && file.shared === false && file.permissions?.length === 1 &&
        file.permissions[0].role === 'owner' && file.permissions[0].type === 'user' &&
        file.permissions[0].emailAddress === owner);
      const m = await io.metadata(privateId);
      check(m.spreadsheetId === privateId && m.properties.title === privateTitle && m.modified_time);
      return m;
    };
    async function grid(m, sheetId, title, height, width) {
      const p = m.sheets.find(s => s.properties.sheetId === sheetId)?.properties;
      check(p && p.title === title && !p.hidden && p.gridProperties.columnCount === width &&
        p.gridProperties.rowCount >= height && [7,16].includes(width));
      const address = 'A1:' + (width === 7 ? 'G' : 'P') + height;
      const res = await io.cells({spreadsheet_id:privateId,ranges:[range(title,address)],cell_fields});
      const tab = res.sheets?.[0];
      check(tab?.properties?.sheetId === sheetId && tab.properties.title === title &&
        tab.data?.length === 1 && !tab.data[0].startRow && !tab.data[0].startColumn);
      const raw = tab.data[0].rowData;
      check(Array.isArray(raw) && raw.length <= height);
      const matrix = Array.from({length:height},(_,i) =>
        Array.from({length:width},(_,j) => raw[i]?.values?.[j]));
      check(matrix.every(row => row.every(plain)));
      return matrix;
    }

    async function snapshot() {
      const m = await getMeta(), tabs = m.sheets.map(s => s.properties);
      const tab = tabs.find(t => t.sheetId === draft.sheetId);
      check(tab?.gridProperties.rowCount >= draft.count + 1 && tab.gridProperties.frozenRowCount === 1);
      const height = Math.min(tab.gridProperties.rowCount,draft.count + 2);
      const raw = await grid(m,draft.sheetId,draft.title,height,16);
      check(draft.headers.every((h,i) => h === literal(raw[0][i])) &&
        (!raw[draft.count+1] || raw[draft.count+1].every(c => !literal(c))));
      const rows = raw.slice(1,draft.count+1).map(row => {
        const values = row.map(literal);
        check(values[0] && values[5] && values[6] && values[5] !== values[6] &&
          [5,6].every(j => url(row[j]) === values[j] &&
            values[j].startsWith('https://' + cfg.site + '/browse/' + values[0] + '?focusedCommentId=')));
        return values;
      });
      return {id:m.spreadsheetId,ownerOnly:true,modified:m.modified_time,tabs,week,
        sourceId:source.spreadsheetId,sourceGid:source.sheetId,firstRow,rows};
    }

    async function readTab({sheetId,title,rowCount}) {
      const m = await getMeta(), p = m.sheets.find(t => t.properties.sheetId === sheetId)?.properties;
      const data = await grid(m,sheetId,title,rowCount,7);
      check(p.gridProperties.frozenRowCount === 3);
      const safe = data.every((row,i) => row.every((c,j) => {
        if (i < 2 && j > 0) return !literal(c) && !url(c);
        if (!literal(c)) return false;
        return c.userEnteredFormat?.wrapStrategy === 'WRAP' &&
          (i !== 2 || c.userEnteredFormat?.textFormat?.bold === true);
      }));
      return {safe,values:data.map(r=>r.map(literal)),links:data.map(r=>r.map(url))};
    }

    return {snapshot,readTab,search:io.search,readPage:io.readPage,write:io.write};
  }
  return {connect};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KBHost;
