"""Run a synthetic adapter example with `python3 -m scripts.external_corpus_example`."""

from collections import Counter
import hashlib
import json

from scripts.external_corpus import (
    CorpusManifest, DateBasis, Denominator, Document, Frequency, Redistribution,
    validate_frequencies,
)


class ExampleAdapter:
    # Invented text for demonstrating the interface only.
    records = (
        ("one", 1800, "The sea was calm"),
        ("two", 1800, "The sea was bright"),
    )

    def manifest(self) -> CorpusManifest:
        snapshot = json.dumps(self.records, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        return CorpusManifest(
            source_id="synthetic-example", revision="1",
            snapshot_sha256=hashlib.sha256(snapshot).hexdigest(),
            date_basis=DateBasis.PUBLICATION,
            sampling_frame="All two invented example records",
            counting_method="Case-folded whitespace tokens; unigram occurrences",
            license_reference="Invented example text provided with this repository",
            access_notes="Local example only",
            redistribution=Redistribution.PERMITTED,
        )

    def iter_documents(self):
        for identifier, year, text in self.records:
            yield Document(identifier, text, str(year), year, None)

    def iter_frequencies(self):
        counts: dict[int, Counter] = {}
        for document in self.iter_documents():
            counts.setdefault(document.year, Counter()).update(document.text.casefold().split())
        for year, terms in sorted(counts.items()):
            denominator = sum(terms.values())
            for term, count in sorted(terms.items()):
                yield Frequency(term, year, year, count, denominator, Denominator.TOKENS)


def main():
    adapter = ExampleAdapter()
    print(f"{adapter.manifest().source_id} {adapter.manifest().fingerprint}")
    for row in validate_frequencies(adapter.iter_frequencies()):
        print(f"{row.term} {row.start_year}: {row.count}/{row.denominator} {row.denominator_kind}")


if __name__ == "__main__":
    main()
