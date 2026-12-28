"""Conservative, local matching of the instructions behind confirmed fixes."""

from dataclasses import dataclass
from difflib import SequenceMatcher
from hashlib import sha256
import re


PHRASES = (
    (r"\b(?:log(?:ging)?|sign(?:ing)?)\s*[- ]?\s*in(?:to)?\b", "signin"),
    (r"\b(?:log(?:ging)?|sign(?:ing)?)\s*[- ]?\s*out\b", "signout"),
    (r"\b(?:look for|search for|locate|find)\b", "find"),
    (r"\b(?:click(?: on)?|tap(?: on)?|choose|pick|select)\b", "select"),
    (r"\b(?:relaunch|reopen|launch|open)\b", "open"),
    (r"\b(?:reload|refresh)\b", "refresh"),
    (r"\bturn on\b", "enable"),
    (r"\bturn off\b", "disable"),
    (r"\b(?:could not|couldn.t|cannot|can.t|unable to)\b", "unable"),
    (r"\b(?:does not appear|did not appear|didn.t appear|not visible|not showing|missing)\b", "missing"),
    (r"\b(?:confirmation|approval) from it\b", "it approval"),
    (r"\b(?:check|verify|confirm)\b", "verify"),
    (r"\b(?:photo|avatar|profile picture)\b", "icon"),
    (r"\b(?:mailbox|inbox)\b", "mailbox"),
)
WORDS = re.compile(r"[^\W_]+")
FILLER = set("a an the and or to with from on in for of as after then once via if that this it your you my work company please".split())
ACTION = set("add allow approve assign block change configure connect create delete disable enable find grant install open refresh remove report reset restart revoke select signin signout submit uninstall update verify".split())
GENERIC = set("account app application browser dashboard email link portal settings sign tile unable window workspace".split())
STATE_CHANGES = ACTION - {"connect", "find", "open", "refresh", "report", "select", "signin", "submit", "verify"}
PLATFORMS = {
    "mac": r"\b(?:macos|mac|os x)\b", "windows": r"\bwindows\b",
    "ios": r"\b(?:ios|iphone|ipad)\b", "android": r"\bandroid\b",
    "linux": r"\blinux\b",
}
PREREQUISITE = re.compile(r"\b(?:after|once|only if|before|must|unless|without|requires?)\b")
VALUE = re.compile(r"\b(?:[\w-]+\.)+(?:[a-z]{2,}|\d+)\b|\b\d+(?:\.\d+)*\b|`[^`]+`", re.I)
NEGATED = re.compile(r"\b(?:do not|don.t|never|without)\s+([a-z]+)")
MAIL_CAUTION = re.compile(r"\bwithout (?:opening|selecting|clicking|following) (?:any |its )?links\b")
TILE = re.compile(r"\b([\w-]+) tile\b")
TIMING = re.compile(r"\b(before|after|once)\b([^.?!;\n]{0,64})")
MILESTONES = {
    "approval": r"\b(?:approv\w*|authoriz\w*)\b",
    "assignment": r"\b(?:assign\w*|provision\w*|restor\w*|grant\w*)\b",
}
TARGET_ROLE = re.compile(r"\b(?:select|choose|set|grant|assign)\s+(?:the )?(?:[\"'‘’“”])?"
                         r"(viewer|editor|manager|contributor|owner|admin(?:istrator)?|read-only)\b")
DASHBOARD = "Find an already assigned app on the work dashboard"
SIGN_IN_RETRY = "Retry sign-in from the assigned app tile"


@dataclass(frozen=True)
class Fix:
    # Keep the fields separate so that a match in one cannot compensate for another.
    actor: str
    problem: tuple[str, ...]
    context: tuple[str, ...]
    steps: tuple[str, ...]
    topic: frozenset[str]
    detail: frozenset[str]
    actions: frozenset[str]
    workflow: str
    platforms: frozenset[str]
    values: frozenset[str]
    negated: frozenset[str]
    critical_context: bool
    scope: frozenset[str]
    tile_targets: frozenset[str]
    timing: frozenset[tuple[str, bool]]
    target_roles: frozenset[str]


def words(text):
    text = text.casefold()
    for pattern, replacement in PHRASES:
        text = re.sub(pattern, replacement, text)
    return tuple(word for word in WORDS.findall(text) if word not in FILLER)


def workflow(problem, condition, steps):
    """Recognize reusable operations by their concrete controls and prerequisites."""
    problem, condition, steps = (value.casefold() for value in (problem, condition, steps))
    if (re.search(r"\b(?:phish alert|fish[- ]hook)\b", steps) and re.search(r"phish|suspicious", problem)
            and not re.search(r"\b(?:open|click|follow)\b[^.!?]{0,24}\b(?:links?|attachments?)\b",
                              MAIL_CAUTION.sub("", steps))):
        return "Report a suspicious email with the phishing control"
    if ("delegated" in steps and re.search(r"\bgmail\b|workspace mail", steps)
            and re.search(r"account (?:photo|icon|initial|menu|picture|avatar)", steps)
            and re.search(r"\b(?:choose|select|switch to|pick)\b.*\bdelegated\b", steps)):
        return "Open an already delegated mailbox"
    if (re.search(r"\bshared drives?\b", steps) and "manage members" in steps
            and re.search(r"\badd\b", steps) and re.search(r"\b(?:role|level|permission)\b", steps)):
        return "Add a member through shared drive membership settings"
    if (re.search(r"\b(?:okta|sso)\b", steps) and "dashboard" in steps
            and re.search(r"missing|not (?:appear|see|visible|show)|unavailable|needed .*tile|could not find|can.t find", problem)
            and re.search(r"refresh|reload|provision(?:ing|ed).*complete", steps)
            and re.search(r"\b(?:provision\w*|assign\w*|restor\w*|tile|check\w*)\b", condition + " " + steps)
            and not re.search(r"admin|mapping|configure|approval request|install|reset|sign in as", steps)):
        return DASHBOARD
    if (re.search(r"\b(?:sign|log) in again\b|\bretry (?:signing|logging) in\b", steps)
            and re.search(r"\bokta\b", steps) and "tile" in steps and re.search(r"\b(?:open|launch)\b", steps)):
        return SIGN_IN_RETRY
    if ("project" in steps and "owner" in steps and "budget" in steps
            and re.search(r"\b(?:it|support) request\b", steps) and "environment" in steps):
        return "Provide the requirements for an IT project request"
    if (re.search(r"\b(?:give|provide|send)\s+(?:it|support)\b", steps) and "role" in steps
            and re.search(r"\b(?:maps?|mapping|restor\w*)\b", steps)
            and re.search(r"\b(?:approve\w*|approval)\b", condition + " " + steps)
            and re.search(r"\b(?:verify|confirm|check)\b", steps)):
        return "Provide an approved role for IT to map and verify access"
    return ""


def describe(row):
    problem, context, steps = (words(value) for value in (row.problem, row.conditions, row.solution))
    requirements = row.conditions.casefold() + "\n" + row.solution.casefold()
    timing = frozenset((name, when == "before") for when, clause in TIMING.findall(requirements)
                       for name, pattern in MILESTONES.items() if re.search(pattern, clause))
    return Fix(
        actor=row.actor,
        problem=problem, context=context, steps=steps,
        topic=frozenset(problem) - ACTION, detail=frozenset(steps) - ACTION,
        actions=frozenset(steps) & ACTION, workflow=workflow(row.problem, row.conditions, row.solution),
        platforms=frozenset(name for name, pattern in PLATFORMS.items() if re.search(pattern, requirements)),
        values=frozenset(VALUE.findall(row.solution.casefold())),
        negated=frozenset(NEGATED.findall(MAIL_CAUTION.sub("", requirements))),
        critical_context=bool(PREREQUISITE.search(requirements)),
        scope=frozenset(re.findall(r"\b(?:aws|azure|gcp|salesforce|jira|github)\b", requirements)),
        tile_targets=frozenset(TILE.findall(row.solution.casefold())) - FILLER - {"assigned", "app", "okta"},
        timing=timing, target_roles=frozenset(TARGET_ROLE.findall(row.solution.casefold())),
    )


def similarity(left, right):
    """Return zero unless the two fixes have compatible scope and instructions."""
    if left.actor != right.actor:
        return 0
    same_dashboard = left.workflow == right.workflow == DASHBOARD
    if (left.platforms != right.platforms or left.negated != right.negated
            or not same_dashboard and left.scope and right.scope and left.scope.isdisjoint(right.scope)
            or not same_dashboard and left.tile_targets and right.tile_targets and left.tile_targets != right.tile_targets
            or left.target_roles and right.target_roles and left.target_roles != right.target_roles):
        return 0
    if any((milestone, not before) in right.timing for milestone, before in left.timing):
        return 0
    if left.actions & STATE_CHANGES != right.actions & STATE_CHANGES:
        return 0
    if left.values and right.values and left.values != right.values:
        return 0
    if left.workflow and left.workflow == right.workflow:
        if left.workflow == SIGN_IN_RETRY and not (left.tile_targets | right.tile_targets) & left.topic & right.topic:
            return 0
        return 4
    if left.values != right.values or left.workflow != right.workflow:
        return 0
    if left.context != right.context:
        shared_context = set(left.context) & set(right.context)
        if (left.critical_context != right.critical_context or len(shared_context) < 2
                or len(shared_context) / max(len(left.context), len(right.context)) < 0.65):
            return 0
    if left.problem == right.problem and left.context == right.context and left.steps == right.steps:
        return 5
    common = left.detail & right.detail
    shared_subject = left.topic & right.topic & common - GENERIC
    shared_problem = left.topic & right.topic
    if left.steps == right.steps and (len(common) >= 8 and len(shared_problem) >= 2
                                     or len(common) >= 2 and shared_subject):
        return 3
    if (len(common) < 3 or not shared_subject
            or len(common) / max(len(left.detail), len(right.detail)) < 0.72):
        return 0
    if left.actions != right.actions:
        return 0
    sequence = SequenceMatcher(None, left.steps, right.steps, autojunk=False).ratio()
    return sequence if sequence >= 0.78 else 0


def clusters(candidates):
    """Join only when a new member matches every existing member of the group."""
    groups = []
    for row in sorted(candidates, key=lambda candidate: candidate.key):
        fix = describe(row)
        scores = [min(similarity(other, fix) for _, other in members) for members in groups]
        best = max(scores, default=0)
        if best > 0:
            groups[scores.index(best)].append((row, fix))
        else:
            groups.append([(row, fix)])

    for members in groups:
        first, fix = members[0]
        if len(members) == 1:
            yield "", [first]
            continue
        label = fix.workflow or " ".join(first.problem.split())[:84]
        fields = (*fix.problem, "|", *fix.context, "|", *fix.steps)
        if fix.actor != "Employee":
            fields = (fix.actor, "|", *fields)
        tag = sha256(" ".join(fields).encode()).hexdigest()[:8]
        yield f"{label} [{tag}]", [row for row, _ in members]
