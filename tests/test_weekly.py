"""Synthetic examples shared with the weekly Apps Script tests. No network calls."""

from contextlib import redirect_stderr
from io import StringIO
import json
from pathlib import Path
import unittest
from unittest.mock import Mock, patch

from itsd_report.__main__ import main
from itsd_report.core import ScanError, evidence_url
from itsd_report.evidence import classify_action, select_pair
from itsd_report.runner import Candidate, HEADERS, rank
from itsd_report.sheets import MARKER, WEEKLY_MARKER, refresh
from itsd_report.weekly import WEEKLY_HEADERS, validate_weekly_rows


def fixture(name):
    return json.loads((Path(__file__).parent / "fixtures" / name).read_text(encoding="utf-8"))


def person(role):
    return {"accountId": role, "accountType": "app" if role == "bot" else "atlassian"}


def comment(number, role, text):
    return {"id": str(number), "author": person(role), "body": text, "jsdPublic": True,
            "created": f"2030-01-07T10:{number:02}:00Z"}


def evaluate(comments, summary="Nimbus access", history=()):
    fields = {"summary": summary, "reporter": person("employee"), "assignee": person("analyst")}
    return select_pair(fields, comments, history, ())


class WeeklyEvidence(unittest.TestCase):
    def test_closure_preserves_confirmation_until_a_new_intervention(self):
        pair = [comment(1, "analyst", "I granted Nimbus access."),
                comment(2, "employee", "That worked!")]
        for close in ("I'll close this ticket now.", "We will be closing your request."):
            self.assertIsNotNone(evaluate([*pair, comment(3, "analyst", close)]))
        for change in ("restart Nimbus", "update your permissions"):
            self.assertIsNone(evaluate([*pair, comment(3, "analyst", "I'll close this and " + change + ".")]))
        for notice in ("Automated message: your ticket is closed.", "Auto-reply: away until Monday."):
            self.assertEqual(evaluate([*pair, comment(3, "bot", notice)]).employee["id"], "2")
        self.assertIsNone(evaluate([*pair, comment(3, "bot", "Automated message: I revoked Nimbus access.")]))

    def test_status_questions_and_ticket_closure_never_replace_the_intervention(self):
        fix = comment(1, "analyst", "I restored your Nimbus access.")
        success = comment(3, "employee", "That worked!")
        for message in ("Can you open Nimbus now?", "Could you sign in to Nimbus?",
                        "Can you check your access?", "Please close the ticket."):
            with self.subTest(message=message):
                check = comment(2, "analyst", message)
                self.assertIsNone(evaluate([check, success]))
                pair = evaluate([fix, check, success])
                self.assertEqual((pair.actor, pair.analyst["id"]), ("IT", "1"))

    def test_partial_temporary_and_third_party_results_cannot_confirm(self):
        fix = comment(1, "analyst", "I restored Nimbus access.")
        prior = comment(2, "employee", "That worked!")
        for reply in ("It worked until yesterday.", "It worked for about a minute.",
                      "It worked partially.", "It only partially worked.", "I couldn't get in.",
                      "It isn't fixed.", "Working now for them!", "It's fixed for her."):
            with self.subTest(reply=reply):
                followup = comment(3, "employee", reply)
                self.assertIsNone(evaluate([fix, followup]))
                self.assertIsNone(evaluate([fix, prior, followup]))

    def test_verification_is_not_a_step_after_tile_assignment_or_failure(self):
        fix = "The Nimbus tile was assigned to your account."
        success = comment(4, "employee", "That worked!")
        for text in ("Please check now.", "Could you please check again?", "Please check and let us know.",
                     "Check it.", "Verify this again.", "Please check now and let us know if you have access.",
                     "Check again and confirm you can log in.", "Please check it now.", "Check again now?",
                     "Could you check now please?"):
            with self.subTest(text=text):
                check = comment(3, "analyst", text)
                self.assertIsNone(evaluate([check, success]))
                pair = evaluate([comment(1, "analyst", fix + " " + text), success])
                self.assertEqual((pair.actor, pair.solution), ("IT", fix))
                self.assertIsNone(evaluate([comment(1, "analyst", fix),
                                            comment(2, "employee", "I still cannot see it."), check, success]))

    def test_mistake_is_not_a_completed_fix(self):
        for text in ("Disabled by mistake.", "I disabled the account by mistake.",
                     "I restored Nimbus access, but the update failed.",
                     "Open Nimbus and follow the steps shown in the screenshot."):
            with self.subTest(text=text):
                self.assertIsNone(evaluate([
                    comment(1, "analyst", "Restart Nimbus."), comment(2, "analyst", text),
                    comment(3, "employee", "That worked!"),
                ]))

    def test_context_bound_access_and_reinstall_confirmations(self):
        grant = "I added a Nimbus tile to your dashboard."
        reinstall = "Please reinstall Nimbus using the software catalog."
        access = "Yes, I have access!"
        success = "I don’t know why it was uninstalled, but it worked!"
        for step, reply, actor in [(grant, access, "IT"), (reinstall, success, "Employee")]:
            result = evaluate([comment(1, "analyst", step), comment(2, "employee", reply)])
            self.assertEqual(result.actor, actor)
            self.assertTrue(result.explicit_result)
        for step, reply in [
            (grant, access + " But I still cannot sign in."), (grant, "I have access to another site."),
            ("I installed the printer driver.", access), ("Please open Nimbus.", access),
            (grant, success), (reinstall, success + " I still cannot access Nimbus."),
            (reinstall, "I don't know why it was uninstalled, but I will try tomorrow."),
            (reinstall, "I don't know if it worked, but it worked!"),
        ]:
            with self.subTest(step=step, reply=reply):
                self.assertIsNone(evaluate([comment(1, "analyst", step), comment(2, "employee", reply)]))
        signout = classify_action("Please signout and sign in again with your work account.")
        self.assertTrue(signout.solution.startswith("sign out and sign in"))

    def test_reopen_and_analyst_edits_invalidate_stale_proof(self):
        fix = comment(1, "analyst", "I restored Nimbus access.")
        success = comment(3, "employee", "That worked!")
        history = [{"created": "2030-01-07T10:02:00Z", "items": [
            {"field": "status", "fromString": "Awaiting review", "toString": "Reopened"}]}]
        self.assertIsNone(evaluate([fix, success], history=history))
        for minute in ("00", "03", "04"):
            fix["updated"] = f"2030-01-07T10:{minute}:00Z"
            self.assertIsNone(evaluate([fix, success]))
        fix["updated"] = "2030-01-07T10:02:00Z"
        self.assertIsNotNone(evaluate([fix, success]))
        self.assertIsNone(evaluate([{**fix, "updateAuthor": person("other")}, success]))
        success.update(updated="2030-01-07T10:04:00Z", updateAuthor=person("analyst"))
        self.assertIsNone(evaluate([fix, success]))

    def test_polite_and_markdown_steps_with_clear_success(self):
        for step, reply in [
            ("Hi Alex, could you please try restarting Nimbus?", "Thanks! **That fixed it.**"),
            ("Hello [person],\n1. **Open Nimbus Settings.**\n2. Click Sync.", "Working now, thank you."),
            ("**Hi Sam**, as a workaround, please sign out of Nimbus and sign in again.",
             "I was able to get in."),
            ("Would you mind clearing the cache in Nimbus?", "I can get in now!"),
            ("* To fix this, try logging in to Nimbus again.", "I am back in."),
            ("On Windows, please close Nimbus and try again.", "That did the trick, thanks."),
            ("If you cannot open Nimbus, restart the client.", "That worked for me."),
            ("Steps: please reload Nimbus.", "I can open Nimbus now."),
            ("Please open Task Manager and restart Nimbus.", "It's fixed now!"),
            ("Please open Nimbus and choose Sync (screenshot attached).", "All working now!"),
        ]:
            with self.subTest(step=step, reply=reply):
                result = evaluate([comment(1, "analyst", step), comment(2, "employee", reply)])
                self.assertIsNotNone(result)
                self.assertEqual(result.actor, "Employee")
                self.assertFalse(result.screenshot_only)
                self.assertNotIn("Hi ", result.solution)

    def test_completed_interventions_and_incidental_images(self):
        for text in [
            "Hi Alex, I've gone ahead and restored your Nimbus assignment.",
            "Your Nimbus access has now been granted.",
            "Added your account to Nimbus. Screenshot attached for reference.",
            "We just unlocked your Nimbus account. Please see the screenshot for context.",
            "I granted access to Nimbus. Can you send me a screenshot if it still fails?",
        ]:
            with self.subTest(text=text):
                result = evaluate([comment(1, "analyst", text), comment(2, "employee", "That fixed it!")])
                self.assertIsNotNone(result)
                self.assertEqual(result.actor, "IT")
                self.assertFalse(result.screenshot_only)

    def test_success_must_belong_to_the_reporter_and_the_current_fix(self):
        for text in [
            "Thanks so much for your help!",
            "I hope that fixed it.",
            "My coworker says that worked.",
            "That worked for my teammate.",
            "That worked for them.",
            "It worked briefly, but the problem came back.",
            "The bot said it worked.",
            "I'm not sure it's fixed.",
            "I am back in the office.",
            "I was able to open the Nimbus instructions.",
            "Thanks!\n> **That worked!**",
            {"type": "doc", "content": [
                {"type": "paragraph", "content": [{"type": "text", "text": "Thanks!"}]},
                {"type": "blockquote", "content": [{"type": "text", "text": "That worked!"}]},
            ]},
            "Thanks.\nOn Monday, Example wrote:\nI can open Nimbus now.",
            "I can open my calendar now.",
        ]:
            with self.subTest(reply=text):
                self.assertIsNone(evaluate([
                    comment(1, "analyst", "Open Nimbus settings."),
                    comment(2, "employee", text),
                ]))

    def test_later_failures_and_private_interventions_invalidate_earlier_success(self):
        first = [comment(1, "analyst", "Open Nimbus settings."), comment(2, "employee", "Working now.")]
        for reply in ["The issue came back.", "Still not fixed.", "It broke again.",
                      "I can't get in.", "The problem persists.", "It stopped working."]:
            with self.subTest(reply=reply):
                self.assertIsNone(evaluate(first + [comment(3, "employee", reply)]))
        for role, private in [("analyst", True), ("bot", False), ("other", False)]:
            intervention = comment(3, role, "I restored your Nimbus assignment.")
            intervention["jsdPublic"] = not private
            with self.subTest(role=role):
                self.assertIsNone(evaluate(first + [intervention, comment(4, "employee", "That fixed it.")]))

    def test_no_diagnostic_promises_or_status_checks_as_instructions(self):
        for step in ["Can you send a screenshot?", "Can you share your availability?",
                     "Please check the screenshot.", "I will grant access.", "Did you restart Nimbus?",
                     "Going to reset your Nimbus account.", "Could you check if Nimbus is working?",
                     "Can you confirm whether Nimbus works?", "Could you please send me the error?"]:
            with self.subTest(step=step):
                self.assertIsNone(evaluate([comment(1, "analyst", step), comment(2, "employee", "That worked.")]))

    def test_shared_examples(self):
        for case in fixture("evidence.json"):
            with self.subTest(case["name"]):
                expected = case["expected"]
                comments = [comment(i, c["author"], c["body"]) for i, c in enumerate(case["comments"])]
                result = evaluate(comments, case["summary"])
                self.assertEqual(result is not None, expected["eligible"])
                if "actor" in expected:
                    last = next(c for c in reversed(comments) if c["author"]["accountId"] == "analyst")
                    action = result or classify_action(last["body"])
                    self.assertEqual(action.actor, expected["actor"])
                    self.assertEqual(action.screenshot_only, expected["screenshotOnly"])
                    if result:
                        self.assertEqual(result.analyst["id"], last["id"])

    def test_promises_screenshots_and_competing_interventions_clear_stale_advice(self):
        for role, body in [("analyst", "I'll reset your Nimbus password."),
                           ("analyst", "Please see the attached screenshot."),
                           ("other", "I granted Nimbus access."),
                           ("bot", "Restart the Nimbus client.")]:
            with self.subTest(role=role, body=body):
                self.assertIsNone(evaluate([
                    comment(1, "analyst", "Restart Nimbus."),
                    comment(2, role, body),
                    comment(3, "employee", "That worked!"),
                ]))

    def test_reopen_between_action_and_confirmation_requires_fresh_action(self):
        action = comment(1, "analyst", "I granted Nimbus access.")
        reply = comment(3, "employee", "That worked!")
        history = [{"created": "2030-01-07T10:02:00Z", "items": [
            {"field": "status", "fromString": "Resolved", "toString": "Open"}]}]
        self.assertIsNone(evaluate([action, reply], history=history))
        action["jsdPublic"] = False
        self.assertIsNone(evaluate([action, reply]))

    def test_shared_grouping_examples_and_actor_boundary(self):
        cases = fixture("weekly.json")
        rows = [Candidate(f"LAB-{i}", "", case["problem"], case["solution"], case["conditions"],
                          "", "", True, actor=case["actor"]) for i, case in enumerate(cases, 1)]
        other = Candidate("LAB-99", "", rows[0].problem, rows[0].solution, rows[0].conditions,
                          "", "", True, actor="IT")
        rank([*rows, other])
        self.assertEqual(other.group, "")
        for case, row in zip(cases, rows):
            expected = {r.key for c, r in zip(cases, rows) if case["cluster"] and c["cluster"] == case["cluster"]}
            actual = {r.key for r in rows if row.group and r.group == row.group}
            self.assertEqual(expected, actual)


class WeeklyGrouping(unittest.TestCase):
    @staticmethod
    def ticket(number, solution, problem="Missing Nimbus access", conditions="", actor="IT"):
        return Candidate(f"LAB-{number}", "", problem, solution, conditions, "", "", True, actor=actor)

    def test_equivalent_access_grants_keep_their_original_evidence(self):
        statements = [
            "I granted you access to Nimbus.", "We granted you access to Nimbus.",
            "Nimbus access has been granted.", "Granted Nimbus access.",
            "Your access to Nimbus was granted.",
        ]
        rows = [self.ticket(i, text) for i, text in enumerate(statements, 1)]
        rows[-1].problem = "Unable to use Nimbus"
        ordered, labels = rank(rows)
        self.assertEqual(len(labels), 1)
        self.assertEqual({row.group for row in ordered}, set(labels))
        self.assertEqual([r.solution for r in rows], statements)
        self.assertEqual(rank(list(reversed(rows))), (ordered, labels))
        self.assertTrue(rank([self.ticket(1, statements[0], "Missing account"),
                              self.ticket(2, statements[2], "Cannot open app")])[1])

    def test_equivalent_controls(self):
        for left, right in [
            ("Reboot the Nimbus client.", "Restart the Nimbus client."),
            ("Open Nimbus preferences.", "Open Nimbus settings."),
            ("Select the Nimbus administrator role.", "Select the Nimbus admin role."),
        ]:
            with self.subTest(left=left):
                rows = [self.ticket(1, left, actor="Employee"), self.ticket(2, right, actor="Employee")]
                self.assertEqual(len(rank(rows)[1]), 1)

    def test_similar_wording_does_not_mask_changed_scope(self):
        template = "I {} desktop alerts in the Nimbus workspace preferences panel."
        grant = "I granted access to the {} central workspace as {}."
        for left, right in [
            (template.format("enabled"), template.format("disabled")),
            ("Set Nimbus desktop notifications on.", "Set Nimbus desktop notifications off."),
            (grant.format("Nimbus", "viewer"), grant.format("Nimbus", "editor")),
            (grant.format("Nimbus", "viewer"), grant.format("Harbor", "viewer")),
            ("Open Nimbus settings and enable desktop alerts in the notifications panel.",
             "Open Harbor settings and enable desktop alerts in the notifications panel."),
            ("I granted you access to Nimbus.", "Harbor access has been granted."),
            ("I granted you access to Nimbus IT.", "Nimbus access has been granted."),
            ("I granted Nimbus access.", "I revoked Nimbus access."),
            ("Open Nimbus preferences on Windows.", "Open Nimbus settings on macOS."),
        ]:
            with self.subTest(left=left, right=right):
                self.assertEqual(rank([self.ticket(1, left), self.ticket(2, right)])[1], [])
        for condition in ("Before manager approval", "After manager assignment", ""):
            with self.subTest(condition=condition):
                rows = [self.ticket(1, "I granted Nimbus access.", conditions="After manager approval"),
                        self.ticket(2, "Nimbus access was granted.", conditions=condition)]
                self.assertEqual(rank(rows)[1], [])
        for team in ("Finance", "Legal"):
            conditions = "After Finance approval. Before the next deployment."
            rows = [self.ticket(1, "I granted Nimbus access.", conditions=conditions),
                    self.ticket(2, "Nimbus access was granted.", conditions=conditions.replace("Finance", team))]
            self.assertEqual(bool(rank(rows)[1]), team == "Finance")
        for first, second in [("After IT approval", "After approval"),
                              ("If using VPN and SSO", "If using VPN or SSO")]:
            rows = [self.ticket(i, "I granted Nimbus access.", conditions=condition)
                    for i, condition in enumerate((first, second), 1)]
            self.assertEqual(rank(rows)[1], [])
        for left, right in [("Nimbus viewer access", "Nimbus editor access"), ("Nimbus on Mac", "Nimbus on Windows")]:
            rows = [self.ticket(1, "Granted Nimbus access.", left), self.ticket(2, "I granted Nimbus access.", right)]
            self.assertEqual(rank(rows)[1], [])
        for left, right, grant in [
            ("Gmail access", "Outlook access", "Granted access to Nimbus."),
            ("Missing account", "Cannot open app", "Granted access to [person]."),
        ]:
            self.assertEqual(rank([self.ticket(1, grant, left), self.ticket(2, grant, right)])[1], [])
        template = "Open Nimbus settings. Enable desktop alerts {} finishing setup."
        rows = [self.ticket(i, template.format(when), "Missing Nimbus alerts", actor="Employee")
                for i, when in enumerate(("before", "after"), 1)]
        self.assertEqual(rank(rows)[1], [])

    def test_generic_middle_ticket_cannot_bridge_different_products(self):
        rows = [self.ticket(i, f"Open {product}settings. Enable desktop alerts in the notifications panel.",
                            product + "alerts not working", actor="Employee")
                for i, product in enumerate(("Nimbus ", "", "Harbor "), 1)]
        rank(rows)
        self.assertFalse(rows[0].group and rows[0].group == rows[2].group)

    def test_desktop_signin_needs_the_specific_app_prompt_and_work_username(self):
        steps = [
            "Open Word. At the sign-in prompt, enter your company Microsoft 365 username.",
            "Launch Excel and use your work Microsoft 365 username when prompted to sign in.",
            "Open PowerPoint. Type your company Microsoft 365 username at the sign-in prompt. Continue with SSO.",
            "Open Word. When prompted to sign in, enter your company Microsoft 365 username.",
            "If Excel prompts you to sign in, enter your company Microsoft 365 username.",
            "Open Word. When prompted, sign in using your work Microsoft 365 username.",
        ]
        rows = []
        for i, (app, step) in enumerate(zip(("Word", "Excel", "PowerPoint", "Word", "Excel", "Word"), steps), 1):
            pair = evaluate([comment(1, "analyst", step), comment(2, "employee", "That worked!")])
            rows.append(self.ticket(i, pair.solution, app + " sign-in fails", pair.conditions, pair.actor))
        self.assertTrue(rank(rows)[1][0].startswith("Sign in to a Microsoft 365 desktop app"))
        self.assertEqual(len({row.group for row in rows}), 1)
        for text in [
            steps[0].replace("Word", "Outlook"), steps[0].replace("Word", "Nimbus"),
            steps[0].replace("Word", "Word in the browser"), steps[0].replace("Word", "Microsoft"),
            steps[0].replace("company", "personal"), steps[0].replace("company ", ""),
            steps[0].replace("Microsoft 365 ", ""), steps[0].replace("At the sign-in prompt, ", ""),
            "I granted access. " + steps[0], "Reset the password. " + steps[0],
            "Request manager approval. " + steps[0], steps[0] + " Enable the extension.",
        ]:
            with self.subTest(text=text):
                other = self.ticket(4, text, problem="Word sign-in fails", actor="Employee")
                self.assertEqual(rank([rows[0], other])[1], [])
        for actor, condition in [("IT", ""), ("Shared", ""), ("Employee", "After approval")]:
            other = self.ticket(4, steps[1], problem="Excel sign-in fails", actor=actor, conditions=condition)
            self.assertEqual(rank([rows[0], other])[1], [])
        browser = self.ticket(4, steps[1], problem="Excel in the browser", actor="Employee")
        self.assertEqual(rank([rows[0], browser])[1], [])

    def test_managed_catalog_requires_matching_app_search_and_procedure(self):
        step = "Open Self Service+. Once open, find Nimbus and select Install."
        pair = evaluate([comment(1, "analyst", step), comment(2, "employee", "That worked!")])
        self.assertEqual(pair.conditions, "Once open")
        first = self.ticket(1, pair.solution, "Missing Nimbus", pair.conditions, pair.actor)
        earlier = self.ticket(2, "Reinstall using Self Service+, searching for Nimbus and selecting Install.",
                              "Nimbus desktop missing", actor="Employee")
        self.assertTrue(rank([first, earlier])[1][0].startswith("Reinstall nimbus from Self Service+"))
        for change in [
            {"solution": step.replace("Nimbus", "Harbor"), "problem": "Harbor missing"},
            {"solution": step.replace("Self Service+", "another catalog")},
            {"solution": step + " Remove the license."}, {"solution": step.replace("Nimbus", "[person]")},
            {"solution": step.replace("Nimbus", "Harbor")}, {"conditions": "After approval"},
            {"solution": step + " Select the Editor role."}, {"actor": "IT"},
            {"solution": step + " Disable automatic updates."},
            {"solution": step + " Run the repair tool."},
            {"solution": step + " Update Nimbus first."},
            {"solution": step + " Select version 8."},
        ]:
            changed = Candidate(**{**vars(first), **change})
            self.assertEqual(rank([changed, earlier])[1], [], change)

    def test_tile_assignment_is_distinct_from_navigation_and_permissions(self):
        added = self.ticket(1, "I added the Nimbus Okta tile to your dashboard.", "Missing entry")
        assigned = self.ticket(2, "The Nimbus Okta tile was assigned to your account.")
        self.assertTrue(rank([added, assigned])[1][0].startswith("IT assigned an app tile in Okta"))
        for change in [
            {"actor": "Employee"}, {"solution": "Open the Nimbus tile on Okta."},
            {"solution": assigned.solution + " I granted the Editor role."},
            {"solution": assigned.solution + " I enabled multi-factor authentication."},
            {"conditions": "After approval"}, {"solution": assigned.solution.replace("Nimbus", "Harbor")},
        ]:
            changed = Candidate(**{**vars(assigned), **change})
            self.assertEqual(rank([added, changed])[1], [], change)


def weekly_row(key="LAB-1"):
    site = "https://example.atlassian.net"
    ticket = Candidate(key, "2030-01-06", "Nimbus missing", "Restored the assignment.", "",
                       evidence_url(site, key, "10"), evidence_url(site, key, "11"), True,
                       group="Restore an assignment", actor="IT")
    return ticket.cells() + ["1", "No recorded recommendation", "1", "2", ticket.actor, "No",
                             "Unknown", "Check the default role."]


class WeeklyContract(unittest.TestCase):
    def test_weekly_extension_keeps_legacy_prefix_and_original_dates(self):
        self.assertEqual(WEEKLY_HEADERS[:8], HEADERS)
        current = weekly_row()
        late = weekly_row("LAB-2")
        late[1:3] = ["2029-11-01", ""]
        late[8:12] = ["Late addition", "Returning", "0", "0"]
        validate_weekly_rows(WEEKLY_HEADERS, [current, late])

    def test_rejects_bad_evidence_and_inconsistent_rankings(self):
        for column, value in [(1, "invalid"), (5, weekly_row()[6]), (7, "No"), (8, "6"),
                              (9, "Never"), (10, "0"), (11, "1"), (12, "Someone"),
                              (13, "True"), (14, ""), (15, "")]:
            with self.subTest(column=column):
                row = weekly_row()
                row[column] = value
                with self.assertRaises(ScanError):
                    validate_weekly_rows(WEEKLY_HEADERS, [row])
        second = weekly_row("LAB-2")
        second[2] = "Different fix"
        for rows in [[weekly_row(), second], [weekly_row(), weekly_row()], [weekly_row()[:8]]]:
            with self.assertRaises(ScanError):
                validate_weekly_rows(WEEKLY_HEADERS, rows)
        with self.assertRaises(ScanError):
            validate_weekly_rows(HEADERS, [])

    def test_legacy_cli_refuses_weekly_intake_before_any_reads(self):
        with (patch("itsd_report.__main__.Jira") as jira, patch("itsd_report.__main__.Sheets") as sheets,
              redirect_stderr(StringIO())):
            self.assertEqual(main(["--previous-week", "--timezone", "UTC", "--spreadsheet", "example",
                                   "--tab", " Weekly  INTAKE "]), 1)
            jira.assert_not_called()
            sheets.assert_not_called()

    def test_legacy_publisher_respects_ownership_even_after_tab_rename(self):
        sheets = Mock()
        sheets.metadata.return_value = {"sheets": [{
            "properties": {"title": "Renamed"},
            "developerMetadata": [{"metadataKey": marker, "metadataValue": "intake"}
                                  for marker in (MARKER, WEEKLY_MARKER)],
        }]}
        for title in ("Weekly intake", "Renamed"):
            with self.assertRaises(ScanError):
                refresh(sheets, "example", title, [weekly_row()[:8]])
        sheets.request.assert_not_called()
