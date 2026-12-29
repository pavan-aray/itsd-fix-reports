# Does the retrieved procedure actually answer the question?

For unattended verification, see the [automatic benchmark](AUTOMATIC.md). The assisted review below remains available for historical comparison.

[Open the case viewer locally](verification.html) · [Review the ten original mistakes](UNSUPPORTED.md) · [Check the scores](verification-results.json) · [Inspect the evidence](verification-records.json)

**Keep section retrieval and verify the proposed answer against the source.** The evidence review kept every previously correct article in these two synthetic sets. On the fresh set it corrected four wrong articles, recovered two answers below the original cutoff and withheld all 36 questions without a complete documented answer. The review used three independent Codex agents, each handling a different group of 60 questions. Python checked their citations. The scores describe this combined process. A standalone local extractor did considerably worse.

## What changed

The [short article comparison](README.md) favored whole articles. On [longer articles](LONG.md), searching headings located the right article on all 48 supported test questions. Its cutoff still let ten related but unsupported requests through and withheld three useful results. [Manual inspection](UNSUPPORTED.md) found two wrong procedures and eight cases where the retrieved topic lacked a necessary action or condition. The strongest false match concerned a file whose recovery window had expired.

The verification stage considers **the two highest-ranked articles from section cosine** even when the score falls below the old cutoff. Reviewers see the complete procedures in article ID order, with no indication of rank, cutoff, expected answer or question type. They must find the applicable action for the right object, conditions and actor, and support each requirement. A related fact or partial procedure stays available for review. They cannot invent a new procedure by joining two unrelated pages.

The [evidence gate](verification.py) checks that a selected article belongs to the candidate pair and every submitted quotation occurs verbatim in the claimed section. The agent assesses meaning. String matching alone cannot prove that the action solves the problem. A missing decision, invented quote or invalid location keeps the candidates for review and blocks importing a complete benchmark. The [scorer](verification_eval.py) checks the frozen packet fingerprint, then joins reference labels. It refuses to replace passing results if any previously correct match is lost, a supported decision cites the wrong article or section, or an unsupported request is promoted.

## Original test and fresh results

Original refers to the 72 held-out questions from the long article test. The earlier 36 calibration questions remain excluded. The [fresh set](verification-holdout.json) has 108 newly authored questions for the same 18 fictional pages. Each page has one direct request, a paraphrase, a similar-procedure choice, a fully supported two-part task, a related but unsupported request and a partially documented task. All 18 two-part controls were accepted and all 18 incomplete tasks were held. The old cutoff for each retrieval method was unchanged.

| Test | Method | Correct article | Wrong article | Answerable held | Unsupported returned | Unsupported held |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Original | Whole article | 10 | 0 | 38 | 0 | 24 |
| Original | Revised hybrid | 40 | 3 | 5 | 11 | 13 |
| Original | Section cosine | 45 | 0 | 3 | 10 | 14 |
| Original | Extractive model | 14 | 0 | 34 | 0 | 24 |
| Original | **AI review with source checks** | **48** | **0** | **0** | **0** | **24** |
| Fresh | Whole article | 10 | 0 | 62 | 3 | 33 |
| Fresh | Revised hybrid | 68 | 4 | 0 | 35 | 1 |
| Fresh | Section cosine | 66 | 4 | 2 | 35 | 1 |
| Fresh | Extractive model | 30 | 1 | 41 | 9 | 27 |
| Fresh | **AI review with source checks** | **72** | **0** | **0** | **0** | **36** |

Before cutoffs, whole article, hybrid and section cosine ranked 66, 68 and 68 of the fresh 72 correct articles first. The reference article was among the first two section results in every answerable case. A miss beyond the first two remains an untested failure mode. The comparison gives the reviewers two full documents and more compute than the score-only baselines.

### Tracking individual answers

* **Original** kept 45 of 45 correct returns. It recovered a billing unit change (a034), drawing seat selection (d032) and expanding grouped saves (c026). All ten false matches were held.
* **Fresh** kept 66 of 66 correct returns. Two genuine answers scored below the old threshold, covering a stapled printout (v011) and a short software assignment (v096). The runner-up article answered office versus home printing (v013), staff versus visitor recovery (v038), editing one versus many meetings (v068) and handing back a delegated reminder (v077).
* **Citation detail** covered the correct reference section for all 120 supported requests across the two sets. All 354 submitted quotes matched the stated sources. A stricter check required every full reference phrase to appear inside a submitted quote. It passed for 72 of 72 fresh and 47 of 48 original answers. The original print question d013 cited the release action but omitted the trailing instruction to remain at the printer. The viewer exposes the full source section. Keep surrounding instructions available when displaying evidence.

### Independence and limitations

The question author received article bodies without earlier questions or scores. A separate audit corrected swapped article identifiers before evaluation. We added two-part supported controls before scoring to reduce the risk of treating compound wording as a reason to reject. Commit `62e51ca` pinned the input and retrieval setup. Different agents reviewed the questions using [this protocol](JUDGE.md). Their decisions were recorded before the answer labels were joined for scoring. They saw other questions in the same batch. Each item had one reviewer. All reviewers were AI agents and the authors worked from the same small corpus.

These results measure article selection, supporting passages and decisions to withhold an answer. They do not establish production accuracy, Dottie's ingestion status, end-to-end answer quality, model independence or cost at scale. A wider test should include documents the correct procedure never reaches, conflicting versions, insufficient permissions, unsupported exceptions and paraphrases from a different author. The live Monday workflow still uses BM25. No company content was embedded, no Slack or Jira integration was added and no live report changed.

## Reproduce

For a deterministic replay use Python 3.12 and Node from the repository root. No model, network, connector or live credentials are needed.

~~~powershell
py -3.12 -B -m benchmark.verification_eval replay
py -3.12 -B -m benchmark.verification_view
py -3.12 -B -m unittest discover -s tests -p test_verification.py
~~~

The viewer runs locally in a browser. Filter to **False matches removed** or **Recovered answers**, then expand an entry to see the source quotes. GitHub displays the HTML source.

For a new independent run on these fixtures, follow the [local embedding setup](README.md#reproduce). The optional extractor needs [ONNX Runtime and tokenizers](verification-requirements.txt). Place the pinned [model](https://huggingface.co/onnx-community/roberta-base-squad2-ONNX/resolve/6d1aeed784b6386659454d3be72de76fad8b73db/onnx/model_int8.onnx) and [tokenizer](https://huggingface.co/onnx-community/roberta-base-squad2-ONNX/resolve/6d1aeed784b6386659454d3be72de76fad8b73db/tokenizer.json) in the ignored directory `benchmark/.models/roberta-base-squad2/`. File digests are checked by [answer_check.py](answer_check.py). The model compares its best contiguous answer span with the no-answer token in each of the first article's two best sections. A positive margin in either returns that article. This is a separate diagnostic. It is never a veto on the AI review.

~~~powershell
benchmark\.venv\Scripts\python.exe -m pip install -r benchmark\verification-requirements.txt
benchmark\.venv\Scripts\python.exe -B -m benchmark.verify_run retrieve
benchmark\.venv\Scripts\python.exe -B -m benchmark.answer_check
~~~

To reuse the saved [rankings](verification-rankings.json) and [extractive scores](extractive-scores.json) for a new review, run `py -3.12 -B -m benchmark.verify_run prepare` instead. For either path, give each of three new independent Codex sessions only [JUDGE.md](JUDGE.md) and one corresponding `benchmark/.review/packet-N.json` file. Have each write `benchmark/.review/verdicts-N.json` for N from 1 through 3. Keep evaluation labels and prior judgments out of the review context. Import and validate the new judgments before regenerating the viewer.

~~~powershell
py -3.12 -B -m benchmark.verification_eval import
py -3.12 -B -m benchmark.verification_view
~~~

Replay validates saved judgments. A new semantic review requires new judgments and can vary. Keep the packet files, local model files and Qdrant databases out of Git.
