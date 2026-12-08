"""Separate, read-only historical workbook comparison. Prints counts only."""

import argparse
from collections import Counter
from dataclasses import dataclass
import json
import re
import sys
from urllib.parse import parse_qs, urlsplit

from .core import KEY, ScanError, timestamp
from .sheets import Sheets


@dataclass(frozen=True)
class Ref:
    key: str
    analyst: str
    employee: str
    confirmed: str
    complete: str
    group: str
    problem: str = ""
    solution: str = ""
    resolved: str = ""


def norm(text):
    return " ".join(str(text or "").split())


def link(target):
    url = urlsplit(target.strip())
    if url.scheme != "https" or not url.hostname:
        return None
    path = re.search(r"/browse/([A-Z][A-Z0-9_]*-[0-9]+)/?$", url.path, re.I)
    if not path:
        return None
    query = parse_qs(url.query).get("focusedCommentId", [])
    fragment = re.fullmatch(r"comment-(\d+)", url.fragment)
    ids = set(query + ([fragment[1]] if fragment else []))
    if len(ids) != 1 or not re.fullmatch(r"[0-9]+", next(iter(ids), "")):
        return None
    return url.hostname.casefold(), path[1].upper(), ids.pop()


def indexes(rows):
    result, duplicates = {}, 0
    for row in rows:
        if row.key in result:
            duplicates += 1
        else:
            result[row.key] = row
    return result, duplicates


def compare(expected, actual, *, expected_count=None):
    reference, ref_dup = indexes(expected)
    result, actual_dup = indexes(actual)
    shared = reference.keys() & result.keys()
    out = {"reference": len(reference), "actual": len(result), "shared": len(shared),
           "duplicates": actual_dup, "reference_duplicates": ref_dup,
           "missing": len(reference.keys() - result.keys()), "extra": len(result.keys() - reference.keys())}
    checks = {"unique_and_expected_count": "passed" if actual_dup == ref_dup == 0 and (
              expected_count is None or len(result) == len(reference) == expected_count) else "failed",
              "key_set": "passed" if not out["missing"] and not out["extra"] else "failed"}
    differences = Counter()
    formatting = Counter()
    for key in shared:
        old, new = reference[key], result[key]
        for field in ("analyst", "employee"):
            left, right = getattr(old, field), getattr(new, field)
            first, second = link(left), link(right)
            if not first or not second or first != second or first[1] != key:
                differences[field] += 1
            elif left != right:
                formatting[field] += 1
        for field in ("confirmed", "complete", "group", "problem", "solution"):
            left, right = getattr(old, field), getattr(new, field)
            if field == "problem" and not left:
                continue
            if norm(left) != norm(right):
                differences[field] += 1
            elif left != right:
                formatting[field] += 1
        if old.resolved and new.resolved:
            try:
                if timestamp(old.resolved) != timestamp(new.resolved):
                    differences["resolved"] += 1
                elif old.resolved != new.resolved:
                    formatting["resolved"] += 1
            except (ValueError, TypeError):
                differences["resolved"] += 1
    for name in ("analyst", "employee", "confirmed", "complete", "group", "problem", "solution", "resolved"):
        comparable = name not in ("problem", "resolved") or any(
            getattr(reference[k], name) and getattr(result[k], name) for k in shared)
        checks[name] = "unverified" if not shared or not comparable else ("failed" if differences[name] else "passed")
        if comparable:
            differences.setdefault(name, 0)
    out.update(checks=checks, content_differences=dict(differences), formatting_only=dict(formatting))
    return out


def quoted(tab):
    return "'" + tab.replace("'", "''") + "'"


def read_six(sheets, ident, tab):
    grid = sheets.reference_grid(ident, f"{quoted(tab)}!A1:F")
    data = grid["sheets"][0]["data"][0]["rowData"]
    result = []
    for obj in data[1:]:
        row = (obj.get("values") or []) + [{}] * 6
        cell = lambda c: str(row[c].get("formattedValue") or "")
        href = lambda c: str(row[c].get("hyperlink") or "")
        key = cell(0).strip()
        if key:
            if not KEY.fullmatch(key):
                raise ScanError("Invalid ticket key in the six-column reference.")
            result.append(Ref(key, href(2), href(3), cell(4), cell(5), "", solution=cell(2)))
    return result


def read_proposed(sheets, ident, tab, *, raw_start=2):
    # The delivered prototype keeps key, problem, solution and grouping in I:O.
    rows = sheets.values(ident, f"{quoted(tab)}!I{raw_start}:O")
    found = {}
    for raw in rows:
        row = raw + [""] * 7
        key = str(row[0]).strip()
        if not key:
            continue
        if not KEY.fullmatch(key) or key in found:
            raise ScanError("Invalid or duplicate ticket key in the proposed-format reference.")
        found[key] = {"problem": str(row[1]), "group": str(row[6]),
                      "solution": str(row[2]), "analyst": str(row[3]), "employee": str(row[4])}
    return found


def read_actual(sheets, ident, tab):
    rows = sheets.values(ident, f"{quoted(tab)}!A1:H")
    result = []
    for raw in rows[1:]:
        row = raw + [""] * 8
        if not str(row[0]).strip():
            continue
        key, resolved, group, problem, solution, analyst, employee, complete = map(str, row[:8])
        if not KEY.fullmatch(key):
            raise ScanError("Invalid ticket key in the generated worksheet.")
        # Export membership establishes the confirmation flag by invariant.
        result.append(Ref(key, analyst, employee, "Yes", complete, group, problem, solution, resolved))
    return result


def main(argv=None):
    p = argparse.ArgumentParser(description="Compare a completed generator run with the reference sheets.")
    p.add_argument("--six-id", required=True)
    p.add_argument("--six-tab", default="Ellie review")
    p.add_argument("--proposed-id", required=True)
    p.add_argument("--proposed-tab", default="Tickets")
    p.add_argument("--proposed-start-row", type=int, default=2)
    p.add_argument("--actual-id", required=True)
    p.add_argument("--actual-tab", required=True)
    p.add_argument("--expected-count", type=int)
    args = p.parse_args(argv)
    try:
        sheets = Sheets()
        six = read_six(sheets, args.six_id, args.six_tab)
        proposed = read_proposed(sheets, args.proposed_id, args.proposed_tab, raw_start=args.proposed_start_row)
        if {r.key for r in six} != proposed.keys():
            raise ScanError("The two historical reference workbooks disagree on membership.")
        for r in six:
            other = proposed[r.key]
            if link(r.analyst) != link(other["analyst"]) or link(r.employee) != link(other["employee"]):
                raise ScanError("Reference workbooks disagree on comment identity.")
        expected = [Ref(r.key, r.analyst, r.employee, r.confirmed, r.complete, proposed[r.key]["group"],
                        proposed[r.key]["problem"], r.solution) for r in six]
        result = compare(expected, read_actual(sheets, args.actual_id, args.actual_tab),
                         expected_count=args.expected_count)
        print(json.dumps(result, indent=2))
        return 1 if "failed" in result["checks"].values() else 0
    except ScanError as exc:
        print(json.dumps({"status": "unverified", "error": str(exc)}), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
