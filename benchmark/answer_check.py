"""Offline, extractive answer checks for synthetic retrieval candidates."""

from hashlib import sha256
import math
from pathlib import Path

MODEL_DIR = Path(__file__).resolve().parent / ".models" / "roberta-base-squad2"
MODEL_SHA = "b573474247f705a1d0bd21997e690d8b7f8bc4379066fc11498bcdd08f735b6b"
TOKENIZER_SHA = "2bb1a22cfbe25b8e5a232b7fc4d7fc5073923b45724a5f813b00811bb6620f66"
MAX_ANSWER = 64


def checked_file(name, expected):
    path = MODEL_DIR / name
    if not path.is_file() or sha256(path.read_bytes()).hexdigest() != expected:
        raise RuntimeError(f"Missing or changed local QA dependency {name}")
    return path


def extract(start, end, sequence, offsets, text):
    """Score only contiguous source spans and compare to the null answer at CLS."""
    if not (len(start) == len(end) == len(sequence) == len(offsets)
            and sequence[0] is None and all(math.isfinite(v) for v in (*start, *end))):
        raise ValueError("Invalid QA output")
    tokens = [i for i, tag in enumerate(sequence) if tag == 1]
    if not tokens or tokens != list(range(tokens[0], tokens[-1]+1)):
        raise ValueError("Missing or discontinuous source passage")
    score, i, j = max((start[i]+end[j], i, j) for i in tokens
                      for j in range(i, min(i+MAX_ANSWER, tokens[-1]+1)))
    left, right = offsets[i][0], offsets[j][1]
    if not 0 <= left < right <= len(text) or not text[left:right].strip():
        raise ValueError("Empty or invalid span")
    return {"start":left, "end":right, "margin":round(float(score-start[0]-end[0]), 5)}


class Reader:
    def __init__(self):
        import onnxruntime as ort
        from tokenizers import Tokenizer

        settings = ort.SessionOptions()
        settings.intra_op_num_threads = 3
        settings.inter_op_num_threads = 1
        self.reader = ort.InferenceSession(str(checked_file("model_int8.onnx", MODEL_SHA)),
                                           sess_options=settings, providers=["CPUExecutionProvider"])
        self.tokenizer = Tokenizer.from_file(str(checked_file("tokenizer.json", TOKENIZER_SHA)))
        self.tokenizer.no_padding()
        self.tokenizer.no_truncation()

    def read(self, question, passage):
        import numpy as np

        encoded = self.tokenizer.encode(question, passage)
        if len(encoded.ids) > 512:
            raise ValueError("QA context too long, split before verification")
        inputs = {"input_ids":np.asarray([encoded.ids], dtype=np.int64),
                  "attention_mask":np.asarray([encoded.attention_mask], dtype=np.int64)}
        start, end = self.reader.run(["start_logits", "end_logits"], inputs)
        return extract(start[0].tolist(), end[0].tolist(), encoded.sequence_ids,
                       encoded.offsets, passage)


def run_extractor():
    """Standalone diagnostic. Never substitutes an extracted substring for a verified procedure."""
    import sys
    from .verify_run import ROOT, cases, save, ev, FRESH, BASE

    ev.require(len(sys.argv) == 1, "Only the pinned benchmark is supported")
    pages, _, rows = cases()
    chunks, _ = ev.lexical(pages, [])
    reader = Reader()
    result = {}
    for key, (_, q, methods) in sorted(rows.items()):
        spans = []
        for i in methods["sections"]["passages"]:
            text = chunks[i]["text"]
            spans.append(dict(reader.read(q["text"], text), chunk=i))
        result[key] = spans
    save(ROOT / "extractive-scores.json", {"fixtures":[BASE, FRESH], "model":MODEL_SHA,
                                          "tokenizer":TOKENIZER_SHA, "spans":result})


if __name__ == "__main__":
    run_extractor()
