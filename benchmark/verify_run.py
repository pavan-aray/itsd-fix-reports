"""Prepare a blinded evidence review. Only fixed synthetic fixtures enter this runner."""

from collections import Counter
from hashlib import sha256
import json
import math
import re
import sys

from . import hybrid as h, long_eval as ev
from .long_eval import ROOT, require

FRESH = "09d5bd530de43366718d1bb2d6d6311e06c9e4dc526a6b8c3194dded3d3f7127"
BASE = "a974c996ea9cb874c3df0b603563d7072d8992d7e7a48777524269d0e6727dc9"
KINDS = ("direct", "paraphrase", "contrast", "compound", "near", "partial")
RANK_FILE = ROOT / "verification-rankings.json"
PACKETS = ROOT / ".review"
BATCHES = 3


def pinned(name, digest):
    raw = (ROOT / name).read_text(encoding="utf-8")
    require(sha256(raw.encode()).hexdigest() == digest, "Unexpected fixture " + name)
    return json.loads(raw)


def load_sets():
    pages, old = ev.fixtures()
    sections = ev.validate(pages, old)
    fresh = pinned("verification-holdout.json", FRESH)["queries"]
    require(Counter((q["source"],q["kind"]) for q in fresh)
            == Counter((p["id"],k) for p in pages for k in KINDS), "Unbalanced fresh set")
    all_queries = fresh + old
    normalized = {" ".join(re.findall(r"\w+",q["text"].casefold())) for q in all_queries}
    require("" not in normalized and len(normalized) == len({q["id"] for q in all_queries}) == len(all_queries),
            "Repeated question or identifier")
    for q in fresh:
        index = q["section"]
        if q["kind"] in ("near","partial"):
            require(index is None and q["evidence"] is None and q["missing"].strip(),
                    "Unexpected unsupported label")
            continue
        require(type(index) is int and 1 <= index <= 5, "Unknown answer location")
        for field in (("evidence","second_evidence") if q["kind"] == "compound" else ("evidence",)):
            phrase = q[field]
            require(phrase and phrase in sections[q["source"]][index-1][1]
                    and sum(p["body"].count(phrase) for p in pages) == 1,
                    "Ambiguous supporting text " + q["id"])
    return pages, old, fresh, pinned("long-results.json", BASE)


def save(path, data):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",",":")).replace(
        '},{"id":','},\n{"id":') + "\n", encoding="utf-8", newline="\n")
    tmp.replace(path)


def retrieve():
    pages, _, fresh, base = load_sets()
    # The input to retrieval has neither the labels nor the original article IDs.
    queries = [{"id":q["id"], "text":q["text"], "evidence":None} for q in fresh]
    chunks, bm = ev.lexical(pages, queries)
    predictions, meta = ev.score(pages, chunks, queries, bm)
    require(meta["collections"] == base["metadata"]["collections"], "Changed collection")
    save(RANK_FILE, {"fixture":FRESH, "base":BASE, "metadata":meta,
                     "thresholds":base["thresholds"], "predictions":predictions})


def cases():
    pages, old, fresh, base = load_sets()
    ranks = json.loads(RANK_FILE.read_text(encoding="utf-8"))
    require(ranks["fixture"] == FRESH and ranks["base"] == BASE
            and ranks["thresholds"] == base["thresholds"]
            and ranks["metadata"]["collections"] == base["metadata"]["collections"],
            "Stale retrieval results")
    old_test = {r["id"]:r["methods"] for r in base["details"] if r["split"] == "test"}
    fresh_pred = ranks["predictions"]
    require(set(fresh_pred) == {q["id"] for q in fresh}, "Missing or unexpected predictions")
    inventory = {p["id"] for p in pages}
    for predictions in fresh_pred.values():
        require(set(predictions) == set(ev.METHODS), "Missing retrieval method")
        for result in predictions.values():
            ranking = result["top"]
            require(len(ranking) == len(set(ranking)) == h.DEPTH and set(ranking) <= inventory
                    and math.isfinite(result["score"]),
                    "Invalid ranking")
    rows = {}
    for dataset, questions, preds in (("original", old, old_test), ("fresh", fresh, fresh_pred)):
        for q in questions:
            if q["id"] not in preds:
                continue
            key = sha256(q["text"].encode()).hexdigest()[:10]
            require(key not in rows, "Repeated review identifier")
            rows[key] = (dataset, q, preds[q["id"]])
    require(len(rows) == 180, "Incomplete batch")
    return pages, base["thresholds"], rows


def packets():
    pages, _, rows = cases()
    # Group related material to avoid replicating every article per question.
    # Shuffle within the groups by a hash of the question. No labels or scores.
    keys = sorted(rows, key=lambda k:(rows[k][2]["sections"]["top"][0], k))
    output = []
    for split in range(BATCHES):
        selected = []
        for key in keys[split*60:(split+1)*60]:
            _, q, predictions = rows[key]
            selected.append({"id":key, "question":q["text"],
                             "articles":sorted(predictions["sections"]["top"][:2])})
        relevant = {p for r in selected for p in r["articles"]}
        output.append({"questions":selected, "pages":[p for p in pages if p["id"] in relevant]})
    return output


def prepare():
    PACKETS.mkdir(exist_ok=True)
    for i, packet in enumerate(packets(), 1):
        save(PACKETS / f"packet-{i}.json", packet)
    print("Prepared blinded packets", flush=True)


if __name__ == "__main__":
    require(sys.argv[1:] in (["prepare"], ["retrieve"]), "Use retrieve or prepare")
    if sys.argv[1] == "retrieve":
        retrieve()
    prepare()
