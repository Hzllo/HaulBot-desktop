"""Load the packaged GGUF embedding model without a model account or network."""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path


def main() -> None:
    backend = Path(sys.argv[1]).resolve()
    sys.dont_write_bytecode = True
    # Executed without -S so the Core runtime owns exactly one inference dependency set.
    from llama_cpp import Llama

    model = Llama(
        model_path=str(backend / "models/bge-small-zh-v1.5-f16.gguf"),
        embedding=True,
        n_gpu_layers=0,
        n_threads=2,
        n_ctx=512,
        verbose=False,
    )
    vector = model.create_embedding("物流运输")["data"][0]["embedding"]
    if len(vector) != 512 or not all(math.isfinite(value) for value in vector):
        raise RuntimeError("Bundled GGUF did not return 512 finite embedding dimensions")
    print(json.dumps({"embedding_dimension": len(vector)}))


if __name__ == "__main__":
    main()
