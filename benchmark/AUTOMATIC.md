# Automatic answer verification

[Interactive results](automatic.html) · [Scored cases](automatic-results.json) · [First test before fixes](auto-first-test.json) · [Earlier assisted study](VERIFICATION.md)

## What the benchmark measures

An answer counts as retained when the verifier returns the expected article for the same question. The evidence check also requires that the output contains the reference section with the complete labeled passage. For two-part questions it requires both supporting phrases. The verifier recommends source sections. It does not generate or evaluate a final conversational answer.

| Evaluation | Answerable | Correct articles before → after | Unsupported | False returns before → after | Correct citations after |
| --- | ---: | ---: | ---: | ---: | ---: |
| Prior development cases | 120 | 111 → 120 | 60 | 45 → 0 | 120 |
| First 36 new cases, initial attempt | 24 | 24 → 19 | 12 | 11 → 5 | 19 |
| Same 36 after fixes | 24 | 24 → 24 | 12 | 11 → 0 | 24 |
| Final unseen 24, first attempt | 16 | 13 → 16 | 8 | 7 → 1 | 16 |
| **Final total, each case counted once** | **160** | **148 → 160** | **80** | **63 → 1** | **160** |

**No valid answer was lost in the final run.** All 148 previously correct returns survived and the verifier recovered 12 more, six from wrong articles and six from holds. All 160 correct returns contained the required reference evidence. Only the last 24 questions were unseen by the final rules. Use those to judge transfer, and the combined count to check regressions.

### What still failed

On the final unseen set, the verifier corrected the choice of survey versus quiz in both directions and recovered the frame-by-frame editing instructions. It incorrectly accepted one unsupported question, t017. The question asked about showing a follow-up prompt only to people who gave a low rating. Instructions for adding ordinary survey questions do not establish conditional branching. The verifier checked the general operation but missed the eligibility condition. That result remains in the benchmark. Before using the recommendations to claim full coverage, test conditional visibility, audience restrictions and other prerequisites on more independent examples.

### Development history

* The older test contains 72 held-out long-article questions and the 108 follow-up questions from the earlier assisted study. Its 36 original calibration cases remain excluded. All 180 were available during development. The comparison begins with the previous section-cosine rule. The previous agent-assisted method also found all 120 correct articles. Its verdicts do not enter this pipeline.
* [Six new articles and 36 questions](auto-holdout.json) were authored separately, validated and fixed in commit `7d6708d`. They were searched against 24 articles. The first decision rules were frozen at `4006a64`. That run lost five valid responses. Two terse follow-ups and a status-indicator question were treated as unrelated actions. The verifier also missed a threshold written as a word and switched an equipment request to the classroom procedure. Five related but unsupported questions were returned.
* The regression gate detected every lost article. The revision uses the whole question for references back to an earlier action, checks the unit next to a written count, and gives additional weight to both alternatives in explicit choices. It also looks for evidence of a requested capability. The first 36 cases became development examples during these corrections.
* Commit `64833d5` froze those changes before [four more articles and 24 questions](auto-transfer.json) were scored against 28 articles. The last set introduces editing and learning software. It has four supported question types and two unsupported types per article. The sets share invented language and a single-heading answer format. Results on these small sets cannot establish reliability on real employee questions.

## What the code decides

The [runner](automatic.py) takes one command for the complete benchmark. It does not read previous reviewer decisions, issue review packets, ask for votes or call Codex. The only role of generative agents in this experiment was authoring fictional test data and implementation. No reviewer judges any case during inference.

1. The [signal generator](auto_signals.py) validates fixed fixture hashes and article structure. It sends only text to the local models. It computes EmbeddingGemma cosine scores over the heading sections in local Qdrant. It keeps the two best distinct articles and the three strongest sections per article. If the question gives a rejected alternative or a second request, it also scores a focused query. No model input includes expected article ID, example ID, label, reference quote or original question order.
2. Each section gets a local MiniLM relevance score. Electra QNLI scores one primary passage per candidate. The primary passage maximizes cosine plus 0.018 times relevance. Both models' raw scores overlap substantially across answerable and unsupported requests. Neither supplies a reliable standalone yes or no.
3. The [decision rules](auto_policy.py) use cosine as the main ranking signal. They add small cross-encoder adjustments and credit shared phrases and terms for the requested alternative. They penalize single-item procedures when the user explicitly asks for a recurring change. A close tie favors the original first article. Treat the displayed score as a ranking value. It has no calibrated probability interpretation.
4. The verifier looks for the requested action, object, schedule, quantitative threshold and timing conditions in the candidate article. It checks secondary requests separately while allowing a short follow-up to refer back to the first action. Weak or missing support produces a hold. Candidates stay accessible even for a hold. This ruleset uses English phrasing and heuristics. It cannot establish full semantic entailment or resolve conflicting source versions.
5. The output quotes three complete sections from one article and can include a fourth when it covers an omitted term or timing condition. It does not generate an employee response. After the decision, the evaluator checks the article ID and whether the cited source includes the reference phrase, including both phrases for a compound question. Returning several sections is more forgiving than identifying the one best instruction.

### Regression protection

The old section cosine cutoff remains fixed at 0.4574671607717215. Before and after counts refer to correct first articles returned after applying each method's decision rule. The tests compare identities so recovering one answer cannot mask a different loss. The full run refuses to replace saved results on a lost valid article or a missing reference passage, even for answers that the baseline missed. This safeguard requires labeled fixtures. It does not guarantee future recall. A hold never publishes anything.

The local models, Qdrant and synthetic fixtures are isolated from the live Monday scanner. Its Jira and Confluence workflow and publishing policy remain unchanged. No company data, model weights, machine paths or credentials are part of the automatic benchmark.

## How to run it

From the repository root, use the existing [benchmark environment](README.md#reproduce) with Python 3.12, Node, local Qdrant and the pinned EmbeddingGemma model in Ollama. The verification dependencies include NumPy, ONNX Runtime and tokenizers. The optional setup command checks existing files and downloads missing pinned model files from the public Hugging Face package repository. It sends no question or article text. The benchmark itself never downloads a model.

~~~powershell
benchmark\.venv\Scripts\python.exe -m pip install -r benchmark\verification-requirements.txt
benchmark\.venv\Scripts\python.exe -B -m benchmark.auto_setup
benchmark\.venv\Scripts\python.exe -B -m benchmark.automatic run
~~~

The last command computes model signals and verification decisions for both sets and regenerates the report. It does not prompt for reviewers. Use one process at a time on the local Qdrant directory. The only inference service is Ollama on loopback. Both cross-encoders run on the CPU in the same Python process. The model files and vector database stay outside Git.

To validate saved scores without a model service or network access, use Python and Node.

~~~powershell
py -3.12 -B -m benchmark.automatic replay
py -3.12 -B -m benchmark.auto_view
py -3.12 -B -m unittest discover -s tests -p test_automatic.py
~~~

The replay command recalculates decisions from saved numeric inputs and compares them with the saved report. Use `py -3.12 -B -m benchmark.automatic score` to regenerate the outputs after changing the decision rules while keeping inference fixed. The published experiment computed the model inputs in batches, then ran the scoring command and independently replayed the results. For a fresh run that recomputes those inputs, use the full run command. Open [automatic.html](automatic.html) locally to search the questions and expand the source sections. GitHub displays the HTML source.
