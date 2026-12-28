'use strict';

// The Monday heartbeat provides the existing Jira scanner as a callback.
// A failed KB phase never prevents a separately verified private draft.
const KBJob = (() => {
  async function run({modules, site, space, week, privateId, workdir, exec, search, readPage, runJira}) {
    let prepared, refresh;
    try {
      try {
        prepared = await modules.Monday.prepare({...modules, site, space, week, privateId,
          workdir, exec, search, readPage});
        refresh = prepared.summary;
      } catch (error) {
        refresh = error?.monitor ? {monitor:error.monitor, incomplete:'catalog'} : {incomplete:'digest'};
      }

      // A rejected or unverified Jira run is never eligible for a KB review.
      const draft = await runJira();
      if (draft?.verified !== true) throw Error('Private Jira draft not verified.');
      if (!prepared) return {refresh, review:{status:'skipped'}};
      try {
        const {config,io} = draft;
        if (config.privateId !== privateId || config.week !== week || config.source?.label !== 'Draft' ||
            config.site !== site || config.space !== space) throw Error('Mismatched draft.');
        const bound = modules.Host.connect(config,io);
        const review = await modules.Weekly.run(config,bound,modules,prepared);
        return {refresh,review};
      } catch (_) {
        // A write may have succeeded even if readback failed. Reconcile it
        // independently. Never repeat Jira or issue another write here.
        return {refresh, review:{status:'unverified'}};
      }
    } finally {
      if (prepared) modules.Monday.release(prepared);
    }
  }
  return {run};
})();
if (typeof module !== 'undefined') module.exports = KBJob;
