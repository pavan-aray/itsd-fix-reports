"""Normal report pipeline. Inputs remain in Jira and process memory."""

from collections import Counter, defaultdict
from dataclasses import dataclass
from hashlib import sha256
import re
from zoneinfo import ZoneInfo

from .core import ScanError, evidence_url, timestamp
from .evidence import body_text, native_origin, populated, select_pair
from .jira import conversation, request_channel, search

HEADERS = (
    "Ticket key", "Resolved date", "Fix group", "Problem, redacted",
    "Solution, redacted", "Analyst comment link", "Employee confirmation link",
    "Evidence complete (Yes/No)",
)


@dataclass(frozen=True)
class Decision:
    kind: str
    employee_confirmed: bool = False
    evidence_complete: bool = False

    @property
    def no_either(self):
        return self.kind == "evaluated" and not (self.employee_confirmed and self.evidence_complete)


@dataclass
class Candidate:
    key: str
    resolved: str
    problem: str
    solution: str
    conditions: str
    analyst_link: str
    employee_link: str
    explicit: bool
    group: str = ""

    def cells(self):
        return [self.key, self.resolved, self.group, self.problem, self.solution,
                self.analyst_link, self.employee_link, "Yes"]


def normalize(text):
    return " ".join(re.findall(r"\w+", text.casefold()))


def rank(candidates):
    clusters = defaultdict(list)
    for row in candidates:
        fingerprint = tuple(normalize(t) for t in (row.problem, row.conditions, row.solution))
        clusters[fingerprint].append(row)

    named, singletons = [], []
    for fingerprint, rows in clusters.items():
        if len(rows) == 1:
            rows[0].group = ""
            singletons.extend(rows)
            continue
        tag = sha256("\0".join(fingerprint).encode()).hexdigest()[:8]
        label = min(" ".join(r.problem.split()) for r in rows)[:84]
        for row in rows:
            row.group = f"{label} [{tag}]"
        named.append(rows)

    named.sort(key=lambda rows: (-len(rows), -sum(r.explicit for r in rows),
                                 rows[0].group.casefold(), min(r.key for r in rows)))
    prioritized = [rows[0].group for rows in named[:5]]
    sorted_rows = [row for rows in named for row in sorted(rows, key=lambda r: r.key)]
    sorted_rows.extend(sorted(singletons, key=lambda r: r.key))
    return sorted_rows, prioritized


def evaluate(jira, key, issue, slack_field, source_field, zone, redactor, analyst_ids):
    fields = issue["fields"]
    if slack_field not in fields:
        raise ScanError(f"{key}: Slack Link field missing from Jira response.")
    if populated(fields[slack_field]):
        return Decision("slack_link"), None
    status = (fields.get("status") or {}).get("statusCategory", {}).get("key")
    if not status:
        raise ScanError(f"{key}: Jira status category unavailable.")
    if status != "done":
        return Decision("open"), None
    channel = request_channel(jira, key, issue)
    description = body_text(fields.get("description"))
    dropdown = fields.get(source_field) if source_field else None
    if not native_origin(channel, dropdown, description, ()):
        return Decision("intake"), None
    comments, history = conversation(jira, key)
    ordered = sorted(comments, key=lambda c: (timestamp(c["created"]), int(c["id"])))
    if not native_origin(channel, dropdown, description, ordered):
        return Decision("intake"), None
    evidence = select_pair(fields, ordered, history, analyst_ids)
    if evidence is None:
        return Decision("evaluated"), None

    direct_links = [evidence_url(jira.site, key, item["id"]) for item in (evidence.analyst, evidence.employee)]
    verified = [jira.verify_comment(key, comment) for comment in (evidence.analyst, evidence.employee)]
    if not all(verified):
        return Decision("evaluated", employee_confirmed=True), None
    people = [person.get("displayName") for person in
              [fields.get("reporter") or {}, fields.get("assignee") or {},
               *((c.get("author") or {}) for c in ordered)]]
    problem = redactor.clean(body_text(fields.get("summary")), people)
    solution = redactor.clean(evidence.solution, people)
    conditions = redactor.clean(evidence.conditions, people)
    if not problem or not solution or max(len(problem), len(solution)) > 4000:
        return Decision("evaluated", employee_confirmed=True), None

    resolved = timestamp(fields["resolutiondate"]).astimezone(zone).isoformat(timespec="seconds")
    candidate = Candidate(key, resolved, problem, solution, conditions, *direct_links, evidence.explicit_result)
    return Decision("evaluated", True, True), candidate


def run(jira, project, bounds, source_field, slack_field, redactor, analyst_ids=(), slice_days=7):
    issues, gaps = search(jira, project, bounds, source_field, slack_field, slice_days)
    zone = ZoneInfo(bounds["timezone"])
    decisions, rows = {}, []
    for key, issue in issues.items():
        try:
            decision, candidate = evaluate(jira, key, issue, slack_field, source_field, zone, redactor, analyst_ids)
        except ScanError as exc:
            gaps.append(str(exc))
            decisions[key] = Decision("unread")
        except (KeyError, ValueError, TypeError, AttributeError, OverflowError):
            gaps.append(f"{key}: invalid or missing Jira evidence data.")
            decisions[key] = Decision("unread")
        else:
            decisions[key] = decision
            if candidate is not None:
                rows.append(candidate)
    observed = Counter(d.kind for d in decisions.values())
    ordered, strongest = rank(rows)
    summary = {
        "window": bounds, "complete": not gaps, "inspected": len(decisions),
        "excluded_intake": observed["intake"], "excluded_slack_link": observed["slack_link"],
        "excluded_intake_or_slack_link": observed["intake"] + observed["slack_link"],
        "excluded_open": observed["open"], "evaluated": observed["evaluated"],
        "no_either_flag": sum(d.no_either for d in decisions.values()),
        "unread": observed["unread"], "qualifying": len(ordered), "exported": 0,
        "top_group_count": len(strongest), "read_gaps": len(gaps), "gap_examples": gaps[:10],
    }
    return ordered, summary
