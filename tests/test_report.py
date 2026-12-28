from copy import deepcopy
from datetime import date, datetime, timedelta, timezone
import json
import unittest
from unittest.mock import patch
from zoneinfo import ZoneInfo

from itsd_report.__main__ import main, previous_week
from itsd_report.compare import Ref, compare, link
from itsd_report.core import ScanError, timestamp, window
from itsd_report.evidence import Redactor, body_text, populated
from itsd_report.jira import Jira, offset_pages
from itsd_report.runner import Candidate, HEADERS, rank, run
from itsd_report.sheets import refresh

SITE = "https://example.atlassian.net"
SLACK, SOURCE = "customfield_90001", "customfield_90002"
EMP = {"accountId": "employee", "accountType": "atlassian", "displayName": "Avery Example"}
ANA = {"accountId": "analyst", "accountType": "atlassian", "displayName": "Jordan Example"}
BOT = {"accountId": "bot", "accountType": "app", "displayName": "Automation for Jira"}


def issue(key, *, at="2030-01-06T04:00:00Z", via="email", slack=None, status="done"):
    return {"key": key, "properties": {"request.channel.type": {"value": via}},
            "fields": {"summary": "Printer queue stalled for Avery Example", "description": "The queue is stalled.",
                       "resolutiondate": at, "status": {"statusCategory": {"key": status}},
                       "reporter": EMP, "assignee": ANA, SOURCE: {"value": via}, SLACK: slack}}


def comment(ident, author, text, minute):
    return {"id": str(ident), "author": author, "body": text,
            "created": f"2030-01-05T20:{minute:02}:00Z"}


def transcript(reply="I can print now."):
    return [
        comment(81, ANA, "When the queue stops responding, open Printer Settings. Restart the queue.", 10),
        comment(82, EMP, reply, 15),
    ]


class FakeJira:
    site = SITE

    def __init__(self, issues, transcripts=None, histories=None, denied=(), incomplete=()):
        self.issues = issues
        self.transcripts = transcripts or {}
        self.histories = histories or {}
        self.denied = set(denied)
        self.incomplete = set(incomplete)

    def get(self, path, **params):
        if path.endswith("/search/jql"):
            index = int(params.get("nextPageToken", "0"))
            if index < len(self.issues):
                return {"issues": [self.issues[index]], "isLast": False, "nextPageToken": str(index + 1)}
            return {"issues": [], "isLast": True}
        base, key, endpoint = path.rsplit("/", 2)
        if endpoint == "comment":
            field, data = "comments", self.transcripts.get(key, transcript())
        elif endpoint == "changelog":
            field, data = "values", self.histories.get(key, [])
        else:
            raise AssertionError(path)
        offset = params["startAt"]
        if key in self.incomplete and endpoint == "comment" and offset:
            return {field: [], "startAt": offset, "total": len(data)}
        return {field: data[offset:offset + 1], "startAt": offset, "total": len(data)}

    def slack_field(self, _):
        return SLACK

    def verify_comment(self, key, expected):
        return (key, expected["id"]) not in self.denied


class FakeSheets:
    def __init__(self):
        self.tab = None
        self.body = []
        self.writes = 0

    def metadata(self, ident):
        return {"sheets": [self.tab] if self.tab else []}

    def request(self, method, ident, suffix="", **kwargs):
        assert method == "POST" and suffix == ":batchUpdate"
        pending = deepcopy(self.tab)
        rows = self.body
        for req in kwargs["json"]["requests"]:
            if "addSheet" in req:
                pending = {"properties": req["addSheet"]["properties"]}
            if "createDeveloperMetadata" in req:
                pending["developerMetadata"] = [req["createDeveloperMetadata"]["developerMetadata"]]
            if "updateCells" in req:
                rows = req["updateCells"]["rows"]
        self.tab, self.body = pending, rows
        self.writes += 1
        return {}


def intake(fake, start=date(2030, 1, 5), end=None, tz="America/New_York"):
    return run(fake, "LAB", window(start, end or start, tz), SOURCE, SLACK, Redactor(lambda _: ()))


class Dates(unittest.TestCase):
    def test_midnight_differs_between_zones(self):
        jira = FakeJira([issue("LAB-1")])
        here, _ = intake(jira)
        away, _ = intake(jira, tz="Asia/Kolkata")
        self.assertEqual([x.key for x in here], ["LAB-1"])
        self.assertEqual(away, [])
        self.assertEqual(here[0].resolved, "2030-01-05T23:00:00-05:00")
        next_day, _ = intake(jira, start=date(2030, 1, 6), tz="Asia/Kolkata")
        self.assertEqual(next_day[0].resolved, "2030-01-06T09:30:00+05:30")

    def test_half_open_limits_and_different_range(self):
        jira = FakeJira([issue("LAB-1", at="2030-01-05T05:00:00Z"),
                         issue("LAB-2", at="2030-01-06T05:00:00Z")])
        rows, _ = intake(jira)
        self.assertEqual([x.key for x in rows], ["LAB-1"])
        rows, _ = intake(jira, date(2030, 1, 6), date(2030, 1, 9))
        self.assertEqual([x.key for x in rows], ["LAB-2"])

    def test_dst_transition(self):
        for day, length in [(date(2030, 3, 10), 23), (date(2030, 11, 3), 25)]:
            bounds = window(day, day, "America/New_York")
            self.assertEqual(timestamp(bounds["upper_utc"]) - timestamp(bounds["lower_utc"]),
                             timedelta(hours=length))

    def test_previous_week_uses_local_monday(self):
        stamp = datetime(2030, 1, 7, 2, tzinfo=timezone.utc)
        self.assertEqual(previous_week(ZoneInfo("America/New_York"), stamp),
                         (date(2029, 12, 24), date(2029, 12, 30)))
        self.assertEqual(previous_week(ZoneInfo("Asia/Kolkata"), stamp),
                         (date(2029, 12, 31), date(2030, 1, 6)))

    def test_iana_zone_with_an_entire_skipped_date(self):
        bounds = window(date(2011, 12, 30), date(2011, 12, 30), "Pacific/Apia")
        self.assertEqual(bounds["lower_utc"], bounds["upper_utc"])
        self.assertEqual(bounds["upper_utc"], "2011-12-30T10:00:00+00:00")


class Interpretation(unittest.TestCase):
    def test_split_intervention_requires_all_three_public_comments(self):
        key = "LAB-11"
        comments = [comment(81, ANA, "I granted printer access.", 10),
                    comment(82, ANA, "Restart the printer.", 11), comment(83, EMP, "That worked!", 12)]
        jira = FakeJira([issue(key)], {key: comments})
        rows, _ = intake(jira)
        self.assertEqual(rows[0].actor, "Shared")
        self.assertIn("granted", rows[0].solution)
        jira.denied.add((key, "81"))
        self.assertFalse(intake(jira)[0])

    def test_direct_comment_check_detects_visibility_or_editor_change(self):
        expected = transcript()[1]
        for change in ({"jsdPublic": False}, {"visibility": {"type": "role"}}, {"updateAuthor": ANA}):
            with patch.object(Jira, "get", return_value={**expected, **change}):
                self.assertFalse(Jira.verify_comment(Jira.__new__(Jira), "LAB-1", expected))

    def test_dispositions_count_once_and_export_only_yes_yes(self):
        issues = [
            issue("LAB-1"),
            issue("LAB-2", slack="created in Slack"),
            issue("LAB-3", via="api"),
            issue("LAB-4"),
            issue("LAB-5"),
            issue("LAB-6", status="indeterminate"),
            issue("LAB-7", via="portal"),
            issue("LAB-8", slack="populated", via="api"),
            issue("LAB-9"),
        ]
        fake = FakeJira(issues, {"LAB-4": transcript("Thank you"), "LAB-9": []}, denied={("LAB-5", "82")})
        rows, stats = intake(fake)
        self.assertTrue(stats["complete"])
        self.assertEqual({x.key for x in rows}, {"LAB-1", "LAB-7"})
        self.assertEqual([stats[x] for x in ("inspected", "excluded_intake", "excluded_slack_link",
                                            "excluded_open", "evaluated", "no_either_flag", "qualifying")],
                         [9, 1, 2, 1, 5, 3, 2])
        self.assertEqual(rows[0].cells()[-1], "Yes")
        self.assertNotIn("Avery", rows[0].problem)

    def test_slack_handoff_and_conflicting_channels(self):
        one, two = issue("LAB-1"), issue("LAB-2")
        one["fields"]["description"] = "This was escalated from Slack."
        two["fields"][SOURCE] = "portal"
        rows, stats = intake(FakeJira([one, two]))
        self.assertFalse(rows)
        self.assertEqual(stats["excluded_intake"], 2)

    def test_bot_proxy_latest_failure_and_reopened_do_not_qualify(self):
        issues = [issue(f"LAB-{i}") for i in range(1, 5)]
        issues[3]["fields"]["description"] = "Opening on behalf of another employee."
        failure = comment(84, EMP, "I still can't print.", 18)
        change = {"id": "87", "created": "2030-01-05T20:19:00Z",
                  "items": [{"field": "resolution", "from": "1", "to": None}]}
        data = {"LAB-1": [comment(81, BOT, "Open Settings and restart the queue.", 10), transcript()[1]],
                "LAB-2": transcript() + [failure]}
        rows, stats = intake(FakeJira(issues, data, {"LAB-3": [change]}))
        self.assertFalse(rows)
        self.assertEqual(stats["no_either_flag"], 4)

    def test_redacts_participants_and_detected_other_people(self):
        def ner(s):
            phrase = "Morgan Synthetic"
            return [(s.index(phrase), s.index(phrase) + len(phrase))] if phrase in s else []
        cleaned = Redactor(ner).clean("Avery Example asked Morgan Synthetic and a@example.net to retry @Helper.",
                                     ["Avery Example"])
        for secret in ("Avery", "Morgan", "example.net", "Helper"):
            self.assertNotIn(secret, cleaned)

    def test_hypothetical_and_unrelated_success_are_not_confirmation(self):
        replies = {"LAB-1": transcript("If I can print now, I will let you know."),
                   "LAB-2": transcript("I can open the calendar now."),
                   "LAB-3": transcript("That worked, thanks.")}
        rows, stats = intake(FakeJira([issue(k) for k in replies], replies))
        self.assertEqual([r.key for r in rows], ["LAB-3"])
        self.assertEqual(stats["no_either_flag"], 2)

    def test_blank_structured_slack_field(self):
        self.assertFalse(populated({"type": "doc", "content": [{"type": "paragraph"}]}))
        self.assertTrue(populated({"type": "doc", "content": [{"type": "inlineCard", "attrs": {"url": "https://example.test"}}]}))
        self.assertEqual(body_text({"type": "mention", "attrs": {"text": "Test Person"}}), "[person]")

    def test_missing_slack_field_marks_incomplete(self):
        fixture = issue("LAB-1")
        del fixture["fields"][SLACK]
        rows, stats = intake(FakeJira([fixture]))
        self.assertEqual(rows, [])
        self.assertFalse(stats["complete"])
        self.assertEqual(stats["unread"], 1)
        self.assertEqual(stats["no_either_flag"], 0)

    def test_missing_page_is_incomplete_and_unread_is_distinct(self):
        rows, stats = intake(FakeJira([issue("LAB-1")], incomplete={"LAB-1"}))
        self.assertFalse(stats["complete"])
        self.assertEqual(stats["unread"], 1)
        self.assertEqual(stats["evaluated"], 0)
        self.assertEqual(rows, [])

    def test_repeat_pages_fail_closed(self):
        with self.assertRaises(ScanError):
            offset_pages(FakeJira([issue("LAB-1")], {"LAB-1": [transcript()[0]]*2}),
                         "/rest/api/3/issue/LAB-1/comment", "comments")


class Output(unittest.TestCase):
    def test_group_problem_conditions_and_solution_and_rank_five(self):
        tickets = [
            Candidate(f"LAB-{i * 3 + j + 1}", "", f"Problem {i}", "Restart the queue", "In Settings", "", "", j > 0)
            for i in range(6) for j in range(3 if i == 2 else 2)
        ]
        tickets.append(Candidate("LAB-99", "", "Problem 2", "Restart the queue", "In a different console", "", "", True))
        ordered, strongest = rank(tickets)
        self.assertEqual(len(strongest), 5)
        self.assertTrue(ordered[0].group.startswith("Problem 2"))
        self.assertEqual(ordered[-1].group, "")
        self.assertEqual(len(ordered), len(tickets))

    def test_group_uses_the_same_confirmed_steps_across_wording(self):
        tickets = [
            self.candidate(1, "Nimbus notifications are missing",
                           "Open Nimbus preferences. Choose Notifications. Enable desktop alerts."),
            self.candidate(2, "Unable to see Nimbus alerts",
                           "Launch Nimbus preferences, click Notifications, then turn on desktop alerts."),
            self.candidate(3, "Nimbus notifications do not appear",
                           "Open Nimbus preferences, select Notifications and enable desktop alerts there."),
        ]
        ordered, strongest = rank(tickets)
        self.assertEqual(len(strongest), 1)
        self.assertEqual({ticket.group for ticket in ordered}, set(strongest))
        self.assertEqual(rank(list(reversed(tickets))), (ordered, strongest))

    def test_distinct_apps_and_distinct_workflows_stay_separate(self):
        tickets = [
            self.candidate(1, "Lost access to the Nimbus workspace",
                           "Sign in again at okta.example.org. Check for the Nimbus tile and open Nimbus."),
            self.candidate(2, "Unable to sign in to the Harbor workspace",
                           "Sign in again at okta.example.org. Check for the Harbor tile and open Harbor."),
            self.candidate(3, "Nimbus tile was missing",
                           "After provisioning is complete, refresh the Okta dashboard and open Nimbus."),
            self.candidate(4, "Harbor app tile did not appear",
                           "Refresh the Okta dashboard after assignment. Check that the Harbor tile appears."),
        ]
        ranked, strongest = rank(tickets)
        self.assertEqual({row.key for row in ranked if row.group}, {"LAB-3", "LAB-4"})
        self.assertEqual(len(strongest), 1)

    def test_different_role_platform_parameter_or_prerequisite_stays_separate(self):
        for left, right, left_context, right_context in [
            ("Open Shared drives and select Manage members. Add the work account and select Viewer.",
             "Open Shared drives and select Manage members. Add the work account and select Editor.", "", ""),
            ("Open Nimbus settings and enable desktop alerts on Windows.",
             "Open Nimbus settings and enable desktop alerts on macOS.", "", ""),
            ("Open Nimbus settings. Select alerts and set the delay to 10 seconds.",
             "Open Nimbus settings. Select alerts and set the delay to 30 seconds.", "", ""),
            ("Refresh the Okta dashboard and open the assigned Nimbus tile.",
             "Reload the Okta dashboard and select the assigned Nimbus tile.",
             "Do this only after IT assigns the tile.", "Do this before IT assigns the tile."),
        ]:
            with self.subTest(left=left, right=right):
                _, strongest = rank([self.candidate(1, "Missing Nimbus app tile", left, left_context),
                                     self.candidate(2, "Missing Nimbus app tile", right, right_context)])
                self.assertEqual(strongest, [])

    def test_opposite_actions_stay_separate_despite_matching_topic(self):
        tickets = [
            self.candidate(1, "Nimbus keeps sending unwanted alerts",
                           "Open Nimbus preferences. Select Notifications. Turn off desktop alerts."),
            self.candidate(2, "Nimbus alerts are missing",
                           "Open Nimbus preferences. Select Notifications. Enable desktop alerts."),
        ]
        self.assertEqual(rank(tickets)[1], [])

    def test_matching_controls_do_not_hide_an_extra_required_change(self):
        tickets = [
            self.candidate(1, "Needed to report a suspicious email",
                           "In mail, report the message using the Phish Alert button."),
            self.candidate(2, "Needed to report a suspicious email after mail froze",
                           "Restart the computer. In mail, report the message using the Phish Alert button."),
        ]
        self.assertEqual(rank(tickets)[1], [])

    def test_identical_generic_instructions_do_not_merge_unrelated_problems(self):
        steps = "Open the company portal, choose the correct resource, select Settings, and confirm the default options displayed there."
        tickets = [self.candidate(1, "Microphone does not work", steps),
                   self.candidate(2, "Missing printer driver", steps)]
        self.assertEqual(rank(tickets)[1], [])

    def test_adding_a_bridge_cannot_join_two_incompatible_endpoints(self):
        tickets = [self.candidate(1, "First variant", "Restart the service."),
                   self.candidate(2, "Middle variant", "Restart the service."),
                   self.candidate(3, "Last variant", "Restart the service.")]

        def score(left, right):
            return 1 if "middle" in left.problem + right.problem else 0

        with patch("itsd_report.grouping.similarity", side_effect=score):
            ordered, _ = rank(tickets)
        self.assertEqual([bool(row.group) for row in ordered], [True, True, False])

    @staticmethod
    def candidate(number, problem, solution, conditions=""):
        return Candidate(f"LAB-{number}", "", problem, solution, conditions, "", "", True)

    def test_identical_rerun_replaces_rows_and_shrinking_clears_tail(self):
        fake = FakeSheets()
        ranked, _ = intake(FakeJira([issue("LAB-1"), issue("LAB-2")]))
        rows = [r.cells() for r in ranked]
        first = refresh(fake, "test-sheet", "Intake test", rows)
        snapshot = deepcopy(fake.body)
        self.assertEqual(first, refresh(fake, "test-sheet", "Intake test", rows))
        self.assertEqual(snapshot, fake.body)
        self.assertEqual([x["userEnteredValue"]["stringValue"] for x in fake.body[0]["values"]], list(HEADERS))
        self.assertEqual(len(fake.body), 3)
        refresh(fake, "test-sheet", "Intake test", rows[:1])
        self.assertEqual(len(fake.body), 2)
        self.assertEqual(fake.body[1]["values"][5]["userEnteredFormat"]["textFormat"]["link"]["uri"], rows[0][5])

    def test_stay_out_of_review_queue_and_non_owned_tabs(self):
        fake = FakeSheets()
        with self.assertRaises(ScanError):
            refresh(fake, "queue-id", "Queue", [], source_id="queue-id")
        fake.tab = {"properties": {"title": "Queue"}}
        with self.assertRaises(ScanError):
            refresh(fake, "other-id", "Queue", [])

    def test_normal_commands_and_incomplete_never_writes(self):
        from io import StringIO
        from contextlib import redirect_stdout
        fake = FakeSheets()
        argv = ["--start", "2030-01-05", "--end", "2030-01-05", "--timezone", "America/New_York",
                "--spreadsheet", "test-spreadsheet"]
        for incomplete, expected_exit in [(False, 0), (True, 2)]:
            stream = StringIO()
            current = FakeJira([issue("LAB-1")], incomplete=["LAB-1"] if incomplete else [])
            with (patch("itsd_report.__main__.Jira", return_value=current),
                  patch("itsd_report.__main__.Sheets", return_value=fake),
                  patch("itsd_report.__main__.Redactor.local", return_value=Redactor(lambda _: ())),
                  patch.dict("os.environ", {"ITSD_SOURCE_FIELD": SOURCE, "JIRA_PROJECT": "LAB"}),
                  redirect_stdout(stream)):
                self.assertEqual(main(argv), expected_exit)
            report = json.loads(stream.getvalue())
            self.assertEqual(report["published"], not incomplete)
        self.assertEqual(fake.writes, 1)


class ReferenceComparison(unittest.TestCase):
    def test_same_comment_different_url_versus_real_difference(self):
        base = f"{SITE}/browse/LAB-1"
        old = Ref("LAB-1", base+"?focusedCommentId=81#comment-81", base+"?focusedCommentId=82", "Yes", "Yes", "")
        new = Ref("LAB-1", base+"#comment-81", base+"#comment-99", "Yes", "Yes", "New group")
        result = compare([old], [new], expected_count=1)
        self.assertEqual(result["checks"]["analyst"], "passed")
        self.assertEqual(result["checks"]["employee"], "failed")
        self.assertEqual(result["checks"]["group"], "failed")
        self.assertEqual(result["formatting_only"]["analyst"], 1)
        self.assertIsNone(link(base+"?focusedCommentId=81#comment-82"))

    def test_duplicates_and_unshared_keys_do_not_pass(self):
        one = Ref("LAB-1", "", "", "Yes", "Yes", "")
        two = Ref("LAB-2", "", "", "Yes", "Yes", "")
        result = compare([one], [two, two], expected_count=1)
        self.assertEqual([result["missing"], result["extra"], result["duplicates"]], [1, 1, 1])
        self.assertEqual(result["checks"]["key_set"], "failed")
        self.assertEqual(result["checks"]["group"], "unverified")


if __name__ == "__main__":
    unittest.main()
