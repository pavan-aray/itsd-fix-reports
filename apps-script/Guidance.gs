// Optional, reviewer-approved sources. No ticket content is sent to either.
var WeeklyGuidance = (function () {
  'use strict';

  function check(ok) {
    if (!ok) throw Error('Incomplete guidance source.');
  }

  // Take only the opaque cursor. Never send credentials to a returned URL.
  function cursor(headers, data, endpoints) {
    const header = headers[Object.keys(headers).find(k => k.toLowerCase() === 'link')] || '';
    const next = header.match(/<([^>]+)>\s*;\s*rel="?next"?/i);
    check(next || !/\bnext\b/i.test(header));
    const links = [next && next[1], data._links && data._links.next].filter(v => v != null);
    const tokens = links.map(link => {
      const path = link.split('?')[0];
      const match = link.match(/[?&]cursor=([^&#]+)/);
      check(endpoints.includes(path) && match && match[1].length <= 1500);
      return decodeURIComponent(match[1]);
    });
    check(new Set(tokens).size <= 1);
    return tokens[0] || '';
  }

  // The standalone full review consumes bodies only in the current invocation.
  // Keep the title-only reader compatible with existing deployments.
  function confluence(cfg, visit, deadline) {
    const site = cfg.site.replace(/\/$/, ''), token = cfg.confluenceToken || cfg.token;
    check(/^https:\/\/[a-z0-9][a-z0-9-]*\.atlassian\.net$/.test(site) &&
      (!cfg.cloudId || /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(cfg.cloudId)) &&
      cfg.email && token && /^[1-9]\d*$/.test(cfg.spaceId));
    const base = cfg.cloudId ? 'https://api.atlassian.com/ex/confluence/' + cfg.cloudId : site;
    const path = '/wiki/api/v2/spaces/' + cfg.spaceId + '/pages';
    const size = visit ? 25 : 100;
    const url = base + path + '?status=current&limit=' + size + (visit ? '&body-format=storage' : '');
    const options = {
      method: 'get', followRedirects: false, muteHttpExceptions: true,
      headers: {Accept: 'application/json', Authorization: 'Basic ' + Utilities.base64Encode(cfg.email + ':' + token)}
    };
    const items = [], ids = new Set(), seen = new Set();
    let after = '';
    for (let i = 0; i < (visit ? 100 : 5); i++) {
      if (visit) check(Date.now() < deadline);
      const response = UrlFetchApp.fetch(url + (after ? '&cursor=' + encodeURIComponent(after) : ''), options);
      check(response.getResponseCode() === 200);
      const data = JSON.parse(response.getContentText());
      check(Array.isArray(data.results) && data.results.length <= size);
      if (visit) check(data.results.length > 0);
      for (const page of data.results) {
        check(page.status === 'current' && String(page.spaceId) === String(cfg.spaceId) &&
          /^[1-9]\d*$/.test(page.id) && !ids.has(String(page.id)) &&
          typeof page.title === 'string' && page.title.trim() && page.title.length <= 512);
        ids.add(String(page.id));
        const title = page.title.trim();
        const link = site + '/wiki/pages/viewpage.action?pageId=' + page.id;
        if (visit) {
          check(ids.size <= 2000 && page.version && Number.isSafeInteger(page.version.number) &&
            page.version.number > 0 && page.body && page.body.storage &&
            typeof page.body.storage.value === 'string');
          visit({id: String(page.id), title, url: link, version:page.version.number, html:page.body.storage.value});
        } else {
          const words = (title.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])
            .filter(w => w.length > 2 && !/^(?:the|and|for|how|you|your|with|from|this|that|are|can|using|use|guide|help)$/.test(w));
          items.push({title, url:link, keywords: [...new Set(words)].join(',')});
        }
      }
      after = cursor(response.getHeaders(), data, [path, path.slice(5), site + path, base + path]);
      if (!after) return items;
      check(!seen.has(after) && data.results.length);
      seen.add(after);
    }
    throw Error('Guidance page limit reached.');
  }

  function faq(cfg) {
    check(typeof cfg.faqId === 'string' && /^[\w-]+$/.test(cfg.faqId) &&
      cfg.faqId !== cfg.privateId && cfg.faqId !== cfg.targetId &&
      typeof cfg.faqTab === 'string' && cfg.faqTab.trim());
    const sheet = SpreadsheetApp.openById(cfg.faqId).getSheetByName(cfg.faqTab);
    check(sheet && sheet.getName() === cfg.faqTab);
    const count = sheet.getLastRow();
    check(count >= 1 && count <= 501);
    const range = sheet.getRange(1, 1, count, 3);
    const rows = range.getValues();
    check(rows.length === count && sheet.getLastRow() === count && !range.getFormulas().some(r => r.some(Boolean)));
    check(JSON.stringify(rows.shift()) === '["Title","URL","Keywords"]');
    return rows.filter(row => row.some(x => x !== '')).map(row => {
      check(row.length === 3 && row.every(x => typeof x === 'string' && x.trim() && x.length <= 1024));
      const [title, url, keywords] = row.map(x => x.trim());
      check(/^https:\/\/[a-z0-9.-]+(?:[/?#][^\s\\]*)?$/i.test(url));
      return {title, url, keywords};
    });
  }

  function read(cfg) {
    const items = [];
    function load(enabled, readAll) {
      if (!enabled) return 'off';
      try {
        const rows = readAll(cfg);
        items.push(...rows);
        return 'loaded';
      } catch (_) {
        // No partial sources or third-party exception text in the draft.
        return 'skipped';
      }
    }
    const space = load(cfg.spaceId, confluence);
    const sheet = load(cfg.faqId || cfg.faqTab, faq);
    return {items, status: 'Confluence ' + space + ' · FAQ ' + sheet};
  }

  return {read, confluence};
})();
