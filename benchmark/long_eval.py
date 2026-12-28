"""Synthetic long-document evaluation. No connectors, user inputs or model downloads."""

from collections import Counter, defaultdict
from contextlib import closing
from hashlib import sha256
from http.client import HTTPConnection
from importlib.metadata import version
import json
import math
from pathlib import Path
import re
from statistics import median
import subprocess
import sys

from . import hybrid as h

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "long"
PINS = {
    "access": "74690ad28e28bbe3209a7b63144367777ac2c44b549569a6b5b5662241212255",
    "devices": "9a70416648cda5695121367db01ab9c40127c820db94572c791b6a66ba34bd9d",
    "collaboration": "bc90aedfd744cd225901d732143ba7b9809fc979256c40947b71a2ace34e87e3",
}
METHODS = ("article", "hybrid", "sections")
POSITIVE = ("direct", "paraphrase", "contrast", "detail")
NEGATIVE = ("near", "outside")
# Hold out whole procedure pairs. Every method sees the same complete inventory.
CALIBRATION = frozenset(("p01", "p02", "p07", "p08", "p13", "p14"))


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def fixtures():
    pages, questions = [], []
    for key, pin in PINS.items():
        raw = (DATA / (key + ".json")).read_text(encoding="utf-8")
        require(sha256(raw.encode()).hexdigest() == pin, "Unapproved fixture " + key)
        data = json.loads(raw)
        pages.extend(data["pages"])
        questions.extend(data["queries"])
    return pages, questions


def validate(pages, questions):
    by_id = {p["id"]:p for p in pages}
    expected_ids = {f"p{i:02}" for i in range(1,19)}
    require(len(pages) == 18 and by_id.keys() == expected_ids, "Article ID mismatch")
    require(len({p["title"] for p in pages}) == 18, "Duplicate title")
    sections = {}
    for p in pages:
        require(p["body"].startswith("## ") and len(p["body"]) >= 3000, "Short article " + p["id"])
        fields = re.split(r"^## (.+)$", p["body"], flags=re.M)
        require(len(fields) == 11 and len(set(fields[1::2])) == 5, "Invalid section count")
        sections[p["id"]] = list(zip(fields[1::2], fields[2::2]))
    labels = Counter((q["source"],q["kind"]) for q in questions)
    require(labels == Counter((i,k) for i in expected_ids for k in POSITIVE+NEGATIVE), "Uneven labels")
    normalized = {" ".join(re.findall(r"\w+",q["text"].casefold())) for q in questions}
    require(len(normalized) == len({q["id"] for q in questions}) == len(questions) and "" not in normalized,
            "Duplicate question or ID")
    for q in questions:
        n, proof = q["section"], q["evidence"]
        if q["kind"] in NEGATIVE:
            require(n is None and proof is None, "Unexpected answer label")
            continue
        require(type(n) is int and 1 <= n <= 5 and proof and
                proof in sections[q["source"]][n-1][1] and
                sum(p["body"].count(proof) for p in pages) == 1, "Ambiguous evidence " + q["id"])
    return sections


def lexical(pages, questions):
    # The adapter receives only synthetic article text and opaque query numbers.
    program = ("const {rankFixtures}=require('./lexical.cjs');"
               "process.stdout.write(JSON.stringify(rankFixtures("
               "JSON.parse(require('node:fs').readFileSync(0,'utf8')))));")
    refs = [{"id":f"q{i:03}", "text":q["text"]} for i,q in enumerate(questions)]
    r = subprocess.run(["node","-e",program], cwd=ROOT, input=json.dumps({"pages":pages,"queries":refs}),
                       timeout=45, capture_output=True, check=True, encoding="utf-8")
    data = json.loads(r.stdout)
    chunks = data["chunks"]
    source = {p["id"]:p for p in pages}
    require({c["id"] for c in chunks} == source.keys(), "Lost an article during chunking")
    for c in chunks:
        p = source[c["id"]]
        require(c["title"] == p["title"] and c["heading"] in p["body"] and c["text"] and
                " ".join(c["text"].split()) in " ".join(p["body"].split()), "Unexpected segment")
    for q in questions:
        if q["evidence"]:
            require(any(q["evidence"] in c["text"] for c in chunks if c["id"] == q["source"]),
                    "Evidence split at boundary " + q["id"])
    return chunks, {q["id"]:data["rankings"][ref["id"]]
                    for q,ref in zip(questions,refs,strict=True)}


def confidence(order, lexical_ids, nomic, whole, section, method):
    page = order[0]
    if method == "article":
        return whole[page]
    if method == "sections":
        return section[page]
    require(method == "hybrid", "Unexpected method")
    bonus = h.LEXICAL_CAP/(lexical_ids.index(page)+1) if page in lexical_ids[:h.DEPTH] else 0
    return h.ARTICLE_WEIGHT*whole[page] + (1-h.ARTICLE_WEIGHT)*nomic[page] + bonus


def predict(lexical_ids, nomic, whole, section, within):
    """No expected page, kind, split, evidence label or actor hint enters the scorer."""
    require(whole.keys() == nomic.keys() == section.keys() == within.keys(), "Inconsistent inventories")
    rankings = {"article":h.top(whole), "hybrid":h.fuse(lexical_ids,nomic,whole),
                "sections":h.top(section)}
    return {method:{"top":order, "score":confidence(order,lexical_ids,nomic,whole,section,method),
                    "passages":within[order[0]][:2]} for method,order in rankings.items()}


def calibrate(samples):
    """Choose a top-score cutoff only on the reserved calibration pairs.

    Maximize the mean of useful correct returns per answerable question and
    correct rejections per unsupported question. Prefer fewer false returns
    on ties, then the more conservative threshold. Include reject-all.
    """
    positives = sum(answerable for score,answerable,correct in samples)
    negatives = len(samples)-positives
    require(positives and negatives and all(math.isfinite(row[0]) for row in samples), "Invalid calibration")
    thresholds = {row[0] for row in samples}
    thresholds.add(math.nextafter(max(thresholds), math.inf))

    def utility(t):
        useful = sum(s >= t and supported and correct for s,supported,correct in samples)
        bad = sum(s >= t and not supported for s,supported,_ in samples)
        return useful*negatives - bad*positives, -bad, t

    return max(thresholds, key=utility)


def assess(questions, pages, chunks, predictions):
    by_id = {p["id"]:p for p in pages}
    thresholds = {}
    for m in METHODS:
        training = [(predictions[q["id"]][m]["score"], q["section"] is not None,
                     q["source"] == predictions[q["id"]][m]["top"][0])
                    for q in questions if q["source"] in CALIBRATION]
        thresholds[m] = calibrate(training)
    details = []
    for q in questions:
        supported = q["section"] is not None
        row = {"id":q["id"], "split":"calibration" if q["source"] in CALIBRATION else "test",
               "kind":q["kind"], "target":q["source"] if supported else None, "methods":{}}
        for m, pred in predictions[q["id"]].items():
            top = pred["top"][0]
            selected = [chunks[i] for i in pred["passages"]]
            require(selected and all(c["id"] == top for c in selected), "Foreign passage")
            rank = h.first_rank(pred["top"],[q["source"]]) if supported else None
            hit = lambda text: bool(supported and rank == 1 and q["evidence"] in text)
            # Match the text budget exactly. Neither alternative gets a gold heading.
            n = len(selected[0]["text"])
            row["methods"][m] = {**pred, "rank":rank, "accept":pred["score"] >= thresholds[m],
                "first_chars":n, "prefix_hit":hit(by_id[top]["body"][:n]),
                "evidence_hit":hit(selected[0]["text"]),
                "two_hit":any(hit(c["text"]) for c in selected)}
        details.append(row)
    return thresholds, details


def summarize(rows):
    def one(method):
        ans = [r["methods"][method] for r in rows if r["target"]]
        unsupported = [r for r in rows if not r["target"]]
        counts = h.metrics([r["rank"] for r in ans]) if ans else {}
        counts.update({
            "answerable":len(ans), "unsupported":len(unsupported),
            "accepted_correct":sum(r["accept"] and r["rank"] == 1 for r in ans),
            "accepted_wrong":sum(r["accept"] and r["rank"] != 1 for r in ans),
            "held":sum(not r["accept"] for r in ans),
            "rejected":sum(not r["methods"][method]["accept"] for r in unsupported),
            "unsupported_returns":sum(r["methods"][method]["accept"] for r in unsupported),
            "prefix_hit":sum(r["prefix_hit"] for r in ans),
            "evidence_hit":sum(r["evidence_hit"] for r in ans),
            "two_hit":sum(r["two_hit"] for r in ans),
        })
        return counts
    return {m:one(m) for m in METHODS}


def probe_manual(pages):
    """Request a single vector for a synthetic six-procedure manual. Never clip."""
    manual = "\n\n".join(p["title"] + "\n" + p["body"].replace("## ", "") for p in pages)
    body = json.dumps({"model":h.ARTICLE_MODEL, "input":["title: Handbook | text: " + manual],
                       "truncate":False, "keep_alive":"2m"}).encode("utf-8")
    with closing(HTTPConnection("127.0.0.1", 11434, timeout=90)) as conn:
        conn.request("POST", "/api/embed", body, {"Content-Type":"application/json"})
        response = conn.getresponse()
        data = json.loads(response.read())
        error = data.get("error", "").lower()
        if response.status == 200:
            require(data["model"] == h.ARTICLE_MODEL and len(data["embeddings"]) == 1, "Invalid manual response")
            h.check_vector(data["embeddings"][0])
            outcome = "fit"
        elif response.status == 400 and "context" in error and ("exceed" in error or "length" in error):
            outcome = "over_limit"
        else:
            raise RuntimeError(f"Unexpected manual response {response.status} {error[:130]}")
    return {"pages":[p["id"] for p in pages], "characters":len(manual), "outcome":outcome}


def ranked_sections(client, collection, vector, chunks):
    h.check_vector(vector)
    hits = client.query_points(collection, query=vector, limit=len(chunks), with_payload=True).points
    require(sorted(p.id for p in hits) == list(range(len(chunks))) and
            all(math.isfinite(p.score) and p.payload["page"] == chunks[p.id]["id"] for p in hits),
            "Invalid section results")
    within, scores = defaultdict(list), {}
    for p in sorted(hits, key=lambda p:(-p.score,p.id)):
        page = p.payload["page"]
        within[page].append(p.id)
        scores.setdefault(page, float(p.score))
    return scores, within


def score(pages, chunks, queries, bm):
    from qdrant_client import QdrantClient

    h.check_model(article=True)
    h.check_model()
    limit = h.local_request("/api/show", {"model":h.ARTICLE_MODEL})["model_info"]["gemma3.context_length"]
    manuals = [probe_manual(pages[i:i+6]) for i in range(0, len(pages), 6)]
    print("Manual checks", limit, manuals, flush=True)
    pieces = [{"id":c["id"],"title":c["title"],"body":c["heading"] + "\n" + c["text"]} for c in chunks]
    collections = {}
    with closing(QdrantClient(path=str(h.DB), check_compatibility=False)) as db:
        for key, docs in (("article",pages), ("sections",pieces), ("nomic",chunks)):
            collections[key], created = h.build_collection(db, docs, article=key != "nomic")
            print(key, len(docs), "created" if created else "reused", flush=True)
    texts = [q["text"] for q in queries]
    nv = h.embed(texts, query=True)
    gv = h.embed(texts, query=True, article=True)
    print("Scoring", len(texts), "queries", flush=True)
    predictions = {}
    with closing(QdrantClient(path=str(h.DB), check_compatibility=False)) as db:
        for key, docs in (("article",pages), ("sections",pieces), ("nomic",chunks)):
            h.verify_collection(db, collections[key], docs)
        for q, n, g in zip(queries,nv,gv,strict=True):
            nomic = h.dense_scores(db, collections["nomic"], n, chunks)
            whole = h.dense_scores(db, collections["article"], g, pages)
            section, within = ranked_sections(db, collections["sections"], g, chunks)
            predictions[q["id"]] = predict(bm[q["id"]], nomic, whole, section, within)
    return predictions, {"collections":collections, "manuals":manuals, "article_context":limit,
                         "article_digest":h.ARTICLE_DIGEST, "nomic_digest":h.MODEL_DIGEST,
                         "qdrant_client":version("qdrant-client"), "truncate":False}


def summaries(details):
    return {split:{kind:summarize([row for row in details if row["split"] == split and
                                  (kind == "all" or row["kind"] == kind)])
                   for kind in ("all",) + POSITIVE + NEGATIVE} for split in ("calibration","test")}


def main():
    require(len(sys.argv) == 1, "This benchmark accepts no inputs")
    pages, questions = fixtures()
    validate(pages, questions)
    chunks, bm = lexical(pages, questions)
    predictions, metadata = score(pages, chunks, questions, bm)
    thresholds, details = assess(questions, pages, chunks, predictions)
    counts = summaries(details)
    lengths = [len(p["body"]) for p in pages]
    metadata.update({"fixtures":PINS, "calibration":sorted(CALIBRATION), "pages":len(pages),
                     "chunks":len(chunks), "characters":[min(lengths),median(lengths),max(lengths)],
                     "article_weight":h.ARTICLE_WEIGHT, "bm25_cap":h.LEXICAL_CAP, "depth":h.DEPTH})
    result = {"metadata":metadata, "thresholds":thresholds, "summary":counts, "details":details}
    target = ROOT / "long-results.json"
    tmp = target.with_suffix(".tmp")
    tmp.write_text(json.dumps(result, allow_nan=False, separators=(",",":")).replace(
        '},{"id":', '},\n{"id":') + "\n", encoding="utf-8", newline="\n")
    tmp.replace(target)
    print(json.dumps({"thresholds":thresholds,"test":counts["test"]["all"]}, indent=2))


if __name__ == "__main__":
    main()
