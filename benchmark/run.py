"""Run with python -B -m benchmark.run from the repository root."""
from contextlib import closing
from hashlib import sha256
from importlib.metadata import version
import json
from pathlib import Path
import re
import subprocess
import sys

from . import hybrid as h

HERE = Path(__file__).resolve().parent
FIXTURE = "7bcaee0990d2db61a3089727332616bd33af1bf5c77f24228a96c1f088b72878"


HOLDOUT = "60addc245da7ffb73266a3d5584cb1cc5f6158fe003ea1ec47fd84442d55a0b8"
METHODS = ("bm25", "cosine", "legacy", "bounded", "article", "hybrid")


def load_fixture():
    text = (HERE / "fixtures.json").read_text(encoding="utf-8")
    if sha256(text.encode()).hexdigest() != FIXTURE:
        raise ValueError("Only the reviewed synthetic fixture is enabled.")
    return json.loads(text)


def prepare():
    data = load_fixture()
    pages = {p["id"]: p for p in data["pages"]}
    queries = data["queries"]
    if len(pages) != len(data["pages"]) or len(set(q["id"] for q in queries)) != len(queries):
        raise ValueError("Duplicate fixture entries")
    result = subprocess.run(["node", str(HERE / "lexical.cjs")], cwd=HERE, capture_output=True,
                            timeout=30, check=True, encoding="utf-8")
    parsed = json.loads(result.stdout)
    chunks, bm25 = parsed["chunks"], parsed["rankings"]
    if set(bm25) != {q["id"] for q in queries} or {c["id"] for c in chunks} != pages.keys():
        raise ValueError("Missing queries or pages")
    for chunk in chunks:
        page = pages[chunk["id"]]
        if (chunk["title"] != page["title"] or chunk["heading"] not in page["body"] or
                chunk["text"] not in page["body"] or not chunk["text"]):
            raise ValueError("Passage outside the approved fixture")
    for q in queries:
        ranking = bm25[q["id"]]
        if (not q["relevant"] or not set(q["relevant"]) <= pages.keys() or
                not set(ranking) <= pages.keys() or len(ranking) != len(set(ranking))):
            raise ValueError("Invalid ground truth or ranking")
    return data, chunks, bm25


def load_holdout(data):
    text = (HERE / "holdout.json").read_text(encoding="utf-8")
    if sha256(text.encode()).hexdigest() != HOLDOUT:
        raise ValueError("Unreviewed holdout file")
    fresh = json.loads(text)["queries"]
    expected = {(p["id"], kind) for p in data["pages"] for kind in ("literal", "paraphrase", "contrast")}
    if (len(fresh) != len(expected) or len({q["id"] for q in fresh}) != len(fresh) or
            any(not re.fullmatch(r"h\d{3}", q["id"]) or len(q["relevant"]) != 1 for q in fresh) or
            {(q["relevant"][0], q["kind"]) for q in fresh} != expected):
        raise ValueError("Invalid holdout labels")
    all_questions = data["queries"] + fresh
    normalized = {" ".join(re.findall(r"\w+", q["text"].casefold())) for q in all_questions}
    if "" in normalized or len(normalized) != len(all_questions):
        raise ValueError("Duplicate or empty benchmark question")
    return fresh


def lexical_holdout(pages, questions, chunks):
    # Feed only the fixed synthetic pages and unlabeled questions to the same Node adapter.
    program = ("const {rankFixtures}=require('./lexical.cjs');"
               "const data=JSON.parse(require('node:fs').readFileSync(0,'utf8'));"
               "process.stdout.write(JSON.stringify(rankFixtures(data)));")
    source = {"pages":pages, "queries":[{"id":q["id"], "text":q["text"]} for q in questions]}
    result = subprocess.run(["node", "-e", program], cwd=HERE, input=json.dumps(source), capture_output=True,
                            timeout=30, check=True, encoding="utf-8")
    fresh = json.loads(result.stdout)
    if chunks != fresh["chunks"]:
        raise ValueError("Holdout corpus drift")
    return fresh["rankings"]


def retrieve(documents, questions, *, article):
    from qdrant_client import QdrantClient

    h.check_model(article=article)
    with closing(QdrantClient(path=str(h.DB), check_compatibility=False)) as client:
        name, created = h.build_collection(client, documents, article=article)
    with closing(QdrantClient(path=str(h.DB), check_compatibility=False)) as client:
        h.verify_collection(client, name, documents)
        scores = {}
        for batch in questions:
            vectors = h.embed([q["text"] for q in batch], query=True, article=article)
            for question, vector in zip(batch, vectors, strict=True):
                scores[question["id"]] = h.dense_scores(client, name, vector, documents)
    h.check_model(article=article)
    print(json.dumps({"collection":name, "created":created, "points":len(documents)}), flush=True)
    return name, scores


def rank(lexical, passages, articles):
    dense = h.top(passages)
    return {"bm25":lexical, "cosine":dense, "legacy":h.legacy_rrf(lexical,dense),
            "bounded":h.fuse(lexical,passages), "article":h.top(articles),
            "hybrid":h.fuse(lexical,passages,articles)}


def evaluate(queries, lexical, passages, articles):
    details = []
    for q in queries:
        qid = q["id"]
        choices = rank(lexical[qid], passages[qid], articles[qid])
        ranks = {k:h.first_rank(v,q["relevant"]) for k,v in choices.items()}
        details.append({"id":qid, "kind":q["kind"], "rankings":choices, "ranks":ranks})
    summary = {}
    for kind in ("all", "literal", "paraphrase", "contrast"):
        rows = [r["ranks"] for r in details if kind == "all" or r["kind"] == kind]
        if not rows:
            continue
        summary[kind] = {"questions":len(rows), **{m:h.metrics([r[m] for r in rows]) for m in METHODS}}
        summary[kind]["vs"] = {
            m:{"gained":sum(r[m] != 1 and r["hybrid"] == 1 for r in rows),
               "lost":sum(r[m] == 1 and r["hybrid"] != 1 for r in rows)}
            for m in METHODS if m != "hybrid"}
    return {"summary":summary, "details":details}


def validate_original(original):
    baseline = json.loads((HERE / "results.json").read_text(encoding="utf-8"))
    for old, new in zip(baseline["details"], original["details"], strict=True):
        if old["id"] != new["id"] or any(
                old["rankings"][a] != new["rankings"][b]
                for a,b in (("bm25","bm25"), ("cosine","cosine"), ("hybrid","legacy"))):
            raise ValueError("Original retrieval rankings drifted")


def benchmark():
    data, chunks, bm25 = prepare()
    fresh = load_holdout(data)
    fresh_bm25 = lexical_holdout(data["pages"], fresh, chunks)
    batches = [data["queries"], fresh]
    name, passages = retrieve(chunks, batches, article=False)
    full_name, articles = retrieve(data["pages"], batches, article=True)
    original = evaluate(data["queries"], bm25, passages, articles)
    validate_original(original)
    holdout = evaluate(fresh, fresh_bm25, passages, articles)
    output = {"fixture_sha256": FIXTURE, "holdout_sha256": HOLDOUT, "model": h.MODEL,
              "model_digest":h.MODEL_DIGEST, "article_model":h.ARTICLE_MODEL,
              "article_model_digest":h.ARTICLE_DIGEST, "dimensions":h.DIMENSIONS,
              "database":"Qdrant local", "client":version("qdrant-client"),
              "collection":name, "article_collection":full_name,
              "pages":len(data["pages"]), "chunks":len(chunks), "depth":h.DEPTH, "rrf_k":h.RRF_K,
              "article_weight":h.ARTICLE_WEIGHT, "lexical_cap":h.LEXICAL_CAP,
              "sets":{"original":original,"holdout":holdout}}
    target = HERE / "revised-results.json"
    temp = target.with_suffix(".json.tmp")
    temp.write_text(json.dumps(output, separators=(",",":")) + "\n", encoding="utf-8", newline="\n")
    temp.replace(target)
    for label, result in output["sets"].items():
        print(label, json.dumps(result["summary"]["all"]))


if __name__ == "__main__":
    if len(sys.argv) != 1:
        raise SystemExit("Synthetic benchmark accepts no arguments.")
    benchmark()
