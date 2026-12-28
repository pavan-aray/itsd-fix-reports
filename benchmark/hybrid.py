"""Offline article ranking for the synthetic benchmark. No connector bindings."""

from collections import Counter
from contextlib import closing
from hashlib import sha256
from http.client import HTTPConnection
import json
import math
from pathlib import Path

MODEL = "nomic-embed-text:latest"
MODEL_DIGEST = "0a109f422b47e3a30ba2b10eca18548e944e8a23073ee3f3e947efcf3c45e59f"
DIMENSIONS = 768
DEPTH = 10
RRF_K = 60
BATCH = 12
DB = Path(__file__).resolve().parent / ".qdrant"


def local_request(route, payload=None):
    """Use loopback directly, with no proxy, redirects, model pull or cloud fallback."""
    body = None if payload is None else json.dumps(payload).encode("utf-8")
    with closing(HTTPConnection("127.0.0.1", 11434, timeout=90)) as connection:
        connection.request("GET" if body is None else "POST", route, body,
                           {"Content-Type": "application/json"})
        response = connection.getresponse()
        if response.status != 200:
            raise RuntimeError(f"Local model service failed with HTTP {response.status}")
        return json.loads(response.read())


def check_model():
    models = local_request("/api/tags")["models"]
    if not any(m["name"] == MODEL and m["digest"] == MODEL_DIGEST for m in models):
        raise RuntimeError("The pinned local embedding model is missing or changed.")


def check_vector(v):
    if (len(v) != DIMENSIONS or
            not all(type(x) in (int, float) and math.isfinite(x) for x in v) or
            not 0 < math.hypot(*v) < math.inf):
        raise ValueError("Malformed embedding")


def embed(texts, *, query):
    prefix = "search_query: " if query else "search_document: "
    vectors = []
    for offset in range(0, len(texts), BATCH):
        batch = [prefix + t for t in texts[offset:offset + BATCH]]
        answer = local_request("/api/embed", {"model": MODEL, "input": batch, "truncate": False,
                                               "keep_alive": "2m"})
        result = answer["embeddings"]
        if answer["model"] != MODEL or len(result) != len(batch):
            raise ValueError("Incomplete or unexpected embedding response")
        for vector in result:
            check_vector(vector)
        vectors.extend(result)
    return vectors


def corpus_id(chunks):
    # A changed encoder, format or set of chunks gets a separate collection.
    identity = json.dumps(["synthetic-v1", MODEL_DIGEST, DIMENSIONS, chunks], sort_keys=True)
    return "synthetic_" + sha256(identity.encode()).hexdigest()[:32]


def verify_collection(client, name, chunks):
    from qdrant_client import models

    config = client.get_collection(name).config.params.vectors
    if (config.size != DIMENSIONS or config.distance != models.Distance.COSINE or
            client.count(name, exact=True).count != len(chunks)):
        raise RuntimeError("Incomplete or incompatible vector collection")
    points, more = client.scroll(name, limit=len(chunks), with_payload=True, with_vectors=True)
    if more is not None or sorted(p.id for p in points) != list(range(len(chunks))):
        raise RuntimeError("Unexpected point IDs")
    for point in points:
        if point.payload != {"page": chunks[point.id]["id"]}:
            raise RuntimeError("Unexpected article mapping")
        check_vector(point.vector)


def build_collection(client, chunks):
    from qdrant_client import models

    name = corpus_id(chunks)
    if client.collection_exists(name):
        verify_collection(client, name, chunks)
        return name, False
    texts = ["\n".join((c["title"], c["heading"], c["text"])) for c in chunks]
    vectors = embed(texts, query=False)
    config = models.VectorParams(size=DIMENSIONS, distance=models.Distance.COSINE)
    client.create_collection(name, vectors_config=config)
    points = [models.PointStruct(id=i, vector=v, payload={"page": chunks[i]["id"]})
              for i, v in enumerate(vectors)]
    client.upsert(name, points=points, wait=True)
    verify_collection(client, name, chunks)
    return name, True


def dense_pages(client, name, vector, chunks):
    """Exact cosine over the small test corpus, best passage per article."""
    check_vector(vector)
    # Qdrant local evaluates every point. No approximate search settings apply.
    hits = client.query_points(name, query=vector, limit=len(chunks), with_payload=True).points
    if len(hits) != len(chunks) or any(not math.isfinite(p.score) for p in hits):
        raise RuntimeError("Incomplete cosine results")
    ordered = sorted(hits, key=lambda p: (-p.score, p.payload["page"], p.id))
    return list(dict.fromkeys(p.payload["page"] for p in ordered))[:DEPTH]


def fuse(lexical, dense):
    """Equal-weight reciprocal rank fusion. Missing results contribute zero."""
    scores = Counter()
    for ranking in (lexical, dense):
        for rank, page in enumerate(dict.fromkeys(ranking[:DEPTH]), start=1):
            scores[page] += 1.0 / (RRF_K + rank)
    return sorted(scores, key=lambda p: (-scores[p], p))[:DEPTH]


def first_rank(ranking, relevant):
    return next((i for i, p in enumerate(ranking[:DEPTH], 1) if p in relevant), None)


def metrics(ranks):
    if not ranks:
        raise ValueError("No queries to evaluate")
    return {"top1": ranks.count(1), "top3": sum(r is not None and r <= 3 for r in ranks),
            "top10": sum(r is not None for r in ranks),
            "mrr10": round(sum(1 / r for r in ranks if r is not None) / len(ranks), 4)}


def evaluate(queries, lexical, dense):
    details = []
    for q in queries:
        qid = q["id"]
        choices = {"bm25": lexical[qid], "cosine": dense[qid],
                   "hybrid": fuse(lexical[qid], dense[qid])}
        details.append({"id": qid, "kind": q["kind"], "rankings": choices,
                        "ranks": {k: first_rank(v, q["relevant"]) for k, v in choices.items()}})
    summary = {}
    for kind in ("all", "literal", "paraphrase", "contrast"):
        rows = [row["ranks"] for row in details if kind == "all" or row["kind"] == kind]
        if not rows:
            continue
        summary[kind] = {"questions": len(rows),
                         **{k: metrics([r[k] for r in rows]) for k in ("bm25", "cosine", "hybrid")},
                         "gained_top1": sum(r["hybrid"] == 1 and r["bm25"] != 1 for r in rows),
                         "lost_top1": sum(r["hybrid"] != 1 and r["bm25"] == 1 for r in rows)}
    return summary, details
