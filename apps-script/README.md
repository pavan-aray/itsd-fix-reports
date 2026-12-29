# Weekly intake operator guide

For the Google-hosted bundle, follow [the hosted setup](HOSTED.md) first. It adds the private full-text KB check, accepts the existing 16-column intake after header validation, schedules in India time and starts with publication disabled. The original source installation below uses the title-only lookup and the New York schedule.

A reviewer-owned Google Apps Script reads Jira and prepares a draft in a private Google Sheet. The shared **Weekly intake** stays at its existing URL. Only the reviewer can approve a specific week, revision, destination and set of rows. The scanner has no action that changes an issue, sends a message, edits the review queue or updates guidance.

## Before enabling a schedule

Run the offline tests at the repository root with Node.js 22+ and Python 3.11 or 3.12 with time zone data available.

~~~sh
node --test tests/*.test.cjs
python -m unittest discover -s tests
~~~

The tests use fictional cases and simulated services. The Apps Script path requires no Python runtime or language model. The separate Python CLI and its dry run read Jira, so keep weekly data out of that path.

First rehearse these steps in an approved test environment using fictional tickets and two test workbooks. Verify the channel and custom fields, comment visibility, history, trigger owner, execution limits, redaction, permissions and destination with the service owners. Keep the current process running until the rehearsal and history reconciliation pass. Designate the scanner as the sole writer of the intake tab before cutover. Retire any older refresh job for that tab.

## Connect the services

1. Create a blank **private** spreadsheet in the reviewer's My Drive with one empty tab. Only that account may have access. Bind the script here through **Extensions → Apps Script**. Anyone who can edit the project can read its credentials. Never share this workbook or put the project in the destination file.
2. For the original title-only installation, copy Guidance, Jira, Main, Ranking, Sheets and Workflow as separate `.gs` files. For the hosted bundle use only the generated `Code.gs`. In project settings show the manifest and copy [appsscript.json](appsscript.json). It declares V8, New York time, Sheets v4, Drive v3 and OAuth scopes. Verify the [advanced services](https://developers.google.com/apps-script/guides/services/advanced) are enabled in the associated Cloud project.
3. Enter the settings below under **Project Settings → Script Properties**, using approved credentials and storage. Never paste secrets into source, cells, logs or a pull request. Authorize as the reviewer and reload the private workbook to see **Weekly review**.
4. Check the scanner can see all in-scope issues. It uses [Jira issue search](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/) and reads fields, request channel, comments, individual evidence and change history. When Jira omits public visibility, it also checks the service desk request comment. A restricted account can silently miss records even when pagination succeeds.

| Script property | Purpose |
| --- | --- |
| `REVIEWER_EMAIL` | Google account that owns the private workbook, approves drafts and installs triggers |
| `PRIVATE_ID` | Bound private spreadsheet ID |
| `TARGET_ID` and `TARGET_GID` | Existing intake spreadsheet ID and numeric tab ID from its URL |
| `REVIEW_QUEUE_ID` | Separate review queue spreadsheet ID, excluded from writes |
| `JIRA_SITE` and `JIRA_PROJECT` | Site origin such as `https://example.atlassian.net` and project key such as `SD` |
| `JIRA_EMAIL` and `JIRA_API_TOKEN` | Authorized account and read credentials |
| `JIRA_CLOUD_ID` | Cloud UUID for the scoped-token gateway, otherwise omit |
| `SLACK_LINK_FIELD` | Required link field ID, in `customfield_12345` form |
| `SOURCE_FIELD` | Optional source dropdown ID when present. A populated value must agree with the request channel |
| `ANALYST_IDS` | Optional comma-separated account IDs of approved human analysts in addition to the assignee |
| `CONFLUENCE_SPACE_ID` | Optional numeric space ID for [visible current page titles](https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-page/). Requires space access and page read permission |
| `CONFLUENCE_API_TOKEN` | Optional separate read token for that site and account. Otherwise the configured Jira credential is used |
| `FAQ_ID` and `FAQ_TAB` | Optional dedicated read-only index spreadsheet and exact tab name |

The script manages `WORK_PENDING`. The enrolled reviewer, source identity, project, field mapping and destination are pinned to the private state. Rotating the token alone leaves these unchanged. A configuration mismatch stops processing.

## Enroll the existing report once

Choose **Prepare private workbook**. This creates the private tabs and headers together. Enter plain text in **Import**. Reconcile the union of all earlier published reports against the originals first. Use one row per distinct ticket key, including keys present in the current shared tab. Verify overlapping reports by replaying their key sets in the approved environment. A duplicate, a missing visible key or an unexpected project blocks setup. Only the reviewer can attest to completeness of older reports.

| Import columns | Content |
| --- | --- |
| A | Previously published key. A key alone prevents repeat publication |
| B–G | For grouping, enter the original New York timestamp such as `2030-01-02T10:00:00-05:00`, redacted problem, redacted solution, conditions if any, actor (`Employee`, `IT`, `Shared` or `Unclear`) and detailed confirmation (`Yes` or `No`) |
| H–I | Only for a verified prior shortlist entry, enter its Monday date (`YYYY-MM-DD`) and a private reference to the explicit recommendation. Include B–G for this case |
| J | First publication's Monday date if known |

Include matching details for all relevant recent cases, even singletons. A reference row alone establishes no recommendation. Leave unverified H–I blank. **No recorded recommendation** allows for gaps in earlier records. Full tracking starts with the first approved report.

Choose **Confirm import and destination**. Verify the displayed count, destination link and ownership of A–P. The scanner checks [private permissions](https://developers.google.com/workspace/drive/api/reference/rest/v3/permissions/list), [edit capability](https://developers.google.com/workspace/drive/api/reference/rest/v3/files) and the exact existing **Weekly intake** tab. It expects the eight evidence headers in [Ranking.gs](Ranking.gs), allows their short forms and rejects formulas, duplicate keys or extra populated columns. Stop and reconcile unexpected content. Enrollment freezes the import privately. The first approved publication adds the ownership marker and expands the same tab to A–P.

## Review each Monday

- **Scan previous week** prepares the previous Monday through Sunday in New York. **Install Monday schedule** installs an [owner-run trigger](https://developers.google.com/apps-script/guides/triggers/installable) for the 9 a.m. hour and a five-minute continuation for unfinished work. **Remove schedule** removes these two handlers. Repeated scans reuse the queued week. Missed weeks after the first scan are queued oldest first.
- **Run** shows progress, week, rolling window, revision, guidance availability, holds, queue and last publication. Wait for `draft`. Check every row in **Draft** against the Jira links. Inspect attribution, conditions, privacy and any image references. Rules can miss paraphrases, unnamed third parties and sensitive text. Never approve an unsafe summary.
- Select one row and choose **Hold selected Draft row** to withhold it. Run shows how ranks and counts changed, including promotions. The remaining draft can be approved independently. Select a **Held** row and choose **Recheck selected Held row** when resolved. The scanner reads the key directly on the pending or next scan and retains its original resolution date. A changed resolution requires another review.
- Choose **Approve displayed draft and publish** and confirm the week, revision and counts. An empty report replaces the previous rows with a header only if approved. Evidence is read again. A change puts the case on hold and invalidates approval. Continuations may finish an already approved write. They cannot grant approval.

## Reading the intake

A–H keep the key, original resolution, group, redacted problem and solution, analyst and employee comment links, and complete evidence flag. The rules admit resolved email and portal requests, excluding Slack links and handoffs. A human analyst must document employee steps, completed IT work or both. The employee must subsequently confirm the result. A promise, generic thanks or an earlier suggestion superseded by an intervention is insufficient. Unverifiable screenshot-only fixes stay on hold.

I–P give the rank, recommendation history, new count, distinct four-week count, actor, screenshot flag, possible coverage and suggested improvement. One new ticket can complete a recurring group with a previous case. The matcher compares problem, constraints, actor and action against every group member. It ranks up to five groups with at least two distinct cases and one fresh case. Unrecommended groups come first, then higher rolling count and more detailed confirmations. Every remaining eligible ticket follows. Older releases count only within the window and never increase the fresh count. Out-of-window releases show **Late addition** with zero counts.

The scan total includes unresolved evidence, exclusions and holds. Only verified fixes enter the comparison. Count each key once and read the counts once per group, even if several rows share a rank. Two cases in the current week can qualify together. When the four-week count exceeds the new count, check the resolution dates to distinguish earlier cases from this week's cases.

Compare the redacted problem and documented actions before shortening them for display. Equivalent wording can describe the same procedure. For example, an IT assignment and an employee opening an existing tile must stay separate. A managed install needs the same package and catalog. A shared desktop sign-in prompt can apply across applications. Check the platform, permission level and prerequisites before reusing a fix. If an attempted change failed and the next message only asks the employee to check again, hold the case until the final action is documented.

**Coverage** accepts curated `Title`, `URL` and comma-separated `Keywords`. The optional FAQ tab uses those same plain-text headers in A–C and up to 500 rows. The optional Confluence lookup reads up to five pages of 100 titles. A failed, incomplete or oversized optional source is skipped. Matching runs against the snapshot taken when a week is queued. No ticket text goes to either source. A unique best match with two or more distinct terms yields a possible link. **Unknown** covers ties, unavailable sources and insufficient matches. A link does not demonstrate what a support assistant can answer. Review suggested process, provisioning and guidance changes in the normal decision queue.

## Checking evidence before publication

An explicit reopening starts a new evidence window even when the previous status has a custom name. A partial or temporary recovery needs a fresh confirmation after a new action. Do not use a failed change or a description of a mistake as the remedy.

If the same analyst documents IT work and then gives employee instructions in a second comment, the scanner verifies both comments and marks the fix as shared. The analyst link opens the instructions. Check the preceding IT action before proposing self-service wording. Instructions that depend on steps shown only in an image stay on hold.

The scanner checks the public conversation after the most recent reopening. It preserves completed IT work when the analyst asks the employee to verify access. It accepts a link with a written operation, a completed search followed by a close request and an explicit successful submission. A link alone, a plan to test or a request to close cannot confirm a fix. A routine closure or offer to reopen preserves earlier evidence. Later failures, a different workaround or another intervention require a fresh check. A discussion of an out-of-office feature can qualify when the writer is human and the message contains no absence notice.

The scanner compares account IDs with assignment and reporter history at the time of each comment. A documented assignment before the employee replied can corroborate the first reply to an unassigned request. A later handoff cannot establish authorship of an earlier action. A verified person listed in `ANALYST_IDS` can also provide instructions. For a connected review, verify support roles independently before supplying any extra analyst IDs for that run. Names or participation alone do not establish roles.

After a failed attempt, the next success requires a fresh method or intervention. The analyst link should open that later explanation. A public acknowledgement following an intervening private action stays under review. A result accompanied by a request to close can count when it describes completed work. Closure requests alone remain insufficient.

Check the order of events. A submission can close a problem with submitting the form. When the original request was for access, submission alone leaves the outcome open. If IT completes an update after that submission, look for a new employee confirmation. A retraction, an employee's independent workaround or a vendor resolution can invalidate an earlier apparent success. Keep the evidence in Jira and record the missing check in the private draft.

Check what the employee actually completed. A named navigation path can appear in an analyst's question. A general access check supplies no step. An employee who reports a message has completed a reporting request. Opening that message is only progress. An apology about a delayed reply can accompany an explicit confirmation.

For employee instructions, a short response such as “This helped” qualifies as a brief confirmation when it directly answers a request to confirm resolution. Review that pair carefully. A qualified answer, a continuing limitation or a third party taking credit for the result cannot establish that the suggested action worked.

Check how a request entered Jira separately from how participants were notified. An app’s private delivery notice can mention Slack on an email or portal request. A bare channel address can also identify the target for an integration. A populated Slack Link field, a message permalink or a handoff marker still excludes the ticket. A bot's recommendation can never supply evidence of a completed action.

For sign-in issues, a short first-person reply can confirm that the employee got in after a specific login step. An agreement about a meeting time cannot confirm the underlying fix. Query strings in signature links do not count as questions. A recap of the completed setup by the same analyst can preserve the earlier proof.

The private Held tab may show these reasons. Read the full conversation in Jira before rechecking a case.

| Reason | What to check |
| --- | --- |
| `check_action_and_confirmation` | Which action worked and whether a later reply changed the outcome |
| `check_employee_followup` | Whether the employee reported success or just progress |
| `check_employee_identity` | Whether the affected employee confirmed the result personally |
| `check_evidence_editor` | Whether a different account edited the action or confirmation. Seek a new statement from the original author. |
| `check_analyst_identity` | Whether the person documenting the fix is an authorized analyst |
| `check_written_action` | Which written action the employee confirmed after any earlier failure |
| `check_conflicting_outcome` | Whether the employee reported a limitation or another failure alongside progress |
| `check_intervention` | Whether the employee confirmed the most recent intervention |
| `check_intermediate_step` | Whether the employee finished the requested task after a milestone or temporary workaround |
| `check_after_change` | Whether the employee confirmed the result after the latest change or instructions |
| `check_outcome_only` | Which action led to the resolution reported by the employee and who performed it |
| `check_employee_correction` | Which correction the employee made independently, what support verified and whether there was a later change |
| `check_reopen_reply` | A positive reply arrived within five seconds before an automated reopening. Check the timeline and obtain fresh confirmation before admitting it. |
| `check_external_result` | Whether a separate party resolved the issue and which action actually worked |
| `check_automated_reply` | Whether a human reply describes an automation or is itself automated |
| `screenshot_only` | Whether the actions are available in writing |

When comparing with an earlier report, evaluate its cases separately before applying duplicate exclusion to the next report. Count identical pairs, other verified pairs, holds and exclusions separately. A historic row alone cannot prove current eligibility. Keep the original keys and evidence in the authorized sources and use synthetic fixtures for local regression tests.

## Recovery

- Use **Resume pending work** after resolving access, quota or network problems. Processing checkpoints every 40 steps and yields after 100 steps or about 210 seconds between steps. A typical confirmed case requires five Jira reads per pass, plus pagination and visibility fallbacks. Check [Apps Script limits](https://developers.google.com/apps-script/guides/services/quotas) against actual volume. An expired search cursor can be discarded with **Restart incomplete search**. An incomplete search cannot publish.
- The generated tabs are views of private state. Use **Restore generated review tabs** to discard accidental edits to Draft, Held and Run. Keep **Scanner state** intact. Its compressed, checksummed data includes private reporting history and pending jobs. Hiding and compression provide no access control.
- One [Sheets batch](https://developers.google.com/workspace/sheets/api/guides/batch) replaces A–P, clears stale output and writes a publication reference. History advances only after the exact reference and rows are read back. After an ambiguous timeout, resume the same job. A committed write is reconciled once. An unchanged destination with no matching receipt requires another evidence check before retry. Later drafts are recalculated against the new history.
- If the target, state or ownership markers disagree, stop the triggers and reconcile the last successful publication with the reviewer. Never erase markers, re-enroll over a managed tab or replace the private state to force a retry. The script lock coordinates its own invocations. A manual edit from a different client can race the final write, so keep other writers off this tab.
