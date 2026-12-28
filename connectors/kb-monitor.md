# Monday Confluence change check

The connected Monday workflow checks the approved Confluence space before it scans Jira. The daily heartbeat is paused. Monday reads full HTML to compare stable fingerprints and reads the matching Markdown to build the in-memory BM25 index. The later private review reuses that index. The two formats serve different purposes. A filtered search passage omits link destinations needed for change detection. Neither the index nor the digest ledger can establish what Dottie retrieved or answered.

## Schedule and host

Run once inside the existing Monday job at 19:30 India time. The device, app, workspace and authorized Atlassian connection must be available. Every scheduled run requests a full check, including a retry earlier than seven days after a previous attempt. A gap over eight days is flagged as overdue on recovery.

The Windows deployment expects this checkout two directories below the workspace root, PowerShell 7 with native JSON argument passing, and the Python 3.12 launcher. The digest ledger is under `local-only/kb-monitor/state.sqlite3` at that root, outside the checkout. Keep this folder private and out of version control. Treat digests as sensitive metadata. SHA-256 fingerprints are deterministic and are not encryption or anonymization.

## Load the Monday workflow

Use the absolute trusted checkout as `workdir`. Load the following adapter inside the same authorized connector invocation that will run the private Jira scanner. Never evaluate connector content or send articles to the shell, a model, a chat or a log. Inspect the source files at setup and after changes. The module named Daily implements the ledger adapter. It has no independent timer.

~~~js
const loadKBJob = async (tools,workdir) => {
  const exec = async args => {
    let r = await tools.exec_command({...args,yield_time_ms:30000});
    let output = r.output;
    while (r.session_id) {
      r = await tools.write_stdin({session_id:r.session_id,chars:'',max_output_tokens:args.max_output_tokens});
      output += r.output;
    }
    return {...r,output};
  };
  const scripts = {Catalog:'source',Digest:'digest',Monitor:'monitor',Daily:'daily',
    Monday:'monday',Weekly:'weekly',Review:'review',Sheet:'sheet',Host:'host',Job:'job',Index:'index'};
  const modules = {};
  for (const [name, file] of Object.entries(scripts)) {
    const path = name === 'Index' ? 'apps-script/KBIndex.gs' : 'connectors/kb-' + file + '.cjs';
    const r = await exec({workdir,cmd:'Get-Content -Raw -Encoding UTF8 -LiteralPath ' + path,max_output_tokens:19000});
    if (r.exit_code !== 0) throw Error('KB module unavailable.');
    modules[name] = eval(r.output + '\nKB' + name);
  }
  return {modules,workdir,exec,
    search:args => tools.mcp__codex_apps__atlassian_searchconfluence(args),
    readPage:args => tools.mcp__codex_apps__atlassian_getconfluencecontent(args)};
};
const job = await loadKBJob(tools, workdir);
~~~

Follow the [weekly callback contract](README.md) to call `job.modules.Job.run` once. Preserve the private Jira draft on a failed refresh. If the digest transaction committed and the Markdown check then failed, report both facts. A digest commit alone does not complete the KB review. Reconcile ambiguous writes before retrying. Never use a prior run's index or run a separate daily check.

For one-time setup of a new authorized ledger only, use `job.modules.Daily.run` with the module keys, site, space, workdir, exec, explicit `initialize:true` and both operations wrapped with `job.modules.Daily.reader`. Scheduled checks refuse missing state. Never initialize a fresh ledger as an automatic fallback.

## What gets checked

- List every page twice with the same fixed space query. Validate IDs, type, title, timestamps, totals, cursors and space. Reordering is fine. A changed listing, empty inventory, partial read or ambiguous page version stops the run.
- Read full HTML for all visible pages each Monday. Match the version timestamp to the listing at second precision. Hash the title and body separately. Normalize line endings, generated editor and macro IDs, unordered macro JSON keys and simultaneous inline formatting marks. Preserve wording, content order, link targets and formatting scope. If a body changes at the same version, require a matching second read before accepting the edit. Linked files, embedded external data, permissions and attachments are not independently hashed.
- A separate manual incremental check can reuse unchanged fingerprints between full audits. Only states present at scan time are observed.
- Use three workers, at most three attempts per read for HTTP 408, 429 and 5xx responses, and bounded backoff. A space above 2,000 pages or a body above one million UTF-16 code units stops the scan. Review limits before expanding the scope.
- Store only digests for the source, page identity, title and HTML, plus versions, times, visibility counters and run bookkeeping. The source digest covers the site, space and representation version. Keep the latest successful snapshot and up to 90 completed runs with digest-only change events. Abandoned staged rows expire on the next invocation after 24 hours.

## Interpret and recover

`added`, `changed`, `renamed`, `versionOnly`, `missing` and `returned` describe the latest comparison. A page can be both renamed and edited. `missing` means newly absent from a complete inventory. `unseen` includes previous absences. Verify access, moves and archive status before drawing conclusions. A returning page is read again. The monitor never deletes a missing page's last known fingerprint. A loss of more than 10% of previously visible pages is rejected even if additions conceal it.

Each run checks its starting revision, stages a complete generation in batches, and commits changes and counters in one SQLite transaction. Full synchronization is enabled. Partial batches, duplicates, a changed source, regressed revisions and competing commits cannot replace good data. An ambiguous commit is retried with its original run identifier. A failed verification after commit requires checking the recorded outcome before rerunning.

The summary includes a ledger revision. For an authorized private investigation, call `modules.Daily.changes({...modules, workdir, exec, site, space, search, revision})` with the same raw search connector and a retained revision number. This resolves the recorded changes against the current inventory in memory. Each event has a type and a current article URL or null if the page is no longer visible. Keep the links in the authorized review environment. The scheduled check itself reports counts only.

From the checkout, inspect aggregate health with the following command.

~~~powershell
py -3.12 -B connectors/kb_state.py --db '..\..\local-only\kb-monitor\state.sqlite3' status
~~~

Check `lastSuccess`, `lastFull`, pending runs, counts and the latest finished attempt. A failure before staging can leave the previous successful status visible. Check the actual scheduler outcome too. Restore access and retry a normal check on temporary failures. For source mismatch, loss of storage or sustained visibility loss, verify the connection, workspace and known inventory before recovery. Preserve the original database. Restore a trusted consistent copy if available or explicitly establish a fresh baseline in a clean location with the owner's approval. A fresh baseline cannot reconstruct the missing interval. Never silently reset it.

Run the synthetic checks with `node --test tests/kb-*.test.cjs` and `py -3.12 -B -m unittest discover -s tests -p test_kb_state.py`. No live articles are needed.
