# Daily Confluence change check

This is a read-only inventory of the pages visible to the connected identity in one approved space. It runs separately from Jira, the Monday report, the FAQ and Slack. A change is a signal to review documentation. It cannot establish whether Dottie indexed, retrieved or used the change. Keep the weekly review's live section index in memory. The digest database cannot recreate it.

## Schedule and host

Use a daily local Codex heartbeat at 08:00 India time. The device, app, workspace and authorized Atlassian connection must be available. There is no always-on worker. A gap longer than 36 hours triggers a full reconciliation on the next successful check. The worker cannot notify anyone while it is offline.

The Windows deployment expects this checkout two directories below the workspace root, PowerShell 7 with native JSON argument passing, and the Python 3.12 launcher. The digest ledger is under `local-only/kb-monitor/state.sqlite3` at that root, outside the checkout. Keep this folder private and out of version control. Treat digests as sensitive metadata. SHA-256 fingerprints are deterministic and are not encryption or anonymization.

## Run the check

Pass the absolute trusted checkout directory as `workdir`, the approved Atlassian hostname as `site`, and the exact space key as `space`. Use the connector runtime with the two read operations below. Inspect the local code before first setup and after changes. Evaluate only these known source files from the trusted checkout. Never evaluate content returned from a connector. Never pass articles to a shell, model, log, test fixture or file.

~~~js
const checkKB = async (tools,workdir,site,space) => {
  const exec = async args => {
    let r = await tools.exec_command({...args,yield_time_ms:30000});
    let output = r.output;
    while (r.session_id) {
      r = await tools.write_stdin({session_id:r.session_id,chars:'',max_output_tokens:args.max_output_tokens});
      output += r.output;
    }
    return {...r,output};
  };
  const scripts = {Catalog:'source',Digest:'digest',Monitor:'monitor',Daily:'daily'};
  const modules = {};
  for (const [name, file] of Object.entries(scripts)) {
    const r = await exec({workdir,cmd:'Get-Content -Raw -Encoding UTF8 -LiteralPath connectors/kb-' + file + '.cjs',max_output_tokens:19000});
    if (r.exit_code !== 0) throw Error('KB module unavailable.');
    modules[name] = eval(r.output + '\nKB' + name);
  }
  return modules.Daily.check({...modules,site,space,workdir,exec,
    search:args => tools.mcp__codex_apps__atlassian_searchconfluence(args),
    readPage:args => tools.mcp__codex_apps__atlassian_getconfluencecontent(args)});
};
const summary = await checkKB(tools, workdir, site, space);
~~~

Report just the verified summary. A failed call is an incomplete check, including failures before a run is opened. Keep the last good ledger and report the blocker with no raw tool response. Inspect any pending work. Never change sharing, publish a report, contact other people or update a knowledge source as part of this check.

For **one-time setup** only, load the same modules. Call `modules.Daily.run` with the same options, explicit `initialize:true` and both read operations wrapped with `modules.Daily.reader` to parse the connector envelopes. Check the baseline count and run the standard check immediately afterwards. Scheduled checks always refuse empty state. For a manual audit of a healthy baseline, use the same parsed readers with `forceFull:true` and omit initialization.

## What gets checked

- List every page twice with the same fixed space query. Validate IDs, type, title, timestamps, totals, cursors and space. Reordering is fine. A changed listing, empty inventory, partial read or ambiguous page version stops the run.
- Read full HTML for new, renamed, modified and returning pages. Match the version timestamp to the listing at second precision. Hash the title and body separately. Normalize line endings, generated editor and macro IDs, unordered macro JSON keys and simultaneous inline formatting marks. Preserve wording, content order, link targets and formatting scope. If a body changes at the same version, require a matching second read before accepting the edit. Linked files, embedded external data, permissions and attachments are not independently hashed.
- Reuse known hashes for other visible pages. Every seven UTC calendar days, reread all bodies to catch changes with no metadata signal. A silent change can be missed until that audit. The checks see the state at scan time, not every intermediate edit.
- Use three workers, at most three attempts per read for HTTP 408, 429 and 5xx responses, and bounded backoff. A space above 2,000 pages or a body above one million UTF-16 code units stops the scan. Review limits before expanding the scope.
- Store only digests for the source, page identity, title and HTML, plus versions, times, visibility counters and run bookkeeping. The source digest covers the site, space and representation version. Keep the latest successful snapshot and up to 90 completed runs with digest-only change events. Abandoned staged rows expire on the next invocation after 24 hours.

## Interpret and recover

`added`, `changed`, `renamed`, `versionOnly`, `missing` and `returned` describe the latest comparison. A page can be both renamed and edited. `missing` means newly absent from a complete inventory. `unseen` includes previous absences. Verify access, moves and archive status before drawing conclusions. A returning page is read again. The monitor never deletes a missing page's last known fingerprint. A loss of more than 10% of previously visible pages is rejected even if additions conceal it.

Each run checks its starting revision, stages a complete generation in batches, and commits changes and counters in one SQLite transaction. Full synchronization is enabled. Partial batches, duplicates, a changed source, regressed revisions and competing commits cannot replace good data. An ambiguous commit is retried with its original run identifier. A failed verification after commit requires checking the recorded outcome before rerunning.

The summary includes a ledger revision. For an authorized private investigation, call `modules.Daily.changes({...modules, workdir, exec, site, space, search, revision})` with the same raw search connector and a retained revision number. This resolves the recorded changes against the current inventory in memory. Each event has a type and a current article URL or null if the page is no longer visible. Keep the links in the authorized review environment. The daily check itself reports counts only.

From the checkout, inspect aggregate health with the following command.

~~~powershell
py -3.12 -B connectors/kb_state.py --db '..\..\local-only\kb-monitor\state.sqlite3' status
~~~

Check `lastSuccess`, `lastFull`, pending runs, counts and the latest finished attempt. A failure before staging can leave the previous successful status visible. Check the actual scheduler outcome too. Restore access and retry a normal check on temporary failures. For source mismatch, loss of storage or sustained visibility loss, verify the connection, workspace and known inventory before recovery. Preserve the original database. Restore a trusted consistent copy if available or explicitly establish a fresh baseline in a clean location with the owner's approval. A fresh baseline cannot reconstruct the missing interval. Never silently reset it.

Run the synthetic checks with `node --test tests/kb-*.test.cjs` and `py -3.12 -B -m unittest discover -s tests -p test_kb_state.py`. No live articles are needed.
