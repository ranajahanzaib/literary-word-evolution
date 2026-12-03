import unittest
from collections import Counter
import hashlib
import json
import sys
import tempfile
import gzip
from pathlib import Path
from unittest.mock import patch

from scripts.build_starter import ROOT, TOKEN_COUNT_CACHE_SCHEMA, TOKEN_COUNT_PIPELINE, book_frequency_statistics, build_concordance_index, cached_rust_counts, clean_source_text, clean_source_text_with_offset, concordance_sentence_spans, dataset_fingerprint, moving_average_type_token_ratio, ngrams, per_million, record_download, sentence_spans, sentences, source_byte_offsets, tokenize
from scripts.enrich_pg19_metadata import author_entries, main as enrich_pg19_metadata


class StarterAnalysisTests(unittest.TestCase):
    def test_dataset_fingerprint_covers_selection_and_exact_source_documents(self):
        books = [
            {"id": "2", "year": 1800, "split": "train", "sha256": "b"},
            {"id": "1", "year": 1700, "split": "validation", "sha256": "a"},
        ]
        baseline = dataset_fingerprint("metadata", 5, books)
        self.assertEqual(dataset_fingerprint("metadata", 5, list(reversed(books))), baseline)
        self.assertNotEqual(dataset_fingerprint("metadata", 3, books), baseline)
        self.assertNotEqual(dataset_fingerprint("different-metadata", 5, books), baseline)
        changed = [*books, {"id": "3", "year": 1801, "split": "test", "sha256": "c"}]
        self.assertNotEqual(dataset_fingerprint("metadata", 5, changed), baseline)

    def test_mattr_uses_equal_length_windows_and_full_short_documents(self):
        self.assertEqual(moving_average_type_token_ratio(["a", "a", "b"]), 2 / 3)
        self.assertEqual(moving_average_type_token_ratio(["a"] * 1100, window=1000, stride=100), 0.001)

    def test_catalog_author_roles_are_preserved_and_have_stable_ids(self):
        entries = author_entries("Chaucer, Geoffrey, 1343?-1400; Purves, David Laing, 1838-1873 [Editor]; Shakespeare, William [Dubious author]")
        self.assertEqual([entry["role"] for entry in entries], ["author", "editor", "dubious_author"])
        self.assertEqual(entries[0]["id"], author_entries("Chaucer, Geoffrey, 1343?-1400")[0]["id"])
        self.assertEqual(entries[0]["id"], author_entries("Chaucer, Geoffrey, 1343?-1401")[0]["id"])

    def test_catalog_join_preserves_roles_dates_and_unmatched_ids(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            metadata = root / "metadata.csv"
            metadata.write_text("1,Sample,1600,https://www.gutenberg.org/ebooks/1\n2,Missing,1700,https://www.gutenberg.org/ebooks/2\n", encoding="utf-8")
            catalog = root / "catalog.csv.gz"
            with gzip.open(catalog, "wt", encoding="utf-8", newline="") as output:
                output.write('Text#,Type,Issued,Title,Language,Authors,Subjects,LoCC,Bookshelves\n')
                output.write('1,Text,2001-02-03,Sample,en,"Writer, Ada, 1800-1870; Editor, Bea [Editor]",History,PR,Classics\n')
            catalog.with_suffix(catalog.suffix + ".source.json").write_text(json.dumps({"source_url": "https://example.test/catalog.csv.gz"}), encoding="utf-8")
            result = root / "bibliographic.json"
            with patch.object(sys, "argv", ["enrich_pg19_metadata.py", "--metadata", str(metadata), "--catalog", str(catalog), "--output", str(result)]):
                enrich_pg19_metadata()
            artifact = json.loads(result.read_text(encoding="utf-8"))
        self.assertEqual(artifact["matched_record_count"], 1)
        self.assertEqual(artifact["unmatched_pg19_ids"], ["2"])
        self.assertEqual(artifact["records"][0]["gutenberg_issued"], "2001-02-03")
        self.assertEqual([entry["role"] for entry in artifact["records"][0]["author_entries"]], ["author", "editor"])

    def test_matching_token_count_cache_is_reused_without_invoking_rust(self):
        raw = b"source revision one"
        source_document = ({"id": "123"}, Path("123.txt"), raw, "unused text")
        with tempfile.TemporaryDirectory() as directory:
            cache_dir = Path(directory)
            entry = {
                "schema_version": TOKEN_COUNT_CACHE_SCHEMA,
                "pipeline": TOKEN_COUNT_PIPELINE,
                "source_sha256": hashlib.sha256(raw).hexdigest(),
                "token_count": 3,
                "counts": {"history": 3},
            }
            (cache_dir / "123.json").write_text(json.dumps(entry), encoding="utf-8")
            counts, misses = cached_rust_counts([source_document], Path("missing-lexicon"), cache_dir)
        self.assertEqual(counts, [Counter({"history": 3})])
        self.assertEqual(misses, 0)

    def test_source_revision_invalidates_cached_token_counts(self):
        raw = b"changed source revision"
        source_document = ({"id": "123"}, Path("123.txt"), raw, "new text")
        with tempfile.TemporaryDirectory() as directory:
            cache_dir = Path(directory) / "cache"
            cache_dir.mkdir()
            cache_file = cache_dir / "123.json"
            cache_file.write_text(json.dumps({
                "schema_version": TOKEN_COUNT_CACHE_SCHEMA,
                "pipeline": TOKEN_COUNT_PIPELINE,
                "source_sha256": "old-source-hash",
                "token_count": 3,
                "counts": {"stale": 3},
            }), encoding="utf-8")
            fake_lexer = Path(directory) / "fake-lexer"
            fake_lexer.write_text(
                f"#!{sys.executable}\nimport json, sys\n"
                "docs=json.load(sys.stdin)\n"
                "print(json.dumps([{'token_count': 1, 'counts': {'new': 1}} for _ in docs]))\n",
                encoding="utf-8",
            )
            fake_lexer.chmod(fake_lexer.stat().st_mode | 0o111)
            counts, misses = cached_rust_counts([source_document], fake_lexer, cache_dir)
            refreshed = json.loads(cache_file.read_text(encoding="utf-8"))
        self.assertEqual(counts, [Counter({"new": 1})])
        self.assertEqual(misses, 1)
        self.assertEqual(refreshed["source_sha256"], hashlib.sha256(raw).hexdigest())

    def test_download_manifest_preserves_append_only_attempt_history(self):
        with tempfile.TemporaryDirectory() as directory:
            manifest_path = Path(directory) / "downloads.json"
            destination = ROOT / "data/raw/pg19/train/123.txt"
            record_download(destination, "https://example.test/123.txt", {"status": "failed"}, manifest_path)
            record_download(destination, "https://example.test/123.txt", {"status": "downloaded"}, manifest_path)
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        self.assertEqual([entry["status"] for entry in manifest["attempt_history"]], ["failed", "downloaded"])
        self.assertEqual(manifest["objects"]["data/raw/pg19/train/123.txt"]["status"], "downloaded")

    def test_tokenizer_keeps_apostrophes_and_hyphens_and_casefolds(self):
        self.assertEqual(tokenize("The ſea-side author's book"), ["the", "sea-side", "author's", "book"])

    def test_tokenizer_excludes_pg19_placeholder_tokens(self):
        self.assertEqual(tokenize("love <offensive_placeholder> and care"), ["love", "and", "care"])

    def test_gutenberg_license_framing_is_removed_from_analysis_view(self):
        source = "header\n*** START OF TEST EBOOK ***\nHistorical text.\n*** END OF TEST EBOOK ***\nfooter"
        self.assertEqual(clean_source_text(source), "Historical text.\n")

    def test_sentence_offsets_map_to_original_utf8_bytes_after_gutenberg_cleanup(self):
        source = "İ header\r\n*** START OF TEST EBOOK ***\r\nÉté was remembered as a beautiful season in the old historical account.\r\n*** END OF TEST EBOOK ***\r\nfooter"
        cleaned, source_char_start = clean_source_text_with_offset(source)
        sentence, start, end = next(sentence_spans(cleaned))
        offsets = source_byte_offsets(source)
        original_start = offsets[source_char_start + start]
        original_end = offsets[source_char_start + end]
        original_bytes = source.encode("utf-8")[original_start:original_end].decode("utf-8")
        self.assertEqual(sentence, original_bytes)
        self.assertEqual(source.encode("utf-8").find("Été".encode()), original_start)

    def test_gutenberg_placeholder_replacement_preserves_source_character_positions(self):
        source = "*** START OF TEST EBOOK ***\nA <offensive_placeholder> phrase is omitted while the rest of this historically sourced sentence remains available.\n*** END OF TEST EBOOK ***"
        cleaned, start = clean_source_text_with_offset(source)
        self.assertEqual(len(cleaned), len(source[start:source.index("*** END OF")]))
        self.assertIn(" " * len("<offensive_placeholder>"), cleaned)

    def test_ngrams_are_contiguous_two_and_three_token_phrases(self):
        self.assertEqual(ngrams(["natural", "philosophy", "and", "science"]), ["natural philosophy", "philosophy and", "and science", "natural philosophy and", "philosophy and science"])

    def test_sentence_boundaries_are_preserved_for_phrase_counts(self):
        self.assertEqual(list(sentences("Old times. New meanings!\nAnother page?")), ["Old times.", "New meanings!", "Another page?"])

    def test_concordance_index_is_sorted_and_preserves_source_byte_offsets(self):
        with tempfile.TemporaryDirectory() as directory:
            raw_root = Path(directory)
            (raw_root / "train").mkdir()
            source = "header\r\n*** START OF TEST EBOOK ***\r\nShort. Éloi saw Natural philosophy in this old sentence. İstanbul remembers the old harbor.\r\n*** END OF TEST EBOOK ***\r\nfooter"
            (raw_root / "train" / "7.txt").write_bytes(source.encode("utf-8"))
            index = build_concordance_index([{"id": "7", "title": "Test", "year": 1500, "split": "train"}], raw_root)
        self.assertEqual([passage["text"] for passage in index["passages"]], ["Short.", "Éloi saw Natural philosophy in this old sentence.", "İstanbul remembers the old harbor."])
        natural_ids = index["tokens"]["natural"]
        self.assertEqual(len(natural_ids), 1)
        natural = index["passages"][natural_ids[0]]
        source_bytes = source.encode("utf-8")
        self.assertEqual(source_bytes[natural["original_start_byte"]:natural["original_end_byte"]].decode("utf-8"), natural["text"])
        self.assertIn("éloi", index["tokens"])
        self.assertIn("istanbul", index["tokens"])

    def test_frequency_normalization_uses_period_token_denominator(self):
        self.assertEqual(per_million(12, 3_000_000), 4.0)
        self.assertIsNone(per_million(1, 0))

    def test_book_balanced_frequency_and_small_sample_uncertainty_guard(self):
        books = [{"year": 1450 + index, "tokens": 1000} for index in range(3)]
        document_counts = [Counter({"bloom": count}) for count in (0, 2, 4)]
        result = book_frequency_statistics("bloom", books, document_counts, "1400s")
        self.assertEqual(result["books_sampled"], 3)
        self.assertEqual(result["book_balanced_per_million"], 2000)
        self.assertIsNone(result["bootstrap_95_low"])
        self.assertIn("withheld", result["uncertainty_status"])

    def test_book_balanced_frequency_uses_configured_finer_period(self):
        books = [{"year": 1501, "tokens": 1000}, {"year": 1511, "tokens": 1000}]
        counts = [Counter({"bloom": 1}), Counter({"bloom": 3})]
        result = book_frequency_statistics("bloom", books, counts, "1510s", period_width_years=10)
        self.assertEqual(result["books_sampled"], 1)
        self.assertEqual(result["book_balanced_per_million"], 3000)

    def test_document_bootstrap_is_deterministic_when_support_is_sufficient(self):
        books = [{"year": 1450 + index, "tokens": 1000} for index in range(6)]
        document_counts = [Counter({"bloom": count}) for count in (0, 1, 2, 3, 4, 5)]
        first = book_frequency_statistics("bloom", books, document_counts, "1400s")
        second = book_frequency_statistics("bloom", books, document_counts, "1400s")
        self.assertEqual(first, second)
        self.assertLessEqual(first["bootstrap_95_low"], first["book_balanced_per_million"])
        self.assertGreaterEqual(first["bootstrap_95_high"], first["book_balanced_per_million"])


if __name__ == "__main__":
    unittest.main()
