"""Numerical compatibility checks for Gensim's compiled embedding backend."""
from __future__ import annotations

import math

import gensim
from gensim.models import Word2Vec

CORRECTED_GENSIM_COMMIT = "ecf22c266f3b8930610114c149d8991ed14e2a16"


def validate_gensim_dot_backend() -> dict[str, str | bool]:
    """Reject Gensim builds that mis-handle a valid BLAS dot product of -1.0."""
    model = Word2Vec(vector_size=1, min_count=1, hs=1, negative=0, sg=1, workers=1, window=1)
    model.build_vocab([["a", "b"]])
    model.wv.vectors[:] = 0
    model.wv.vectors[:, 0] = 1
    model.syn1[:] = 0
    zero_score = float(model.score([["a", "b"]], total_sentences=1)[0])
    model.syn1[:, 0] = -1
    negative_score = float(model.score([["a", "b"]], total_sentences=1)[0])
    if not math.isfinite(zero_score) or not math.isfinite(negative_score) or negative_score >= zero_score:
        raise RuntimeError(
            "Gensim's compiled BLAS backend failed the dot=-1.0 numerical check. "
            "Do not train or use these embedding artifacts; install the corrected Gensim build "
            "pinned in pyproject.toml (upstream issue piskvorky/gensim#3665)."
        )
    return {
        "gensim_version": gensim.__version__,
        "source_revision": CORRECTED_GENSIM_COMMIT,
        "negative_one_dot_product": "passed",
    }
