"""Tests for reporting module."""

from messy_app.reporting import format_summary, summarize_batch


def test_format_summary() -> None:
    assert format_summary("acct-1", 12.5) == "acct-1:USD:12.50"


def test_summarize_batch() -> None:
    assert summarize_batch([("a", 1.25), ("b", 2.75)]) == 4.0
