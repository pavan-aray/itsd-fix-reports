'use strict';

// Run once after the Jira draft is complete. The host reads the verified 16
// columns and checks the owner. The only write is an atomic NEW private tab.
const KBWeekly = (() => {
  const check = ok => { if (!ok) throw Error('Verify private KB review state.'); };
  const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);

  async function run(config, host, modules, prepared) {
    // A failed or discarded Monday refresh must never silently fall back to
    // collecting live pages after Jira. Keep the standalone backfill path.
    if (arguments.length > 3 || (modules.Monday && config.source?.label === 'Draft')) {
      check(modules.Monday && prepared);
      return modules.Monday.use(prepared,config,session => review(config,host,modules,session));
    }
    return review(config,host,modules);
  }

  async function review(config, host, modules, session) {
    const {Review, Catalog, Index, Sheet} = modules;
    const {week, privateId, site, space, source, firstRow, sheetId} = config;
    check(privateId && source && (source.label === 'Draft' ?
      source.spreadsheetId === privateId : source.label === 'Intake' && source.spreadsheetId !== privateId));
    const title = source.label === 'Draft' ? 'KB review ' + week : 'KB review';
    const inspect = async () => {
      const snap = await host.snapshot();
      check(snap.id === privateId && snap.ownerOnly === true && snap.modified &&
        snap.week === week && snap.firstRow === firstRow &&
        snap.sourceId === source.spreadsheetId && snap.sourceGid === source.sheetId &&
        Array.isArray(snap.rows) && Array.isArray(snap.tabs));
      const matches = snap.tabs.filter(t => t.title === title || t.sheetId === sheetId);
      check(!matches.length || (matches.length === 1 && matches[0].title === title && matches[0].sheetId === sheetId));
      return {...snap,existing:matches.length > 0};
    };
    const start = await inspect();
    const baseline = JSON.stringify(start.rows);
    // Join before the projection. Only fixed booleans may enrich the private
    // display rows. Neither the catalog reader nor the output sees this map.
    const enrich = new Map(), approved = new Set(start.rows.map(row => row[0]));
    for (const item of config.evidence || []) {
      check(item && approved.has(item.key) && !enrich.has(item.key));
      if (item.signals) {
        const allowed = Review.signals('');
        check(Object.entries(item.signals).every(([k,v]) =>
          Object.prototype.hasOwnProperty.call(allowed,k) && typeof v === 'boolean'));
        enrich.set(item.key,item.signals);
      } else {
        check(typeof item.problem === 'string' && typeof item.solution === 'string');
        enrich.set(item.key,Review.signals(item.problem + ' ' + item.solution));
      }
    }
    const inputs = Review.fromDraft(start.rows,firstRow,enrich);
    const report = session ? await session.build(inputs) : Review.build({site,rows:inputs,index:Index,
      catalog:await Catalog.collect({site,space,search:host.search,readPage:host.readPage})});
    const plan = Sheet.plan({report,sheetId,title,week,source});
    const summary = {counts:report.counts,stats:report.stats,fixes:inputs.length,
      links:report.rows.filter(r => r.article).length,sheetId};
    const before = await inspect();
    if (session) session.validate();
    check(before.modified === start.modified && before.existing === start.existing &&
      JSON.stringify(before.rows) === baseline);
    if (!before.existing) {
      // An ambiguous response must not trigger a blind second write.
      try { await host.write({spreadsheet_id:privateId,requests:plan.requests}); }
      catch (_) { /* reconcile the actual tab below */ }
    }
    const after = await inspect();
    check(after.existing && JSON.stringify(after.rows) === baseline);
    const saved = await host.readTab({sheetId,title,rowCount:plan.values.length});
    check(saved && saved.safe === true && equal(plan.values,saved.values) && equal(plan.links,saved.links));
    return {...summary,status:before.existing ? 'unchanged' : 'verified'};
  }

  return {run};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KBWeekly;
