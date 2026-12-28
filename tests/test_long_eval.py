"""Replay the long-document comparison without calling the embedding service."""

from collections import Counter
import json
from pathlib import Path
from unittest import TestCase
from unittest.mock import patch

from benchmark import hybrid as h, long_eval as ev, long_report


class LongArticleTest(TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pages, cls.questions = ev.fixtures()
        cls.chunks, cls.bm = ev.lexical(cls.pages, cls.questions)

    def test_pinned_balanced_families(self):
        ev.validate(self.pages, self.questions)
        with patch.object(Path, "read_text", return_value="{}"), self.assertRaisesRegex(ValueError, "Unapproved"):
            ev.fixtures()
        self.assertEqual(len(self.chunks), 90)
        self.assertEqual(Counter(c["id"] for c in self.chunks), {p["id"]:5 for p in self.pages})
        for i in range(1, 19, 2):
            self.assertEqual(f"p{i:02}" in ev.CALIBRATION, f"p{i+1:02}" in ev.CALIBRATION)
        for split, count in ((True, 6), (False, 12)):
            kinds = Counter(q["kind"] for q in self.questions if (q["source"] in ev.CALIBRATION) == split)
            self.assertEqual(kinds, {kind:count for kind in ev.POSITIVE + ev.NEGATIVE})

    def test_label_checks(self):
        q = next(q for q in self.questions if q["kind"] == "near")
        with self.assertRaisesRegex(ValueError, "Unexpected answer"):
            ev.validate(self.pages, [dict(v, section=1) if v is q else v for v in self.questions])
        q = next(q for q in self.questions if q["kind"] == "contrast")
        with self.assertRaisesRegex(ValueError, "Ambiguous evidence"):
            ev.validate(self.pages, [dict(v, evidence="missing proof") if v is q else v for v in self.questions])

    def test_threshold_ties_reject_unsupported_and_require_both_classes(self):
        choose = ev.calibrate
        self.assertEqual(choose([(0.7, True, True), (0.6, False, False)]), 0.7)
        self.assertGreater(choose([(0.7, True, True), (0.7, False, False)]), 0.7)
        self.assertGreater(choose([(0.7, True, False), (0.6, False, False)]), 0.7)
        for data in ([], [(0.2, True, True)], [(float("nan"), True, True), (0.4, False, False)]):
            with self.assertRaises(ValueError):
                choose(data)

    def test_original_fusion_and_shared_passage_lookup(self):
        whole, nomic, section = {"a":0.53,"b":0.51}, {"a":0.3,"b":0.5}, {"a":0.42,"b":0.41}
        out = ev.predict(["a","b"], nomic, whole, section, {"a":[0,1,2], "b":[5,4,3]})
        self.assertEqual(out["article"]["top"][0], "a")
        self.assertEqual(out["sections"]["passages"], [0,1])
        self.assertEqual(out["hybrid"]["top"], h.fuse(["a","b"], nomic, whole))
        self.assertEqual(out["hybrid"]["passages"], [5,4])
        self.assertAlmostEqual(out["hybrid"]["score"], 0.75 * 0.51 + 0.25 * 0.5 + 0.01)

    def test_context_failure_is_distinct_from_an_outage(self):
        with patch.object(ev, "HTTPConnection") as connection:
            conn = connection.return_value
            response = conn.getresponse.return_value
            response.status = 400
            response.read.return_value = b'{"error":"input length exceeds context length"}'
            self.assertEqual(ev.probe_manual(self.pages[:6])["outcome"], "over_limit")
            self.assertFalse(json.loads(conn.request.call_args.args[2])["truncate"])
            response.status = 503
            with self.assertRaises(RuntimeError):
                ev.probe_manual(self.pages[:6])

    def test_replay_thresholds_ranks_evidence_and_totals(self):
        report = json.loads((ev.ROOT / "long-results.json").read_text(encoding="utf-8"))
        metadata = report["metadata"]
        self.assertEqual(metadata["fixtures"], ev.PINS)
        self.assertEqual(metadata["article_digest"], h.ARTICLE_DIGEST)
        self.assertEqual(metadata["nomic_digest"], h.MODEL_DIGEST)
        self.assertFalse(metadata["truncate"])
        self.assertEqual(metadata["collections"]["article"], h.corpus_id(self.pages, article=True))
        self.assertEqual(metadata["collections"]["nomic"], h.corpus_id(self.chunks))
        sections = [{"id":c["id"], "title":c["title"], "body":c["heading"]+"\n"+c["text"]} for c in self.chunks]
        self.assertEqual(metadata["collections"]["sections"], h.corpus_id(sections, article=True))
        predictions = {}
        for row in report["details"]:
            predictions[row["id"]] = {}
            for method, values in row["methods"].items():
                self.assertEqual(len(set(values["top"])), h.DEPTH)
                self.assertEqual(len(set(values["passages"])), 2)
                predictions[row["id"]][method] = {k:values[k] for k in ("top", "score", "passages")}
        thresholds, rows = ev.assess(self.questions, self.pages, self.chunks, predictions)
        self.assertEqual(thresholds, report["thresholds"])
        self.assertEqual(rows, report["details"])
        self.assertEqual(ev.summaries(rows), report["summary"])
        for m in ev.METHODS:
            table = report["summary"]["test"]["all"][m]
            self.assertEqual(table["accepted_correct"] + table["accepted_wrong"] + table["held"], 48)
            self.assertEqual(table["unsupported_returns"] + table["rejected"], 24)
            self.assertLessEqual(table["evidence_hit"], table["two_hit"])
            self.assertLessEqual(table["two_hit"], table["top1"])
        # A change in held-out scores must never shift a fitted cutoff.
        for row in rows:
            if row["split"] == "test":
                for pred in predictions[row["id"]].values():
                    pred["score"] = 1.0
        self.assertEqual(ev.assess(self.questions, self.pages, self.chunks, predictions)[0], thresholds)

    def test_equal_volume_and_saved_viewer(self):
        data = json.loads((ev.ROOT / "long-results.json").read_text(encoding="utf-8"))
        test = [r for r in data["details"] if r["split"] == "test"]
        audit = long_report.equal_volume(data["details"])
        self.assertEqual(audit, long_report.equal_volume(test))
        for result in audit["all"].values():
            self.assertEqual(result["budget"], 36)
            self.assertEqual(result["correct"] + result["wrong"] + result["unanswerable"], 36)
        with patch.object(Path, "write_text") as write:
            long_report.main()
            rendered = write.call_args.args[0]
        self.assertEqual(rendered, (ev.ROOT / "long-comparison.html").read_text(encoding="utf-8"))
        self.assertEqual(rendered.count("<article "), 72)
        self.assertEqual(rendered.count("<details>"), 72 * 3 * 2)
        self.assertIn("default-src 'none'", rendered)
        self.assertNotIn("https://", rendered)
