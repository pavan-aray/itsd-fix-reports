"""Replay the synthetic comparison without a model service or live connectors."""

from collections import Counter
from pathlib import Path
from unittest import TestCase
from unittest.mock import patch
import json

from benchmark import hybrid as h, run, view


class RerankTest(TestCase):
    def test_weak_overlap_cannot_outvote_a_strong_semantic_match(self):
        lexical = ["distractor"]
        scores = {"best":0.81, "distractor":0.55}
        self.assertEqual(h.legacy_rrf(lexical, h.top(scores))[0], "distractor")
        self.assertEqual(h.fuse(lexical, scores)[0], "best")
        self.assertEqual(h.fuse(lexical, scores, scores)[0], "best")
        self.assertEqual(h.fuse([], scores), h.top(scores))

    def test_lexical_evidence_can_break_close_scores_and_context_can_reorder(self):
        scores = {"a":0.71,"b":0.70}
        self.assertEqual(h.fuse(["b"],scores)[0], "b")
        self.assertEqual(h.fuse(["a"],scores,{"a":0.3, "b":0.6})[0], "b")
        self.assertEqual(h.fuse(["b","b"],scores), h.fuse(["b"],scores))

    def test_reranking_only_uses_original_candidates(self):
        scores = {str(i): 0.5-i*0.01 for i in range(12)}
        article = dict(scores, **{"10":0.8,"11":0.9})
        out = run.rank(["10"], scores, article)
        self.assertEqual(out["article"][0], "11")
        self.assertEqual(out["hybrid"][0], "10")
        self.assertNotIn("11", out["hybrid"])
        self.assertEqual(len(out["hybrid"]), 10)

    def test_no_mismatched_corpora_or_invalid_scores(self):
        for other in ({"x":0}, {"a":float("nan")}, {"a":2}, {}):
            with self.assertRaises(ValueError):
                h.fuse([], {"a":0}, other)
        with self.assertRaises(ValueError):
            h.fuse(["x"], {"a":0})

    def test_whole_article_model_has_its_own_identity_and_prefixes(self):
        doc = [{"id":"p01", "title":"Guide", "body":"Text"}]
        self.assertNotEqual(h.corpus_id(doc), h.corpus_id(doc,article=True))
        response = {"model":h.ARTICLE_MODEL, "embeddings":[[1.0] * h.DIMENSIONS]}
        with patch.object(h, "local_request", return_value=response) as request:
            h.embed(["prompt"], query=True, article=True)
            payload = request.call_args.args[1]
            self.assertEqual(payload["input"], ["task: search result | query: prompt"])
            self.assertFalse(payload["truncate"])
            self.assertEqual(payload["model"],h.ARTICLE_MODEL)

    def test_labels_cannot_affect_ranking(self):
        q = {"id":"h001","kind":"literal","relevant":["a"]}
        inputs = ({"h001":["b"]}, {"h001":{"a":0.7,"b":0.5}}, {"h001":{"a":0.3,"b":0.8}})
        a = run.evaluate([q], *inputs)["details"][0]
        b = run.evaluate([{**q,"kind":"contrast","relevant":["b"]}], *inputs)["details"][0]
        self.assertEqual(a["rankings"],b["rankings"])
        self.assertNotEqual(a["ranks"],b["ranks"])

    def test_blind_questions_pinned_unique_and_balanced(self):
        data = run.load_fixture()
        queries = run.load_holdout(data)
        self.assertEqual(Counter(q["kind"] for q in queries),
                         {"literal":36, "paraphrase":36, "contrast":36})
        with patch.object(Path,"read_text",return_value="{}"):
            with self.assertRaisesRegex(ValueError,"Unreviewed"):
                run.load_holdout(data)

    def test_all_saved_scores_match_independent_rank_replay(self):
        report = json.loads((run.HERE / "revised-results.json").read_text(encoding="utf-8"))
        data, chunks, original_lexical = run.prepare()
        holdout = run.load_holdout(data)
        fresh_lexical = run.lexical_holdout(data["pages"], holdout, chunks)
        self.assertEqual(report["fixture_sha256"],run.FIXTURE)
        self.assertEqual(report["holdout_sha256"],run.HOLDOUT)
        self.assertEqual(report["article_weight"],h.ARTICLE_WEIGHT)
        self.assertEqual(report["lexical_cap"],h.LEXICAL_CAP)
        run.validate_original(report["sets"]["original"])
        titles = {p["id"]:p["title"] for p in data["pages"]}
        for key, questions, lexical in [("original",data["queries"],original_lexical),
                                        ("holdout",holdout,fresh_lexical)]:
            result = report["sets"][key]
            rows = view.join_questions(questions,result["details"],titles)
            for row in rows:
                ranks = row["rankings"]
                self.assertEqual(lexical[row["id"]],ranks["bm25"])
                self.assertEqual(ranks["legacy"], h.legacy_rrf(ranks["bm25"],ranks["cosine"]))
                candidates = set(ranks["bm25"] + ranks["cosine"])
                for method in ("bounded","hybrid"):
                    self.assertTrue(set(ranks[method]) <= candidates)
            for kind, summary in result["summary"].items():
                selection = [r for r in rows if kind=="all" or r["kind"] == kind]
                self.assertEqual(len(selection),summary["questions"])
                for method in run.METHODS:
                    self.assertEqual(summary[method],h.metrics([r["ranks"][method] for r in selection]))
