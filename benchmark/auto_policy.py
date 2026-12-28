"""Answer verification from question text, passage scores and cited source sections."""

import re

from .auto_signals import focus

# Auxiliary words and conversational framing should not create unsupported actions.
COMMON = frozenset("""
a an the my your his her its our their me my we us it they you she he i that these those this
how which when what who whose where why whether do does did can could would should may must might
are is was were be been being have has had get got getting give need want find tell know like look
there am at of for by from or in and to as but if only on with into up out off under over
again some any no so then just same all other else once right still already after before about
time will now make using use see would while two one another last new more which going go
their don doesn ve ll won also way through without until keep really them someone instead
away old back first let any already actually go tell such here about again
""".split())


def stem(word):
    if len(word) > 5 and word.endswith("ies"):
        return word[:-3]+"y"
    if len(word) > 5 and word.endswith("ing"):
        word = word[:-3]
        if word[-1] == word[-2]:
            word = word[:-1]
    elif len(word) > 4 and word.endswith("ed"):
        word = word[:-2]
    elif len(word) > 3 and word.endswith("s") and not word.endswith("ss"):
        word = word[:-1]
    return word[:-1] if len(word)>3 and word.endswith("e") else word


def terms(text):
    return [stem(w) for w in re.findall(r"[a-z0-9]+", text.casefold()) if len(w)>1 and w not in COMMON]


def phrases(text):
    words = re.findall(r"[a-z0-9]+",text.lower())
    return {(stem(a),stem(b)) for a,b in zip(words,words[1:]) if a not in COMMON and b not in COMMON}


def features(query, group, chunks, probe):
    primary = next(hit for hit in group if len(hit)==4)
    page = chunks[primary[0]]["id"]
    passages = [x for x in chunks if x["id"] == page]
    title = passages[0]["title"]
    source = title + "\n" + "\n".join(x["heading"]+"\n"+x["text"] for x in passages)
    words = set(terms(source))
    task, part = focus(query)
    positive = part if task=="contrast" else query
    # For close articles, credit adjacent terms from the requested alternative.
    overlap = len(phrases(positive) & phrases(source))
    request = re.split(r"[.?!]\s+",positive)[-1]
    anchors = set(terms(request)) & words
    dense = group[0][1]
    cross = max(x[2] for x in group)
    nli = primary[3]
    rank = dense + 0.005*cross + 0.002*nli + 0.018*min(2,overlap)
    if task == "contrast":
        rank += 0.018*len(anchors)
    elif request != positive:
        # Give the final object of a follow-up more weight than its background story.
        target = terms(request)
        rank += 0.012*min(3,len(anchors)) + 0.020*bool(target and target[-1] in words)
    if task == "contrast":
        rank += 0.5*(probe-dense)
    if re.search(r"\bor\b", positive,re.I):
        # In an explicit choice, prefer the article that discusses both options.
        rank += .012 * len(set(terms(positive)) & words)
    # A recurring change is different from an exception affecting a single item.
    if re.search(r"\b(every|all future|from .+ on|permanently)\b",positive,re.I):
        if re.search(r"\b(one|single|individual|once)\b",title,re.I):
            rank -= .12
    return dict(page=page, dense=dense, cross=cross, nli=nli, score=round(rank,6),
                focus=task, part=part, probe=probe, source=source.lower(), words=words,
                sections=[primary[0]]+[x[0] for x in group if x[0]!=primary[0]])


# Common administrative operations need explicit support. A noun match cannot
# authorize, schedule, or modify an operation just because a product is named.
OPERATIONS = frozenset(terms("""
activate deactivate apply add approve archive assign automate block book cancel change
calibrate charge configure create convert copy delete disable download edit email enable encrypt
export extend forward grant hide import install integrate invite link lock merge move
override pay pin print publish redirect remove rename renew replace request reset restore save
revoke roll rotate schedule share stop sync transfer unlock update upload watermark
"""))
SCOPE = re.compile(r"\b(automatic(?:ally)?|daily|weekly|monthly|hourly|recurring|repeating|"
                   r"rotation|offline|permanent(?:ly)?|by default|never|unlimited)\b",re.I)
EXPIRY = re.compile(r"\b(?:after|past|beyond|once)\b[^.?]{0,85}\b(?:expir\w*|deadline|time limit)\b",re.I)
ACTION = re.compile(r"\b(?:how (?:can|do|could|would) (?:i|we)|can (?:i|we|(?:an?|the) \w+))\s+([a-z]+)",re.I)


# A condition on an action needs local evidence. Page-level word overlap can
# join an ordinary instruction to an unrelated audience or trigger.
RESTRICTED_OBJECT = r"only (?=\w+ (?:with|who|whose|that|where|in|from)\b)"
GATE = re.compile(r"\b(?:(?:only|just)\s+(?:if|when|after|once|for|to)|based on|depending on|"
                  + RESTRICTED_OBJECT + r"|"
                  r"(?:to|for) (?=\w+ (?:who|whose)\b))\b", re.I)
LINK = re.compile(r"\b(?:only (?:if|when|after|once|for|to)|if|when|whenever|once|after|"
                  + RESTRICTED_OBJECT + r"|"
                  r"based on|depending on|(?:to|for) \w+ (?:who|whose|with))\b", re.I)
NEGATIVE = re.compile(r"\b(?:no|not|never|cannot|without|unable|unavailable|unsupported)\b|n['’]t\b", re.I)
ALIASES = {
    stem(word): base
    for base, group in (
        ("show", "show display reveal visible appear"),
        ("send", "send deliver sent"),
        ("choose", "select choose chose chosen pick"),
        ("enroll", "enroll enrollment enrol enrolment"),
        ("question", "question prompt"),
        ("rating", "score rating"),
        ("approval", "approve approved approval"),
        ("withdraw", "cancel withdraw pull"),
        ("high", "high higher above over greater more exceed"),
        ("low", "low lower below under less fewer"),
    ) for word in group.split()
}
FRAMING = set(terms("people person users members anyone everyone gave give given receive set"))
PREDICATES = set(terms("drop fall rise reach pass become get increase decrease")) | {"choose"}
BOUNDARY = re.compile(r"[?!;\n]|\.(?!\d)|,\s+(?:and|but|or)\s+", re.I)
NUMBER = re.compile(r"\b\d+(?:\.\d+)?\b")


def concepts(text):
    text = re.sub(r"\bgreen light\b", "approval", text, flags=re.I)
    tokens = set(terms(NUMBER.sub(" ",text))) - FRAMING
    tokens.update(NUMBER.findall(text))
    tokens.update(re.findall(r"\b(?:under|over|more|one|two)\b", text.lower()))
    return {ALIASES.get(w,w) for w in tokens}


def linked_clauses(text):
    """Keep action and trigger on their own sides of an explicit link."""
    for sentence in BOUNDARY.split(text):
        sentence = sentence.strip()
        link = LINK.search(sentence)
        if not link:
            continue
        if link.start():
            yield sentence[:link.start()], sentence[link.end():]
        elif "," in sentence:
            condition, action = sentence[link.end():].split(",", 1)
            yield action, condition


def automatic_rule(query, source):
    """An event-driven rule can document automation without saying 'automatic'."""
    trigger = re.search(r"\b(?:once|when|whenever|after)\b(.+)",query,re.I)
    if not trigger:
        return False
    subject, condition = concepts(query[:trigger.start()]), concepts(trigger[1])
    for section in source.splitlines():
        if re.search(r"\b(?:enable|rule|routing)\b",section,re.I):
            for action, event in linked_clauses(section):
                if (not NEGATIVE.search(action) and subject & concepts(action)
                        and condition and condition <= concepts(event)
                        and bool(NEGATIVE.search(trigger[1])) == bool(NEGATIVE.search(event))):
                    return True
    return False


def conditional_support(query, winner, chunks, selected):
    """Return a reason to hold, or ensure the result cites the qualifying rule."""
    match = GATE.search(query)
    if not match:
        return None
    request = re.split(r"[.?!]|\band\b",query[:match.start()],flags=re.I)[-1]
    condition = BOUNDARY.split(query[match.end():])[0]
    if not request.strip() and "," in condition:
        condition, request = condition.split(",", 1)
    action = concepts(request)
    trigger = concepts(condition)
    if not trigger:  # A role on its own can be the intended restriction.
        trigger = set(terms(condition))
    variable = re.match(r"\s*which\s+(\w+)",condition,re.I)
    # Keep the result object and any explicit direction or threshold. A
    # different action with the same audience is insufficient.
    verbs = (OPERATIONS | {"show","send","choose"}) & action
    objects = action - verbs
    required = {w for w in trigger if NUMBER.fullmatch(w) or w in ("low","high")}
    # An entity shared with the main request cannot establish a new predicate
    # about that entity. "Device" alone says nothing about its charge level.
    subjects = trigger - required - PREDICATES - action
    remaining = [j for j,c in enumerate(chunks) if c["id"] == winner["page"] and j not in selected]
    for i in selected + remaining:
        passage = chunks[i]["text"]
        for result, rule in linked_clauses(passage):
            if NEGATIVE.search(result) or bool(NEGATIVE.search(condition)) != bool(NEGATIVE.search(rule)):
                continue
            outcome, facts = concepts(result), concepts(rule)
            facts |= trigger & FRAMING & set(terms(rule))
            if variable:
                # An event performed by a role is not a branch on its identity.
                field = re.escape(variable[1])
                if not re.search(rf"\b(?:{field}\s+(?:is|equals|matches|name|identity)|"
                                 rf"(?:specific|particular|selected|which|by)\s+{field})\b",rule,re.I):
                    continue
            # Visibility may be set on the object before the publish step.
            # Require that step in this section and resolve "that group" etc.
            if "show" in outcome and "publish" in concepts(passage):
                outcome.add("publish")
            if re.search(r"\b(?:that|this|those|these) \w+", rule, re.I) and facts & outcome:
                facts |= outcome & trigger
            if not verbs <= outcome or (objects and not objects & outcome):
                continue
            if not action or not trigger or not required <= facts or len(trigger & facts)*2 < len(trigger):
                continue
            if subjects and not subjects & facts:
                continue
            if i not in selected:
                selected[3:] = [i]
            return None
    return "No cited instruction links the requested action to that condition or audience."


def cancellation(request, source):
    """A withdrawal can stop a pending operation before it starts."""
    pending = re.search(r"\b(?:cancel|pull|withdraw|stop)\b(.+?)\bbefore\b",request,re.I)
    if not pending:
        return False
    subject = concepts(pending[1])
    return any("withdraw" in concepts(s) and "before" in s and not NEGATIVE.search(s)
               and (not subject or subject & concepts(section))
               for section in source.splitlines() for s in BOUNDARY.split(section))


def gap(query, a):
    source, words = a["source"], a["words"]
    if a["dense"] < .39 and a["cross"] < 0:
        return "Neither retrieval nor passage relevance provides enough evidence."
    if re.match(r"(?:can|could|does|is there|would|will)\b",query,re.I) and a["cross"] < -6:
        return "The article is related, but the requested capability has weak passage support."
    offered = re.search(r"\b(?:offer|provide|include|allow|support)s?\s+(?:an? |the )?(\w+)",query,re.I)
    if offered and stem(offered[1].lower()) not in words and a["cross"] < 0:
        return "No support for the requested service was found in the candidate."
    if EXPIRY.search(query) and not EXPIRY.search(source):
        return "The cited procedure does not address the requested time beyond a limit."
    # Conditions must be licensed in context. Avoid projecting a matching term
    # from the other candidate onto the winning procedure.
    asks = ACTION.findall(query)
    for verb in asks:
        if stem(verb.lower()) in OPERATIONS:
            if verb.lower() == "stop" and cancellation(query,source):
                continue
            if stem(verb.lower()) not in words:
                return "The requested operation is absent from the procedure."
            context = set(terms(query))
            if len(context)>=4 and len(context & words) < .4*len(context):
                return "The action matches but its object or operating context is missing."
    # Check requested side effects even in a statement followed by "How?".
    for verb, obj in re.findall(r"\b(?:and|then|also)\s+(\w+)(?:\s+an?\s+(\w+))?",query.lower()):
        if stem(verb) not in OPERATIONS:
            continue
        if stem(verb) not in words:
            return "The procedure does not cover the linked operation."
        if obj and not any({stem(verb),stem(obj)} <= set(terms(s)) for s in BOUNDARY.split(source)):
            return "The linked operation applies to a different object."
    extra = re.search(r"\bwhile (?:keeping|retaining|using|saving) .+? as an? (\w+)",query,re.I)
    if extra and stem(extra[1].lower()) not in words:
        return "The procedure does not establish the requested secondary use."
    subset = re.search(r"\b(?:only|just) (?:\d+|one|two|three|four|five|some) of\b",query,re.I)
    if subset:
        task = concepts(re.split(r"\band\b", query[:subset.start()], flags=re.I)[-1])
        action = task & OPERATIONS or task
        if not any(action & concepts(section) and
                   re.search(r"\b(?:individual(?:ly)?|mark|selected|subset|unmarked)\b",section,re.I)
                   for section in source.splitlines()):
            return "The procedure does not establish selection of a subset."
    if re.search(r"\b(?:set|configure|create|make|schedule|turn|enable|with automatic)\b", query, re.I):
        query = re.split(r"\b(?:without|instead of|avoid)\b",query,flags=re.I)[0]
        for match in SCOPE.finditer(query):
            if match[0].lower() not in source:
                if match[0].lower().startswith("automatic") and automatic_rule(query,source):
                    continue
                return "The requested setting or schedule lacks support."
    quantity = re.search(r"\bhow (?:many|much)\s+(\w+)",query,re.I)
    if quantity:
        unit = stem(quantity[1].lower())
        number = r"\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|hundred)\b"
        quantified = any(stem(m[1])==unit for m in re.finditer(number+r"\s+(\w+)",source))
        if not quantified and not re.search(
                r"\b(?:limit|maximum|up to|no more than|per day|per month)\b|[$£€]",source):
            return "No explicit quantity or policy limit supports the request."
    # A requested field or setting should be connected to its action, not merely
    # mentioned elsewhere. Inspect the requested operation and its object together.
    request = re.match(r"how (?:do|can|could) (?:i|we) (change|modify|adjust|set|view|see|find) (.+)",query,re.I)
    if request:
        targets = terms(request[2])
        # In a library context a list of titles is the list of books.
        if targets and targets[0] == "book" and re.search(r"\b(?:library|reading room|catalog)\b",source):
            if "book" not in words:
                targets[0] = stem("title")
        if targets and targets[0] not in words and request[1].lower() in ("view","see","find"):
            return "The requested field is absent from the article."
        history = re.search(r"\b(?:last|first|most recently)\s+(\w+ed)\b",request[2],re.I)
        if targets and history and not any(
                {targets[0], stem(history[1].lower())} <= set(terms(sentence))
                for sentence in re.split(r"[.!?\n]",source)):
            return "The procedure does not connect the requested history field to that event."
        if targets and request[1].lower() in ("change","modify","adjust"):
            if not any(targets[0] in terms(sentence) and stem(request[1].lower()) in terms(sentence)
                       for sentence in re.split(r"[.!?\n]",source)):
                return "No cited instruction links the requested change to this setting."
    if a["focus"] == "additional":
        part = a["part"]
        targets = terms(part)
        if targets and targets[0] in OPERATIONS and targets[0] not in words:
            return "The second operation is missing from the procedure."
        # Short requests for the result or indicator of the preceding action
        # often omit the referent. Check the complete request in those cases.
        referential = re.match(r"(?:what\b|(?:will|does|would|is) (?:that|this|it)\b)",part,re.I)
        # A pronoun can refer back to a scheduled item. Look for a documented
        # cancellation with the same timing rather than requiring a noun again.
        withdrawal = cancellation(part,source)
        if not referential and not withdrawal and len(targets)>=2 and a["probe"] < .40 and (
                not words.intersection(targets) or
                (len(words.intersection(targets))<=1 and a["probe"] < .35) or
                (targets[0] not in words and part.lower().startswith("how ")) or
                (targets[0] in OPERATIONS and len(set(targets)-words)>=2)):
            return "The additional request lacks sufficient independent evidence."
    if a["cross"] < -4 and a["nli"]<0 and len(terms(query))>=4 and not words.intersection(terms(query)):
        return "The candidate and the question concern different tasks."
    return None


def supplemental(query, winner, chunks):
    """Recover a missing qualifier or later step from the same article."""
    def anchors(text):
        result = set(terms(text))
        for pattern, key in ((r"\b(now|right away|immediat\w*|at once)\b","immediate"),
                             (r"\b(earlier|previous\w*|prior)\b","earlier"),
                             (r"\b(later|subsequent\w*|afterward\w*)\b","later")):
            if re.search(pattern,text,re.I):
                result.add(key)
        return result
    indices = winner["sections"]
    missing = anchors(query)
    for i in indices:
        missing -= anchors(chunks[i]["text"])
    additions = [(len(missing & anchors(c["text"])), i) for i,c in enumerate(chunks)
                 if c["id"] == winner["page"] and i not in indices]
    count, i = max(additions,default=(0,None))
    return indices+[i] if count else indices


def verify(query, pair, chunks, probes=None):
    """Decide independently of fixture identity, expected page and split."""
    options = [features(query, g, chunks, probe) for g,probe in zip(pair,probes or [None,None],strict=True)]
    winner = options[1] if options[1]['score'] > options[0]['score'] + .005 else options[0]
    selected = supplemental(query,winner,chunks)
    reason = gap(query,winner) or conditional_support(query,winner,chunks,selected)
    return {"page":None if reason else winner["page"], "sections":selected,
            "score":winner["score"], "reason":reason or "The procedure passed the relevance and scope checks."}
