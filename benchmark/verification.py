"""Evidence gate with no labels, answer keys, model calls or threshold changes."""

from hashlib import sha256
import json
import re

VERDICTS = ("supported", "partial", "missing", "uncertain")


def fingerprint(packet):
    canonical = json.dumps(packet, sort_keys=True, separators=(",", ":"))
    return sha256(canonical.encode()).hexdigest()


def body_sections(page):
    parts = re.split(r"^## .+$", page["body"], flags=re.MULTILINE)
    return [text.strip() for text in parts[1:]]


def decide(options, pages, judgment):
    """Keep the complete retrieval fallback even when evidence is absent or invalid."""
    decision = {"candidates":list(options), "state":"review", "page":None,
                "anchors":[], "reason":"invalid evidence"}

    def valid_string(value):
        return isinstance(value, str) and value.strip()

    if not isinstance(judgment, list) or len(judgment) != 4:
        return decision
    status, page, anchors, note = judgment
    if (status not in VERDICTS or page not in options or page not in pages
            or not valid_string(note) or not isinstance(anchors, list)):
        return decision
    if status == "supported" and not anchors:
        return decision
    sections = body_sections(pages[page])
    verified = []
    for anchor in anchors:
        if not isinstance(anchor, list) or len(anchor) != 2:
            return decision
        index, quote = anchor
        if (type(index) is not int or not 1 <= index <= len(sections)
                or not valid_string(quote) or len(quote.strip()) < 8):
            return decision
        start = sections[index-1].find(quote)
        if start < 0:
            return decision
        verified.append({"section":index,"start":start,"end":start + len(quote)})
    decision.update(reason=status, anchors=verified, note=note, inspected=page)
    if status == "supported":
        decision.update(state="supported", page=page)
    return decision


def evaluate_packet(packet, reviews):
    """An omitted judgment is an explicit review item, never an implicit approval."""
    lookup = {p["id"]:p for p in packet["pages"]}
    expected = {r["id"] for r in packet["questions"]}
    if (len(lookup) != len(packet["pages"]) or len(expected) != len(packet["questions"])
            or not isinstance(reviews, dict) or set(reviews) - expected):
        raise ValueError("Duplicate packet entries or unexpected review IDs")
    decisions = {}
    for row in packet["questions"]:
        options = row["articles"]
        if len(set(options)) != 2 or not set(options) <= lookup.keys():
            raise ValueError("Malformed retrieval options")
        key = row["id"]
        decisions[key] = decide(options, lookup, reviews.get(key))
    return decisions
