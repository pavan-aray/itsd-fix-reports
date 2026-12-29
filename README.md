# ITSD fix reports

For a Google-hosted Monday job independent of the desktop, use the [Apps Script deployment guide](apps-script/HOSTED.md). The package includes the scanner, private Confluence review and reviewer controls. Installing this package is a separate cutover. Keep a single active schedule.

The connected Monday job [refreshes Confluence](connectors/kb-monitor.md) before scanning Jira. It compares article fingerprints with a private local baseline and builds the weekly BM25 index in memory.

The [private knowledge review](connectors/README.md) reuses that index after draft verification. The separate [synthetic retrieval benchmark](benchmark/README.md) compares BM25, cosine search and hybrid retrieval in a local Qdrant database. Only the fictional test corpus enters the embedding model.

The [automatic verifier](benchmark/AUTOMATIC.md) checks 300 synthetic questions locally without a reviewer. The [previous assisted study](benchmark/VERIFICATION.md) documents the [ten original false matches](benchmark/UNSUPPORTED.md). Both experiments run separately from the live Monday scan.

For the **Monday scanner**, use the [Apps Script setup and operating guide](apps-script/README.md). It prepares a private draft from Jira, compares four completed weeks and publishes the existing **Weekly intake** only after the reviewer approves. Each newly qualifying ticket appears once. Up to five recurring groups lead the report. Review decisions stay in the existing queue.

The Python commands below generate separate eight-column reports for local calendar windows. They cannot refresh **Weekly intake**. The Monday scanner runs independently of Python and local models. Keep live weekly data in the approved Jira and Sheets environment, including during validation.

## Set up once

Use Python 3.11 or 3.12 on an approved company workstation or managed runtime with Jira and Google Sheets access. Run from the repository root, preferably in a virtual environment.

~~~bash
python -m pip install -r requirements.txt
python -m spacy download en_core_web_sm
~~~

The spaCy model runs in process. Follow company policy for installing packages and the model. Jira ticket and comment bodies are processed in memory. The program does not store them on disk, send them to an AI service, or log them. The only destination for redacted report rows is the selected Google Sheet. Standard output contains dates and aggregate counts, and possibly affected Jira keys in bounded error diagnostics. Use a company-approved environment, with Jira and Sheets as approved destinations.

### Jira access

Set these in your shell or inject them from your approved credential store. Use your own identity.

| Setting | Value |
| --- | --- |
| JIRA_SITE | Your Jira Cloud site origin, for example https://example.atlassian.net |
| JIRA_EMAIL | Your Jira account email |
| JIRA_API_TOKEN | Your Jira API token |
| JIRA_CLOUD_ID | Cloud UUID, required when using a scoped token through Atlassian's API gateway |
| JIRA_PROJECT | Project key, defaults to ITSD |
| ITSD_SLACK_LINK_FIELD | Optional custom field ID override. Otherwise the program discovers the uniquely named Slack Link field. |
| ITSD_SOURCE_FIELD | Source dropdown ID, defaults to customfield_13608. Set to an empty string if your project lacks that dropdown. |
| ITSD_ANALYST_ACCOUNT_IDS | Optional comma-separated Jira account IDs for confirmed human analysts who are not the issue's assignee. Use account IDs, not display names. |

The account needs Browse Projects and access to the ITSD issues, relevant comments, request properties, fields, and change history. Follow your company's token policy. [Jira Cloud authentication](https://developer.atlassian.com/cloud/jira/platform/basic-auth-for-rest-apis/) · [Enhanced issue search](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/)

### Google Sheets access

Use an approved Google Desktop OAuth client with the Sheets API enabled. Set **ITSD_GOOGLE_CLIENT** to its downloaded client JSON and **ITSD_GOOGLE_TOKEN** to the path for the personal OAuth cache. Both paths must be outside the repository and in a directory only you can access. The first publishing run opens a browser sign-in. Choose the account that can edit the intake spreadsheet. The requested scope is spreadsheets. [Google's Python OAuth setup](https://developers.google.com/workspace/sheets/api/quickstart/python)

Set **ITSD_REPORT_SHEET_ID** to the ID from the destination spreadsheet URL, or pass **--spreadsheet ID**. A separate intake spreadsheet is the simplest setup. If configured, **ITSD_REVIEW_QUEUE_ID** protects that spreadsheet from writes. Choose a dedicated new worksheet. By default the name derives from the local start, end, and timezone. Set **ITSD_REPORT_TAB** or pass **--tab NAME** to keep refreshing a single dedicated tab. An existing tab that the generator does not own is rejected. Rerunning replaces the eight-column report on the owned tab, including clearing stale rows. [Atomic Sheets batch updates](https://developers.google.com/workspace/sheets/api/guides/batch)

## Run a report

Custom inclusive local dates

~~~bash
python -m itsd_report --start 2027-01-04 --end 2027-01-17 --timezone Asia/Kolkata
~~~

Previous completed Monday through Sunday in the requested timezone

~~~bash
python -m itsd_report --previous-week --timezone America/New_York
~~~

Append **--dry-run** for the same reads, decisions and counts without Google sign-in or publication. For example, use it on your first run to check the scope and credentials.

Dates are local calendar dates. The program converts the first midnight and the midnight after the last day to UTC, then applies the exact half-open interval to Jira resolution timestamps. The JQL search is padded to cover the Jira account timezone and paginated fully. The sheet displays offset-bearing timestamps in your chosen timezone. DST can make a local day 23 or 25 hours.

The report has one row per qualifying ticket key. Its headers are Ticket key, Resolved date, Fix group, Problem, redacted, Solution, redacted, Analyst comment link, Employee confirmation link, and Evidence complete (Yes/No). The final value is Yes on every exported row because both evidence flags must be Yes to qualify.

## How evidence is assessed

The old kit automated Jira collection, date boundaries and link validation. Human reviewers identified real fixes, verified success, wrote reusable wording, assigned groups and picked an initial batch of tickets. This version retains the REST pagination, date-bounded selection and original-intake checks, and reconstructs the semantic steps with conservative English-language rules and local text redaction. The results of that reconstruction are subject to historical comparison.

- Admission requires Jira email or portal in the request-channel property, a compatible Source value, and no visible indication of a Slack handoff at opening. A populated Slack Link excludes the ticket first, including on otherwise native-intake tickets. An unreadable Slack Link makes the run incomplete. The original scan verified intake and handoff history. Its recovered collector did not use the blanket Slack Link exclusion or fetch that field.
- A human analyst is the assignee or an account in the approved analyst list. The evaluator looks for concrete employee instructions, completed IT work or both, followed by an explicit success reply from the affected employee. It uses the reporter when the conversation supports that identity. A reply must refer back to the action or share a specific term with the problem or solution. Later interventions supersede earlier advice. The evaluator rejects automation, proxy requests, generic thanks, later contradictory replies and confirmation superseded by a reopen. Complex cases and vague attribution can be missed.
- Employee confirmed is Yes only when a matching reply is found. Evidence complete additionally requires actionable steps, a usable redacted problem and solution, and two direct comment reads that still match the observed author, body and timestamps. Broken or inaccessible links leave Evidence complete at No.
- Redaction removes Jira participant names, person spans detected by the local language model, email addresses, @mentions and inline URLs from the output wording. The language model can miss unusual names or non-English text. Check an approved dry-run and review published text before giving others access.
- Grouping uses only the redacted problem, applicability and confirmed instructions. It recognizes common ways of describing the same action and recurring workflows with identifiable steps. For unfamiliar workflows it requires close agreement in the steps and a shared subject or closely related problem. Conflicting prerequisites, platforms, roles, settings or state-changing actions keep fixes separate. A ticket joins a group only if it matches every member. The matcher runs locally and leaves uncertain cases and singletons blank.
- Within named groups, rank first by distinct ticket count, then by the number of descriptive employee confirmations, then by group label and smallest ticket key. The first five named groups come first. The report retains all remaining groups and ungrouped tickets. Labels are generated from the matching workflow or a representative problem, so a replay can use different labels from a manual review. Compare group membership to assess whether the same tickets were grouped together.

## Counts and recovery

The JSON summary gives local dates and exact UTC bounds, inspected, excluded by intake or Slack Link, evaluated, No on either flag, qualifying, exported, and any read gaps. Slack Link takes precedence so the exclusion counts do not overlap. Open issues that still have a resolution timestamp and unread records are separate. A ticket with two No flags counts once using its actual decision. Unread tickets have no evaluated decision.

- **0** means collection and evaluation finished, and either publication or the requested dry run finished.
- **1** means configuration, authentication, or a publish request failed. If a publish request timed out, rerun the same command and check the same worksheet.
- **2** means a search or evidence read was incomplete. The program prints the observed counts and gap scope and leaves the destination intact. Correct the access, query, or connectivity problem and rerun the same dates. A complete report requires an account that can see the relevant Jira records.

Publication uses a single atomic Sheets batch. Re-running the same dates and timezone on the same owned tab replaces that tab's data. The workbook remains collaboratively editable, so run one refresh at a time for a given tab.

## Historical parity and tests

~~~bash
python -m unittest discover -s tests -v
node --test tests/*.test.cjs
~~~

The committed tests use synthetic data. They cover custom windows, local Monday boundaries, cross-timezone midnight, both DST changes, Jira pagination, evidence flags, redaction, five-group ranking, incomplete reads, and idempotent publication.

Run the ordinary generator for the historical dates before comparing. The recovered run settings show **America/New_York**, from **2026-11-01 04:00 UTC** inclusive through **2026-12-05 05:00 UTC** exclusive. The normal row generator contains no historical ticket keys, comment IDs, or date-specific exceptions.

~~~bash
python -m itsd_report --start 2026-11-01 --end 2026-12-04 --timezone America/New_York
python -m itsd_report.compare --six-id SIX_COLUMN_SHEET_ID --proposed-id PROPOSED_FORMAT_SHEET_ID --actual-id INTAKE_SHEET_ID --actual-tab "ITSD 2026-11-01 to 2026-12-04 America_New_York" --expected-count 79
~~~

The comparison alone reads the reference sheets. It takes the key, evidence links and flags from the six-column workbook, and the grouping and problem from the proposed-format Tickets tab. It compares comment identities independently of URL formatting. The six-column reference has no resolution timestamp, so that field is unverified in this comparison. The comparison prints aggregates only. Keep actual and reference exports in the approved systems. See [validation results](VALIDATION.md).
