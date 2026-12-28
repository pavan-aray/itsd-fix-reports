# Which part of a KB article should we search?

The [follow-up verification study](VERIFICATION.md) revisits all ten unsupported section matches and tests 108 additional questions.

[Explore the 72 held-out questions](long-comparison.html) · [Inspect all scores and decisions](long-results.json) · [Short article benchmark](README.md)

**Keep heading-based chunking.** In this longer synthetic set, section cosine retrieved the correct article for all 48 answerable questions. Whole-article cosine and revised hybrid each found 44. The advantage came mainly from specific steps buried in longer procedures. Keep short, single-procedure pages intact when they fit. For multi-step pages, index headings with the parent title and retain a link to the full article for prerequisites and context. For review, show the best one or two sections and check that the requested action is actually documented.

## First article before any score cutoff

All methods searched the same 18 fictional articles of 3,238 to 3,839 characters each, with 90 sections. Each type below has 12 held-out questions.

| Method | Direct | Paraphrased | Similar procedures | Detailed step | Total correct | Correct in top three |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Whole-article cosine | 12 | 11 | 12 | 9 | 44/48 | 48/48 |
| Revised hybrid | 12 | 11 | 11 | 10 | 44/48 | 48/48 |
| Section cosine | 12 | 12 | 12 | 12 | 48/48 | 48/48 |

Whole-article cosine and hybrid both succeeded on 43 and both missed three. The hybrid rescued a detailed question about resuming a paused work timer. It lost a home printing question that mentioned an office pickup receipt. Both placed the wrong article first for a newly assigned app seat, a paused home print queue and the reminder hour of a delegated task. In each miss the correct article ranked second.

**Finding an article and finding the step are separate checks.** After choosing an article, all methods used the same section search within it. Whole-article and hybrid retrieval each surfaced the labeled phrase in the first passage 43 times and in either of the first two 44 times. With section cosine the counts were 46 and 47. The most relevant section typically took about 680 characters. Reading the same number of characters from the beginning of each winning article surfaced only 7 of the 48 target phrases for each method.

The two section-search misses illustrate the distinction. For a question about how to tell an app has fully closed, the second passage contained the instruction to wait for its tray symbol to disappear. For the newly assigned app seat, section search picked the correct document, but neither of its first two passages showed how to refresh assignments.

## When the KB has no procedure

Each method had a separate cutoff fitted on 36 other questions. A return here is a suggested article. This experiment never generated an answer. The supported and unsupported columns below refer to different sets of questions.

| Method | Cutoff | Correct of 48 | Wrong of 48 | Held of 48 | Unsupported returns on related topics | Unsupported returns on unrelated topics |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Whole-article cosine | 0.6420 | 10 | 0 | 38 | 0/12 | 0/12 |
| Revised hybrid | 0.4658 | 40 | 3 | 5 | 11/12 | 0/12 |
| Section cosine | 0.4575 | 45 | 0 | 3 | 10/12 | 0/12 |

The whole-article cutoff suppressed 34 correct first choices. Hybrid and section cosine often mistook a related topic for a documented solution. For example, they both returned the file recovery article for restoring a file after the bin entry expires. The article explains recovery only while the entry is present. Treat such hits as possible coverage for manual review. Require supporting instructions before marking a question covered.

**Equal review workload.** As a secondary check after the run, we took each method's 36 highest scores across the 72 test questions, ignoring its cutoff. Section cosine returned 35 correct articles and one unsupported match. Whole-article cosine returned 31 correct articles and five unsupported matches. Hybrid returned 31 correct articles, one wrong article and four unsupported matches. This compares the same volume of reviews without changing any fitted cutoff.

## What if a page is much longer?

EmbeddingGemma reported a 2,048-token context window. All 18 standalone articles and all 90 sections embedded with truncation disabled. Three manuals assembled from six procedures each measured 20,028, 21,331 and 22,337 characters. The local model rejected all three whole manuals because they exceeded its context window. They are a separate capacity check and contribute no ranking scores. Split by heading and further divide any section that exceeds the token budget, reserving space for titles and model prefixes. Avoid silently dropping the end of a page.

## How the test works

Three authors created [access](long/access.json), [devices](long/devices.json) and [collaboration](long/collaboration.json) examples. Each set includes three pairs of closely related procedures. Every procedure has five headings, four questions with a unique supporting phrase, one plausible question with no documented solution and one unrelated question. A near miss can mention a supported topic without having an actionable answer. For example, the recovery bin article explains its expiry date but gives no way to restore a document after expiry.

Commit `afec10e` fixed the fixtures, split, scoring and cutoff selection rule before the first run. The 18 articles are searchable for every query. Questions for password recovery, wireless setup and meeting changes provide the calibration set of 24 supported and 12 unsupported requests. Questions for reader permissions, app sign-in, printing, remote desktops, mailboxes and file recovery form the test set. No procedure pair contributes questions to both sets. The evaluator sends only synthetic text to the local models. Expected IDs, labels and evidence stay out of ranking.

* **Whole article** uses one EmbeddingGemma vector per article and exact cosine similarity.
* **Revised hybrid** reuses the existing ranker. It pools the ten best BM25 pages and ten best Nomic passage matches, then scores each candidate with 75% article cosine and 25% best Nomic passage cosine plus 0.02 divided by BM25 rank when present.
* **Sections** uses EmbeddingGemma for all 90 passages produced by the scanner's heading splitter. The highest passage score determines the article score. This control keeps the encoder fixed while changing the amount of context.
* **Evidence** uses the same EmbeddingGemma passage ranking within each winning article. The check looks for the designated phrase verbatim in one or two passages. This tests whether a reviewer would see the relevant text. Other wording may also be useful. A matching phrase alone cannot establish that a generated answer is accurate.
* **Cutoffs** apply independently to each method's top score. Select the cutoff that maximizes the average of correct article returns per supported question and correct rejections per unsupported question on the calibration set. Break ties by fewer unsupported returns, then the higher cutoff. The held-out decisions use those fixed cutoffs.

The 12 detailed questions deliberately target sections four and five. That makes the opening passage a weak baseline. The 12 related but unsupported test questions are generally shorter than the supported questions. They and the 12 unrelated queries should be interpreted separately. These small, authored sets share source articles within each pair. The counts describe this experiment and do not estimate live performance or Dottie's ability to answer.

## Reproduce locally

Use the [same dependencies and pinned local models](README.md#reproduce) as the short benchmark. From the scanner repository root run the following in PowerShell.

~~~powershell
benchmark\.venv\Scripts\python.exe -B -m benchmark.long_eval
benchmark\.venv\Scripts\python.exe -B -m benchmark.long_report
benchmark\.venv\Scripts\python.exe -B -m unittest discover -s tests -p test_long_eval.py
~~~

The first command checks the fixture hashes, refuses extra inputs, embeds without truncation and verifies the three local cosine collections after reopening Qdrant. The second and third commands replay the saved scores with no embedding service. No live connector or scheduled job is involved.
