# Embedding training

`research/embeddings/train.py` builds one sentence-per-line corpus for each observed publication century from the raw starter texts. The input is streamed through Gensim `LineSentence`; complete books do not need to be resident in memory. Each period trains Word2Vec skip-gram with negative sampling, Word2Vec CBOW, and FastText skip-gram.

The default run uses 100 dimensions, a five-token context window, minimum count 5, five negative samples, subsampling 0.001, five epochs, one worker, seed 17, and a FastText character n-gram bucket of 200,000. Every setting is exposed as a CLI option. One worker is the deterministic reference setting documented by Gensim; different runtimes and numerical libraries can still affect results. The project pins commit `ecf22c266f3b8930610114c149d8991ed14e2a16` from the `ska2704/gensim` fork, which corrects the negative-one BLAS dot-product behavior described in [Gensim issue #3665](https://github.com/piskvorky/gensim/issues/3665). This is a fork commit, not an upstream release. Every train, align, semantic, and seed-sensitivity run checks that the compiled backend preserves a valid dot product of -1.0; the training manifest records the Gensim version and source revision.

```sh
uv sync --locked
make train-sample
```

Gensim model files, sentence corpora, and the training manifest are written under ignored `data/` paths. Model artifacts are not committed. The documented model workflow uses the real-data starter profile and does not process the full corpus.
