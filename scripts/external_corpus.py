"""Contracts for optional, independently versioned historical corpora.

These contracts do not load external data or alter the PG-19 pipeline.
"""

from collections.abc import Iterable, Iterator
from dataclasses import asdict, dataclass
from enum import StrEnum
import hashlib
import json
import re
from typing import Protocol


class DateBasis(StrEnum):
    PUBLICATION = "publication"
    EDITION = "edition"
    TRANSLATION = "translation"
    DIGITIZATION = "digitization"
    UNKNOWN = "unknown"


class Denominator(StrEnum):
    TOKENS = "tokens"
    DOCUMENTS = "documents"
    NGRAM_OPPORTUNITIES = "ngram_opportunities"


class Redistribution(StrEnum):
    PERMITTED = "permitted"
    RESTRICTED = "restricted"
    UNKNOWN = "unknown"


@dataclass(frozen=True)
class CorpusManifest:
    source_id: str
    revision: str
    snapshot_sha256: str
    date_basis: DateBasis
    sampling_frame: str
    counting_method: str
    license_reference: str
    access_notes: str
    redistribution: Redistribution

    def __post_init__(self) -> None:
        for value in (self.source_id, self.revision, self.sampling_frame, self.counting_method,
                      self.license_reference, self.access_notes):
            if not isinstance(value, str) or not value.strip():
                raise ValueError("Manifest fields must be nonempty strings")
        if not re.fullmatch(r"[0-9a-f]{64}", self.snapshot_sha256):
            raise ValueError("snapshot_sha256 must be a lowercase SHA-256 digest")
        if not isinstance(self.date_basis, DateBasis) or not isinstance(self.redistribution, Redistribution):
            raise ValueError("Manifest date basis and redistribution must use the declared enums")

    @property
    def fingerprint(self) -> str:
        """Identify the complete source description and snapshot together."""
        payload = json.dumps(asdict(self), sort_keys=True, separators=(",", ":"), ensure_ascii=False)
        return hashlib.sha256(payload.encode("utf-8")).hexdigest()


@dataclass(frozen=True)
class Document:
    source_document_id: str
    text: str
    reported_date: str | None
    year: int | None
    source_url: str | None

    def __post_init__(self) -> None:
        if not self.source_document_id.strip() or not self.text.strip():
            raise ValueError("Document ID and text are required")
        if self.year is not None and (type(self.year) is not int or self.year < 1):
            raise ValueError("Document year must be a positive integer or unknown")


@dataclass(frozen=True)
class Frequency:
    term: str
    start_year: int
    end_year: int
    count: int
    denominator: int
    denominator_kind: Denominator

    def __post_init__(self) -> None:
        if not self.term.strip():
            raise ValueError("Frequency term is required")
        if (type(self.start_year) is not int or type(self.end_year) is not int
                or self.start_year < 1 or self.end_year < self.start_year):
            raise ValueError("Frequency period must be a valid inclusive year range")
        if type(self.count) is not int or self.count < 0:
            raise ValueError("Frequency count must be a nonnegative integer")
        if type(self.denominator) is not int or self.denominator < 1:
            raise ValueError("Frequency denominator must be a positive integer")
        if not isinstance(self.denominator_kind, Denominator):
            raise ValueError("Frequency denominator kind must use the declared enum")
        if self.count > self.denominator:
            raise ValueError("Frequency count cannot exceed its denominator")


class CorpusAdapter(Protocol):
    def manifest(self) -> CorpusManifest: ...


class DocumentAdapter(CorpusAdapter, Protocol):
    def iter_documents(self) -> Iterator[Document]: ...


class FrequencyAdapter(CorpusAdapter, Protocol):
    def iter_frequencies(self) -> Iterator[Frequency]: ...


def validate_frequencies(rows: Iterable[Frequency]) -> Iterator[Frequency]:
    """Reject duplicate observations and inconsistent denominators within a source."""
    denominators: dict[tuple[int, int], tuple[Denominator, int]] = {}
    seen: set[tuple[str, int, int]] = set()
    for row in rows:
        period = (row.start_year, row.end_year)
        unit = (row.denominator_kind, row.denominator)
        if denominators.setdefault(period, unit) != unit:
            raise ValueError("Inconsistent denominator within a source period")
        key = (row.term, *period)
        if key in seen:
            raise ValueError("Duplicate term and period within a source")
        seen.add(key)
        yield row


def require_same_corpus(left: CorpusManifest, right: CorpusManifest) -> None:
    """Guard operations that require a single source snapshot and convention."""
    if left.fingerprint != right.fingerprint:
        raise ValueError("Corpus manifests differ; analyze sources separately")
