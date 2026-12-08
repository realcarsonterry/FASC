"""Reporting helpers with dedicated test coverage."""


def format_summary(account_id: str, total: float, currency: str = "USD") -> str:
    return f"{account_id}:{currency}:{total:.2f}"


def summarize_batch(items: list[tuple[str, float]]) -> float:
    return round(sum(amount for _, amount in items), 2)
