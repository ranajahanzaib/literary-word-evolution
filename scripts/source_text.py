"""Shared source sentence extraction with stable UTF-8 byte offsets."""
from __future__ import annotations

import re

from build_starter import CONCORDANCE_SENTENCE_RE, PLACEHOLDER_RE

START_RE = re.compile(r"\*\*\* start of", re.IGNORECASE)
END_RE = re.compile(r"\*\*\* end of", re.IGNORECASE)


def source_sentences(text: str):
    """Yield placeholder-cleaned sentences and original source byte ranges.

    The input must preserve original line endings. Placeholder substitution keeps
    character positions stable while byte offsets are calculated from source text.
    """
    start = START_RE.search(text)
    body_start = text.find("\n", start.start()) + 1 if start and "\n" in text[start.start():] else 0
    end = END_RE.search(text, body_start)
    body_end = end.start() if end else len(text)
    body = text[body_start:body_end]
    byte_cursor = len(text[:body_start].encode("utf-8"))
    for line in body.splitlines(keepends=True):
        line_end = len(line.rstrip("\r\n"))
        original_line = line[:line_end]
        analysis_line = PLACEHOLDER_RE.sub(lambda match: " " * len(match.group()), original_line)
        for match in CONCORDANCE_SENTENCE_RE.finditer(analysis_line):
            raw = match.group()
            sentence = " ".join(raw.split())
            if not sentence:
                continue
            leading = len(raw) - len(raw.lstrip())
            trailing_end = len(raw.rstrip())
            start_char = match.start() + leading
            end_char = match.start() + trailing_end
            start_byte = byte_cursor + len(original_line[:start_char].encode("utf-8"))
            end_byte = byte_cursor + len(original_line[:end_char].encode("utf-8"))
            yield sentence, start_byte, end_byte
        byte_cursor += len(line.encode("utf-8"))
