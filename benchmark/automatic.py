"""Run automatic verification or replay model scores on the pinned fictional sets."""

from collections import Counter
import json
import math
import sys

from . import auto_signals as signals
from .auto_policy import verify
from .long_eval import ROOT, require
from .verify_run import save

# Frozen on the earlier calibration pairs, before this experiment.
COSINE_CUTOFF = 0.4574671607717215
OUTPUT = ROOT / "automatic-results.json"


def checked_chunks(chunks, pair):
    require(len(pair)==2, "A ranked pair is required")
    seen = set()
    for group in pair:
        require(len(group)==3 and sum(len(x)==4 for x in group)==1, "Incomplete section group")
        require(len({x[0] for x in group})==3, "Duplicate section")
        for hit in group:
            require(len(hit) in (3,4) and type(hit[0]) is int and 0 <= hit[0] < len(chunks)
                    and all(type(x) in (float,int) and math.isfinite(x) for x in hit[1:])
                    and -1.00001 <= hit[1] <= 1.00001, "Bad model response")
        pages = {chunks[x[0]]["id"] for x in group}
        require(len(pages)==1 and not seen.intersection(pages), "Invalid article attribution")
        require(all(a[1] >= b[1] for a,b in zip(group,group[1:])), "Unordered sections")
        seen.update(pages)
    require(pair[0][0][1]>=pair[1][0][1], "Unordered candidates")


def summarize(rows):
    yes = [r for r in rows if r["expected"]]
    no = [r for r in rows if not r["expected"]]
    def correct(r, field):
        return r[field] == r["expected"]
    kept = [r for r in yes if correct(r,"before")]
    stats = {"answerable":len(yes), "unsupported":len(no)}
    for k in ("before","after"):
        stats[k] = {
            "correct":sum(correct(r,k) for r in yes),
            "wrong":sum(r[k] is not None and not correct(r,k) for r in yes),
            "held":sum(r[k] is None for r in yes),
            "unsupported_returns":sum(r[k] is not None for r in no),
            "rejected":sum(r[k] is None for r in no),
        }
    stats.update({
        "retained":sum(correct(r,"after") for r in kept),
        "lost":[r["id"] for r in kept if not correct(r,"after")],
        "recovered":[r["id"] for r in yes if not correct(r,"before") and correct(r,"after")],
        "reference_hits":sum(r["hit"] for r in yes),
        "missing_evidence":[r["id"] for r in yes if not r["hit"]],
        "unsupported_passed":[r["id"] for r in no if r["after"]],
        "outside_candidates":[r["id"] for r in yes if r["expected"] not in r["candidates"]],
    })
    return stats


def evaluate(dataset, bundle):
    chunks, questions = signals.corpus(dataset)
    require(bundle["identity"] == signals.identity(chunks,[q["text"] for q in questions]),
            "Scores belong to a different source or question set")
    numbers = Counter()
    evidence = []
    for c in chunks:
        numbers[c["id"]] += 1
        evidence.append({"page":c["id"], "section":numbers[c["id"]],
                         "heading":c["heading"], "text":c["text"]})
    rows = []
    for q, pair, probes in zip(questions, bundle["features"], bundle["probes"], strict=True):
        checked_chunks(chunks,pair)
        if signals.focus(q["text"])[0]:
            require(isinstance(probes,list) and len(probes)==2 and
                    all(type(x) in (float,int) and -1.00001<=x<=1.00001 for x in probes), "Invalid clause score")
        else:
            require(probes is None, "Unexpected probe")
        candidates = [chunks[group[0][0]]["id"] for group in pair]
        before = candidates[0] if pair[0][0][1]>=COSINE_CUTOFF else None
        # Pass no query identifier, category, source, reference text or reviewer data.
        answer = verify(q["text"], pair, chunks, probes)
        after = answer["page"]
        selected = answer["sections"]
        require(selected and len(selected)==len(set(selected))<=4
                and all(type(i) is int and 0<=i<len(chunks) for i in selected)
                and chunks[selected[0]]["id"] in candidates
                and all(chunks[i]["id"]==(after or chunks[selected[0]]["id"]) for i in selected),
                "Invalid evidence citation")
        # Join expected labels only after the automatic decision.
        expected = q["source"] if q["section"] else None
        passages = [evidence[i] for i in selected]
        hit = bool(expected and after == expected and any(
            x["section"] == q["section"] and q["evidence"] in x["text"]
            and ("second_evidence" not in q or q["second_evidence"] in x["text"])
            for x in passages))
        rows.append({"id":q["id"],"dataset":dataset,"kind":q["kind"],"question":q["text"],
                     "expected":expected,"reference":q["section"],"before":before,"after":after,
                     "candidates":candidates,"reason":answer["reason"],"score":answer["score"],
                     "evidence":passages,"hit":hit})
    rows.sort(key=lambda r:r["id"])
    table = {"all":summarize(rows)}
    for kind in sorted({r["kind"] for r in rows}):
        table[kind] = summarize([r for r in rows if r["kind"]==kind])
    return table, rows, {c["id"]:c["title"] for c in chunks}


def report(inferred=None):
    result = {"summary":{}, "titles":{}, "details":[]}
    for dataset in signals.DATASETS:
        scores = inferred[dataset] if inferred is not None else json.loads(
            signals.cache(dataset).read_text(encoding="utf-8"))
        summary, rows, titles = evaluate(dataset, scores)
        result["titles"].update(titles)
        result["summary"][dataset] = summary
        result["details"].extend(rows)
    return result


def guard(result):
    """Protect every reference, including correct cases below the cosine threshold."""
    for name, table in result["summary"].items():
        metrics = table["all"]
        failures = set(metrics["lost"]) | set(metrics["missing_evidence"])
        require(not failures, f"Recall regression on {name}. Keep the previous results. Check {sorted(failures)}")


def main():
    require(sys.argv[1:] in (["run"],["score"],["replay"]), "Use run, score or replay")
    inferred = None
    if sys.argv[1] == "run":
        models = signals.LocalModels()
        inferred = {}
        for dataset in signals.DATASETS:
            chunks, queries = signals.corpus(dataset)
            inferred[dataset] = signals.infer(chunks, [q["text"] for q in queries], models)
    result = report(inferred)
    print(json.dumps({d:s["all"] for d,s in result["summary"].items()},indent=2))
    guard(result)
    if inferred is not None:
        for dataset,bundle in inferred.items():
            save(signals.cache(dataset),bundle)
    if sys.argv[1] != "replay":
        save(OUTPUT,result)
        from .auto_view import main as render
        render()
    else:
        require(result==json.loads(OUTPUT.read_text(encoding="utf-8")), "Replay differs from recorded run")


if __name__ == "__main__":
    main()
