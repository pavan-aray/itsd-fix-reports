"""Exercise the automatic decision path using only synthetic numeric model outputs."""

import json
from copy import deepcopy
from pathlib import Path
from unittest import TestCase
from unittest.mock import patch

from benchmark import auto_signals as signals, auto_view, automatic as auto
from benchmark import auto_policy as policy


class ValidationTest(TestCase):
    def setUp(self):
        self.chunks = [{"id":p} for p in ("a","b") for _ in range(3)]
        self.pair = [[[0,.8,2.,1.],[1,.6,2.],[2,.4,-1.]], [[3,.6,0.,-1.],[4,.4,1.],[5,.3,-2.]]]

    def test_bounded_and_disjoint_evidence(self):
        auto.checked_chunks(self.chunks,self.pair)
        for i, j, wrong in [(0,0,4), (0,0,-1), (0,1,float("nan")), (1,2,float("inf")),
                            (0,1,2.), (0,1,.3), (2,0,1)]:
            bad = deepcopy(self.pair)
            bad[0][i][j] = wrong
            with self.assertRaises(ValueError):
                auto.checked_chunks(self.chunks,bad)
        with self.assertRaises(ValueError):
            auto.checked_chunks(self.chunks,[self.pair[0],self.pair[0]])

    def test_scores_cannot_move_between_sources_or_questions(self):
        base = signals.identity(self.chunks, ["question"])
        self.assertNotEqual(base,signals.identity(self.chunks, ["other question"]))
        self.assertNotEqual(base,signals.identity(self.chunks[::-1], ["question"]))
        with self.assertRaisesRegex(ValueError,"different source"):
            auto.evaluate("prior",{"identity":"bogus","features":[]})

    def test_only_pinned_fixtures_are_accepted(self):
        with self.assertRaises(ValueError):
            signals.corpus("live")
        with patch.object(Path,"read_text",return_value="{}"), self.assertRaises(ValueError):
            signals.corpus("prior")

    def test_lost_and_regained_are_counted_independently(self):
        rows = [dict(id="old",before="a",after=None,expected="a",hit=False,candidates=["a","b"]),
                dict(id="new",before=None,after="a",expected="a",hit=True,candidates=["a","b"]),
                dict(id="bad",before=None,after="b",expected=None,hit=False,candidates=["a","b"])]
        result = auto.summarize(rows)
        self.assertEqual(result["before"]["correct"],result["after"]["correct"])
        self.assertEqual(result["lost"],["old"])
        self.assertEqual(result["recovered"],["new"])
        self.assertEqual(result["unsupported_passed"],["bad"])

    def test_unsupported_action_cannot_ride_on_a_strong_score(self):
        chunks = [dict(c, title="Inventory", heading="Inspections",
                       text="Open Inventory to check the device owner.") for c in self.chunks]
        for question in ("How do I export the inventory to another site?",
                         "How do I check a device and how do I download the entire inventory?"):
            decision = policy.verify(question,self.pair,chunks,[.3,.2])
            self.assertIsNone(decision["page"])
            self.assertTrue(decision["sections"])
        good = policy.verify("How do I check the device owner?",self.pair,chunks)
        self.assertEqual(good["page"],"a")

    def test_eligibility_requires_linked_evidence(self):
        query = "Can I show the badge only to members who chose a low budget?"
        supported = "If the selected budget is low, display the badge."
        chunks = [dict(c, title="Membership", heading="Choices", text="Open account settings.")
                  for c in self.chunks]
        # A rule on the runner-up must not be attributed to the winner.
        chunks[3]["text"] = supported
        for text in ("Show the badge. Choose a low budget for notifications.",
                     "If the budget is low, display the balance. Show the badge by default.",
                     "Show the badge only if a high budget is selected.",
                     "Show the badge only if a low priority is selected.",
                     "Do not show the badge when members choose a low budget.",
                     "Send the badge when members choose a low budget."):
            with self.subTest(text=text):
                chunks[0]["text"] = text
                decision = policy.verify(query,self.pair,chunks)
                self.assertIsNone(decision["page"])
                self.assertIn("condition",decision["reason"])
        chunks[0]["text"] = supported
        self.assertEqual(policy.verify(query,self.pair,chunks)["page"],"a")
        chunks[0]["text"] = "Show only the badge."
        self.assertEqual(policy.verify("How can I show only the badge?",self.pair,chunks)["page"],"a")

    def test_qualifying_passage_outside_top_three_is_cited(self):
        query = "Can I send an alert only when stock drops below 15?"
        chunks = [dict(c,title="Inventory",heading="Stock",text="Send an alert. Stock drops below 15.")
                  for c in self.chunks]
        chunks.append(dict(chunks[0]))
        for rule in ("Deliver an alert when stock drops under 50.",
                     "Send an alert when temperature drops below 15.",
                     "Send an alert when fuel drops below 15, and email the owner when stock rises above 15."):
            chunks[-1]["text"] = rule
            self.assertIsNone(policy.verify(query,self.pair,chunks)["page"])
        chunks[-1]["text"] = "Deliver an alert when stock drops under 15."
        result = policy.verify(query,self.pair,chunks)
        self.assertEqual(result["page"],"a")
        self.assertIn(6,result["sections"])
        self.assertLessEqual(len(result["sections"]),4)
        query = query.replace("15", "1.5")
        chunks[-1]["text"] = "Send an alert when stock drops below 1.8."
        self.assertIsNone(policy.verify(query,self.pair,chunks)["page"])
        chunks[-1]["text"] = "Send an alert when stock drops below 1.5, and email the owner when fuel is low."
        self.assertEqual(policy.verify(query,self.pair,chunks)["page"],"a")

    def test_visibility_depends_on_the_answer_not_just_field_order(self):
        q = "Can I show a follow-up question only to people who gave a low rating?"
        chunks = [dict(c,title="Feedback",heading="Fields",text="Make the second question optional.")
                  for c in self.chunks]
        for instruction, supported in (
            ("Add a score and display the next question.",False),
            ("Display the prompt when the score is high.",False),
            ("When the score is low, display the prompt.",True),
            ("Display the second question only if the rating is low.",True),
        ):
            with self.subTest(instruction=instruction):
                chunks[0]["text"] = instruction
                self.assertEqual(policy.verify(q,self.pair,chunks)["page"],"a" if supported else None)

    def test_shared_entity_does_not_substitute_for_trigger(self):
        chunks = [dict(c,title="Fleet",heading="Alerts",
                       text="Send a vehicle alert only if the vehicle is parked.") for c in self.chunks]
        for state, answer in (("parked","a"),("overheating",None)):
            q = "Can I send a vehicle alert only if the vehicle is " + state + "?"
            self.assertEqual(policy.verify(q,self.pair,chunks)["page"],answer)

    def test_action_on_an_unrelated_object_cannot_satisfy_a_second_request(self):
        chunks = [dict(c,title="Calendar",heading="Inspections",
                       text="Download the plan. Schedule a meeting.") for c in self.chunks]
        for obj, answer in (("meeting","a"),("delivery",None)):
            q = "How do I download the plan and schedule a " + obj + "?"
            self.assertEqual(policy.verify(q,self.pair,chunks,[.8,.2])["page"],answer)

    def test_missing_clause_and_contrast_are_independent_signals(self):
        self.assertEqual(signals.focus("How do I print at work instead of at home?"),
                         ("contrast","How do I print at work?"))
        self.assertEqual(signals.focus("Where is my plan and can I change the owner?"),
                         ("additional","can I change the owner?"))
        self.assertEqual(signals.focus("Can I change the owner?"),("",""))

    def test_recall_gate_blocks_replacement_for_any_reference_loss(self):
        for field in ("lost","missing_evidence"):
            values = {"lost":[],"missing_evidence":[]}
            values[field].append("sample")
            with self.assertRaisesRegex(ValueError,"sample"):
                auto.guard({"summary":{"test":{"all":values}}})


class AutoReplayTest(TestCase):
    def test_full_command_scores_all_sources_then_saves_without_review(self):
        def local_scores(chunks, texts, models):
            ds = {(90,180):"prior",(120,36):"new",(140,24):"transfer",
                  (170,36):"conditions",(170,24):"check"}[len(chunks),len(texts)]
            self.assertTrue(all(type(t) is str for t in texts))
            return json.loads(signals.cache(ds).read_text(encoding="utf-8"))

        with patch.object(auto.sys, "argv", ["automatic", "run"]), patch.object(
                signals, "LocalModels"), patch.object(signals, "infer", side_effect=local_scores) as infer, \
                patch.object(auto,"save") as save, patch.object(auto_view,"main") as view, patch("builtins.print"):
            auto.main()
        self.assertEqual(infer.call_count, len(signals.DATASETS))
        self.assertEqual(save.call_args.args[0],auto.OUTPUT)
        self.assertEqual(save.call_args.args[1],json.loads(auto.OUTPUT.read_text(encoding="utf-8")))
        view.assert_called_once()

    def test_full_replay_does_not_load_external_reviews_or_invoke_models(self):
        read = Path.read_text

        def without_reviews(path,*args,**kwargs):
            if path.name.startswith("verification-") and path.name != "verification-holdout.json":
                raise AssertionError(path.name)
            if path.name in ("extractive-scores.json","long-results.json") or ".review" in path.parts:
                raise AssertionError(path.name)
            return read(path,*args,**kwargs)

        with patch.object(Path,"read_text",without_reviews), patch.object(
                signals,"LocalModels",side_effect=AssertionError), patch.object(
                signals.h,"local_request",side_effect=AssertionError):
            results = auto.report()
        self.assertEqual(results,json.loads(auto.OUTPUT.read_text(encoding="utf-8")))
        self.assertEqual(len({r["id"] for r in results["details"]}),300)
        survey = next(r for r in results["details"] if r["id"] == "t017")
        self.assertIsNone(survey["after"])
        self.assertIn("condition",survey["reason"])
        for subset, size, valid in (("prior",180,120), ("new",36,24), ("transfer",24,16),
                                    ("conditions",36,24), ("check",24,12)):
            table = results["summary"][subset]["all"]
            self.assertEqual(table["answerable"],valid)
            self.assertEqual(table["unsupported"],size-valid)
            self.assertEqual(table["retained"]+len(table["lost"]),table["before"]["correct"])
            self.assertEqual(table["retained"]+len(table["recovered"]),table["after"]["correct"])
            self.assertEqual(table["reference_hits"]+len(table["missing_evidence"]),valid)
            self.assertEqual(table["lost"],[])
            self.assertEqual(table["reference_hits"],valid)
            self.assertEqual(table["after"]["correct"],valid)
            self.assertEqual(table["after"]["unsupported_returns"],0)
            self.assertEqual(table["after"]["unsupported_returns"]+table["after"]["rejected"],size-valid)
        self.assertEqual(results["summary"]["prior"]["all"]["before"],
                         {"correct":111, "wrong":4, "held":5, "unsupported_returns":45,"rejected":15})

    def test_safe_viewer_matches_results(self):
        with patch.object(Path,"write_text") as write, patch("builtins.print"):
            auto_view.main()
        rendered = write.call_args.args[0]
        self.assertIn("default-src 'none'",rendered)
        self.assertNotIn('https://',rendered)
        self.assertEqual(rendered,(auto.ROOT/"automatic.html").read_text(encoding="utf-8"))
