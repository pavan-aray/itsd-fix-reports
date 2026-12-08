"""Conservative transcript evaluation and in-memory redaction."""

import re
from dataclasses import dataclass

from .core import ScanError, timestamp

EMAIL = re.compile(r"[\w.!#$%&'*+/=?^_^{|}~-]+@(?:[\w-]+\.)+[\w-]+", re.UNICODE)
URL = re.compile(r"(?:https?://|mailto:|www\.)\S+", re.I)
MENTION = re.compile(r"(?<!\w)@\w[\w.-]*", re.UNICODE)
BOT = re.compile(r"\b(?:dottie|atlassian assist|automation for jira|routing agent|resolution agent|rovo)\b", re.I)
BOT_TEXT = re.compile(r"^\s*(?:routing recommendation|suggested resolution|ITSD Resolution Agent|automated message)\b", re.I)
HANDOFF = re.compile(
    r"\b(?:sent|handed off|escalated|raised|submitted|started|opened|synced|reported|created|following up)"
    r".{0,48}\b(?:in|from|via|on)\s+(?:#it-techsupport|slack|dottie)\b"
    r"|\b(?:raised a private request for you|dottie.escalated|added via slack)\b", re.I)
PROXY = re.compile(r"\bon behalf of\b|\bfor (?:another|my) (?:employee|coworker|colleague|user|manager)\b", re.I)
ACTION = re.compile(
    r"\b(?:open|select|click|choose|go to|navigate to|search for|sign in|log in|type|enter|restart|reboot|"
    r"reinstall|install|update|enable|disable|add|remove|clear|switch|run|paste|download|connect|"
    r"submit|verify|refresh|reset|replace|uninstall|approve|press|tap|check|send|change|set)\s+\S+", re.I)
UNCERTAIN_STEPS = re.compile(
    r"\b(?:what did you|could you confirm if|are you able|can you share|send (?:me |us )?(?:a |the )?screenshot|"
    r"let me know your availability|could you send (?:a |the )?screenshot|automated message)\b", re.I)
BARE_WORK = re.compile(r"^\s*(?:that|this|it|those steps)\s+(?:worked|fixed it|works now|did the trick)\b", re.I)
DIRECT_ACK = re.compile(
    r"\b(?:it|that|this|the fix|the steps|the instructions|those steps) "
    r"(?:worked|works now|did the trick|fixed (?:it|the issue))\b"
    r"|\b(?:it|everything)(?: is|['’]s) (?:now )?working\b", re.I)
HYPOTHETICAL = re.compile(r"\b(?:if|once|when) i (?:can|(?:am|was) able)\b|\bhopefully\b", re.I)
LOW_SIGNAL = set("able access after also another because does employee everything from have here into "
                 "issue just like now only open please problem restart retry sign something still steps "
                 "that their then there thanks this those ticket try until user when will with worked "
                 "working would your".split())
SUCCESS = re.compile(
    r"\b(?:i(?:['’]m| am| was) (?:now )?able to|i can (?:now )?(?:open|sign in|log in|access|see|connect|"
    r"print|send|use|launch|edit|find|approve)|i (?:found|successfully (?:opened|installed|signed in|logged in|"
    r"connected|submitted|accessed|sent)|(?:signed|logged) in successfully)|"
    r"(?:it|that|this|the fix|the steps|the instructions) (?:worked|works now|did the trick|fixed (?:it|the issue))|"
    r"(?:it|everything) (?:is|['’]s) (?:now )?working)\b", re.I)
FAILURE = re.compile(
    r"\b(?:did(?:n['’]t| not) work|still (?:can(?:not|['’]t)|unable|does(?:n['’]t| not) work|"
    r"(?:getting|seeing|receiving) (?:the|an) error|broken|failing|stuck)|"
    r"(?:no longer|not) (?:working|able to)|can(?:not|['’]t) (?:open|log in|sign in|access|connect)|"
    r"same (?:error|problem|issue)|(?:issue|error|problem) (?:is )?back)\b", re.I)
UNLINKED = re.compile(
    r"\b(?:called me|over the phone|on (?:our|the) call|(?:had|did) a (?:zoom|teams|slack) call|"
    r"(?:fixed|solved|resolved) (?:it )?(?:myself|on my own)|someone else|figured it out myself|"
    r"another workaround|different solution)\b", re.I)
CONDITIONS = re.compile(r"(?im)^\s*(?:if|when|for|on|after|before)\s+.+$")
DONE_STATUS = re.compile(r"\b(?:closed|resolved|complete[d]?|done)\b", re.I)


def body_text(value):
    """Extract readable text from Jira ADF and plain-text fixtures."""
    if isinstance(value, str):
        return value
    if not isinstance(value, dict):
        return ""
    kind = value.get("type")
    attrs = value.get("attrs") or {}
    if kind == "text":
        return str(value.get("text", ""))
    if kind == "mention":
        return "[person]"
    if kind in ("inlineCard", "blockCard", "embedCard"):
        return "[link]"
    if kind == "hardBreak":
        return "\n"
    content = value.get("content")
    if not isinstance(content, list):
        return ""
    text = "".join(body_text(child) for child in content)
    return text + "\n" if kind in ("paragraph", "heading", "listItem", "codeBlock") else text


def value_of(field):
    return field.get("value") if isinstance(field, dict) else field


def populated(value):
    """Treat structured rich-text empties as blank, but reject nonempty field values."""
    if isinstance(value, str):
        return bool(value.strip())
    if isinstance(value, dict):
        if value.get("type") == "doc":
            return bool(body_text(value).strip())
        return any(populated(x) for x in value.values())
    if isinstance(value, list):
        return any(populated(x) for x in value)
    return value is not None


def native_origin(channel, dropdown, description, comments):
    if isinstance(channel, dict) and isinstance(channel.get("value"), dict):
        channel = channel["value"]
    origin = str(value_of(channel) or "").strip().casefold()
    source = str(value_of(dropdown) or "").strip().casefold()
    if origin not in {"email", "portal"} or source not in {"", origin}:
        return False
    if HANDOFF.search(description):
        return False
    for comment in comments[:4]:
        text = body_text(comment.get("body"))
        author = comment.get("author") or {}
        if HANDOFF.search(text) or re.search(r"\b(?:dottie|atlassian assist)\b", author.get("displayName", ""), re.I):
            return False
    return True


def human(author):
    return (author.get("accountId") and author.get("accountType") != "app"
            and not BOT.search(author.get("displayName") or ""))


def last_reopen(history):
    latest = None
    for entry in history:
        for item in entry.get("items", []):
            field = (item.get("fieldId") or item.get("field") or "").casefold()
            old, new = item.get("fromString") or "", item.get("toString") or ""
            cleared = field == "resolution" and (item.get("from") or old) and not (item.get("to") or new)
            reopened = field == "status" and DONE_STATUS.search(old) and not DONE_STATUS.search(new)
            if cleared or reopened:
                at = timestamp(entry["created"])
                latest = max(latest, at) if latest else at
    return latest


def instruction_lines(text):
    return tuple(line.strip(" •\t") for line in text.splitlines()
                 if ACTION.search(line) and not UNCERTAIN_STEPS.search(line) and not BOT_TEXT.search(line))


def signals(text):
    tokens = set(re.findall(r"[a-z][a-z0-9_-]{3,}", text.casefold())) - LOW_SIGNAL
    # Lightweight stemming for common support-language inflections, e.g. printer and print.
    return {re.sub(r"(?:ers?|ing|ed|s)$", "", token) if len(token) > 5 else token for token in tokens}


@dataclass(frozen=True)
class Pair:
    analyst: dict
    employee: dict
    solution: str
    conditions: str
    explicit_result: bool


def select_pair(fields, comments, history, analyst_ids):
    reporter = fields.get("reporter") or {}
    assignee = fields.get("assignee") or {}
    if not human(reporter) or PROXY.search(body_text(fields.get("description"))):
        return None
    permitted = set(analyst_ids)
    if human(assignee):
        permitted.add(assignee["accountId"])
    permitted.discard(reporter["accountId"])
    ordered = sorted(comments, key=lambda c: (timestamp(c["created"]), int(c["id"])))
    reopen = last_reopen(history)
    problem_context = body_text(fields.get("summary"))
    outstanding, accepted = None, None
    for comment in ordered:
        author = comment.get("author") or {}
        if not human(author):
            continue
        text = body_text(comment.get("body")).strip()
        if not text or BOT_TEXT.search(text):
            continue
        account = author.get("accountId")
        if account in permitted:
            lines = instruction_lines(text)
            if lines:
                outstanding = (comment, "\n".join(lines), "\n".join(CONDITIONS.findall(text)))
            elif UNLINKED.search(text):
                outstanding = None
            continue
        if account != reporter["accountId"]:
            if instruction_lines(text) or UNLINKED.search(text):
                outstanding = None
            continue
        if FAILURE.search(text) or UNLINKED.search(text):
            outstanding = accepted = None
            continue
        if outstanding is None or HYPOTHETICAL.search(text) or not SUCCESS.search(text):
            continue
        analyst, solution, conditions = outstanding
        if not DIRECT_ACK.search(text) and not (signals(text) & signals(problem_context + "\n" + solution)):
            continue
        earlier = timestamp(analyst["created"])
        later = timestamp(comment["created"])
        updated = timestamp(analyst.get("updated") or analyst["created"])
        if not earlier < later or updated > later or (reopen and later < reopen):
            continue
        accepted = Pair(analyst, comment, solution, conditions, not bool(BARE_WORK.search(text)))
    return accepted


class Redactor:
    """Remove known names, detected people, mentions and contact/URL strings."""

    def __init__(self, recognize_people):
        self.recognize_people = recognize_people

    @classmethod
    def local(cls):
        try:
            import spacy
            nlp = spacy.load("en_core_web_sm")
        except (ImportError, OSError):
            raise ScanError("Install spaCy and en_core_web_sm as described in the README.") from None

        def recognize(text):
            return [(ent.start_char, ent.end_char) for ent in nlp(text).ents if ent.label_ == "PERSON"]

        return cls(recognize)

    def clean(self, text, people=()):
        text = EMAIL.sub("[email]", text)
        text = URL.sub("[link]", text)
        text = MENTION.sub("[person]", text)
        names = {part.strip() for name in people if name
                 for part in (name, *name.split()) if len(part.strip()) >= 2}
        for name in sorted(names, key=lambda n: (-len(n), n.casefold())):
            text = re.sub(r"(?<!\w)" + re.escape(name) + r"(?!\w)", "[person]", text, flags=re.I)
        for start, end in sorted(self.recognize_people(text), reverse=True):
            text = text[:start] + "[person]" + text[end:]
        return "\n".join(" ".join(line.split()) for line in text.splitlines() if line.strip()).strip()
