"""Explicit optional setup. Only pinned public model files are requested."""

from hashlib import sha256
import sys
from urllib.request import urlopen

from .auto_signals import DIGESTS, MODELS, require

BASE = "https://huggingface.co/cross-encoder/"
ELECTRA = "qnli-electra-base/resolve/c7dea87c98b2269a935686c31336e97e837cbbeb/"
MINILM = "ms-marco-MiniLM-L-6-v2/resolve/233902d25c440f23af6f7d6e94d2946bac0bee0a/"
FILES = {
    "tokenizer.json":(ELECTRA+"tokenizer.json",711396),
    "model_quint8_avx2.onnx":(ELECTRA+"onnx/model_quint8_avx2.onnx",110780501),
    "msmarco.onnx":(MINILM+"onnx/model_quint8_avx2.onnx",23200716),
}


def main():
    require(len(sys.argv) == 1, "This installer accepts no arguments")
    MODELS.mkdir(parents=True,exist_ok=True)
    for local, (remote, size) in FILES.items():
        target = MODELS / local
        if target.exists():
            require(sha256(target.read_bytes()).hexdigest() == DIGESTS[local],
                    "Different local file, refusing to overwrite " + local)
            continue
        with urlopen(BASE+remote,timeout=120) as response:
            payload = response.read(size+1)
        require(len(payload) == size and sha256(payload).hexdigest() == DIGESTS[local],
                "Unrecognized package " + local)
        with target.open("xb") as output:
            output.write(payload)
    print("Verified tokenizer and both local models.")


if __name__ == "__main__":
    main()
