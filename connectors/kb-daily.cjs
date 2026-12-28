'use strict';

// The connector host keeps the live reads in memory. Only the validated
// ledger fields below may cross the PowerShell / Python boundary.
const KBDaily = (() => {
  const CLI = "py -3.12 -B connectors/kb_state.py --db '..\\..\\local-only\\kb-monitor\\state.sqlite3' ";
  const CODES = new Set([
    'invalid_payload','invalid_timestamp','wrong_database','source_mismatch','stale_revision',
    'full_required','duplicate_run','visibility_drop','duplicate_page','count_mismatch',
    'version_rollback','expired','invalid_state','invalid_command','unknown_run','closed_run',
    'incomplete','duplicate_field','usage','storage_error','unknown_revision'
  ]);
  const storageError = code => Object.assign(Error('KB storage request failed.'), {
    code:CODES.has(code) ? code : 'storage_error'
  });
  const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const fields = (v, keys) => object(v) && Reflect.ownKeys(v).length === keys.length &&
    keys.every(k => Object.hasOwn(v,k));
  const digest = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
  const check = valid => { if (!valid) throw storageError('invalid_payload'); };

  // Rebuild from validated primitives. Never stringify a caller's object,
  // which could contain a custom serializer, a getter or additional fields.
  function row(value) {
    check(fields(value,['key','title','body','modified','version']));
    const {key,title,body,modified,version} = value;
    check([key,title,body].every(digest) && Number.isSafeInteger(version) && version >= 1);
    check(typeof modified === 'string' && modified.length === 24 && !modified.startsWith('0000') &&
      Number.isFinite(Date.parse(modified)) && new Date(modified).toISOString() === modified);
    return {key,title,body,modified,version};
  }

  function commandLine(command, payload, run) {
    if (command === 'events') {
      check(fields(payload,['revision']));
      const {revision} = payload;
      check(Number.isSafeInteger(revision) && revision > 0);
      return CLI + command + " '" + JSON.stringify({revision}) + "'";
    }
    if (command === 'snapshot' || command === 'status') {
      check(payload === undefined);
      return CLI + command;
    }
    check(run && payload?.run === run);
    const data = {run};
    if (command === 'begin') {
      check(fields(payload,['run','source','revision','full','expected']));
      const {source,revision,full,expected} = payload;
      check(digest(source) && Number.isSafeInteger(revision) && revision >= 0 &&
        typeof full === 'boolean' && Number.isSafeInteger(expected) && expected >= 1 && expected <= 2000);
      Object.assign(data,{source,revision,full,expected});
    } else if (command === 'stage') {
      check(fields(payload,['run','rows']));
      const {rows} = payload;
      check(Array.isArray(rows) && rows.length >= 1 && rows.length <= 32);
      data.rows = Array.from({length:rows.length}, (_,i) => row(rows[i]));
    } else check(fields(payload,['run']));
    return CLI + command + " '" + JSON.stringify(data) + "'";
  }

  function ledger({exec,workdir}, run) {
    return async (command,payload) => {
      if (!['status','snapshot','events','begin','stage','commit','fail'].includes(command))
        throw storageError('invalid_command');
      let cmd;
      try { cmd = commandLine(command,payload,run); }
      catch (_) { throw storageError('invalid_payload'); }
      const max_output_tokens = ['snapshot','events'].includes(command) ? 1000000 : 2048;
      // Only commit is replayable. The ledger returns the stored outcome
      // for this same run if the first call succeeded but lost its reply.
      for (let attempt = 0; attempt < (command === 'commit' ? 2 : 1); attempt++) {
        let result, exit;
        try {
          const reply = await exec({cmd,workdir,max_output_tokens});
          exit = reply.exit_code;
          result = JSON.parse(reply.output);
        } catch (_) { continue; }
        if (result?.ok === false) throw storageError(result.error);
        if (exit === 0 && result?.ok === true && (command !== 'commit' ||
            (result.run === run && result.status === 'committed'))) return result;
      }
      throw storageError();
    };
  }

  async function run({site,space,workdir,exec,search,readPage,Monitor,Catalog,Digest,
                      initialize = false,forceFull = false}) {
    let id;
    try {
      const reply = await exec({cmd:"[guid]::NewGuid().ToString('N')",workdir,max_output_tokens:128});
      if (reply.exit_code === 0) id = reply.output.trim();
    } catch (_) { throw storageError(); }
    if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) throw storageError();
    return Monitor.run({site,space,search,readPage,Catalog,Digest,initialize,forceFull,
      state:ledger({exec,workdir},id),run:id});
  }

  function httpStatus(value) {
    for (const v of [value,value?.response,value?.error]) {
      for (const s of [v?.status,v?.statusCode,v?.code]) {
        if (['number','string'].includes(typeof s) && /^[45]\d\d$/.test(s)) return Number(s);
      }
    }
  }

  const incomplete = v => v?.truncated || v?.isTruncated || v?.isError || v?.error ||
    v?.errors?.length || v?.ok === false || v?.success === false || v?.status === 'error';

  function reader(tool) {
    return async args => {
      let status;
      try {
        const reply = await tool(args);
        status = httpStatus(reply);
        const items = Array.isArray(reply?.content) ? reply.content : [];
        const item = items.length === 1 && items[0];
        const text = item?.type === 'text' && typeof item.text === 'string' && item.text;
        if (reply?.isError && text) {
          const match = /^\s*HTTP(?:\/[\d.]+)?\s+([45]\d\d)\b/i.exec(text);
          if (match) status ??= Number(match[1]);
        }
        const value = reply?.structuredContent ?? (text && JSON.parse(text));
        const data = object(value) && Object.hasOwn(value,'data') ? value.data : value;
        status ??= httpStatus(value) ?? httpStatus(data);
        // A wrapper can mark a partial page even when its data looks complete.
        if (!status && object(data) && Object.keys(data).length &&
            !items.some(incomplete) && ![reply,value,data].some(incomplete))
          return data;
      } catch (error) { status ??= httpStatus(error); }
      const error = Error('KB connector read failed.');
      if (status) error.status = status;
      throw error;
    };
  }
  // Scheduled entry point. Pin setup to the separate, explicit first run.
  // Read back the ledger and return aggregates only to the scheduler.
  async function scheduledCheck({site,space,workdir,exec,search,readPage,Monitor,Catalog,Digest,forceFull=false}) {
    const result = await run({site,space,workdir,exec,Monitor,Catalog,Digest,forceFull,
      search:reader(search),readPage:reader(readPage)});
    const saved = await ledger({workdir,exec})('status');
    const counters = ['added','renamed','changed','versionOnly','missing','returned','unchanged',
      'visible','unseen'];
    if (!saved.initialized || (forceFull && (!result.full || !saved.lastRun?.full)) ||
        saved.lastRun?.run !== result.run ||
        saved.lastRun.status !== 'committed' || saved.revision !== result.revision ||
        saved.lastSuccess !== result.lastSuccess || saved.lastFull !== result.lastFull ||
        saved.visible !== result.counts.visible || saved.unseen !== result.counts.unseen ||
        counters.some(k => !Number.isSafeInteger(result.counts[k]) || result.counts[k] < 0 ||
          result.counts[k] !== saved.lastRun.counts?.[k])) throw storageError('invalid_state');
    const {full,overdue,fetched,reused} = result;
    return {revision:saved.revision,full,overdue,fetched,reused,pending:saved.pending,lastSuccess:saved.lastSuccess,
      lastFull:saved.lastFull,counts:Object.fromEntries(counters.map(k => [k,result.counts[k]]))};
  }

  // For an authorized private review only. Join retained events against
  // today's permissions in memory. The scheduled check never calls this.
  async function changes({site,space,workdir,exec,search,Monitor,Catalog,Digest,revision}) {
    const record = await ledger({workdir,exec})('events',{revision});
    const source = Monitor.sourceKey(site,space,Digest.sha256);
    if (record.source !== source || record.revision !== revision) throw storageError('source_mismatch');
    const entries = await Catalog.inventory({site,space,search:reader(search)});
    const links = new Map(entries.map(({id}) => [Monitor.pageKey(source,id,Digest.sha256),
      'https://' + site + '/wiki/pages/viewpage.action?pageId=' + id]));
    return record.events.map(({key,kind}) => {
      if (!digest(key) || !['added','renamed','changed','versionOnly','missing','returned'].includes(kind))
        throw storageError('invalid_state');
      return {kind,url:links.get(key) ?? null};
    });
  }
  return {run,reader,changes,check:scheduledCheck,status:io => ledger(io)('status'),snapshot:io => ledger(io)('snapshot')};
})();

if (typeof module !== 'undefined' && module.exports) module.exports = KBDaily;
