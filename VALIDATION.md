# Validation

## Synthetic suite

**Passed.** 27 tests passed with Python 3.11.9 using:

~~~bash
python -m unittest discover -s tests -v
python -m compileall -q itsd_report tests
~~~

The integration tests invoke the normal command handler and report pipeline with synthetic Jira pages, local redaction stubs and a fake Google endpoint. Included scenarios cover a second date range, midnight membership in New York and Kolkata, 23-hour and 25-hour DST days, a skipped local date, repeated Jira pages, unresolved and contradictory evidence, redaction, ranking and an identical write rerun. Grouping tests cover paraphrases, unrelated fixes with similar wording, incompatible roles and platforms, conflicting parameters or prerequisites, opposite actions, extra required actions, and matches that would only connect through a third ticket. Synthetic tests do not verify credentials, the production NLP model, or an actual Google Sheets API write.

## Grouping replay against the historical workbook

**Passed for group membership on the 79 published rows.** The ticket key, redacted problem, redacted solution, and reference group in the saved input matched the live Weekly intake tab. Running the ordinary grouping function on those columns reproduced all 21 pairs in the workbook's nine recurring groups. Running it again with the saved applicability notes produced the same memberships.

| Pair comparison across all 3,081 pairs | Original exact-text rule, workbook columns | Updated matcher, workbook columns | Updated matcher with applicability notes |
| --- | ---: | ---: | ---: |
| Historical same-fix pairs recovered | 1 of 21 | 21 of 21 | 21 of 21 |
| Pairs grouped across different reference groups or ungrouped rows | 0 of 3,060 | 0 of 3,060 | 0 of 3,060 |

The replay retained all 79 keys and returned five priority groups. The group names and ordering can differ from the manual workbook. Single-ticket labels in the workbook remain blank in generator output. The historical examples informed the workflow rules. This replay tests grouping on previously reviewed wording; it does not measure how the criteria generalize to new tickets or verify a fresh Jira scan or a Sheets write. No historical ticket data is included in the repository.

## Historical date settings

**Passed.** The original report settings specify America/New_York and inclusive local dates November 1 through December 4, 2026. The normal command calculated the same interval, 2026-11-01T04:00:00Z inclusive through 2026-12-05T05:00:00Z exclusive.

The recovered materials contain the prior Python collector, review rubric, final decisions, published manifests, and partial intermediate comment batches. They do not contain the complete raw search, comments, and change history for an independent replay. The saved decisions and the source spreadsheets are comparison references only.

## Separate comparison of the reference artifacts

These results check the references against each other or against the saved output metadata. They do not establish generator parity.

| Check | Result | Counts |
| --- | --- | --- |
| Six-column and proposed-format membership | Passed | 79 distinct each, 0 duplicates in either, 0 missing, 0 extra |
| Analyst and employee Jira comment IDs | Passed | 0 analyst mismatches, 0 employee mismatches |
| URL-only link formatting differences | Passed | 0 alternate representations in this check |
| Evidence flags in the six-column reference | Passed | 79 Yes/Yes, 0 non-Yes flags |
| Fix group in the proposed view against the saved output manifest | Passed | 79 matched, 23 blank, 0 group differences |
| Shared solution wording, excluding whitespace formatting | Passed | 0 content differences |
| Shared redacted problem and resolved timestamp | Unverified | The six-column reference does not expose these fields |

### New Slack Link gate

**Passed for the original qualifying cohort at live lookup.** Jira returned all 79 reference keys with the configured Slack Link field empty and zero of those keys with it populated. Applying this rule alone therefore removes 0 of the 79 on the observed live field values. The prior collector had no blanket Slack Link gate. It excluded Slack-origin tickets by channel and handoff evidence. Historical field values and the impact on all formerly evaluated tickets are unverified.

## Independent historical run

**Unverified.** The normal November 1–December 4 generator command calculated the correct bounds, then stopped before collection because the Python environment has no Jira API credential. There is no report from that run. The reader used for the reference checks authenticates through a separate connector and does not grant its tokens to the Python program.

| Generator-to-reference check | Status | Mismatch counts |
| --- | --- | --- |
| 79 distinct, duplicates, missing and extra keys | Unverified | Unavailable |
| Analyst comment ID | Unverified | Unavailable |
| Employee confirmation comment ID | Unverified | Unavailable |
| Both evidence flags | Unverified | Unavailable |
| Fix-group assignments, including blanks | Unverified | Unavailable |
| Shared redacted problem and solution wording | Unverified | Unavailable |
| Formatting-only URL differences | Unverified | Unavailable |

Run the authenticated generator against current Jira, label it a live rerun, and use the separate comparison command described in the README. The old manual decisions and wording and the reconstructed rules, redaction and grouping can differ independently of changes in Jira.
