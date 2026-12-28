"""Score fixed synthetic evidence decisions. Labels are used only after verification."""

import json
import math
import sys

from .answer_check import MODEL_SHA, TOKENIZER_SHA
from .verification import body_sections, evaluate_packet, fingerprint
from .verify_run import (BASE, FRESH, PACKETS, ROOT, cases, ev, packets, require, save)

REVIEWS = ROOT / "verification-records.json"
RESULTS = ROOT / "verification-results.json"


def unique(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "Duplicate JSON key " + key)
        result[key] = value
    return result


def read(path):
    return json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique)


def import_reviews():
    audits = []
    for i, packet in enumerate(packets(), 1):
        require(packet == read(PACKETS / f"packet-{i}.json"), "Packet changed during review")
        judgments = read(PACKETS / f"verdicts-{i}.json")
        audits.append({"fingerprint":fingerprint(packet), "reviews":judgments})
    return audits


def checked_decisions(audits):
    decisions = {}
    for audit, packet in zip(audits, packets(), strict=True):
        require(audit["fingerprint"] == fingerprint(packet), "Stale question, article or candidate")
        batch = evaluate_packet(packet, audit["reviews"])
        invalid = [key for key, d in batch.items() if d["reason"] == "invalid evidence"]
        require(not invalid, "Missing or invalid verdicts need review " + str(invalid))
        require(not decisions.keys() & batch.keys(), "Duplicate decision")
        decisions.update(batch)
    return decisions


def extractive_choice(spans, sections, chunks):
    require(len(spans) == len(sections["passages"]) == 2, "Incomplete extraction")
    for span, i in zip(spans, sections["passages"], strict=True):
        require(type(i) is int and 0 <= i < len(chunks) and chunks[i]["id"] == sections["top"][0]
                and span["chunk"] == i and math.isfinite(span["margin"])
                and 0 <= span["start"] < span["end"] <= len(chunks[i]["text"]),
                "Invalid extractive score")
    return max(spans, key=lambda span:span["margin"])["margin"] > 0


def summary(rows):
    supported = [r for r in rows if r["target"]]
    missing = [r for r in rows if not r["target"]]
    methods = {}
    for method in (*ev.METHODS, "extractor", "verified"):
        def pick(row):
            return row["returns"][method]
        methods[method] = {
            "correct":sum(pick(r) == r["target"] for r in supported),
            "wrong":sum(pick(r) not in (None, r["target"]) for r in supported),
            "held":sum(pick(r) is None for r in supported),
            "unsupported":sum(pick(r) is not None for r in missing),
            "rejected":sum(pick(r) is None for r in missing),
        }
    def right(r, name):
        return r["returns"][name] == r["target"]
    kept = [r for r in supported if right(r,"sections")]
    return {
        "answerable":len(supported), "unanswerable":len(missing),
        "methods":methods,
        "top1":{m:sum(r["first"][m] == r["target"] for r in supported) for m in ev.METHODS},
        "correct_with_reference_section":sum(r["reference_section"] for r in supported),
        "all_reference_quotes":sum(r["reference_quotes"] for r in supported),
        "incorrect_evidence":[r["id"] for r in supported if r["returns"]["verified"]
                              and not r["reference_section"]],
        "retained":sum(right(r,"verified") for r in kept),
        "lost":[r["id"] for r in kept if not right(r,"verified")],
        "recovered":[r["id"] for r in supported if not right(r,"sections") and right(r,"verified")],
        "missed":[r["id"] for r in supported if not right(r,"verified")],
        "unsupported_promotions":[r["id"] for r in missing if r["returns"]["verified"]],
        "false_matches_removed":[r["id"] for r in missing if r["returns"]["sections"]
                                 and not r["returns"]["verified"]],
    }


def evaluate(audits):
    decisions = checked_decisions(audits)
    pages, cutoffs, lookup = cases()
    chunks, _ = ev.lexical(pages, [])
    bodies = {p["id"]:body_sections(p) for p in pages}
    qa = read(ROOT / "extractive-scores.json")
    require(qa["model"] == MODEL_SHA and qa["tokenizer"] == TOKENIZER_SHA
            and qa["fixtures"] == [BASE,FRESH] and qa["spans"].keys() == decisions.keys() == lookup.keys(),
            "Incomplete or stale evaluation")
    details = []
    for key, (dataset, q, predictions) in lookup.items():
        d = decisions[key]
        sections = predictions["sections"]
        first = {m:predictions[m]["top"][0] for m in ev.METHODS}
        returns = {m:first[m] if predictions[m]["score"] >= cutoffs[m] else None for m in ev.METHODS}
        margin_pass = extractive_choice(qa["spans"][key], sections, chunks)
        returns["extractor"] = first["sections"] if margin_pass else None
        returns["verified"] = d["page"]
        # Only now join the expected article and section. The gate never receives them.
        target = q["source"] if q["section"] else None
        reference = bool(target and d["page"] == target and
                         any(a["section"] == q["section"] for a in d["anchors"]))
        matches = False
        if reference:
            body = bodies[target][q["section"]-1]
            excerpts = [body[a["start"]:a["end"]] for a in d["anchors"] if a["section"] == q["section"]]
            expected = [q["evidence"]] + ([q["second_evidence"]] if "second_evidence" in q else [])
            matches = all(any(phrase in quote for quote in excerpts) for phrase in expected)
        details.append({"id":q["id"],"key":key,"dataset":dataset, "kind":q["kind"],
                        "target":target, "first":first, "returns":returns,
                        "reference_section":reference, "reference_quotes":matches,
                        "fallback":sections["top"][:2],
                        "passages":sections["passages"], "decision":d["reason"]})
    tables = {}
    for dataset in ("original","fresh"):
        rows = [r for r in details if r["dataset"] == dataset]
        tables[dataset] = {"all":summary(rows)}
        for kind in sorted({r["kind"] for r in rows}):
            tables[dataset][kind] = summary([r for r in rows if r["kind"] == kind])
    return {"summary":tables,"details":details}


def guard(report):
    for table in report["summary"].values():
        overall = table["all"]
        if overall["lost"] or overall["unsupported_promotions"] or overall["incorrect_evidence"]:
            raise ValueError("Regression detected. Keep previous candidates and review the differences.")


def main():
    require(sys.argv[1:] in (["import"],["replay"]), "Use import or replay")
    importing = sys.argv[1] == "import"
    audits = import_reviews() if importing else read(REVIEWS)
    report = evaluate(audits)
    print(json.dumps({k:v["all"] for k,v in report["summary"].items()}, indent=2))
    guard(report)
    if importing:
        save(REVIEWS, audits)
        save(RESULTS, report)
    else:
        require(report == read(RESULTS), "Saved metrics or decisions differ")


if __name__ == "__main__":
    main()
