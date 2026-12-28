"""Validate the weekly A–P contract without reading or publishing a spreadsheet."""

from collections import Counter
from datetime import date
import re

from .compare import link
from .core import KEY, ScanError, timestamp
from .runner import HEADERS


WEEKLY_HEADERS = HEADERS + (
    "Group rank", "Recommendation history", "New tickets this week",
    "Distinct tickets in four weeks", "Who made the fix", "Steps only in a screenshot",
    "Possible existing coverage", "Suggested improvement",
)


def _check_evidence(row):
    key, resolved, _, problem, solution, analyst, employee, complete = row
    if not KEY.fullmatch(key) or not problem.strip() or not solution.strip() or complete != "Yes":
        raise ScanError("Invalid weekly evidence fields.")
    try:
        # A cleared hold can retain a date outside this week's reporting window.
        if len(resolved) == 10:
            date.fromisoformat(resolved)
        else:
            timestamp(resolved)
        a, b = link(analyst), link(employee)
    except ValueError:
        raise ScanError("Malformed resolution date or comment link.") from None
    if not a or not b or a[:2] != b[:2] or a[1] != key or a[2] == b[2]:
        raise ScanError("Expected two distinct comment links on the same ticket.")


def validate_weekly_rows(headers, rows):
    """Check a complete weekly report. Earlier tickets can contribute to a rolling count."""
    if tuple(headers) != WEEKLY_HEADERS:
        raise ScanError("Expected the weekly A–P headers.")
    seen, groups, ranks = set(), {}, {}
    member_counts = Counter()
    for row in rows:
        if len(row) != len(WEEKLY_HEADERS) or not all(isinstance(v, str) for v in row):
            raise ScanError("Expected sixteen text fields per weekly ticket.")
        _check_evidence(row[:8])
        key, group = row[0], row[2]
        if key in seen:
            raise ScanError("Duplicate weekly ticket.")
        seen.add(key)
        rank, history, new, rolling, actor, screenshot, coverage, improvement = row[8:]
        if (history not in {"No recorded recommendation", "Returning"}
                or actor not in {"Employee", "IT", "Shared", "Unclear"}
                or screenshot not in {"Yes", "No", "Unknown"}
                or not improvement.strip()
                or coverage != "Unknown" and not re.fullmatch(r"https://[a-z0-9.-]+(?::\d+)?(?:[/?#]\S*)?", coverage, re.I)):
            raise ScanError("Invalid weekly review fields.")
        if (not all(re.fullmatch(r"0|[1-9][0-9]{0,9}", n) for n in (new, rolling))
                or int(new) > int(rolling) or bool(group.strip()) != (int(rolling) >= 2)
                or (new == "0" and rank != "Late addition")):
            raise ScanError("Invalid weekly counts.")
        if rank not in {"", "Late addition"}:
            if not re.fullmatch("[1-5]", rank) or not group.strip() or int(new) < 1 or int(rolling) < 2:
                raise ScanError("A ranked fix needs a current ticket and a recurring group.")
            if ranks.setdefault(rank, group) != group:
                raise ScanError("Only one group can occupy a weekly rank.")
        if group:
            # One current member may be enough when an earlier week supplies the second.
            fields = (history, new, rolling, actor, "" if rank == "Late addition" else rank)
            if groups.setdefault(group, fields) != fields:
                raise ScanError("Inconsistent fields within a weekly group.")
            member_counts[group] += 1
    for group, (_, new, rolling, _, _) in groups.items():
        if not int(new) <= member_counts[group] <= int(rolling):
            raise ScanError("Group counts do not match the weekly rows.")
    expected = min(5, sum(int(fields[1]) > 0 for fields in groups.values()))
    if set(ranks) != {str(i + 1) for i in range(expected)}:
        raise ScanError("Missing or out-of-order weekly ranks.")
