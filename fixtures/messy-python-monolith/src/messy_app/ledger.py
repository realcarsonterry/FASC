"""Ledger module participating in a circular import with billing.py."""

from .billing import compute_tax
from .missing_audit import audit_hook

LEDGER_CACHE: dict[str, float] = {}


def post_ledger_entry(account_id: str, subtotal: float, region: str) -> float:
    tax = compute_tax(subtotal, region)
    total = round(subtotal + tax, 2)
    LEDGER_CACHE[account_id] = LEDGER_CACHE.get(account_id, 0.0) + total
    if total > 10_000:
        audit_hook(account_id, total)
    return total


def read_balance(account_id: str) -> float:
    return LEDGER_CACHE.get(account_id, 0.0)
