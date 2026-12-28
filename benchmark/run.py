"""Run with python -B -m benchmark.run from the repository root."""
from contextlib import closing
from hashlib import sha256
from importlib.metadata import version
import json
from pathlib import Path
import subprocess
import sys

from . import hybrid as h

HERE = Path(__file__).resolve().parent
FIXTURE = "7bcaee0990d2db61a3089727332616bd33af1bf5c77f24228a96c1f088b72878"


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


def benchmark():
    from qdrant_client import QdrantClient

    data, chunks, bm25 = prepare()
    queries = data["queries"]
    h.check_model()
    with closing(QdrantClient(path=str(h.DB), check_compatibility=False)) as client:
        name, created = h.build_collection(client, chunks)
    # Exercise a real reopen on every run, including the first one.
    with closing(QdrantClient(path=str(h.DB), check_compatibility=False)) as client:
        h.verify_collection(client, name, chunks)
        vectors = h.embed([q["text"] for q in queries], query=True)
        cosine = {q["id"]: h.dense_pages(client, name, vector, chunks)
                  for q, vector in zip(queries, vectors, strict=True)}
    h.check_model()
    summary, details = h.evaluate(queries, bm25, cosine)
    output = {"fixture_sha256": FIXTURE, "model": h.MODEL, "model_digest": h.MODEL_DIGEST,
              "dimensions": h.DIMENSIONS, "database": "Qdrant local", "client": version("qdrant-client"),
              "collection": name, "pages": len(data["pages"]), "chunks": len(chunks),
              "depth": h.DEPTH, "rrf_k": h.RRF_K, "summary": summary, "details": details}
    target = HERE / "results.json"
    temp = target.with_suffix(".json.tmp")
    temp.write_text(json.dumps(output, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    temp.replace(target)
    print(json.dumps({"collection_created": created, "verified_points": len(chunks), "summary": summary}))


if __name__ == "__main__":
    if len(sys.argv) != 1:
        raise SystemExit("Synthetic benchmark accepts no arguments.")
    benchmark()
