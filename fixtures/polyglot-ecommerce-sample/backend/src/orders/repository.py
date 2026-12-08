ORDERS_SELECT_SQL = "SELECT id, amount_cents FROM orders"


def build_orders_query() -> str:
    return ORDERS_SELECT_SQL


def calculate_order_total(amounts: list[int]) -> int:
    total = 0
    for amount in amounts:
        total += amount
    return total
