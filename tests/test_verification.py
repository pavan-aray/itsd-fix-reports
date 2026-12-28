"""Exercise the verification gate and replay all judgments with no live models."""

from copy import deepcopy
import json
from pathlib import Path
from unittest import TestCase
from unittest.mock import patch

from benchmark import answer_check, verification as gate, verification_eval as audit, verify_run as run
from benchmark import verification_view as view


class EvidenceTest(TestCase):
    def setUp(self):
        self.packet = {
            "pages":[{"id":"a", "body":"## Check\nLook in the left drawer."},
                     {"id":"b", "body":"## Look\nGo upstairs.\n## Select\nChoose the blue folder."}],
            "questions":[{"id":"q", "articles":["a","b"], "question":"Where is the blue folder?"}],
        }
        self.supported = ["supported", "b", [[2,"Choose the blue folder"]], "Choose that folder."]

    def decision(self, review):
        return gate.evaluate_packet(self.packet, {"q":review})["q"]

    def test_exact_quote_and_runner_up(self):
        d = self.decision(self.supported)
        self.assertEqual(d["page"], "b")
        self.assertEqual(d["state"], "supported")
        self.assertEqual(d["candidates"], ["a","b"])
        self.assertEqual(d["anchors"], [{"section":2,"start":0,"end":22}])

    def test_fails_closed_without_dropping_candidates(self):
        for invalid in [None, [], {}, ["supported","x",[[2,"Choose the blue folder"]],"Wrong page"],
                        ["supported","b",[],"No evidence"],
                        ["supported","b",[[2,"Choose the red folder"]],"Invented"],
                        ["supported","b",[[1,"Choose the blue folder"]],"Wrong section"],
                        ["supported","a",[[True,"Look in the left drawer"]],"Invalid index"],
                        ["supported","b",[[1,"Go upstairs"],[2,"not present"]],"Mixed support"]]:
            d = self.decision(invalid)
            self.assertIsNone(d["page"])
            self.assertEqual(d["reason"], "invalid evidence")
            self.assertEqual(d["candidates"], ["a","b"])
        self.assertEqual(gate.evaluate_packet(self.packet, {})["q"]["state"], "review")

    def test_partial_and_uncertain_stay_in_review_even_with_a_quote(self):
        for status in ("partial","uncertain","missing"):
            d = self.decision([status, *self.supported[1:]])
            self.assertEqual(d["reason"], status)
            self.assertEqual(d["state"], "review")
            self.assertIsNone(d["page"])

    def test_changed_question_or_source_invalidates_fingerprint(self):
        before = gate.fingerprint(self.packet)
        for field, attr in (("pages","body"), ("questions","question")):
            modified = deepcopy(self.packet)
            modified[field][0][attr] += "!"
            self.assertNotEqual(gate.fingerprint(modified), before)
        with self.assertRaises(ValueError):
            gate.evaluate_packet(self.packet, {"other":self.supported})
        with self.assertRaises(ValueError):
            json.loads('{"x":1,"x":2}', object_pairs_hook=audit.unique)

    def test_extractor_cannot_choose_the_question_or_special_tokens(self):
        result = answer_check.extract([2,9,4,0,9], [1,9,3,5,9], [None,0,1,1,None],
                                      [(0,0),(0,5),(0,4),(5,7),(0,0)], "blue 40")
        self.assertEqual(result, {"start":0,"end":7,"margin":6})
        with self.assertRaises(ValueError):
            answer_check.extract([1,1], [1,float("nan")], [None,1], [(0,0),(0,1)], "x")


class ReplayTest(TestCase):
    @classmethod
    def setUpClass(cls):
        cls.records = audit.read(audit.REVIEWS)
        cls.report = audit.evaluate(cls.records)

    def test_reviewers_are_blind_and_top_two_are_preserved(self):
        _, _, cases = run.cases()
        self.assertEqual(len(cases), 180)
        for packet in run.packets():
            self.assertEqual(len(packet["questions"]), 60)
            for row in packet["questions"]:
                self.assertEqual(set(row), {"id","question","articles"})
                _, q, methods = cases[row["id"]]
                self.assertEqual(row["question"], q["text"])
                self.assertNotEqual(row["id"], q["id"])
                self.assertEqual(row["articles"], sorted(methods["sections"]["top"][:2]))
            for p in packet["pages"]:
                self.assertEqual(set(p), {"id","title","body"})

    def test_stale_and_incomplete_batches_fail(self):
        stale = deepcopy(self.records)
        stale[0]["fingerprint"] = "changed"
        with self.assertRaisesRegex(ValueError, "Stale"):
            audit.checked_decisions(stale)
        missing = deepcopy(self.records)
        missing[0]["reviews"].popitem()
        with self.assertRaisesRegex(ValueError, "invalid verdicts"):
            audit.checked_decisions(missing)

    def test_no_valid_answer_lost_and_all_ten_false_matches_held(self):
        self.assertEqual(self.report, audit.read(audit.RESULTS))
        audit.guard(self.report)
        orig = self.report["summary"]["original"]["all"]
        self.assertEqual(set(orig["false_matches_removed"]),
                         set("a017 a023 a029 d017 d029 d035 c017 c023 c029 c035".split()))
        for dataset, total, negatives, before in (("original",48,24,45), ("fresh",72,36,66)):
            result = self.report["summary"][dataset]["all"]
            self.assertEqual(result["methods"]["sections"]["correct"], before)
            self.assertEqual(result["retained"], before)
            self.assertEqual(result["lost"], [])
            self.assertEqual(result["methods"]["verified"]["correct"], total)
            self.assertEqual(result["correct_with_reference_section"], total)
            self.assertEqual(result["methods"]["verified"]["rejected"], negatives)
        self.assertEqual(self.report["summary"]["fresh"]["all"]["all_reference_quotes"], 72)
        self.assertEqual(self.report["summary"]["fresh"]["compound"]["all_reference_quotes"], 18)

    def test_regression_gate_checks_individual_losses(self):
        for field in ("lost", "unsupported_promotions", "incorrect_evidence"):
            changed = deepcopy(self.report)
            changed["summary"]["fresh"]["all"][field].append("failure")
            with self.assertRaisesRegex(ValueError, "Regression"):
                audit.guard(changed)

    def test_offline_ledger_replays_the_evidence(self):
        with patch.object(Path, "write_text") as write, patch("builtins.print"):
            view.main()
        html = write.call_args.args[0]
        self.assertEqual(html, (run.ROOT / "verification.html").read_text(encoding="utf-8"))
        self.assertIn("default-src 'none'", html)
        self.assertNotIn("https://", html)
        data = json.loads(html.split('id="data">')[1].split("</script>")[0])
        for row in data["rows"]:
            if row["after"]:
                self.assertTrue(row["quotes"])
            for n, excerpts in row["quotes"].items():
                text = data["pages"][row["inspected"]]["sections"][int(n)-1][1]
                for quote in excerpts:
                    self.assertIn(quote, text)
