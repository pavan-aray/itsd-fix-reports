# Automatic answer verification

[Interactive results](automatic.html) · [Scored cases](automatic-results.json) · [First test before fixes](auto-first-test.json) · [Earlier assisted study](VERIFICATION.md)

## Current results

The revised verifier kept the same article **and the same quoted sections for all 160 previously correct answers**. Across the original 240 questions, only one return decision changed. The unsupported survey question now goes on hold. Seven other holds have more specific reasons.

| Questions | Valid answers with evidence | Unsupported requests held | False returns |
| --- | ---: | ---: | ---: |
| Original 240 | 160 / 160 | 80 / 80 | 0 |
| 36 new, [first pass](auto-conditions-first.json) | 20 / 24 | 6 / 12 | 6 |
| Same 36 after revision | 24 / 24 | 12 / 12 | 0 |
| 24 follow-up, [first pass](auto-check-first.json) | 10 / 12 | 9 / 12 | 3 |
| Same 24 after revision | 12 / 12 | 12 / 12 | 0 |
| **Final regression run, 300 unique questions** | **196 / 196** | **104 / 104** | **0** |

**Interpretation.** Both new sets informed fixes. These final results establish regression coverage on the given examples. They cannot estimate performance on unseen questions. The two first passes used different versions of the rules. The dashboard compares section cosine with the final verifier. Across 300 questions, cosine returned 183 correct articles, six wrong articles and 87 unsupported matches. It held seven valid questions. The verifier retained all 183 and recovered the other 13 valid answers.

## What the benchmark measures

An answer counts as retained when the verifier returns the expected article for the same question. The evidence check also requires that the output contains the reference section with the complete labeled passage. For two-part questions it requires both supporting phrases. The verifier recommends source sections. It does not generate or evaluate a final conversational answer.

### Why the survey question slipped through

In [the previous run](https://github.com/pavan-aray/itsd-fix-reports/blob/513af6658e88e4bdc5b4e0cd75b067a1b0b31157/benchmark/automatic-results.json), the verifier accepted one unsupported question out of 80. In [the survey case](auto-transfer.json) (`t017`), a learner should see a follow-up **only if they gave a low rating**. The second section of the survey article explains how to put a long-response field below a rating and make it optional. Its release settings apply to the entire survey. The other candidate concerns anonymous feedback. Neither article describes a rule that shows a field based on a previous answer. The earlier verifier recognized the survey and the follow-up but never checked what controlled visibility.

The revised verifier looks for a link between the action and its condition in the same instruction. A publication step can refer back to the visibility setting in the same section. It checks the requested object, trigger, direction and numeric threshold where present. It searches only the winning article and cites a qualifying section even if it fell outside the first three. If it finds no link, it holds the request. The rule never reads a question ID or answer label. Tests cover paraphrased positive rules, a different trigger or outcome, negation, separate instructions, decimal values, and distracting evidence on another page.

### How the new questions changed the verifier

The first policy was fixed at `00e7a7d` before scoring [36 new questions](auto-conditions.json). A separate author wrote them without seeing the verifier or its results. The new set adds six articles and searches all 34 articles (170 sections). The earlier sets keep their original article pools. Independent authors wrote the questions. No one adjudicated the results during inference.

* On the first pass the recall check caught four lost answers. Two described a restriction across adjacent steps, one described an automated routing rule through an event, and one used a paraphrase for withdrawing a scheduled item. Six false returns exposed incomplete checks for audience, extra actions, identity and selection of a subset. The revision connected visibility and publication in the same passage, checked the condition on an automatic rule and looked for constraints on each additional operation.
* At `ad2d2e9` the next [24 questions](auto-check.json) tested the same six articles using new wording. The verifier missed canceling a queued item and previewing books listed as titles. It accepted an unsupported retry, an unrecognized staffing condition and an unsupported availability filter. The final revision handles cancellation before a pending action, recognizes titles in a library context, and requires support for a second action's object and the distinguishing part of the trigger.
* Neither set was relabeled. The per-case first attempts linked above remain separate from the regenerated report. All 300 questions went through local embedding and cross-encoder inference. The saved numeric inputs for the original 240 matched the earlier run. After inference the rules were rerun on these fixed signals, and an offline replay reproduced the final report.

### Earlier results compared with section cosine

| Evaluation | Answerable | Correct articles before → after | Unsupported | False returns before → after | Correct citations after |
| --- | ---: | ---: | ---: | ---: | ---: |
| Prior development cases | 120 | 111 → 120 | 60 | 45 → 0 | 120 |
| First 36 new cases, initial attempt | 24 | 24 → 19 | 12 | 11 → 5 | 19 |
| Same 36 after fixes | 24 | 24 → 24 | 12 | 11 → 0 | 24 |
| Transfer set of 24, first attempt | 16 | 13 → 16 | 8 | 7 → 1 | 16 |
| **Previous total, each case counted once** | **160** | **148 → 160** | **80** | **63 → 1** | **160** |

### Development history

* The older test contains 72 held-out long-article questions and the 108 follow-up questions from the earlier assisted study. Its 36 original calibration cases remain excluded. All 180 were available during development. The comparison begins with the previous section-cosine rule. The previous agent-assisted method also found all 120 correct articles. Its verdicts do not enter this pipeline.
* [Six new articles and 36 questions](auto-holdout.json) were authored separately, validated and fixed in commit `7d6708d`. They were searched against 24 articles. The first decision rules were frozen at `4006a64`. That run lost five valid responses. Two terse follow-ups and a status-indicator question were treated as unrelated actions. The verifier also missed a threshold written as a word and switched an equipment request to the classroom procedure. Five related but unsupported questions were returned.
* The regression gate detected every lost article. The revision uses the whole question for references back to an earlier action, checks the unit next to a written count, and gives additional weight to both alternatives in explicit choices. It also looks for evidence of a requested capability. The first 36 cases became development examples during these corrections.
* Commit `64833d5` froze those changes before [four more articles and 24 questions](auto-transfer.json) were scored against 28 articles. The transfer set introduces editing and learning software. It has four supported question types and two unsupported types per article. The sets share invented language and a single-heading answer format. Results on these small sets cannot establish reliability on real employee questions.

## What the code decides

The [runner](automatic.py) takes one command for the complete benchmark. It does not read previous reviewer decisions, issue review packets, ask for votes or call Codex. Generative agents wrote fictional fixtures, inspected failures and implemented the rules. No reviewer judges any case during inference.

1. The [signal generator](auto_signals.py) validates fixed fixture hashes and article structure. It sends only text to the local models. It computes EmbeddingGemma cosine scores over the heading sections in local Qdrant. It keeps the two best distinct articles and the three strongest sections per article. If the question gives a rejected alternative or a second request, it also scores a focused query. No model input includes expected article ID, example ID, label, reference quote or original question order.
2. Each section gets a local MiniLM relevance score. Electra QNLI scores one primary passage per candidate. The primary passage maximizes cosine plus 0.018 times relevance. Both models' raw scores overlap substantially across answerable and unsupported requests. Neither supplies a reliable standalone yes or no.
3. The [decision rules](auto_policy.py) use cosine as the main ranking signal. They add small cross-encoder adjustments and credit shared phrases and terms for the requested alternative. They penalize single-item procedures when the user explicitly asks for a recurring change. A close tie favors the original first article. Treat the displayed score as a ranking value. It has no calibrated probability interpretation.
4. The verifier looks for the requested action, object, schedule, quantitative threshold and timing conditions in the candidate article. It checks secondary requests separately while allowing a short follow-up to refer back to the first action. Weak or missing support produces a hold. Candidates stay accessible even for a hold. This ruleset uses English phrasing and heuristics. It cannot establish full semantic entailment or resolve conflicting source versions.
5. The output quotes three complete sections from one article and can include a fourth when it covers an omitted term or timing condition. It does not generate an employee response. After the decision, the evaluator checks the article ID and whether the cited source includes the reference phrase, including both phrases for a compound question. Returning several sections is more forgiving than identifying the one best instruction.

### Regression protection

The old section cosine cutoff remains fixed at 0.4574671607717215. Before and after counts refer to correct first articles returned after applying each method's decision rule. The tests compare identities so recovering one answer cannot mask a different loss. The full run refuses to replace saved results on a lost valid article or a missing reference passage, even for answers that the baseline missed. This safeguard requires labeled fixtures. It does not guarantee future recall. A hold never publishes anything.

The local models, Qdrant and synthetic fixtures are isolated from the live Monday scanner. Its Jira and Confluence workflow and publishing policy remain unchanged. No company data, model weights, machine paths or credentials are part of the automatic benchmark.

## How to run it

For synthetic section embeddings, the automatic runner reuses an exact Qdrant collection first. When a new collection is needed, `.qdrant/sections.sqlite3` reuses document vectors by the hash of the encoder, its digest, dimensions and exact formatted input. The first new collection after upgrading warms this cache. An unchanged section can move without being re-encoded. The new collection contains only currently selected sections. Historical snapshots remain isolated for replay. This cache stores numeric vectors and checksums, excludes queries and source strings, and stays outside Git. The Google-hosted workflow never accesses this cache.

From the repository root, use the existing [benchmark environment](README.md#reproduce) with Python 3.12, Node, local Qdrant and the pinned EmbeddingGemma model in Ollama. The verification dependencies include NumPy, ONNX Runtime and tokenizers. The optional setup command checks existing files and downloads missing pinned model files from the public Hugging Face package repository. It sends no question or article text. The benchmark itself never downloads a model.

~~~powershell
benchmark\.venv\Scripts\python.exe -m pip install -r benchmark\verification-requirements.txt
benchmark\.venv\Scripts\python.exe -B -m benchmark.auto_setup
benchmark\.venv\Scripts\python.exe -B -m benchmark.automatic run
~~~

The last command computes model signals and verification decisions for all five sets and regenerates the report. It does not prompt for reviewers. Use one process at a time on the local Qdrant directory. The only inference service is Ollama on loopback. Both cross-encoders run on the CPU in the same Python process. The model files and vector database stay outside Git.

To validate saved scores without a model service or network access, use Python and Node.

~~~powershell
py -3.12 -B -m benchmark.automatic replay
py -3.12 -B -m benchmark.auto_view
py -3.12 -B -m unittest discover -s tests -p test_automatic.py
~~~

The replay command recalculates decisions from saved numeric inputs and compares them with the saved report. Use `py -3.12 -B -m benchmark.automatic score` to regenerate the outputs after changing the decision rules while keeping inference fixed. The published experiment computed the model inputs in batches, then ran the scoring command and independently replayed the results. For a fresh run that recomputes those inputs, use the full run command. Open [automatic.html](automatic.html) locally to search the questions and expand the source sections. GitHub displays the HTML source.
