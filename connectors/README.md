# Monday KB refresh and private Jira review

The weekly heartbeat calls [the KB job](kb-job.cjs) once, in the same transient invocation as the connected Jira scanner. First it verifies Confluence revisions and builds the in-memory index. Then it runs the existing Jira draft callback. Only after a verified draft does it use that same index to prepare the private KB review. No production embeddings, FAQ writes, Slack reads, shared report changes or automatic publication occur here. This path is separate from the deployed Apps Script and standalone Python report commands.

## Connected host

Resolve the expected owner, private workbook ID, approved site and space before starting. Use the [connector loader](kb-monitor.md) to obtain `job`. The loader supplies raw Confluence reads for the pre-scan step. Pass only parsed Drive and Sheets operations as `io` in the draft callback.

- `permissions(id)` returns Drive metadata including id, shared and permissions with type, role and emailAddress. Resolve the owner independently from the signed-in profile.
- `metadata(id)` returns native Sheets metadata including modified_time and tab properties.
- `cells(args)` passes the bounded native Sheets read through unchanged.
- `write(args)` passes a native Sheets batch to the verified private ID only. Never retry automatically. The runner reads the tab after an ambiguous response.

The following callback wraps the existing connected scanner. `scanAndVerifyPrivateJiraDraft` represents the host's Jira workflow, including the existing verification of the private draft and hold tabs. Pass the function itself and start pagination only inside the callback. Keep the results, catalog and index in one invocation. Do not serialize the prepared handle or transfer it between runtimes.

~~~js
const result = await job.modules.Job.run({
  ...job, privateId, site, space, week,
  runJira: async () => {
    const draft = await scanAndVerifyPrivateJiraDraft();
    if (!draft.verified) throw Error('Unverified private draft');
    const {draftTitle, draftGid, verified} = draft;
    const config = {
      privateId, privateTitle, owner, site, space, week,
      draft: {title: draftTitle, sheetId: draftGid, headers: WeeklyRanking.headers, count: verified.length},
      source: {label: 'Draft', spreadsheetId: privateId, sheetId: draftGid},
      firstRow: 2,
      sheetId: Number(week.replace(/-/g, '') + '05'),
      evidence: verified.map(({key, problem, solution}) => ({key, problem, solution}))
    };
    return {verified:true, config, io};
  }
});
~~~

Use the final verified fixes before display shortening. The temporary join uses ticket keys only within this invocation. `result.refresh` reports the digest summary and index statistics. `result.review` has a verified or unchanged status on success. A skipped or unverified review must be flagged separately. Keep the Jira draft. Inspect the existing tab before any retry. If a page is unreadable, its version disagrees between the two formats or another run supersedes the ledger, the job withholds the KB review. Always release the in-memory index, including on error. The job implements this in its cleanup block.

Use the completed week's Monday in YYYY-MM-DD format and the existing approved IT KB space key. Resolve the private draft title and GID from metadata. Match the expected 16 headers and current row order. A dated KB review tab is created only when absent. A matching rerun verifies it without writes. A collision, changed row, changed permissions or unrecognized layout requires reconciliation. Leave the existing tab and edits intact. For a separately authorized backfill only, call the three-argument Weekly.run with the Intake label, verified external source GID and first row after independently matching every row to the private draft. The backfill creates the undated KB review tab in the private file only.

## Interpretation

Split current article bodies by heading, split long passages with overlap, and rank passages in memory using BM25 term weights. A score helps select a section for inspection. Procedure checks cover a limited catalog of actions, actor roles, prerequisites, scope and conflicting language. Results are provisional and need human review. The report retains source titles and direct article links but no passages or ticket identifiers.

- **Covered** means a compatible procedure or request route passed its checklist.
- **Partial** means an applicable part was found, with a condition or step still to check.
- **IT review** directs a service-side action to its owner.
- **Verify** covers insufficient information, uncertain scope and incomplete source reads.
- **Conflict** flags possible contrary instructions. Verify the current policy before reuse.
- **No match** means the available check did not establish a procedure. Check the FAQ and other sources before adding guidance.

An incomplete listing stops the KB step. Report skipped or unreadable articles and do not interpret an absence as missing knowledge. Preserve the Jira draft on any KB failure. Article counts cover caller-visible pages only. No comparison here proves FAQ ingestion, search results returned to Dottie, answer quality or whether a change improved production. Those require a separate authorized evaluation with questions and retrieval evidence.

Run `node --test tests/kb-*.test.cjs` from the repository root for the offline regression checks.
