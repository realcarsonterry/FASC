"""Shared formatting and rounding helpers."""

DEFAULT_CURRENCY = "USD"


def round_cents(amount: float) -> float:
    return round(amount, 2)


def normalize_region(region: str) -> str:
    return region.strip().upper()
