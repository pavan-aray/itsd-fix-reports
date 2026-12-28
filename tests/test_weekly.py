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
