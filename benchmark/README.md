# Synthetic article retrieval benchmark

Start with the [automatic verifier](AUTOMATIC.md) for the latest unattended run and [interactive results](automatic.html) across 240 synthetic questions. Only the earlier comparison below uses AI reviewers for evidence checks.

[Answer verification and recall checks](VERIFICATION.md) · [Manual review of ten unsupported returns](UNSUPPORTED.md) · [Explore all 180 evidence decisions](verification.html)

[Long article results and chunking recommendation](LONG.md) · [Explore competing procedures and missing answers](long-comparison.html)

[Explore both question sets](comparison.html) · [Read the manual review of all 16 misses](REVIEW.md) · [Revised rankings](revised-results.json) · [Original baseline](results.json)

## Results

The original 90 questions were used to diagnose failures and select the scoring rule. A separate author generated 108 [fresh questions](holdout.json) from the same 36 fictional articles without seeing the original queries, rankings or revised implementation. Every article received a literal question, a paraphrase and a question distinguishing similar situations. Checks rejected duplicate normalized questions and unrecognized labels. Commit `49bdd70` fixed the ranker and both fixture fingerprints before holdout scoring. Neither the input labels nor the weights changed after scoring.

| Method | First of 90 original | First of 108 fresh | Top three of 108 | Fresh MRR at 10 |
| --- | ---: | ---: | ---: | ---: |
| BM25 | 65 | 77 | 90 | 0.7834 |
| Passage cosine | 82 | 94 | 108 | 0.9306 |
| Original hybrid | 74 | 81 | 101 | 0.8479 |
| Bounded hybrid | 84 | 97 | 108 | 0.9398 |
| Whole-article cosine | 88 | 108 | 108 | 1.0000 |
| Revised hybrid | 88 | 107 | 108 | 0.9954 |

| Fresh first-place hits | Questions | BM25 | Passage cosine | Original hybrid | Bounded hybrid | Article cosine | Revised hybrid |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Literal | 36 | 35 | 34 | 35 | 36 | 36 | 36 |
| Paraphrase | 36 | 14 | 29 | 18 | 31 | 36 | 35 |
| Similar alternatives | 36 | 28 | 31 | 28 | 30 | 36 | 36 |

The change to scoring alone raised first place from 81 to 97 on the fresh questions with the same BM25 and passage inputs. Adding whole-article evidence brought the revised hybrid to 107. It gained 26 correct first results over the original hybrid with no losses. Whole-article cosine alone was best on this set. It recovered the mailbox setup question that the revised hybrid missed.

The original ranker treated presence on both lists as stronger evidence than a large semantic lead. At a rank constant of 60, an article tenth on both lists earned 0.0286 and one first on only one list earned 0.0164. On the original questions that demoted ten correct passage-cosine results. In six other cases, both methods favored the wrong article. See [the manual findings](REVIEW.md) for examples and caveats.

## How the comparison works

1. Use the scanner's actual `KBIndex.gs` splitter and BM25 code on the [fictional pages](fixtures.json). Reuse the same 72 sections on both question sets. Question labels and categories are excluded from scoring.
2. Use Nomic for the original passage cosine scores. Keep the highest scoring passage per article. Use a separate EmbeddingGemma collection for each complete short article, including its title and conditions. The local Ollama adapter checks both model digests. A model change or a new representation gets a separate Qdrant collection.
3. Keep the original ten best distinct BM25 hits and ten best passage-cosine hits as the shared hybrid candidate pool. The original hybrid adds `1 / (60 + rank)` for each list in which a page appeared.
4. For the bounded hybrid, add `0.02 / keyword rank` to the passage cosine score or zero if the page was outside the BM25 top ten. A weak keyword match cannot erase a semantic lead larger than 0.02.
5. For the revised hybrid use `0.75 × article cosine + 0.25 × passage cosine` with the same bounded keyword bonus. Break ties by semantic score and then article ID. The standalone article cosine control searches the entire short-article collection. The controls separate the scoring change from adding a second model and more context. The test does not isolate article length from model choice.
6. Compare the best expected article rank. MRR at ten averages the reciprocal rank and assigns zero to results outside the first ten. Replay all three original rankings before saving the fresh results.

Development experiments also included a local MiniLM cross-encoder on the original synthetic candidates and a local generative model on the six shared errors. The final runner uses only the two pinned embedding models. It needs neither an extra model download nor a generative call.

These are authored, answerable questions over short articles. The [separate long article test](LONG.md) includes competing procedures and unanswerable requests. Neither benchmark measures stale versions or shows whether Dottie ingested, retrieved or used these articles. The live Jira job continues to use its existing BM25 review. No Slack, Confluence, Jira, employee or Dottie content enters this experiment.

## Reproduce

Use Python 3.12, Node and a running local Ollama instance with both exact model digests in `hybrid.py`. From the scanner repository root in PowerShell run the following commands.

~~~powershell
py -3.12 -m venv benchmark\.venv
benchmark\.venv\Scripts\python.exe -m pip install -r benchmark\requirements.txt
benchmark\.venv\Scripts\python.exe -B -m benchmark.run
benchmark\.venv\Scripts\python.exe -B -m benchmark.view
benchmark\.venv\Scripts\python.exe -B -m unittest discover -s tests -p test_hybrid.py
benchmark\.venv\Scripts\python.exe -B -m unittest discover -s tests -p test_reranking.py
node --test tests/kb-lexical.test.cjs
~~~

The runner accepts only the two pinned fictional fixtures and takes no arguments. The first run creates the two collections. Subsequent runs verify and reuse 72 stored passage vectors and 36 article vectors, then recompute query vectors for both question sets. The HTML report is self-contained. Open it locally after generation. Qdrant storage and the Python environment stay outside version control. Run one process per local database at a time. If a collection fails validation, preserve it for investigation before rebuilding a fresh synthetic database. There is no scheduled connector path to this experiment.
