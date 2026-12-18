"""Versioned analytical table definitions for Parquet and DuckDB."""
SCHEMA_VERSION = 1

# Each table is scoped to the dataset manifest unless a source fingerprint is recorded.
TABLES = {
    "books": "book_id VARCHAR, title VARCHAR, year INTEGER, split VARCHAR, source_url VARCHAR, source_sha256 VARCHAR, tokens BIGINT",
    "authors": "author_id VARCHAR, name VARCHAR, catalog_role VARCHAR",
    "book_authors": "book_id VARCHAR, author_id VARCHAR, role VARCHAR",
    "documents": "document_id VARCHAR, book_id VARCHAR, source_sha256 VARCHAR, status VARCHAR",
    "passages": "passage_id VARCHAR, document_id VARCHAR, book_id VARCHAR, text VARCHAR, original_start_byte BIGINT, original_end_byte BIGINT",
    "vocabulary": "term VARCHAR, term_type VARCHAR, original_form VARCHAR",
    "periods": "period VARCHAR, tokens BIGINT, books BIGINT",
    "corpus_statistics": "period VARCHAR, tokens BIGINT, books BIGINT",
    "word_frequencies": "period VARCHAR, term VARCHAR, raw_count BIGINT, books_containing BIGINT, eligible_tokens BIGINT, per_million DOUBLE",
    "document_frequencies": "document_id VARCHAR, book_id VARCHAR, term VARCHAR, raw_count BIGINT",
    "collocations": "source_fingerprint VARCHAR, period VARCHAR, target VARCHAR, context VARCHAR, window_tokens INTEGER, sentence_count BIGINT, target_sentence_count BIGINT, context_sentence_count BIGINT, cooccurrence_sentences BIGINT, left_pairs BIGINT, right_pairs BIGINT, books_containing BIGINT, pmi DOUBLE, positive_pmi DOUBLE, normalized_pmi DOUBLE, log_likelihood DOUBLE, passage_id VARCHAR, evidence_book_id VARCHAR, evidence_text VARCHAR, original_start_byte BIGINT, original_end_byte BIGINT",
    "embeddings": "model VARCHAR, period VARCHAR, term VARCHAR, vector FLOAT[], alignment_reference VARCHAR",
    "alignment_runs": "model VARCHAR, period VARCHAR, reference_period VARCHAR, anchor_count BIGINT, alignment_rmse DOUBLE, dataset_fingerprint VARCHAR",
    "semantic_neighbors": "model VARCHAR, period VARCHAR, target VARCHAR, neighbor VARCHAR, rank INTEGER, cosine_similarity DOUBLE, neighbor_count BIGINT",
    "semantic_drift": "model VARCHAR, target VARCHAR, from_period VARCHAR, to_period VARCHAR, cosine_displacement DOUBLE, neighbor_turnover DOUBLE, shared_neighbors BIGINT",
    "projection_points": "projection_id VARCHAR, method VARCHAR, period VARCHAR, term VARCHAR, x DOUBLE, y DOUBLE, is_target BOOLEAN",
    "context_clusters": "dataset_fingerprint VARCHAR, target VARCHAR, period VARCHAR, cluster_id VARCHAR, label VARCHAR, passage_id VARCHAR, count BIGINT, prevalence DOUBLE, annotation VARCHAR",
    "author_statistics": "author_id VARCHAR, period VARCHAR, books BIGINT, tokens BIGINT, vocabulary_size BIGINT, mean_mattr DOUBLE",
    "research_runs": "run_id VARCHAR, experiment_id VARCHAR, status VARCHAR, started_at VARCHAR, finished_at VARCHAR",
    "dataset_manifests": "dataset_fingerprint VARCHAR, schema_version INTEGER, profile VARCHAR, source VARCHAR, generated_at VARCHAR, table_name VARCHAR, row_count BIGINT, availability VARCHAR",
}

PARTITIONED = {"word_frequencies", "collocations", "embeddings", "semantic_neighbors", "projection_points", "context_clusters"}


def columns(table):
    return [(part.strip().split(" ", 1)[0], part.strip().split(" ", 1)[1])
            for part in TABLES[table].split(",")]
