.PHONY: setup rust-test rust-build corpus-inspect corpus-validate artifact-validate data-sample bibliographic-metadata data-full data-ingest-full statistics-full collocations-full collocations-index concordance-full preprocess export-parquet test test-data test-api train-sample train-full align-sample semantic-sample train-adaptive-sample semantic-adaptive-sample distributional-sample projections-sample analyze demo semantic-stability-sample semantic-split-half-sample semantic-alignment-sensitivity-sample semantic-balanced-resampling-sample semantic-held-out-documents-sample semantic-period-size-sample semeval-2020-data semeval-2020-sample dev dev-api lint build

UV_CACHE_DIR ?= $(CURDIR)/.cache/uv
CARGO_HOME ?= $(CURDIR)/.cache/cargo
RUSTDOC ?= $(shell rustup which rustdoc)

setup:
	pnpm install
	UV_CACHE_DIR=$(UV_CACHE_DIR) uv sync --locked

data-sample:
	python3 scripts/run_experiment.py pg19-starter --label "Build PG-19 starter" -- python3 scripts/build_starter.py $(STARTER_ARGS)

bibliographic-metadata:
	python3 scripts/enrich_pg19_metadata.py $(BIBLIOGRAPHIC_ARGS)

data-ingest-full:
	python3 scripts/ingest_pg19.py $(INGEST_ARGS)

statistics-full:
	UV_CACHE_DIR=$(UV_CACHE_DIR) uv run --locked python scripts/build_full_statistics.py $(STATISTICS_ARGS)

collocations-full:
	UV_CACHE_DIR=$(UV_CACHE_DIR) uv run --locked python research/collocations/build.py --target "$(COLLOCATION_TARGET)"

collocations-index:
	UV_CACHE_DIR=$(UV_CACHE_DIR) uv run --locked python research/collocations/build_index.py $(COLLOCATION_INDEX_ARGS)

concordance-full:
	UV_CACHE_DIR=$(UV_CACHE_DIR) uv run --locked python research/concordance/build.py $(CONCORDANCE_ARGS)

# Builds the full-corpus raw inventory, unigram statistics, sentence index, and
# checksum-bound embedding profile. Each stage checkpoints and refuses partial
# ingestion unless a stage's explicit partial-data option is supplied.
data-full:
	$(MAKE) data-ingest-full
	$(MAKE) statistics-full STATISTICS_ARGS="$(FULL_STATISTICS_ARGS)"
	$(MAKE) concordance-full CONCORDANCE_ARGS="$(FULL_CONCORDANCE_ARGS)"
	UV_CACHE_DIR=$(UV_CACHE_DIR) uv run --locked python scripts/build_embedding_profile.py --statistics data/processed/full-statistics
	@echo "Full-corpus statistics, concordance, and the embedding input profile are ready. Build the optional all-target index with collocations-index."

preprocess: data-sample

corpus-inspect:
	CARGO_HOME=$(CARGO_HOME) cargo run --locked --release -p lexicon-atlas-tokenizer -- corpus inspect --root data/raw/pg19

corpus-validate:
	CARGO_HOME=$(CARGO_HOME) cargo run --locked --release -p lexicon-atlas-tokenizer -- corpus validate --root data/raw/pg19 --manifest data/manifests/pg19-ingestion.json

artifact-validate:
	CARGO_HOME=$(CARGO_HOME) cargo run --locked --release -p lexicon-atlas-tokenizer -- artifacts validate --path data/processed/starter.json

export-parquet:
	UV_CACHE_DIR=$(UV_CACHE_DIR) uv run --locked python scripts/export_parquet.py

rust-build:
	CARGO_HOME=$(CARGO_HOME) cargo build --locked --release -p lexicon-atlas-tokenizer

rust-test:
	CARGO_HOME=$(CARGO_HOME) RUSTDOC=$(RUSTDOC) cargo test --locked -p lexicon-atlas-tokenizer

test-data:
	UV_CACHE_DIR=$(UV_CACHE_DIR) uv run python -m unittest discover -s tests

test-api:
	cd apps/api && GOCACHE=$(CURDIR)/.cache/go go test ./...

test: rust-test test-data test-api

train-sample:
	UV_CACHE_DIR=$(UV_CACHE_DIR) python3 scripts/run_experiment.py train-embeddings --label "Train period embedding models" -- uv run python research/embeddings/train.py

FULL_STATISTICS_ARGS ?= --batch-books 4 --sqlite-cache-mb 512
FULL_CONCORDANCE_ARGS ?= --sqlite-cache-mb 512
FULL_TRAINING_ARGS ?= --period-strategy adaptive --minimum-period-books 3 --minimum-period-tokens 150000 --dimensions 100 --epochs 3 --workers 1 --max-vocab-size 1000000 --resume

train-full: data-full
	LEXICON_TRAINING_DATASET=data/processed/full-embedding-profile.json LEXICON_MODEL_ROOT=data/models/pg19-full LEXICON_EMBEDDING_CORPUS_DIR=data/intermediate/embedding-sentences-full UV_CACHE_DIR=$(UV_CACHE_DIR) uv run --locked python research/embeddings/train.py $(FULL_TRAINING_ARGS)

align-sample:
	UV_CACHE_DIR=$(UV_CACHE_DIR) python3 scripts/run_experiment.py align-skipgram --label "Align Word2Vec skip-gram" -- uv run python research/alignment/align.py

semantic-sample:
	@for model in word2vec-skipgram word2vec-cbow fasttext-skipgram; do UV_CACHE_DIR=$(UV_CACHE_DIR) python3 scripts/run_experiment.py align-$$model --label "Align $$model" -- uv run python research/alignment/align.py --model $$model || exit 1; done
	UV_CACHE_DIR=$(UV_CACHE_DIR) python3 scripts/run_experiment.py semantic-atlas --label "Compute semantic atlas" -- uv run python research/semantic_change/compute.py --model word2vec-skipgram

train-adaptive-sample:
	LEXICON_MODEL_ROOT=data/models/pg19-adaptive-starter LEXICON_EMBEDDING_CORPUS_DIR=data/intermediate/embedding-sentences-adaptive UV_CACHE_DIR=$(UV_CACHE_DIR) uv run python research/embeddings/train.py --period-strategy adaptive --minimum-period-books 3 --minimum-period-tokens 150000

semantic-adaptive-sample:
	@for model in word2vec-skipgram word2vec-cbow fasttext-skipgram; do LEXICON_MODEL_ROOT=data/models/pg19-adaptive-starter UV_CACHE_DIR=$(UV_CACHE_DIR) python3 scripts/run_experiment.py align-adaptive-$$model --label "Align adaptive $$model" -- uv run python research/alignment/align.py --model $$model || exit 1; done
	LEXICON_MODEL_ROOT=data/models/pg19-adaptive-starter LEXICON_SEMANTIC_ATLAS_OUT=data/processed/semantic-atlas-adaptive.json UV_CACHE_DIR=$(UV_CACHE_DIR) python3 scripts/run_experiment.py semantic-adaptive-atlas --label "Compute adaptive semantic atlas" -- uv run python research/semantic_change/compute.py --model word2vec-skipgram

distributional-sample:
	UV_CACHE_DIR=$(UV_CACHE_DIR) python3 scripts/run_experiment.py distributional-atlas --label "Compute PPMI context distributions" -- uv run python research/semantic_change/distributional.py

projections-sample:
	UV_CACHE_DIR=$(UV_CACHE_DIR) python3 scripts/run_experiment.py shared-projections --label "Build shared semantic projections" -- uv run python research/projections/build.py

analyze: train-sample semantic-sample distributional-sample

demo: data-sample build
	@echo "Starter data and web build are ready. Run 'make dev' to open the dashboard."

semantic-stability-sample:
	UV_CACHE_DIR=$(UV_CACHE_DIR) python3 scripts/run_experiment.py seed-stability --label "Measure training seed sensitivity" -- uv run python research/evaluation/seed_stability.py

semantic-split-half-sample:
	UV_CACHE_DIR=$(UV_CACHE_DIR) python3 scripts/run_experiment.py split-half-stability --label "Measure split-half corpus stability" -- uv run python research/evaluation/split_half.py

semantic-alignment-sensitivity-sample:
	UV_CACHE_DIR=$(UV_CACHE_DIR) python3 scripts/run_experiment.py alignment-sensitivity --label "Measure alignment anchor sensitivity" -- uv run python research/evaluation/alignment_sensitivity.py

semantic-balanced-resampling-sample:
	UV_CACHE_DIR=$(UV_CACHE_DIR) python3 scripts/run_experiment.py balanced-resampling --label "Measure balanced book resampling" -- uv run python research/evaluation/balanced_resampling.py

semantic-held-out-documents-sample:
	UV_CACHE_DIR=$(UV_CACHE_DIR) python3 scripts/run_experiment.py held-out-documents --label "Measure held-out book sensitivity" -- uv run python research/evaluation/held_out_documents.py

semantic-period-size-sample:
	UV_CACHE_DIR=$(UV_CACHE_DIR) python3 scripts/run_experiment.py period-size-sensitivity --label "Measure semantic period-size sensitivity" -- uv run python research/evaluation/period_size_sensitivity.py

semeval-2020-data:
	python3 scripts/download_semeval_2020.py

semeval-2020-sample:
	UV_CACHE_DIR=$(UV_CACHE_DIR) python3 scripts/run_experiment.py semeval-2020-english --label "Evaluate on SemEval-2020 Task 1 English" -- uv run python research/evaluation/semeval_2020.py

dev:
	LEXICON_DATA_DIR=$(CURDIR)/data pnpm dev

dev-api:
	cd apps/api && GOCACHE=$(CURDIR)/.cache/go go run .

lint:
	pnpm lint

build:
	pnpm build

# Run a trusted, versioned pipeline preset. Override PIPELINE_CONFIG to select another.
PIPELINE_CONFIG ?= configs/starter.toml
.PHONY: pipeline pipeline-check
pipeline:
	python3 scripts/run_pipeline.py "$(PIPELINE_CONFIG)"

pipeline-check:
	python3 scripts/run_pipeline.py "$(PIPELINE_CONFIG)" --dry-run

# Pass a research command and its options through RESEARCH_ARGS.
.PHONY: research-cli
research-cli:
	uv run python -m research.cli $(RESEARCH_ARGS)
