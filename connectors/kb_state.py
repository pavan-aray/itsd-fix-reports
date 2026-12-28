"""Local KB digest ledger. One JSON command per process, no article text or URLs."""

from contextlib import closing
from datetime import UTC, datetime, timedelta
import json
import os
from pathlib import Path
import re
import sqlite3
import sys

APP_ID = 0x4B424431
KEEP_RUNS = 90
MAX_PAGES = 2000
MAX_BATCH = 60
FIELDS = {"key", "title", "body", "modified", "version"}
COUNTS = ("added", "renamed", "changed", "versionOnly", "missing", "returned", "unchanged")
SCHEMA = (
    """CREATE TABLE state (id INTEGER PRIMARY KEY CHECK(id=1), source TEXT,
        revision INTEGER NOT NULL, visible INTEGER NOT NULL, lastFull TEXT, lastSuccess TEXT) STRICT""",
    "INSERT INTO state VALUES (1,NULL,0,0,NULL,NULL)",
    """CREATE TABLE pages (key TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL,
        modified TEXT NOT NULL, version INTEGER NOT NULL, misses INTEGER NOT NULL) STRICT""",
    """CREATE TABLE runs (run TEXT PRIMARY KEY, base INTEGER NOT NULL, expected INTEGER NOT NULL,
        full INTEGER NOT NULL, started TEXT NOT NULL, finished TEXT, result TEXT) STRICT""",
    """CREATE TABLE staged (run TEXT REFERENCES runs(run) ON DELETE CASCADE, key TEXT,
        title TEXT NOT NULL, body TEXT NOT NULL, modified TEXT NOT NULL, version INTEGER NOT NULL,
        PRIMARY KEY(run,key)) STRICT""",
    """CREATE TABLE changes (run TEXT REFERENCES runs(run) ON DELETE CASCADE, key TEXT,
        kind TEXT, PRIMARY KEY(run,key,kind)) STRICT""",
)


class Rejected(Exception):
    """Only fixed error codes may cross the CLI boundary."""


def require(valid, code="invalid_payload"):
    if not valid:
        raise Rejected(code)


def integer(value, minimum=0, maximum=2**53 - 1):
    return type(value) is int and minimum <= value <= maximum


def digest(value, size=64):
    return isinstance(value, str) and re.fullmatch(r"[a-f0-9]{%d}" % size, value)


def stamp(when):
    return when.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def validate_row(row):
    require(isinstance(row, dict) and set(row) == FIELDS)
    require(all(digest(row[field]) for field in ("key", "title", "body")))
    require(integer(row["version"], 1))
    try:
        modified = datetime.fromisoformat(row["modified"])
    except (ValueError, TypeError):
        raise Rejected("invalid_timestamp") from None
    require(modified.tzinfo is not None and stamp(modified) == row["modified"], "invalid_timestamp")


def initialize(db):
    app = db.execute("PRAGMA application_id").fetchone()[0]
    schema = db.execute("PRAGMA user_version").fetchone()[0]
    if app == 0 and schema == 0 and not db.execute("SELECT 1 FROM sqlite_master").fetchone():
        for statement in SCHEMA:
            db.execute(statement)
        db.execute(f"PRAGMA application_id={APP_ID}")
        db.execute("PRAGMA user_version=1")
    else:
        require(app == APP_ID and schema == 1, "wrong_database")


def finish(db, run, now, result):
    db.execute("DELETE FROM staged WHERE run=?", (run,))
    db.execute("UPDATE runs SET finished=?,result=? WHERE run=?", (now, json.dumps(result), run))
    db.execute("""DELETE FROM runs WHERE rowid IN (
        SELECT rowid FROM runs WHERE finished IS NOT NULL
        ORDER BY finished DESC,rowid DESC LIMIT -1 OFFSET ?)""", (KEEP_RUNS,))
    return result


def failed(db, run, now, code):
    return finish(db, run, now, {"ok": False, "run": run, "status": "failed", "error": code})


def begin(db, state, data, now):
    require(set(data) == {"run", "revision", "expected", "source", "full"})
    require(digest(data["source"]) and type(data["full"]) is bool)
    require(integer(data["revision"]) and integer(data["expected"], 1, MAX_PAGES))
    require(state["source"] in (None, data["source"]), "source_mismatch")
    require(state["revision"] == data["revision"], "stale_revision")
    require(data["full"] or state["revision"] > 0, "full_required")
    run = data["run"]
    require(not db.execute("SELECT 1 FROM runs WHERE run=?", (run,)).fetchone(), "duplicate_run")
    db.execute("UPDATE state SET source=?", (data["source"],))
    db.execute("INSERT INTO runs(run,base,expected,full,started) VALUES(?,?,?,?,?)",
               (run, data["revision"], data["expected"], data["full"], now))
    if 10 * data["expected"] < 9 * state["visible"]:
        return failed(db, run, now, "visibility_drop")
    return {"ok": True, "run": run}


def stage(db, run, rows):
    require(isinstance(rows, list) and 1 <= len(rows) <= MAX_BATCH)
    for row in rows:
        validate_row(row)
    try:
        db.executemany("INSERT INTO staged VALUES(:run,:key,:title,:body,:modified,:version)",
                       (dict(row, run=run["run"]) for row in rows))
    except sqlite3.IntegrityError:
        raise Rejected("duplicate_page") from None
    count = db.execute("SELECT count(*) FROM staged WHERE run=?", (run["run"],)).fetchone()[0]
    require(count <= run["expected"], "count_mismatch")
    return {"ok": True, "staged": count}


def differences(old, new):
    if old is None:
        yield "added"
        return
    require(new["version"] >= old["version"] and new["modified"] >= old["modified"],
            "version_rollback")
    if old["misses"]:
        yield "returned"
    if new["title"] != old["title"]:
        yield "renamed"
    if new["body"] != old["body"]:
        yield "changed"
    if new["title"] == old["title"] and new["body"] == old["body"]:
        if new["version"] != old["version"] or new["modified"] != old["modified"]:
            yield "versionOnly"
        elif not old["misses"]:
            yield "unchanged"


def commit(db, state, run, now):
    # Each scan enumerates all visible pages, even when reusing digest values.
    # Check lost keys independently of net count so additions cannot mask losses.
    rid = run["run"]
    previous = {p["key"]: p for p in db.execute("SELECT * FROM pages")}
    current = {p["key"]: p for p in db.execute("SELECT * FROM staged WHERE run=?", (rid,))}
    require(len(current) == run["expected"], "count_mismatch")
    counts = dict.fromkeys(COUNTS, 0)
    events = []
    for key, row in current.items():
        for kind in differences(previous.get(key), row):
            counts[kind] += 1
            if kind != "unchanged":
                events.append((rid, key, kind))
    unseen = previous.keys() - current.keys()
    for key in unseen:
        if previous[key]["misses"] == 0:
            counts["missing"] += 1
            events.append((rid, key, "missing"))
    require(10 * counts["missing"] <= state["visible"], "visibility_drop")
    counts.update(visible=len(current), unseen=len(unseen))

    # Validation is complete. Advance the generation and journal in one transaction.
    full = bool(run["full"])
    last_full = now if full else state["lastFull"]
    updated = db.execute("""UPDATE state SET revision=revision+1, visible=?, lastSuccess=?, lastFull=?
                            WHERE revision=?""", (len(current), now, last_full, run["base"]))
    require(updated.rowcount == 1, "stale_revision")
    db.executemany("UPDATE pages SET misses=misses+1 WHERE key=?", ((key,) for key in unseen))
    db.execute("""INSERT OR REPLACE INTO pages
                  SELECT key,title,body,modified,version,0 FROM staged WHERE run=?""", (rid,))
    db.executemany("INSERT INTO changes VALUES(?,?,?)", events)
    return finish(db, rid, now, {
        "ok": True, "run": rid, "status": "committed", "revision": run["base"] + 1,
        "full": full, "expected": len(current), "counts": counts,
        "lastSuccess": now, "lastFull": last_full,
    })


def report(db, state, command):
    result = {"ok": True, "initialized": bool(state["revision"]), "revision": state["revision"],
              "lastSuccess": state["lastSuccess"], "lastFull": state["lastFull"]}
    if command == "snapshot":
        result["source"] = state["source"]
        result["rows"] = [dict(row) for row in db.execute("SELECT * FROM pages ORDER BY key")]
    else:
        # Cleanup of abandoned work must not obscure a later successful run.
        last = db.execute("""SELECT result FROM runs WHERE finished IS NOT NULL
                             ORDER BY started DESC,rowid DESC LIMIT 1""").fetchone()
        result["lastRun"] = json.loads(last[0]) if last else None
        result["pending"] = db.execute("SELECT count(*) FROM runs WHERE finished IS NULL").fetchone()[0]
        result["visible"] = state["visible"]
        result["unseen"] = db.execute("SELECT count(*) FROM pages WHERE misses>0").fetchone()[0]
    return result


def dispatch(db, command, data, when):
    now = stamp(when)
    cutoff = stamp(when - timedelta(days=1))
    for (rid,) in db.execute("SELECT run FROM runs WHERE finished IS NULL AND started<?", (cutoff,)).fetchall():
        failed(db, rid, now, "expired")
    state = db.execute("SELECT * FROM state WHERE id=1").fetchone()
    require(state is not None and state["visible"] ==
            db.execute("SELECT count(*) FROM pages WHERE misses=0").fetchone()[0], "invalid_state")
    if command in ("snapshot", "status"):
        require(data is None)
        return report(db, state, command)
    if command == "events":
        require(isinstance(data, dict) and set(data) == {"revision"} and integer(data["revision"], 1))
        # One committed attempt per generation. Failed attempts can share its base.
        attempts = db.execute("SELECT run,result FROM runs WHERE base=? AND finished IS NOT NULL",
                              (data["revision"] - 1,))
        rid = next((r["run"] for r in attempts if json.loads(r["result"])["status"] == "committed"), None)
        require(rid is not None, "unknown_revision")
        events = db.execute("SELECT key,kind FROM changes WHERE run=? ORDER BY key,kind", (rid,))
        return {"ok": True, "source": state["source"], "revision": data["revision"],
                "events": [dict(event) for event in events]}
    require(command in ("begin", "stage", "fail", "commit"), "invalid_command")
    require(isinstance(data, dict) and digest(data.get("run"), 32))
    if command == "begin":
        return begin(db, state, data, now)
    rid = data["run"]
    run = db.execute("SELECT * FROM runs WHERE run=?", (rid,)).fetchone()
    require(run is not None, "unknown_run")
    if run["finished"]:
        require(set(data) == {"run"})
        if command == "fail":
            return {"ok": True, "status": json.loads(run["result"])["status"]}
        require(command == "commit", "closed_run")
        return json.loads(run["result"])  # The caller may have lost the commit response.
    try:
        require(set(data) == ({"run", "rows"} if command == "stage" else {"run"}))
        if command == "fail":
            failed(db, rid, now, "incomplete")
            return {"ok": True, "status": "failed"}
        require(run["base"] == state["revision"], "stale_revision")
        if command == "stage":
            return stage(db, run, data["rows"])
        return commit(db, state, run, now)
    except Rejected as exc:
        return failed(db, rid, now, str(exc))


def execute(path, command, data=None, *, when=None):
    """Serialize writers, including the comparison against the caller's base revision."""
    path = Path(path)
    path.parent.mkdir(exist_ok=True, parents=True, mode=0o700)
    with closing(sqlite3.connect(path, timeout=10, isolation_level=None)) as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("PRAGMA synchronous=FULL")
        with db:
            db.execute("BEGIN IMMEDIATE")
            initialize(db)
            return dispatch(db, command, data, when or datetime.now(UTC))


def unique_object(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs), "duplicate_field")
    return result


def main(args):
    os.umask(0o077)
    try:
        require(len(args) in (3, 4) and args[0] == "--db" and args[1], "usage")
        payload = json.loads(args[3], object_pairs_hook=unique_object) if len(args) == 4 else None
        result = execute(args[1], args[2], payload)
    except Rejected as exc:
        result = {"ok": False, "error": str(exc)}
    except (ValueError, OverflowError, RecursionError):
        result = {"ok": False, "error": "invalid_payload"}
    except (sqlite3.Error, OSError):
        result = {"ok": False, "error": "storage_error"}
    print(json.dumps(result, separators=(",", ":")))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
