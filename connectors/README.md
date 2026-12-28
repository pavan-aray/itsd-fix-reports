# Private KB review for the Jira weekly scanner

See the [daily change monitor](kb-monitor.md) for independent document checks, storage and recovery.

The connected Monday job runs this step once after it has saved and verified the private draft. It does not run during Jira pagination, ranking, publication or hold operations. It leaves the shared sheet, ranks, history, approval and Dottie's knowledge unchanged. The standalone Apps Script deployment and the Python CLI are independent of this connected job.

## Connected host

Run in the same authorized, transient connector runtime as the Jira scanner. Load the files below as separate scripts, returning the named binding from each. Never send live inputs to Node, temporary files, console logs, a chat, a model or another index service. Tests use fictional examples.

| Module key | Source | Binding |
| --- | --- | --- |
| Index | ../apps-script/KBIndex.gs | KBIndex |
| Catalog | kb-source.cjs | KBCatalog |
| Review | kb-review.cjs | KBReview |
| Sheet | kb-sheet.cjs | KBSheet |
| Host | kb-host.cjs | KBHost |
| Weekly | kb-weekly.cjs | KBWeekly |

Supply six operations to `Host.connect`. Each read returns a parsed object and throws on connector errors. Strip connector envelopes before use.

- `permissions(id)` returns Drive metadata including id, shared and permissions with type, role and emailAddress. Resolve the owner independently from the signed-in profile.
- `metadata(id)` returns native Sheets metadata including modified_time and tab properties. Check the exact known private workbook identity before calling the job.
- `cells(args)` passes the bounded native Sheets read through unchanged.
- `search(args)` and `readPage(args)` call Confluence search and get-content respectively. Inputs are a fixed approved space query or a listed page ID. No employee text enters either request.
- `write(args)` passes a native Sheets batch to the verified private ID only. It must not retry a write automatically. The runner reads the tab after an ambiguous response.

The following is the call site inside the connector runtime. `modules` has the six keys above. `verified` contains the final eligible objects from the existing Jira job before display shortening. The only temporary join uses their keys. Limit it to the final draft after manual holds.

~~~js
const cfg = {
  privateId, privateTitle, owner, site, space, week,
  draft: {title: draftTitle, sheetId: draftGid, headers: WeeklyRanking.headers, count: verified.length},
  source: {label: 'Draft', spreadsheetId: privateId, sheetId: draftGid},
  firstRow: 2,
  sheetId: Number(week.replace(/-/g, '') + '05'),
  evidence: verified.map(({key, problem, solution}) => ({key, problem, solution}))
};
const bound = modules.Host.connect(cfg, io);
const summary = await modules.Weekly.run(cfg, bound, modules);
~~~

Use the completed week's Monday in YYYY-MM-DD format and the existing approved IT KB space key. Resolve the private draft title and GID from metadata. Match the expected 16 headers and current row order. A dated KB review tab is created only when absent. A matching rerun verifies it without writes. A collision, changed row, changed permissions or unrecognized layout requires reconciliation. Leave the existing tab and edits intact. For a separately authorized backfill only, use the Intake label, verified external source GID and first row after independently matching every row to the private draft. The backfill creates the undated KB review tab in the private file only.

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
