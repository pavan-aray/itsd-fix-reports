"""Conservative transcript evaluation and in-memory redaction."""

import re
from dataclasses import dataclass

from .core import ScanError, timestamp

EMAIL = re.compile(r"[\w.!#$%&'*+/=?^_^{|}~-]+@(?:[\w-]+\.)+[\w-]+", re.UNICODE)
URL = re.compile(r"(?:https?://|mailto:|www\.)\S+", re.I)
MENTION = re.compile(r"(?<!\w)@\w[\w.-]*", re.UNICODE)
BOT = re.compile(
    r"\b(?:dottie|atlassian assist|automation|routing agent|resolution agent|rovo|bot|service account)\b", re.I)
BOT_TEXT = re.compile(
    r"^\s*(?:routing recommendation|suggested resolution|ITSD Resolution Agent|automated (?:message|reply)|"
    r"auto[- ]?reply|bot:|automation:)", re.I)
HANDOFF = re.compile(
    r"\b(?:sent|handed off|escalated|raised|submitted|started|opened|synced|reported|created|following up)"
    r".{0,48}\b(?:in|from|via|on)\s+(?:#it-techsupport|slack|dottie)\b"
    r"|\b(?:raised a private request for you|dottie.escalated|added via slack)\b", re.I)
PROXY = re.compile(r"\bon behalf of\b|\bfor (?:another|my) (?:employee|coworker|colleague|user|manager)\b", re.I)
GREETING = re.compile(
    r"^(?:hi|hello|hey|good (?:morning|afternoon|evening))"
    r"(?:\s+(?:\[person\]|@?[\w'’.-]+(?: [\w'’.-]+)?))?\s*[,!:–—-]\s*", re.I)
LEAD_IN = re.compile(
    r"^(?:(?:as a workaround|to (?:fix|resolve|address) [^,\n]{1,60}|"
    r"if [^,\n]{1,100}|(?:when|for|on|after|before) [^,\n]{1,100})\s*,\s*|"
    r"(?:steps?(?: \d+)?|solution|workaround|fix|instructions|here['’]s (?:the fix|what to do))\s*[:–-]\s*)", re.I)
POLITE = re.compile(
    r"^(?:(?:please|kindly|just|you can|you should|you(?:['’]ll| will) need to|"
    r"(?:can|could|would) you(?: mind)?|i (?:recommend|suggest)|try(?: to)?|first|then|next|go ahead and)[,\s]+)+", re.I)
ACTION = re.compile(
    r"^(?:open|launch|select|click|choose|go to|navigate to|search for|sign (?:in|out)|log (?:in|out)|"
    r"type|enter|restart|reboot|reinstall|install|update|enable|disable|add|remove|clear|switch|run|"
    r"paste|download|connect|reconnect|submit|verify|refresh|reset|replace|uninstall|approve|press|tap|"
    r"check|send|change|set|close|reopen|reload|use|turn (?:on|off)|"
    r"(?:open|launch|select|click|restart|reboot|reinstall|install|clear|switch|download|"
    r"connect|reconnect|refresh|reopen|reload|updat|remov|us|clos|chang|resett)ing|"
    r"(?:signing|logging) (?:in|out)|navigating to)\s+\S+", re.I)
UNCERTAIN_STEPS = re.compile(
    r"^(?:can|could|would) you (?:please )?(?:now )?(?:open|sign in|log in)\b(?!.*\b(?:and|using|via)\b)|"
    r"\b(?:what did you|could you confirm if|are you able|can you share|send (?:me|us)|"
    r"(?:send|share|provide|attach|upload) (?:a |the |your )?screen ?shot|"
    r"(?:check|verify|confirm) (?:if|whether)|"
    r"let me know your availability|could you send (?:a |the )?screenshot|automated message)\b", re.I)
STATUS_CHECK = re.compile(
    r"^(?:check|verify)(?: (?:it|this|that|(?:your |the )?(?:access|permissions?|login|status)))?"
    r"(?:,? (?:now|again|once more|please)){0,4}(?: and (?:let (?:us|me) know|confirm)\b.*)?[?,.!]*$"
    r"|^(?:close|reopen) (?:the |this |your )?(?:ticket|case|request)\b", re.I)
STEP_CONTEXT = re.compile(
    r"^(?:at (?:the )?(?:log|sign)[- ]?in prompt|when prompted(?: to (?:log|sign) in)?|"
    r"if (?:word|excel|powerpoint) prompts you to sign in|once open),\s*"
    r"(?=(?:please )?(?:enter|type|use|sign in|find|search for|select|install) )", re.I)
IT_VERBS = (
    r"granted|enabled|disabled|assigned|restored|provisioned|added|removed|unlocked|"
    r"reset|restarted|installed|updated|approved|configured|changed|cleared|repaired|revoked|"
    r"corrected|reinstalled|reassigned|deployed|replaced|reconnected|synchronized|synced"
)
COMPLETED = re.compile(
    rf"^(?:i|we|it|support|the team|our team)(?:['’]ve| have| has)? "
    rf"(?:just |now |already |successfully |went ahead and |gone ahead and )*(?:{IT_VERBS})\s+\S"
    rf"|^(?!reset\b)(?:{IT_VERBS})\s+\S"
    rf"|\b(?:access|permissions?|assignment|account|password|membership|license|role|settings?|tile) "
    rf"(?:was|were|has (?:now )?been|have (?:now )?been|is now) (?:successfully |now )?(?:{IT_VERBS})\b", re.I)
PENDING = re.compile(
    r"\b(?:i|we|it|support)(?:['’]ll| (?:will|can|could|should|might|may|need to|plan to|tried to|"
    r"am going to|are going to|have to))\b|\b(?:do not|don['’]t|never|haven['’]t|not yet|did not)\b", re.I)
IMAGE_INSTRUCTIONS = re.compile(
    r"\b(?:see|refer to|follow|check|open|use|look at)\b.{0,60}\b(?:screen ?shots?|image)\b"
    r"|\b(?:steps|instructions|directions)\b.{0,40}\b(?:screen ?shots?|image)\b"
    r"|\b(?:screen ?shots?|image)\b.{0,40}\b(?:steps|instructions|directions)\b", re.I)
REQUIRES_IMAGE = re.compile(
    r"\b(?:follow|use|repeat|complete|perform|apply) (?:the |these )?(?:steps|instructions|settings)\b"
    r"[^.!?\n]{0,65}\b(?:screen ?shots?|image|picture|attachment)\b", re.I)
BARE_WORK = re.compile(
    r"^(?:thanks[,.! ]+)?(?:(?:that|this|it|those steps)\s+(?:worked|fixed it|works now|did the trick)|"
    r"(?:all )?working now)\b", re.I)
DIRECT_ACK = re.compile(
    r"\b(?:it|that|this|the fix|the steps|the instructions|those steps) "
    r"(?:worked|works now|did the trick|did it|fixed (?:it|the issue|the problem))\b"
    r"|\b(?:it|everything)(?: is|['’]s) (?:now )?(?:working|fixed|resolved)\b"
    r"|(?:^|[.!,:]\s*)(?:(?:all )?working now|works now|all good now|that resolved it)\b"
    r"|\bi(?:['’]m| am) (?:back in|in now)(?=[!.,\s]*$|[!.,])"
    r"|\bi(?: can|(?:['’]m| am| was) (?:now )?able to) (?:now )?get in(?: now| again)?(?=[.! ,]*$|[!.,])", re.I)
HYPOTHETICAL = re.compile(
    r"\?|\b(?:if|once|when) i (?:can|(?:am|was) able)\b|"
    r"\b(?:hope|hoping|hopefully|briefly|initially|probably|maybe|but|except|still|will try|used to|"
    r"not sure|not certain|if everything|once it|when it|unless|until|no idea|"
    r"might|seems?|only for|however|wish|wonder|if it|if that|whether|said|says|told me)\b", re.I)
LOW_SIGNAL = set("able access after also another because does employee everything from have here into "
                 "issue just like now only open please problem restart retry sign something still steps "
                 "that their then there thanks this those ticket try until user when will with worked "
                 "working would your".split())
SUCCESS = re.compile(
    r"\b(?:i(?:['’]m| am| was) (?:now )?able to|i can (?:now )?(?:open|sign in|log in|access|see|connect|"
    r"print|send|use|launch|edit|find|approve|download|save|submit|sync|share|install|join|upload)|"
    r"i (?:found|successfully (?:opened|installed|signed in|logged in|"
    r"connected|submitted|accessed|sent)|(?:signed|logged) in successfully))\b", re.I)
FAILURE = re.compile(
    r"\b(?:it|that|this|the (?:update|change|reset|install|installation)) (?:has |had )?failed\b|"
    r"\b(?:did(?:n['’]t| not) work|still (?:can(?:not|['’]t)|unable|does(?:n['’]t| not) work|"
    r"(?:getting|seeing|receiving) (?:the|an) error|broken|failing|stuck)|"
    r"(?:no longer|not) (?:working|able to|fixed|resolved)|(?:does|did)(?:n['’]t| not) (?:work|fix|help)|"
    r"(?:can(?:not|['’]t)|could(?: not|n['’]t)) (?:open|log in|sign in|access|connect|get in|use|print|save|launch|sync|send)|"
    r"(?:is|was|are|were)n['’]t (?:fixed|working|resolved)|"
    r"(?:works?|worked|working|fixed|resolved)(?: for me)? (?:until|partially|briefly|temporarily|only|yesterday|at first)|"
    r"(?:partially|temporarily|briefly) (?:works?|worked|working|fixed|resolved)|"
    r"same (?:error|problem|issue)|(?:issue|error|problem) (?:is back|returned|came back)|"
    r"(?:failed|broken|failing|stuck|broke|having trouble) again|stopped working|unable to|"
    r"(?:issue|problem|error) (?:remains|persists)|still (?:does not|doesn't|not|getting|seeing|having))\b", re.I)
UNLINKED = re.compile(
    r"\b(?:called me|over the phone|on (?:our|the) call|(?:had|did) a (?:zoom|teams|slack) call|"
    r"(?:fixed|solved|resolved) (?:it )?(?:myself|on my own)|someone else|figured it out myself|"
    r"another workaround|different solution|co[- ]?worker|colleague|teammate|my manager|"
    r"by mistake|by accident|(?:working|fixed|resolved)(?: now)? for (?:him|her|them)|"
    r"(?:worked|works|fixed it) for (?!me\b)\w+|bot (?:said|fixed|did|suggested))\b", re.I)
QUOTED = re.compile(
    r"^[ \t]*(?:>|On .{1,500} wrote:|From:|[- ]+Original Message[- ]+|Begin forwarded message:|--\s*$)", re.I | re.M)
CONDITIONS = re.compile(r"(?im)^\s*(?:if|when|for|on|after|before)\s+.+$|\bonce open(?=,)")
ACCESS_RESULT = re.compile(
    r"(?:yes[,! ]+)?i (?:now )?have access(?: now)?[.!,\s]*(?:thanks?|thank you)?[.!,\s]*", re.I)
REINSTALL_RESULT = re.compile(
    r"i (?:don['’]t|do not) know (?:how|why) (?:it|the app) (?:got|was) uninstalled,? but "
    r"(?:yes|yep|yeah)?[, ]*(?:it|that|this) worked[.!,\s]*(?:thanks?|thank you(?: so much)?)?[.!,\s]*", re.I)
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
    if kind == "blockquote":
        return "\n> " + text + "\n"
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
    return (author.get("accountId") and author.get("accountType") in {"atlassian", "customer"}
            and not BOT.search(author.get("displayName") or ""))


def last_reopen(history):
    latest = None
    for entry in history:
        for item in entry.get("items", []):
            field = (item.get("fieldId") or item.get("field") or "").casefold()
            old, new = item.get("fromString") or "", item.get("toString") or ""
            cleared = field == "resolution" and (item.get("from") or old) and not (item.get("to") or new)
            reopened = field == "status" and (re.fullmatch(r"re[- ]?opened", new.strip(), re.I)
                                               or (DONE_STATUS.search(old) and not DONE_STATUS.search(new)))
            if cleared or reopened:
                at = timestamp(entry["created"])
                latest = max(latest, at) if latest else at
    return latest


@dataclass(frozen=True)
class Action:
    actor: str
    solution: str
    screenshot_only: bool


def fresh_text(text):
    """Discard email history and strip presentation markup from the new reply."""
    text = QUOTED.split(text.replace("\r\n", "\n"), maxsplit=1)[0]
    text = re.sub(r"\*\*|__|\x60|(?<!\w)\*(?=\w)|(?<=\w)\*(?!\w)", "", text)
    return GREETING.sub("", text.strip()).strip()


def classify_action(text):
    """Identify the intervention, independently of the employee's confirmation."""
    if REQUIRES_IMAGE.search(text):
        return Action("Unclear", "", True)
    it = employee = pictured = False
    evidence = []
    for clause in re.split(r"[\r\n]+|(?<=[.!?;])\s+|,?\s+and\s+(?=please\s+)|,\s+(?=then |please )",
                           fresh_text(text), flags=re.I):
        clause = re.sub(r"^(?:[-*•]|\d+[.)])\s*", "", clause.strip())
        if (not clause or BOT_TEXT.search(clause) or PENDING.search(clause)
                or UNCERTAIN_STEPS.search(clause) or UNLINKED.search(clause)):
            continue
        prompt = STEP_CONTEXT.match(clause)
        clause = clause[prompt.end():] if prompt else LEAD_IN.sub("", clause)
        if FAILURE.search(clause) or ("?" in clause and not re.match(r"^(?:can|could|would) you\b", clause, re.I)):
            continue
        # A request to send an image or a screenshot supplied for context is
        # different from directing the employee to steps visible only in an image.
        if IMAGE_INSTRUCTIONS.search(clause) and not re.search(r"\bfor (?:reference|context)\b", clause, re.I):
            pictured = True
        if COMPLETED.search(clause) and "?" not in clause and not re.match(r"^(?:if|when|once)\b", clause, re.I):
            it = True
        else:
            clause = POLITE.sub("", clause)
            clause = re.sub(r"^signout\b", "sign out", clause, flags=re.I)
            catalog_search = clause.casefold().startswith("find ") and "self service+" in text.casefold()
            if STATUS_CHECK.search(clause) or not (ACTION.search(clause) or catalog_search) or re.match(
                    r"^(?:check|open|use|download|click|send|follow) (?:on )?(?:the |this |attached |a )*"
                    r"(?:screen ?shot|image|attachment|link|instructions)\b", clause, re.I):
                continue
            employee = True
        evidence.append(prompt[0] + clause if prompt else clause)
    actor = "Shared" if it and employee else "IT" if it else "Employee" if employee else "Unclear"
    return Action(actor, "\n".join(evidence), pictured and not employee)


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
    actor: str
    screenshot_only: bool
    it_action: dict | None = None


def closure_only(text):
    rest = re.sub(
        r"\b(?:i|we)(?:'ll| will| can| am| are| would| need to| plan to) "
        r"(?:now |go ahead and |be |going to |proceed to )*"
        r"(?:clos(?:e|ing)|resolv(?:e|ing)|mark (?:this|the) (?:ticket|request|issue) as (?:closed|resolved))\b",
        "", text, flags=re.I)
    return rest != text and not PENDING.search(rest) and not re.search(
        r"\b(?:reassign|reset|restore|grant|change|update|add|remove|enable|disable|install|restart|"
        r"failed|unsolved|unresolved|still broken)\b",
        rest, re.I)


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
        text = fresh_text(body_text(comment.get("body")))
        if not text:
            continue
        if (not human(author) or BOT_TEXT.search(text) or comment.get("jsdPublic") is False
                or comment.get("visibility")):
            # Ignore routine auto-replies, but never attribute success across a hidden change.
            notice = re.sub(r"^(?:automated (?:message|reply)|auto[- ]?reply|bot|automation):\s*", "", text, flags=re.I)
            if classify_action(notice).solution or COMPLETED.search(notice) or UNLINKED.search(notice):
                outstanding = accepted = None
            continue
        account = author.get("accountId")
        if account in permitted:
            action = classify_action(text)
            if accepted and not action.solution and not UNLINKED.search(text) and closure_only(text):
                continue
            if action.solution:
                conditions = "\n".join(CONDITIONS.findall(text))
                it_action = None
                if (not accepted and outstanding and outstanding[1].actor in ("IT", "Shared")
                        and action.actor == "Employee"):
                    previous, grant, qualifier, prior = outstanding
                    if (prior or previous["author"]["accountId"] != account
                            or timestamp(previous.get("updated") or previous["created"]) >= timestamp(comment["created"])):
                        outstanding = None
                        continue
                    it_action = previous
                    conditions = "\n".join(filter(None, [qualifier, conditions]))
                    action = Action("Shared", grant.solution + "\n" + action.solution, grant.screenshot_only)
                outstanding = (comment, action, conditions, it_action)
                accepted = None
            elif action.screenshot_only or UNLINKED.search(text) or PENDING.search(text) or FAILURE.search(text):
                outstanding = accepted = None
            continue
        if account != reporter["accountId"]:
            if classify_action(text).solution or UNLINKED.search(text):
                outstanding = accepted = None
            continue
        if FAILURE.search(text) or UNLINKED.search(text):
            outstanding = accepted = None
            continue
        if outstanding is None:
            continue
        analyst, action, conditions, it_action = outstanding
        # A statement about the original uninstall can qualify only when
        # the entire reply explicitly confirms the proposed reinstall.
        reinstall = (action.actor == "Employee" and REINSTALL_RESULT.fullmatch(text)
                     and re.search(r"\b(?:reinstall|install)\b", action.solution, re.I))
        if HYPOTHETICAL.search(text) and not reinstall:
            continue
        access = (action.actor == "IT" and ACCESS_RESULT.fullmatch(text)
                  and re.search(r"\b(?:assigned|added|granted|restored|enabled)\b", action.solution, re.I)
                  and re.search(r"\b(?:access|tile|dashboard|permissions?|role|account)\b", action.solution, re.I))
        if not (reinstall or access or DIRECT_ACK.search(text)):
            if not SUCCESS.search(text) or re.search(
                    r"\b(?:instructions?|link|screen ?shot|guide|article|attachment)\b", text, re.I):
                continue
            if not (signals(text) & signals(problem_context + "\n" + action.solution)):
                continue
        earlier = timestamp(analyst["created"])
        later = timestamp(comment["created"])
        updated = timestamp(analyst.get("updated") or analyst["created"])
        # Neither participant can supply the other person's evidence by editing it.
        if any(c.get("updateAuthor") and c["updateAuthor"].get("accountId") != c["author"]["accountId"]
               for c in (analyst, comment, it_action) if c):
            continue
        if it_action and reopen and timestamp(it_action["created"]) <= reopen:
            continue
        if not earlier <= updated < later or (reopen and earlier <= reopen):
            continue
        accepted = Pair(analyst, comment, action.solution, conditions, not bool(BARE_WORK.search(text)),
                        action.actor, action.screenshot_only, it_action)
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
