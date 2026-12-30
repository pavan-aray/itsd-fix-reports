# Monday scanner on Google Apps Script

The bundle runs in the reviewer's Google account. Google stores the time triggers and the private workbook holds checkpoints. Once activated, the scanner can run with the computer off. It uses no Codex task, local files, Cloud Run, external embedding service or GitHub runner. It starts in private draft mode.

## Install once

Use a [bound script](https://developers.google.com/apps-script/guides/bound) inside the new spreadsheet. No web app, **Deploy** button or public endpoint is needed.

1. Create a **new, empty, owner-only spreadsheet** in the approved Google account. Keep the existing pilot workbook and the shared Weekly intake untouched. In the new sheet choose **Extensions → Apps Script**.
2. Replace the blank editor file with the packaged `Code.gs`. Under **Project Settings**, show the manifest and replace `appsscript.json` with the supplied file. Save and verify Google Sheets v4 and Drive v3 under Services. The [advanced services guide](https://developers.google.com/apps-script/guides/services/advanced) explains the extra API enablement step for a standard Google Cloud project.
3. In **Project Settings → Script Properties**, click **Add script property** for each required name and value below, then **Save script properties**. Keep the project and workbook private. Anyone who can edit the project can access its properties. Use approved read-only Atlassian credentials. Keep tokens out of code, spreadsheets, chat and Git. Leave unused properties absent.

| Property | Value |
| --- | --- |
| REVIEWER_EMAIL | Account that owns the new workbook and installs the triggers |
| PRIVATE_ID | New owner-only spreadsheet ID |
| TARGET_ID | Existing intake spreadsheet ID |
| TARGET_GID | Numeric ID of its existing Weekly intake tab |
| REVIEW_QUEUE_ID | Separate decision queue spreadsheet ID, excluded from writes |
| JIRA_SITE | Approved HTTPS site origin ending in .atlassian.net |
| JIRA_PROJECT | Service project key |
| JIRA_EMAIL | Atlassian reader account |
| JIRA_API_TOKEN | Approved read credential for Jira |
| SLACK_LINK_FIELD | Jira custom field ID for Slack handoffs |
| CONFLUENCE_SPACE_ID | Numeric ID of the approved space |
| CONFLUENCE_API_TOKEN | Separate approved page read token if the Jira credential cannot read this space |
| JIRA_CLOUD_ID | Cloud UUID when using scoped token gateway URLs |
| SOURCE_FIELD, ANALYST_IDS | Optional verified source field and analyst account IDs |
| FAQ_ID, FAQ_TAB | Optional approved title, URL and keyword catalog for possible coverage |

The packaged script always uses full KB mode. Leave **PUBLISH_APPROVED_DRAFTS** unset during testing. Setting it to `yes` permits the manual approval flow. The schedule cannot grant approval.

Spreadsheet IDs sit between `/d/` and `/edit` in Sheets URLs. Select the intake tab and use the digits following `gid=` for TARGET_GID. REVIEW_QUEUE_ID is a guard against writing to the decision queue. The job does not read that workbook.

### Authorize both services

* **Atlassian**. Use your organization's approved reader account and [API tokens](https://support.atlassian.com/atlassian-account/docs/manage-api-tokens-for-your-atlassian-account/). The script uses the same account email for both products. With scoped tokens, provide the site cloud UUID for both gateway URLs and separate product credentials. Jira needs project search, issue fields, [issue properties](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-properties/), comments and changelogs. Include [service desk comment visibility](https://developer.atlassian.com/cloud/jira/service-desk/rest/api-group-request/) for fallback checks. The corresponding classic read scopes are `read:jira-work` and `read:servicedesk-request` where offered. For Confluence use `read:page:confluence` with permission to view the space. Rotate tokens in Script Properties before expiry.
* **Google**. Save the editor and reload the spreadsheet. Use **Weekly review → Check hosted connections**. On the [authorization prompt](https://developers.google.com/apps-script/guides/services/authorization), review permissions, choose the account that owns the workbook, and allow the required scopes. They cover Sheets read/write, Drive metadata, external requests to Atlassian, triggers, the container UI and your email. Ask your Workspace administrator if access is blocked. A successful connection check writes no sheet data and installs no triggers.

## Validate before switching

1. Confirm the connection check shows page counts, successful Jira and destination checks and publication disabled. It reads the approved space, the first Jira search page, destination metadata and the intake. It cannot establish visibility of every Jira issue or comment.
2. Choose **Prepare private workbook** once. The script creates new private tabs and refuses to take over existing ones. Use the **Import** instructions in [the operator guide](README.md#enroll-the-existing-report-once) to reconcile authorized prior keys and recommendations. The 16-column layout must match the scanner headers. The first eight accept short forms and case differences. An existing scanner ownership marker requires the original enrolled workbook.
3. Select **Confirm import and destination** and verify both before confirming. Choose **Scan previous week**. Check **Run**, **Draft**, **Held** and **KB review**. Use **Resume pending work** for an unfinished manual run. Compare deduplication, counts, groups, citations and evidence with the known report.
4. With publication disabled, choose **Enable Monday private drafts**. Initial installation can close a completed empty rehearsal if the prior week has dated imports, every such key appears in the search and unchanged intake, and the private tabs match their saved state. It preserves holds and the KB snapshot. For an undated import, inspect the results and use **Close empty week without publishing** if appropriate. A nonempty draft stays in the review queue.
5. Verify **Run → D1:E6** and pause the old desktop job before the next scan. Google schedules Monday around 19:30 in Asia/Kolkata, with [up to 15 minutes of variation](https://developers.google.com/apps-script/reference/script/clock-trigger-builder#nearMinute(Integer)). The reporting week remains Monday through Sunday in New York. A five-minute continuation checks for unfinished work.
6. Verify the first scheduled execution in **Apps Script → Executions**. **Approve displayed draft and publish** remains locked until the owner explicitly enables publication. Each publication requires confirmation and checks the reviewer, target, revision and ticket evidence. Approval replaces the shared A–P report and may expose redacted ticket links to its existing readers. The private KB review and holds stay private.

**Check schedule** refreshes the timestamped status in columns D and E without running a scan. It checks for one clock per handler. The displayed time is the installer configuration. If someone changed a timer manually, inspect **Apps Script → Triggers**. Repeating setup preserves an existing pair. For missing or duplicate clocks choose **Remove schedule**, confirm the status is off, then enable again.

## Reading and recovering the review

The [Confluence pages API](https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-page/#api-spaces-id-pages-get) supplies visible current pages. The script fingerprints the title and storage markup, including link destinations, before Jira starts. It compares IDs, versions and SHA-256 hashes with the last complete private snapshot. The first run establishes a new baseline. A missing page can reflect lost access. No action deletes the source.

The runtime builds a heading-based BM25 index and sparse TF-IDF word vectors. Cosine measures shared vocabulary. The question score uses the redacted problem. The fix score compares the confirmed fix with the same candidate section. The two scores describe a candidate, not confidence in the answer. A procedure checklist determines coverage, and an unverified condition stays under review. A covered IT request route does not turn an admin action into an employee step. Dottie's actual answer remains untested.

Article bodies and word vectors stay in memory. The state holds private scanner records, review results, revision metadata and digests. The private KB review follows the active draft and clears when it closes. Only curated Coverage and optional FAQ entries supply possible links in the shared report. The scanner writes neither Confluence nor Jira.

Column P suggests the next action for each confirmed ticket. The private KB review uses the same category with more specific guidance. A refresh replaces both views together. A hold invalidates the previous row mapping. Group order, eligibility, recommendation history and the five-group cap are independent of these categories.

| Category | When to use it |
| --- | --- |
| Knowledge improvement | An employee procedure is partial or has no verified match. Check the approved FAQ and owner before proposing an edit. |
| Dottie evaluation | The documented employee procedure is covered. Test retrieval and answer quality separately. Dottie's response remains untested. |
| Platform improvement | Review IT work, shared handoffs, permissions or automation with the service owner. |
| Verify | Resolve an uncertain actor, missing written steps, conflicting instructions, ambiguous match or unavailable review first. |

Only fixed recommendation text can reach column P on approval. Private article identifiers, links, excerpts, match scores and diagnostic details stay out of that column. Column O remains limited to approved links. Two rows in a group can need different follow-up.

If the scan spans several executions, the script rebuilds the index and compares its fingerprint before using it. A changed snapshot, access failure, oversized catalog or failed refresh leaves the Jira draft available. Inspect **Run** and choose **Refresh private KB review** to retry against the current source without repeating Jira. Partial catalogs with image-only pages cannot establish a missing article. Limits are 2,000 pages, 100 response batches, 16 million storage characters, 20,000 sections and a two-minute soft budget for fetching and indexing. Check [Google execution and daily quotas](https://developers.google.com/apps-script/guides/services/quotas) against actual volume.

During private draft scans, a malformed individual record goes to **Held**. The third consecutive or ninth total malformed record in a week stops processing for investigation. Failed searches, incomplete pages and access failures still interrupt the scan. Correct the issue before resuming. Approval verification always uses the strict reader.

When approval verification resumes, the execution that prepares the write rechecks every ticket verified by earlier executions. A changed ticket goes to **Held** and invalidates the approval. If the final verification cannot fit in the 210-second budget, the draft requires fresh review and approval. Investigate repeated timeouts before retrying. A matching destination receipt still reconciles a previously committed write without repeating it. Evidence reads and a Sheets write are separate operations, so Jira can change between them.

To roll back, choose **Remove schedule** and confirm both triggers have stopped. Reconcile any approved write before reactivating the old job. Keep the new workbook and its history private.

## Recheck two weeks privately

Use **Run both private tests** during initial rollout, before the first live publication. The helper accepts a completed empty rehearsal or its closed week. Keep publishing disabled. A closed rehearsal requires the original two weekly clocks to be present. An open rehearsal can also be tested before installing the clocks.

1. Keep the enrolled **Weekly intake** unchanged. Its rows for the rehearsal week must contain complete evidence links, actor and screenshot flags.
2. In the owner-only workbook, select the saved, plain-text private draft for the immediately preceding week. Use the scanner's 16-column layout with one row per confirmed fix. Leave the live **Draft** tab alone.
3. Choose **Weekly review → Run both private tests** once. The helper creates a numbered **Private tests** tab and a temporary one-minute clock. The two searches start with empty histories. Previously reported keys are eligible for both replays.
4. Check **Caught** against **Expected**. **Both links** counts the fixes with matching analyst and employee evidence. **Actors** and **Flags** count matching attribution and screenshot judgments. **Extra** counts candidates outside the reference set. **Matched** requires complete agreement for both weeks, zero extra candidates and unchanged live state, reference data and weekly clock IDs. This verifies known examples only.

The helper saves aggregate counts, cursors and fingerprints. It leaves the live queue and weekly clocks alone. It repeats the search on resume and stops if the ticket set changes. Use **Cancel private tests** between batches to remove the test clock. If a run stops early, check access, the references and the schedule before starting a new run.

## Rebuild from source

The prepared archive already includes the program and manifest. To reproduce them from the repository, use Node once with an empty output directory.

~~~sh
node apps-script/bundle.cjs local-only/weekly-hosted
node --test tests/*.test.cjs
~~~
