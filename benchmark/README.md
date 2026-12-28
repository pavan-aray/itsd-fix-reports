# Synthetic KB retrieval benchmark

[Open the offline comparison](comparison.html) to filter the 90 questions and inspect each method's first three results. [Full rankings](results.json) and [expected articles](fixtures.json) are available for replay.

The supplied ground truth assigns one article to each question. There are 36 fictional articles covering nine topic clusters, including 9 procedures intended for IT. The scanner split them into 72 passages. No Jira, Slack, Confluence, FAQ, Dottie or employee data enters this benchmark. The experiment tests article retrieval only. A correct result does not establish that Dottie ingested the source, selected a correct passage, followed policy or answered correctly.

## Measured results

| Method | First out of 90 | Top three | Top ten | MRR at 10 |
| --- | ---: | ---: | ---: | ---: |
| BM25 | 65 | 75 | 84 | 0.7854 |
| Cosine | 82 | 89 | 90 | 0.9485 |
| Hybrid | 74 | 85 | 90 | 0.8865 |

| Question type | Questions | BM25 first | Cosine first | Hybrid first |
| --- | ---: | ---: | ---: | ---: |
| Literal | 36 | 36 | 36 | 36 |
| Paraphrase | 36 | 15 | 32 | 24 |
| Similar alternatives | 18 | 14 | 14 | 14 |

Hybrid improved first place on nine questions and lost none relative to BM25. All nine gains were paraphrases. Cosine alone led on this fixture. Hybrid moved ten of cosine's correct first results down and recovered two misses. Equal-weight fusion can favor articles present in both rankings over a relevant result found by only one method. For example, q002 asks how to switch phones while the old device still works. The expected procedure was absent from the first ten BM25 results, first with cosine and third with fusion.

These are small, authored examples with no missing-answer class. They do not estimate real traffic, false acceptance on unanswerable questions or the effect of an answer change. Before selecting a production method, use a new held-out set with ambiguous questions, requests with no supporting article and similar employee and IT procedures. Keep answer correctness and retrieval relevance as separate checks.

## Method

1. Run the scanner's actual `KBIndex.gs` splitter and BM25 ranker via Node. Reuse the same titles, heading paths and passage text as embedding inputs. Ground-truth IDs and kinds are excluded from all search inputs.
2. Embed locally through Ollama on the loopback interface with the pinned Nomic model. Use the search document and query prefixes, 768 dimensions and no truncation. Check model identity before and after the run.
3. Store one point per passage in an isolated, persistent Qdrant local database in `.qdrant/`. Only the synthetic page ID accompanies each vector. The collection name depends on the article chunks, embedding model and input format. Reopen and verify every point before scoring. No remote database, server credential or company source is needed.
4. Rank pages by best passage, deduplicate and retain up to ten distinct pages per method. Qdrant uses exact cosine similarity locally. BM25 returns only hits with positive scores. Combine the rankings by equal-weight reciprocal rank fusion. Each result contributes `1 / (60 + one-based rank)` for each list in which it appears. Break ties by page ID.
5. Score the first expected result. MRR at ten is the mean reciprocal rank, counting zero outside the top ten. No parameters were fit to these questions.

## Reproduce

Use Python 3.12, Node and a running local Ollama instance with the exact model digest in `hybrid.py`. From the scanner repository root in PowerShell run the following commands.

~~~powershell
py -3.12 -m venv benchmark\.venv
benchmark\.venv\Scripts\python.exe -m pip install -r benchmark\requirements.txt
benchmark\.venv\Scripts\python.exe -B -m benchmark.run
benchmark\.venv\Scripts\python.exe -B -m benchmark.view
benchmark\.venv\Scripts\python.exe -B -m unittest discover -s tests -p test_hybrid.py
node --test tests/kb-lexical.test.cjs
~~~

The runner accepts only the pinned fictional fixture and takes no arguments. The first run creates the collection. Subsequent runs reuse its verified vectors and recompute the 90 query embeddings. The HTML report is self-contained. Open it locally after generation. Qdrant storage and the Python environment stay outside version control. Run one process per local database at a time. If a collection fails validation, preserve it for investigation before rebuilding a fresh synthetic database. There is no scheduled connector path to this experiment.
