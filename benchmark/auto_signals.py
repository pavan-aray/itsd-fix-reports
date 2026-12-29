"""Local inference on pinned synthetic fixtures only. No stored reviewer decisions."""

from collections import Counter
from contextlib import closing
from hashlib import sha256
import json
import math
import re
import sys

from . import hybrid as h
from .long_eval import CALIBRATION, ROOT, fixtures, lexical, require
from .verify_run import FRESH, pinned, save

NEW = "831989b393120a07aab905015771272837bb1d1508cb459d70a386961abd086d"
TRANSFER = "896245798586dbae983c57ae931bf4d18a4ae966e359fb5628c66eb63dd9ebba"
CONDITIONS = "b60f141d0fe8794ea619c2559e629aa9b6edb132c85b8e50e1ed579541ebd1c4"
CHECK = "dbfaca1f3e3b8ac27176478f2a897b2bf83bb517187e63da9a1b73075e1b608d"
# Evaluate earlier sets on their original corpus, then add one batch at a time.
BATCHES = {
    "new": ("auto-holdout.json", NEW, 6),
    "transfer": ("auto-transfer.json", TRANSFER, 4),
    "conditions": ("auto-conditions.json", CONDITIONS, 6),
    "check": ("auto-check.json", CHECK, 0),
}
DATASETS = ("prior", *BATCHES)
MODELS = ROOT / ".models" / "qnli-electra"
DIGESTS = {
    "tokenizer.json":"d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66",
    "model_quint8_avx2.onnx":"06b08fd2c1eaca66567ce68a9086f40e8784f5bc77de113ac90aa89e24f0ea16",
    "msmarco.onnx":"c80a8b34256ea453093d612e3ac48d3d965a0c0a48c7906709af8b8e28461bf9",
}


def corpus(dataset):
    """Questions are sorted by text hash. Neither order nor IDs are scoring inputs."""
    pages, original = fixtures()
    prior = [q for q in original if q["source"] not in CALIBRATION]
    prior.extend(pinned("verification-holdout.json", FRESH)["queries"])
    require(len(prior) == 180, "Wrong prior set")
    if dataset == "prior":
        queries = prior
    else:
        require(dataset in DATASETS, "Unknown dataset")
        for name, (filename, digest, page_count) in BATCHES.items():
            fresh = pinned(filename, digest)
            if name == dataset:
                break
            pages.extend(fresh["pages"])
            prior.extend(fresh["queries"])
        kinds = ("direct","contrast","compound","paraphrase","near","partial")
        added = fresh.get("pages", [])
        targets = added
        if dataset == "check":
            # Independently written questions on the same six articles.
            targets = pages[-BATCHES["conditions"][2]:]
            kinds = ("direct","paraphrase","near","partial")
        require(len(added) == page_count and Counter((q["source"],q["kind"]) for q in fresh["queries"])
                == Counter((p["id"], k) for p in targets for k in kinds), "Unbalanced holdout")
        pages.extend(added)
        queries = fresh["queries"]
        combined = prior + queries
        require(len({q["id"] for q in combined}) ==
                len({" ".join(re.findall(r"\w+",q["text"].lower())) for q in combined}) == len(combined),
                "Duplicate ID or reused question")
    require(len({p["id"] for p in pages}) == len(pages), "Duplicate source page")
    chunks, _ = lexical(pages, [])
    require(Counter(c["id"] for c in chunks) == Counter({p["id"]:5 for p in pages}), "Unexpected split")
    for q in queries:
        if q["kind"] in ("near","outside","partial"):
            require(q["section"] is None and q["evidence"] is None, "Unsupported label has answer")
            continue
        section = q["section"]
        require(type(section) is int and 1 <= section <= 5, "Invalid target")
        target = [c["text"] for c in chunks if c["id"] == q["source"]][section-1]
        for key in (("evidence","second_evidence") if q["kind"]=="compound" else ("evidence",)):
            require(q[key] and q[key] in target and sum(c["text"].count(q[key]) for c in chunks)==1,
                    "Ambiguous reference evidence " + q["id"])
    return chunks, sorted(queries,key=lambda q:sha256(q["text"].encode()).digest())


def identity(chunks, texts):
    return sha256(json.dumps([chunks,texts,DIGESTS,h.ARTICLE_DIGEST],sort_keys=True).encode()).hexdigest()


class LocalModels:
    def __init__(self):
        import onnxruntime as ort
        from tokenizers import Tokenizer
        for name,digest in DIGESTS.items():
            require(sha256((MODELS/name).read_bytes()).hexdigest() == digest, "Wrong dependency " + name)
        self.tok = Tokenizer.from_file(str(MODELS/"tokenizer.json"))
        self.tok.no_padding()
        self.tok.no_truncation()
        cfg = ort.SessionOptions()
        cfg.intra_op_num_threads = 3
        cfg.inter_op_num_threads = 1
        self.models = [ort.InferenceSession(str(MODELS/f), sess_options=cfg, providers=["CPUExecutionProvider"])
                       for f in ("msmarco.onnx","model_quint8_avx2.onnx")]

    def score(self, text, passage, *, entailment=False):
        import numpy as np
        encoded = self.tok.encode(text, passage)
        require(0 < len(encoded.ids) <= 512, "Passage out of bounds")
        inputs = {key:np.array([values],dtype=np.int64) for key,values in
                  (("input_ids",encoded.ids),("attention_mask",encoded.attention_mask),
                   ("token_type_ids",encoded.type_ids))}
        value = self.models[int(entailment)].run(["logits"], inputs)[0].item()
        require(math.isfinite(value), "Invalid model response")
        return round(value,5)


def dense(chunks, texts):
    from qdrant_client import QdrantClient
    h.check_model(article=True)
    docs = [{"id":c["id"],"title":c["title"],"body":c["heading"]+"\n"+c["text"]} for c in chunks]
    outputs = []
    with closing(QdrantClient(path=str(h.DB), check_compatibility=False)) as db:
        name,_ = h.build_collection(db,docs,article=True,cache_path=h.DB / "sections.sqlite3")
        vectors = h.embed(texts,query=True,article=True)
        for v in vectors:
            hits = db.query_points(name, query=v, limit=len(chunks), with_payload=False).points
            require(sorted(p.id for p in hits) == list(range(len(chunks))) and
                    all(math.isfinite(p.score) for p in hits), "Incomplete section scoring")
            order = sorted(hits, key=lambda p:(-p.score, chunks[p.id]["id"], p.id))
            candidates = {}
            for hit in order:
                key = chunks[hit.id]["id"]
                if len(candidates) < 2 or key in candidates:
                    candidates.setdefault(key,[]).append([hit.id, round(hit.score,8)])
            outputs.append([hits[:3] for hits in candidates.values()])
    return outputs


def focus(text):
    """Separate the requested operation from a rejected alternative or a second task."""
    contrast = re.split(r"\b(?:instead of|rather than|as opposed to)\b",text,flags=re.I)
    if len(contrast)>1 and len(contrast[0].split())>=4:
        return "contrast",contrast[0].rstrip(", ?")+"?"
    parts = re.split(r"\band\b|\?\s+",text,flags=re.I)
    if len(parts)>1 and len(parts[-1].split())>=5 and "." not in parts[-1]:
        return "additional", parts[-1].strip()
    return "", ""


def probes_for(chunks,texts,rankings):
    """Score a focused probe against the same two complete sets of section vectors."""
    from qdrant_client import QdrantClient
    probes = [(i,focus(q)[1]) for i,q in enumerate(texts) if focus(q)[0]]
    result = [None]*len(rankings)
    if not probes:
        return result
    h.check_model(article=True)
    docs = [{"id":c["id"],"title":c["title"],"body":c["heading"]+"\n"+c["text"]} for c in chunks]
    with closing(QdrantClient(path=str(h.DB),check_compatibility=False)) as db:
        name,_ = h.build_collection(db,docs,article=True,cache_path=h.DB / "sections.sqlite3")
        vectors = h.embed([q for _,q in probes],query=True,article=True)
        for (i,_),v in zip(probes,vectors,strict=True):
            scores = h.dense_scores(db,name,v,docs)
            result[i] = [round(scores[chunks[group[0][0]]["id"]],8) for group in rankings[i]]
    return result


def infer(chunks, texts, models):
    rankings = dense(chunks,texts)
    print("Ranked",len(texts),"questions. Running local cross-encoders.", flush=True)
    for j,(query,pair) in enumerate(zip(texts,rankings,strict=True)):
        for candidate in pair:
            for hit in candidate:
                hit.append(models.score(query,chunks[hit[0]]["text"]))
            primary = max(candidate, key=lambda x:x[1]+0.018*x[2])
            primary.append(models.score(query,chunks[primary[0]]["text"],entailment=True))
        if (j+1)%30 == 0:
            print(j+1,"questions checked",flush=True)
    return {"identity":identity(chunks,texts),"features":rankings,
            "probes":probes_for(chunks,texts,rankings)}


def cache(dataset):
    return ROOT / f"auto-{dataset}-signals.json"


def generate(dataset, models):
    chunks, queries = corpus(dataset)
    texts = [q["text"] for q in queries]
    save(cache(dataset),infer(chunks,texts,models))


if __name__ == "__main__":
    require(len(sys.argv)==2 and sys.argv[1] in DATASETS, "Choose one of " + ", ".join(DATASETS))
    generate(sys.argv[1],LocalModels())
