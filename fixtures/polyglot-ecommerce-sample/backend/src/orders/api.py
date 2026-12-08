from .repository import build_orders_query, calculate_order_total

ORDERS_ROUTE = "/api/orders"


class OrderItem:
    def __init__(self, order_id: str, amount_cents: int) -> None:
        self.order_id = order_id
        self.amount_cents = amount_cents


def handle_list_orders(amounts: list[int]) -> dict[str, int | str]:
    query = build_orders_query()
    return {
        "route": ORDERS_ROUTE,
        "query": query,
        "total_cents": calculate_order_total(amounts),
    }
