"""Shared calendar-aligned historical period labels for analytical pipelines."""
from __future__ import annotations

SUPPORTED_PERIOD_WIDTHS = (1, 10, 25, 50, 100)


def period_bounds(year: int, width_years: int) -> tuple[int, int]:
    if width_years not in SUPPORTED_PERIOD_WIDTHS:
        raise ValueError(f"period width must be one of {SUPPORTED_PERIOD_WIDTHS}")
    if year < 1:
        raise ValueError("year must be a positive integer")
    start = year // width_years * width_years
    return start, start + width_years - 1


def period_label(year: int, width_years: int) -> str:
    start, end = period_bounds(year, width_years)
    if width_years == 1:
        return str(start)
    if width_years in {10, 100}:
        return f"{start}s"
    return f"{start}-{end}"
