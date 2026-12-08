import unittest

from orders.api import handle_list_orders


class OrdersApiTest(unittest.TestCase):
    def test_handle_list_orders(self) -> None:
        result = handle_list_orders([100, 250])
        self.assertEqual(result["route"], "/api/orders")
        self.assertEqual(result["total_cents"], 350)


if __name__ == "__main__":
    unittest.main()
