'use strict';

// Pure request builder for a new private tab. The host verifies ownership,
// destination, title availability and the approval before submitting a batch.
const KBSheet = (() => {
  const widths = [88,190,98,110,320,225,310];
  const fills = new Map([
    ['Covered','e2f1e6'], ['Partial','fff1d3'], ['IT review','e5edf8'],
    ['Verify','f0ecf9'], ['Conflict','fbe4df'], ['No match','edf0f2']
  ]);
  const check = ok => { if (!ok) throw Error('Invalid KB review input.'); };
  const validId = n => Number.isInteger(n) && n >= 0 && n <= 2147483647;

  function field(value) {
    check(typeof value === 'string' && value.trim() && value.length <= 512 &&
      !/^\s*[=+@-]|[\x00-\x1f\x7f]|\b(?:ITSD|ITSCS)-\d+\b|https?:\/\/|\S+@\S+\.\S+/i.test(value));
    return value.trim();
  }

  function articleLink(url) {
    // Article targets must come from the approved catalog. Never generate a
    // spreadsheet formula or a destination from the issue or the passage.
    check(typeof url === 'string' && url.length <= 2048 &&
      /^https:\/\/[a-z0-9][a-z0-9.-]*\/[^\s\\<>"\x00-\x1f\x7f]*$/i.test(url) &&
      !/%0[ad]|%(?![a-f0-9]{2})|\b(?:ITSD|ITSCS)-\d+\b/i.test(url));
    return url;
  }

  function period(week) {
    check(typeof week === 'string' && /^\d{4}-\d\d-\d\d$/.test(week));
    const monday = new Date(week + 'T00:00:00Z');
    check(monday.getUTCDay() === 1 && monday.toISOString().slice(0,10) === week);
    const sunday = new Date(monday.getTime() + 6 * 86400000);
    const month = date => 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')[date.getUTCMonth()];
    const first = month(monday) + ' ' + monday.getUTCDate() +
      (monday.getUTCFullYear() !== sunday.getUTCFullYear() ? ', ' + monday.getUTCFullYear() : '');
    return first + '–' + (month(monday) !== month(sunday) ? month(sunday) + ' ' : '') +
      sunday.getUTCDate() + ', ' + sunday.getUTCFullYear();
  }

  function color(hex) {
    const [red,green,blue] = hex.match(/../g).map(x => parseInt(x,16) / 255);
    return {rgbColor:{red,green,blue}};
  }

  function format(i, j, link, label) {
    const header = i < 3, status = !header && j === 3;
    const fill = header ? (i === 1 ? 'f8f9fa' : 'edf0f2') : status ? fills.get(label) : 'ffffff';
    return {
      backgroundColorStyle:color(fill), verticalAlignment:'MIDDLE', wrapStrategy:'WRAP',
      horizontalAlignment:i >= 2 && [0,2,3].includes(j) ? 'CENTER' : 'LEFT',
      padding:{left:8,right:8,top:5,bottom:5},
      textFormat:{
        fontFamily:'Arial',fontSize:10,bold:i === 0 || i === 2 || status,
        foregroundColorStyle:color(link ? '1b548f' : '202124'),
        ...(link ? {link:{uri:link},underline:true} : {})
      }
    };
  }

  function rowHeight(row) {
    // Budget room for word boundaries, including unbroken article titles.
    let lines = 3;
    row.forEach((value,j) => {
      const room = Math.floor((widths[j] - 16) / 7);
      let n = 1, used = 0;
      for (const word of value.split(/\s+/)) {
        if (used && used + word.length + 1 > room) { n++; used = 0; }
        used += (used ? 1 : 0) + word.length;
        while (used > room) { n++; used -= room; }
      }
      lines = Math.max(lines,n);
    });
    return lines * 18 + 16;
  }

  function plan({report,sheetId,title,week,source} = {}) {
    const dates = period(week);
    check(validId(sheetId) && (title === 'KB review' || title === 'KB review ' + week));
    check(source && ['Intake','Draft'].includes(source.label) && validId(source.sheetId) &&
      typeof source.spreadsheetId === 'string' && /^[\w-]{1,160}$/.test(source.spreadsheetId));
    check(report && Array.isArray(report.rows) && report.rows.length <= 1000 && report.stats);
    const {pages,indexedPages,sections,total,skippedPages,unreadable} = report.stats;
    check([pages,indexedPages,sections,total,skippedPages,unreadable].every(n => Number.isSafeInteger(n) && n >= 0) &&
      indexedPages + skippedPages === pages && pages + unreadable === total && sections >= indexedPages);
    const counts = new Map([...fills.keys()].map(label => [label,0])), seen = new Set();
    const sourceUrl = 'https://docs.google.com/spreadsheets/d/' + source.spreadsheetId + '/edit#gid=' + source.sheetId;
    const values = [], links = [];
    const blank = () => Array(widths.length).fill('');
    function push(row, targets = blank()) {
      values.push(row);
      links.push(targets);
    }
    push(blank());
    push(blank());
    push([source.label + ' row','Fix','Who acted','KB coverage','What the KB covers','Article','Next action']);
    for (const item of report.rows) {
      check(item && Number.isSafeInteger(item.row) && item.row >= 2 && !seen.has(item.row));
      seen.add(item.row);
      const {row,rank,actor,topic,classification,reason,article,action} = item;
      check(['IT','Employee','Shared','Unclear'].includes(actor) && fills.has(classification) &&
        typeof rank === 'string' && /^(?:[1-5])?$/.test(rank));
      counts.set(classification,counts.get(classification) + 1);
      const targets = blank();
      targets[0] = sourceUrl + '&range=A' + row + ':P' + row;
      check(article === null || (article && typeof article === 'object'));
      if (article) targets[5] = articleLink(article.url);
      push([String(row),(rank ? 'Rank ' + rank + ' · ' : '') + field(topic),actor,classification,
        field(reason),article ? field(article.title) : 'No article selected',field(action)], targets);
    }
    const totals = [];
    for (const [label,n] of counts) {
      if (report.counts && report.counts[label] !== undefined) check(report.counts[label] === n);
      if (n) totals.push(n + ' ' + (label === 'IT review' ? label : label.toLowerCase()));
    }
    values[0][0] = ['KB review',dates,report.rows.length + (report.rows.length === 1 ? ' fix' : ' fixes'),
      ...totals].join('   ·   ');
    values[1][0] = 'Confluence only. Indexed ' + indexedPages + ' of ' + total + ' visible pages in ' +
      sections + ' sections. FAQ coverage and Dottie retrieval are untested. Select a row number or article to review the source.';

    const height = values.length, width = widths.length;
    const range = (first,last) => ({sheetId,startRowIndex:first,endRowIndex:last,startColumnIndex:0,endColumnIndex:width});
    const requests = [
      {addSheet:{properties:{sheetId,title,gridProperties:{rowCount:Math.max(4,height),columnCount:width,frozenRowCount:3}}}},
      {updateCells:{range:range(0,height),fields:'userEnteredValue,userEnteredFormat',
        rows:values.map((row,i) => ({values:row.map((s,j) => ({
          userEnteredValue:{stringValue:s},userEnteredFormat:format(i,j,links[i][j],s)
        }))}))}},
      {mergeCells:{range:range(0,1),mergeType:'MERGE_ALL'}},
      {mergeCells:{range:range(1,2),mergeType:'MERGE_ALL'}}
    ];
    function sizes(dimension, pixels) {
      for (let startIndex = 0; startIndex < pixels.length;) {
        const pixelSize = pixels[startIndex];
        let endIndex = startIndex + 1;
        while (pixels[endIndex] === pixelSize) endIndex++;
        requests.push({updateDimensionProperties:{
          range:{sheetId,dimension,startIndex,endIndex},properties:{pixelSize},fields:'pixelSize'
        }});
        startIndex = endIndex;
      }
    }
    sizes('COLUMNS',widths);
    sizes('ROWS',[42,50,46,...values.slice(3).map(rowHeight)]);
    return {requests,values,links};
  }

  return {plan};
})();

if (typeof module !== 'undefined' && module.exports) module.exports = KBSheet;
