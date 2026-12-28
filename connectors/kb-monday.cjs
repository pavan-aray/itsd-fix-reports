'use strict';

// A handle is valid in one connector invocation only. Its serializable data is
// limited to counts and times. A retry of prepare invalidates the prior handle
// even if the new read fails or an older request finishes out of order.
const KBMonday = (() => {
  let active = new WeakMap();
  const check = ok => { if (!ok) throw Error('Missing or stale Monday KB refresh.'); };

  async function prepare(options) {
    const attempt = new WeakMap();
    active = attempt;
    const {site,space,week,privateId,workdir,exec,search,readPage,
      Daily,Monitor,Catalog,Digest,Index,Review} = options || {};
    const start = new Date(week + 'T00:00:00Z');
    check(typeof Review?.build === 'function' && typeof week === 'string' &&
      start.getUTCDay() === 1 && start.toISOString().slice(0,10) === week &&
      typeof privateId === 'string' && /^[\w-]{1,160}$/.test(privateId));
    const monitor = await Daily.check({site,space,workdir,exec,search,readPage,
      Monitor,Catalog,Digest,forceFull:true});
    try {
      check(active === attempt && monitor.full === true && monitor.fetched === monitor.counts.visible &&
        monitor.reused === 0 && monitor.pending === 0);
      // The HTML digest retains link destinations that are deliberately
      // removed from Markdown. Tie both representations to the same revision.
      const snapshot = await Daily.snapshot({workdir,exec});
      const source = Monitor.sourceKey(site,space,Digest.sha256);
      check(snapshot.initialized && snapshot.source === source && snapshot.revision === monitor.revision &&
        snapshot.lastSuccess === monitor.lastSuccess && snapshot.lastFull === monitor.lastFull);
      const visible = new Map(snapshot.rows.filter(r => r.misses === 0).map(r => [r.key,r]));
      check(visible.size === monitor.counts.visible);
      function matchesVersion({id,title,type,lastModified}, doc) {
        const row = visible.get(Monitor.pageKey(source,id,Digest.sha256));
        const version = doc.metadata?.version;
        return row && type === 'page' && doc.type === type && doc.body.format === 'markdown' &&
          row.title === Digest.sha256(title) && row.modified === lastModified &&
          Number.isSafeInteger(row.version) && row.version >= 1 && version?.number === row.version &&
          typeof version.createdAt === 'string' &&
          Number.isFinite(Date.parse(version.createdAt)) &&
          new Date(version.createdAt).toISOString() === version.createdAt &&
          Math.floor(Date.parse(version.createdAt)/1000) === Math.floor(Date.parse(lastModified)/1000);
      }
      const catalog = await Catalog.collect({site,space,matchesVersion,
        search:Daily.reader(search),readPage:Daily.reader(readPage)});
      check(active === attempt && catalog.complete && catalog.unreadable === 0 &&
        catalog.total === visible.size && catalog.pages.length === visible.size);
      const engine = Index.build(catalog.pages);
      const stats = Object.freeze({...engine.stats,total:catalog.total,unreadable:catalog.unreadable});
      Object.freeze(monitor.counts);
      const prepared = Object.freeze({summary:Object.freeze({monitor:Object.freeze(monitor),stats})});
      // KBReview validates the catalog and calls build. Supply the exact
      // engine already built for those pages before the Jira scan.
      const index = {build(pages) { check(pages === catalog.pages); return engine; }};
      attempt.set(prepared,{site,space,week,privateId,busy:false,
        status:() => Daily.status({workdir,exec}),
        build:rows => Review.build({site,rows,catalog,index})});
      return prepared;
    } catch (_) {
      throw Object.assign(Error('Monday KB catalog unavailable, changed or incomplete.'),{monitor});
    }
  }

  async function use(prepared, config, review) {
    const saved = active.get(prepared);
    const validate = () => check(saved && active.get(prepared) === saved &&
      config.source?.label === 'Draft' && config.privateId === saved.privateId &&
      config.week === saved.week && config.site === saved.site && config.space === saved.space);
    validate();
    check(!saved.busy);
    saved.busy = true;
    // Recheck the ledger after the first draft read. Neither the host nor
    // the caller needs access to raw pages or the index.
    const build = async rows => {
      validate();
      const status = await saved.status();
      validate();
      const {monitor} = prepared.summary;
      check(status.initialized && status.revision === monitor.revision && status.lastSuccess === monitor.lastSuccess &&
        status.pending === 0 && status.lastRun?.status === 'committed' && status.lastRun.full === true &&
        status.lastRun.revision === monitor.revision && status.visible === monitor.counts.visible);
      return saved.build(rows);
    };
    try {
      return await review({build,validate});
    } finally {
      saved.busy = false;
    }
  }

  return {prepare,use,release:prepared => active.delete(prepared)};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KBMonday;
