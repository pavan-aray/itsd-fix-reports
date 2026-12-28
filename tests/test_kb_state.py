"""Offline ledger tests using only synthetic digests."""

from contextlib import closing
from datetime import UTC, datetime, timedelta
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from connectors import kb_state


def digest(number):
    return hashlib.sha256(f"fixture-{number}".encode()).hexdigest()


def page(number, **changes):
    return dict({"key": digest(number), "title": digest(f"title-{number}"),
                 "body": digest(f"body-{number}"), "version": 2,
                 "modified": "2030-04-07T23:59:59.123Z"}, **changes)


class LedgerTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "local" / "state.sqlite"
        self.when = datetime(2030, 5, 1, tzinfo=UTC)
        self.rows = [page(i) for i in range(10)]

    def call(self, cmd, payload=None):
        return kb_state.execute(self.path, cmd, payload, when=self.when)

    def begin(self, rid, count=10, **kwargs):
        payload = dict({"run": digest(rid)[:32], "source": digest("space"),
                        "revision": self.call("snapshot")["revision"], "full": True, "expected": count},
                       **kwargs)
        return self.call("begin", payload)

    def scan(self, rid, rows, **kwargs):
        opened = self.begin(rid, len(rows), **kwargs)
        self.assertTrue(opened["ok"])
        run = {"run": opened["run"]}
        for offset in range(0, len(rows), 60):
            self.assertTrue(self.call("stage", dict(run, rows=rows[offset:offset + 60]))["ok"])
        return self.call("commit", run)

    def query(self, sql):
        with closing(sqlite3.connect(self.path)) as db:
            return db.execute(sql).fetchall()

    def test_first_scan_and_no_delta(self):
        self.assertEqual(self.call("snapshot"), {
            "ok": True, "initialized": False, "revision": 0, "lastFull": None,
            "lastSuccess": None, "source": None, "rows": [],
        })
        rows = [page(i) for i in range(123)]
        initial = self.scan(1, rows)
        self.assertEqual(initial["counts"]["added"], 123)
        self.assertEqual(initial["lastFull"], "2030-05-01T00:00:00.000Z")
        self.when += timedelta(days=1)
        updated = self.scan(2, rows[::-1], full=False)
        self.assertEqual(updated["counts"]["unchanged"], 123)
        self.assertEqual(updated["lastFull"], initial["lastFull"])
        self.assertEqual(updated["lastSuccess"], "2030-05-02T00:00:00.000Z")
        self.assertEqual(self.call("status")["lastRun"], updated)
        self.assertEqual(self.call("snapshot")["source"], digest("space"))
        self.assertEqual(self.query("SELECT count(*) FROM changes"), [(123,)])
        self.assertNotIn(digest(1), json.dumps(self.call("status")))

    def test_content_metadata_and_reversible_visibility(self):
        self.scan(1, self.rows)
        updated = [page(0, title=digest("rename")), page(1, body=digest("edit")),
                   page(2, version=3), page(3, title=digest("new"), body=digest("new body")),
                   *self.rows[4:9], page(10)]
        diff = self.scan(2, updated)["counts"]
        self.assertEqual(diff, {"added": 1, "changed": 2, "renamed": 2, "versionOnly": 1,
                                "visible": 10, "missing": 1, "returned": 0, "unchanged": 5, "unseen": 1})
        again = self.scan(3, updated)["counts"]
        self.assertEqual((again["missing"], again["unseen"]), (0, 1))
        unseen = [p for p in self.call("snapshot")["rows"] if p["misses"]]
        self.assertEqual(unseen, [dict(page(9), misses=2)])
        recovered = self.scan(4, [*updated, page(9, version=3, body=digest("changed"))])["counts"]
        self.assertEqual((recovered["returned"], recovered["changed"], recovered["unseen"]), (1, 1, 0))
        self.assertEqual(self.query("SELECT DISTINCT kind FROM changes ORDER BY kind"),
                         [(s,) for s in sorted(set(kb_state.COUNTS) - {"unchanged"})])

    def test_reject_unsafe_begin(self):
        for kwargs in ({"full": False}, {"revision": 1}, {"expected": 0}, {"full": 1},
                       {"expected": 2001}, {"expected": True}, {"revision": -1},
                       {"source": "raw fixture"}, {"run": "bad"}, {"unknown": "extra"}):
            with self.subTest(kwargs=kwargs), self.assertRaises(kb_state.Rejected):
                self.begin(1, **kwargs)
        self.scan(1, self.rows)
        with self.assertRaisesRegex(kb_state.Rejected, "source_mismatch"):
            self.begin(2, source=digest("other"))
        with self.assertRaisesRegex(kb_state.Rejected, "duplicate_run"):
            self.begin(1)
        self.assertEqual(self.call("snapshot")["revision"], 1)

    def test_reject_large_loss_even_if_new_pages_mask_it(self):
        self.scan(1, self.rows)
        previous = self.call("snapshot")
        self.assertEqual(self.begin(2, 8)["error"], "visibility_drop")
        swapped = self.scan(3, [*self.rows[:8], page(11), page(12)])
        self.assertEqual(swapped["error"], "visibility_drop")
        self.assertEqual(self.call("snapshot"), previous)
        self.assertEqual(self.call("status")["lastRun"]["status"], "failed")
        self.assertEqual(self.scan(4, self.rows[:9])["counts"]["missing"], 1)

    def test_bad_rows_and_duplicates_discard_whole_run(self):
        self.scan(1, self.rows)
        previous = self.call("snapshot")
        for idx, rows in enumerate(([], [page(1, title="private fixture")], [page(1, key="123")],
                                    [page(1, version=True)], [page(1, version=0)],
                                    [page(1, modified="2030-04-31T12:00:00.000Z")],
                                    [page(1, modified="2030-04-07")], [page(1, href="private fixture")],
                                    [page(1, body=digest(1).upper())], [page(1), page(1)],
                                    [page(0)], [page(i) for i in range(61)]), 2):
            run = {"run": self.begin(idx)["run"]}
            self.call("stage", dict(run, rows=[page(0)]))
            self.assertFalse(self.call("stage", dict(run, rows=rows))["ok"])
            self.assertFalse(self.call("commit", run)["ok"])
            self.assertEqual(self.call("snapshot"), previous)
        self.assertEqual(self.query("SELECT count(*) FROM staged"), [(0,)])
        self.assertNotIn(b"private fixture", self.path.read_bytes())

    def test_abort_partial_oversized_and_stale_versions(self):
        self.scan(1, self.rows)
        previous = self.call("snapshot")
        run = {"run": self.begin(2)["run"]}
        self.call("stage", dict(run, rows=self.rows[:5]))
        self.assertEqual(self.call("commit", run)["error"], "count_mismatch")
        run = {"run": self.begin(3)["run"]}
        self.assertEqual(self.call("stage", dict(run, rows=[*self.rows, page(11)]))["error"],
                         "count_mismatch")
        for idx, page1 in enumerate((page(0, version=1), page(0, modified="2029-04-07T23:59:59.123Z")), 4):
            self.assertEqual(self.scan(idx, [page1, *self.rows[1:]])["error"], "version_rollback")
        self.assertEqual(self.query("SELECT count(*) FROM staged"), [(0,)])
        self.assertEqual(self.call("snapshot"), previous)

    def test_overlap_commit_retry_and_late_failure(self):
        run = {"run": self.begin(1)["run"]}
        self.call("stage", dict(run, rows=self.rows))
        winner = self.scan(2, self.rows)
        self.assertEqual(self.call("commit", run)["error"], "stale_revision")
        winning_run = {"run": winner["run"]}
        self.assertEqual(self.call("fail", winning_run)["status"], "committed")
        self.assertEqual(self.call("commit", winning_run), winner)
        self.assertEqual(self.call("snapshot")["revision"], 1)
        self.assertEqual(self.query("SELECT count(*) FROM changes"), [(10,)])

    def test_storage_failure_rolls_back_generation_and_allows_retry(self):
        self.scan(1, self.rows)
        previous = self.call("snapshot")
        run = {"run": self.begin(2)["run"]}
        self.call("stage", dict(run, rows=[page(0, body=digest("new")), *self.rows[1:]]))
        self.query("""CREATE TRIGGER simulate_error BEFORE INSERT ON changes
                      BEGIN SELECT RAISE(ABORT,'synthetic storage fault'); END""")
        with self.assertRaises(sqlite3.Error):
            self.call("commit", run)
        self.assertEqual(self.call("snapshot"), previous)
        self.query("DROP TRIGGER simulate_error")
        self.assertEqual(self.call("commit", run)["counts"]["changed"], 1)

    def test_explicit_failure_and_abandoned_run(self):
        for idx in (1, 2):
            run = {"run": self.begin(idx)["run"]}
            self.call("stage", dict(run, rows=self.rows))
            if idx == 1:
                self.assertEqual(self.call("fail", run)["status"], "failed")
                self.assertEqual(self.call("commit", run)["error"], "incomplete")
        self.assertEqual(self.call("status")["pending"], 1)
        self.when += timedelta(days=2)
        self.assertEqual(self.call("status")["lastRun"]["error"], "expired")
        self.assertEqual(self.query("SELECT count(*) FROM staged"), [(0,)])
        self.assertFalse(self.call("snapshot")["initialized"])

    def test_expired_older_attempt_does_not_mask_latest_success(self):
        self.begin(1)
        self.when += timedelta(minutes=10)
        result = self.scan(2, self.rows)
        self.when += timedelta(days=2)
        status = self.call("status")
        self.assertEqual(status["pending"], 0)
        self.assertEqual(status["lastRun"], result)

    def test_review_by_committed_revision_never_exposes_bodies_or_raw_ids(self):
        self.scan(1, self.rows)
        self.begin(2, 2)  # Rejected attempt at the same base.
        self.scan(3, [page(0, body=digest("edit")), *self.rows[1:9]])
        self.scan(4, [page(0, body=digest("edit")), *self.rows[1:9]])
        result = self.call("events", {"revision": 2})
        self.assertEqual(result["revision"], 2)
        self.assertEqual(result["source"], digest("space"))
        self.assertCountEqual(result["events"], [{"key": digest(0), "kind": "changed"},
                                                 {"key": digest(9), "kind": "missing"}])
        self.assertEqual(self.call("events", {"revision": 3})["events"], [])
        for value in (True, 0, 4, "2"):
            with self.assertRaises(kb_state.Rejected):
                self.call("events", {"revision": value})

    @patch.object(kb_state, "KEEP_RUNS", 3)
    def test_prune_history_keeps_current_snapshot(self):
        for idx in range(kb_state.KEEP_RUNS + 2):
            self.scan(idx, [page(0, version=idx + 1, body=digest(idx))])
        self.assertEqual(self.query("SELECT count(*) FROM runs"), [(kb_state.KEEP_RUNS,)])
        self.assertEqual(self.query("SELECT count(*) FROM changes"), [(kb_state.KEEP_RUNS,)])
        self.assertEqual(self.call("snapshot")["revision"], kb_state.KEEP_RUNS + 2)
        with self.assertRaisesRegex(kb_state.Rejected, "unknown_revision"):
            self.call("events", {"revision": 1})

    def test_refuse_unrelated_database(self):
        self.path.parent.mkdir()
        self.query("CREATE TABLE unrelated(value)")
        with self.assertRaisesRegex(kb_state.Rejected, "wrong_database"):
            self.call("snapshot")
        self.assertEqual(self.query("SELECT name FROM sqlite_master"), [("unrelated",)])

    def test_cli_envelope_and_no_sensitive_errors(self):
        def invoke(*args):
            return subprocess.run([sys.executable, "-B", kb_state.__file__, "--db", str(self.path), *args],
                                  text=True, capture_output=True, check=False)

        initial = invoke("snapshot")
        self.assertEqual(initial.returncode, 0)
        self.assertFalse(json.loads(initial.stdout)["initialized"])
        for payload in ('{"run":"private fixture"}', '{"run":1,"run":"private fixture"}', "private fixture"):
            result = invoke("stage", payload)
            self.assertEqual(result.returncode, 1)
            self.assertFalse(json.loads(result.stdout)["ok"])
            self.assertEqual(result.stderr, "")
            self.assertNotIn("private fixture", result.stdout)
