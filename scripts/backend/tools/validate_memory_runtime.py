"""Load the packaged native core and shared GGUF without a model account or network."""

from __future__ import annotations

import importlib
import json
import math
import sys
from pathlib import Path


def main() -> None:
    backend = Path(sys.argv[1]).resolve()
    sys.dont_write_bytecode = True
    if len(sys.argv) > 2 and sys.argv[2] == "embedding":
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
            raise RuntimeError("Shared GGUF did not return 512 finite embedding dimensions")
        print(json.dumps({"embedding_dimension": len(vector)}))
        return
    sys.path.insert(0, str(backend / "memory/site-packages"))
    ov = importlib.import_module("openviking")
    engine = importlib.import_module("openviking.storage.vectordb.engine")
    if engine.ENGINE_VARIANT == "unavailable":
        raise RuntimeError("OpenViking native vector engine is unavailable")
    ragfs = importlib.import_module("openviking.pyagfs")
    ragfs._load_rust_module()

    if not str(Path(ov.__file__).resolve()).startswith(str(backend / "memory/site-packages")):
        raise RuntimeError("OpenViking loaded from outside the isolated runtime")
    print(json.dumps({"openviking": "0.5.7", "ragfs_module": ragfs.__name__, "vector_engine": engine.ENGINE_VARIANT}))


if __name__ == "__main__":
    main()
