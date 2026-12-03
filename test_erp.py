import http.client
import json
import re
import threading
import tempfile
import unittest
from datetime import date
from pathlib import Path
from http.server import ThreadingHTTPServer
from erp import ERP, ERPError
from auth import AuthManager


class ERPWorkflowTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.erp = ERP(Path(self.temp_dir.name) / "test.sqlite3")

    def tearDown(self):
        self.temp_dir.cleanup()

    def test_split_payment_sale_posts_balanced_ledger_and_updates_stock(self):
        product = self.erp.list_products()[0]
        result = self.erp.checkout({
            "items": [{"product_id": product["id"], "quantity": 2}],
            "payments": [{"method": "cash", "amount": 500},
                         {"method": "card", "amount": 800}],
        })

        self.assertEqual(result["total"], 1300)
        updated = next(item for item in self.erp.list_products() if item["id"] == product["id"])
        self.assertEqual(updated["qty_on_hand"], product["qty_on_hand"] - 2)
        with self.erp.connect() as conn:
            totals = conn.execute(
                """SELECT SUM(debit_paisa) debit, SUM(credit_paisa) credit
                   FROM ledger_entries WHERE transaction_id=?""", (f"sale-{result['id']}",)
            ).fetchone()
        self.assertEqual(totals["debit"], totals["credit"])
        self.assertEqual(self.erp.profit_loss()["revenue"], 1300)
        self.assertEqual(self.erp.trial_balance()["debit_total"], self.erp.trial_balance()["credit_total"])

    def test_checkout_rejects_mismatched_tender_without_mutating_stock(self):
        product = self.erp.list_products()[0]
        with self.assertRaises(ERPError):
            self.erp.checkout({
                "items": [{"product_id": product["id"], "quantity": 1}],
                "payments": [{"method": "cash", "amount": 1}],
            })
        current = next(item for item in self.erp.list_products() if item["id"] == product["id"])
        self.assertEqual(current["qty_on_hand"], product["qty_on_hand"])

    def test_goods_receipt_recalculates_weighted_average_cost(self):
        product = self.erp.list_products()[0]
        supplier_id = self.erp.list_suppliers()[0]["id"]
        order_id = self.erp.create_purchase_order({
            "supplier_id": supplier_id,
            "items": [{"product_id": product["id"], "quantity": 2, "unit_cost": 60}],
        })
        order = self.erp.list_purchase_orders()[0]
        line = order["items"][0]
        self.erp.receive_purchase_order(order_id, {
            "items": [{"item_id": line["id"], "quantity": 2}],
        })

        updated = next(item for item in self.erp.list_products() if item["id"] == product["id"])
        expected = round((product["qty_on_hand"] * product["cost_paisa"] + 2 * 6000) /
                         (product["qty_on_hand"] + 2))
        self.assertEqual(updated["qty_on_hand"], product["qty_on_hand"] + 2)
        self.assertEqual(updated["cost_paisa"], expected)
        self.assertEqual(self.erp.trial_balance()["debit_total"], self.erp.trial_balance()["credit_total"])

    def test_expense_and_payroll_are_posted_to_the_ledger(self):
        self.erp.create_expense({
            "category": "Utilities",
            "description": "Power bill",
            "amount": "1250.50",
            "payment_method": "bank_transfer",
        })
        staff = self.erp.list_staff()[0]
        product = self.erp.list_products()[0]
        self.erp.checkout({
            "items": [{"product_id": product["id"], "quantity": 1}],
            "payments": [{"method": "cash", "amount": product["price_paisa"] / 100}],
            "staff_id": staff["id"],
        })
        today = date.today().isoformat()
        payroll = self.erp.create_payroll({"period_start": today, "period_end": today})

        self.assertEqual(payroll["items"][0]["sales"], product["price_paisa"] / 100)
        self.assertGreater(payroll["items"][0]["commission"], 0)
        self.assertEqual(
            self.erp.profit_loss()["expenses"],
            1250.50 + payroll["total"] + product["cost_paisa"] / 100,
        )
        balance = self.erp.trial_balance()
        self.assertEqual(balance["debit_total"], balance["credit_total"])


class ShopOrderTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.erp = ERP(Path(self.temp_dir.name) / "orders.sqlite3")

    def tearDown(self):
        self.temp_dir.cleanup()

    def test_seed_shops_and_catalog_are_ready_for_admin_configuration(self):
        shops = self.erp.list_customer_shops()
        self.assertEqual([shop["name"] for shop in shops],
                         [f"Anbala {number}" for number in range(1, 12)])
        self.assertEqual(self.erp.list_order_products(), [])
        self.assertTrue(all("price_per_unit_paisa" not in product
                            for product in self.erp.list_order_products()))

    def test_weighted_shop_order_hides_prices_and_tracks_partial_payments(self):
        shop_id = self.erp.list_customer_shops()[0]["id"]
        kg_product_id = self.erp.create_order_product({
            "name": "Kesar Peda", "unit": "kg", "price": "1200.00",
        })
        piece_product_id = self.erp.create_order_product({
            "name": "Samosa Special", "unit": "piece", "price": "25.00",
        })
        created = self.erp.create_shop_order({
            "shop_id": shop_id,
            "items": [
                {"product_id": kg_product_id, "quantity": "1.25"},
                {"product_id": piece_product_id, "quantity": "3"},
            ],
        })
        order = self.erp.list_shop_orders(date.today().isoformat(), include_prices=True)[0]
        self.assertEqual(order["order_number"], created["order_number"])
        self.assertEqual(order["total_paisa"], 157500)
        self.assertEqual([item["quantity_milli"] for item in order["items"]], [1250, 3000])
        self.assertEqual(self.erp.order_dashboard(date.today().isoformat())["sales_paisa"], 157500)
        employee_order = self.erp.list_shop_orders(
            date.today().isoformat(), include_prices=False,
        )[0]
        self.assertNotIn("total_paisa", employee_order)
        self.assertNotIn("paid_paisa", employee_order)
        self.assertNotIn("balance_paisa", employee_order)
        self.assertNotIn("status", employee_order)
        self.assertTrue(all("unit_price_paisa" not in item and "line_total_paisa" not in item
                            for item in employee_order["items"]))

        self.erp.record_shop_payment(order["id"], {"amount": "1000.50"})
        with self.assertRaises(ERPError):
            self.erp.record_shop_payment(order["id"], {"amount": "575.00"})
        result = self.erp.record_shop_payment(order["id"], {"amount": "574.50"})
        self.assertEqual(result["status"], "paid")
        self.assertEqual(result["balance_paisa"], 0)

    def test_invalid_orders_do_not_write_and_inactive_records_keep_history(self):
        shop = self.erp.list_customer_shops()[0]
        product_id = self.erp.create_order_product({
            "name": "Kaju Roll", "unit": "piece", "price": "45",
        })
        with self.assertRaises(ERPError):
            self.erp.create_shop_order({
                "shop_id": shop["id"],
                "items": [{"product_id": product_id, "quantity": "1.5"}],
            })
        with self.assertRaises(ERPError):
            self.erp.create_shop_order({
                "shop_id": shop["id"],
                "items": [{"product_id": product_id, "quantity": "not-a-number"}],
            })
        self.assertEqual(self.erp.list_shop_orders(date.today().isoformat()), [])

        self.erp.update_customer_shop(shop["id"], {}, active=0)
        with self.assertRaises(ERPError):
            self.erp.create_shop_order({
                "shop_id": shop["id"],
                "items": [{"product_id": product_id, "quantity": "1"}],
            })
        self.assertEqual(
            next(item for item in self.erp.list_customer_shops(include_inactive=True)
                 if item["id"] == shop["id"])["active"],
            0,
        )

    def test_collection_is_counted_on_the_payment_date_not_the_order_date(self):
        shop_id = self.erp.list_customer_shops()[0]["id"]
        product_id = self.erp.create_order_product({
            "name": "Milk Cake", "unit": "kg", "price": "250",
        })
        created = self.erp.create_shop_order({
            "shop_id": shop_id, "items": [{"product_id": product_id, "quantity": "2"}],
        })
        with self.erp.connect() as conn:
            conn.execute(
                "UPDATE shop_orders SET created_at=datetime('now', '-1 day') WHERE id=?",
                (created["id"],),
            )
        self.erp.record_shop_payment(created["id"], {"amount": "125"})

        dashboard = self.erp.order_dashboard(date.today().isoformat())
        self.assertEqual(dashboard["sales_paisa"], 0)
        self.assertEqual(dashboard["collected_paisa"], 12500)
        self.assertEqual(dashboard["outstanding_paisa"], 37500)
        shop = next(item for item in dashboard["shops"] if item["id"] == shop_id)
        self.assertEqual(shop["sales_paisa"], 0)
        self.assertEqual(shop["collected_paisa"], 12500)
        self.assertEqual(shop["balance_paisa"], 37500)


class AuthenticationTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.erp = ERP(Path(self.temp_dir.name) / "auth.sqlite3")
        self.auth = AuthManager(self.erp)

    def tearDown(self):
        self.temp_dir.cleanup()

    def test_default_credentials_are_hashed_and_admin_can_rotate_both_passwords(self):
        with self.erp.connect() as conn:
            values = {
                row["key"]: row["value"]
                for row in conn.execute(
                    "SELECT key, value FROM app_settings WHERE key LIKE '%_password'"
                )
            }
        self.assertEqual(set(values), {"admin_password", "employee_password"})
        self.assertTrue(all(value.startswith("pbkdf2_sha256$") for value in values.values()))

        admin_token = self.auth.login("admin", "admin111", "test")
        employee_token = self.auth.login("employee", "employ111", "employee-test")
        self.auth.change_password(
            admin_token, "admin", "admin111", "new-admin-pass", "employee",
        )
        self.assertIsNone(self.auth.role_for(employee_token))
        with self.assertRaises(ERPError):
            self.auth.login("employee", "employ111", "employee-test")
        new_employee_token = self.auth.login("employee", "new-admin-pass", "employee-test")
        self.assertEqual(self.auth.role_for(new_employee_token), "employee")

    def test_biometric_origins_must_be_loopback_only(self):
        self.assertEqual(
            self.auth._origin_details("localhost:8000", "http://localhost:8000"),
            ("localhost", "http://localhost:8000"),
        )
        with self.assertRaises(ERPError):
            self.auth._origin_details("127.0.0.1:8000", "http://attacker.example:8000")
        with self.assertRaises(ERPError):
            self.auth._origin_details("attacker.example:8000", "http://attacker.example:8000")

    def test_changing_admin_password_revokes_pending_biometric_signins(self):
        admin_session = self.auth.login("admin", "admin111", "admin")
        with self.erp.connect() as conn:
            conn.execute(
                "INSERT INTO admin_credentials(credential_id, public_key, sign_count) VALUES (?, ?, 0)",
                (b"example-credential", b"unusable-test-key"),
            )
        pending = self.auth.login("admin", "admin111", "pending")
        self.assertEqual(self.auth.role_for(pending), "admin-pending")
        self.auth.change_password(admin_session, "admin", "admin111", "new-admin-pass")
        self.assertIsNone(self.auth.role_for(pending))
        self.assertEqual(self.auth.role_for(admin_session), "admin")


class RoleAPITests(unittest.TestCase):
    def setUp(self):
        import server
        self.server_module = server
        self.temp_dir = tempfile.TemporaryDirectory()
        self.erp = ERP(Path(self.temp_dir.name) / "api.sqlite3")
        self.auth = AuthManager(self.erp)
        server.erp, server.auth = self.erp, self.auth
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        self.port = self.httpd.server_address[1]
        self.origin = f"http://127.0.0.1:{self.port}"
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=2)
        self.server_module.erp = None
        self.server_module.auth = None
        self.temp_dir.cleanup()

    def request(self, method, path, body=None, cookie="", origin=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=3)
        headers = {"Origin": origin or self.origin}
        if body is not None:
            headers["Content-Type"] = "application/json"
        if cookie:
            headers["Cookie"] = cookie
        connection.request(method, path, json.dumps(body) if body is not None else None, headers)
        response = connection.getresponse()
        payload = response.read()
        result = json.loads(payload) if payload else None
        set_cookie = response.getheader("Set-Cookie", "")
        connection.close()
        match = re.search(r"(nexocour_(?:session|admin_pending))=([^;]*)", set_cookie)
        received_cookie = f"{match.group(1)}={match.group(2)}" if match else cookie
        return response.status, result, received_cookie

    def test_roles_enforce_price_visibility_and_protect_admin_endpoints(self):
        status, _, _ = self.request("GET", "/api/admin/products")
        self.assertEqual(status, 401)
        status, _, _ = self.request("GET", "/api/products")
        self.assertEqual(status, 401)
        status, _, _ = self.request("POST", "/api/products", {})
        self.assertEqual(status, 401)
        status, products, _ = self.request("GET", "/api/buyer/products")
        self.assertEqual(status, 200)
        self.assertTrue(all("price_per_unit_paisa" not in item for item in products))

        self.erp.create_order_product({
            "name": "Fresh Jalebi", "unit": "kg", "price": "900",
        })
        status, products, _ = self.request("GET", "/api/buyer/products")
        self.assertEqual(status, 200)
        self.assertEqual(len(products), 1)
        self.assertNotIn("price_per_unit_paisa", products[0])
        shop_id = self.erp.list_customer_shops()[0]["id"]
        status, order, _ = self.request("POST", "/api/buyer/orders", {
            "shop_id": shop_id,
            "items": [{"product_id": self.erp.list_order_products()[0]["id"], "quantity": "2"}],
        })
        self.assertEqual(status, 201)
        self.assertEqual(set(order), {"id", "order_number", "item_count"})

        status, _, employee_cookie = self.request("POST", "/api/auth/login", {
            "role": "employee", "password": "employ111",
        })
        self.assertEqual(status, 200)
        status, employee_orders, _ = self.request(
            "GET", "/api/employee/orders", cookie=employee_cookie,
        )
        self.assertEqual(status, 200)
        self.assertNotIn("total_paisa", employee_orders[0])
        self.assertNotIn("status", employee_orders[0])
        self.assertNotIn("unit_price_paisa", employee_orders[0]["items"][0])
        status, _, _ = self.request(
            "GET", "/api/admin/orders", cookie=employee_cookie,
        )
        self.assertEqual(status, 403)

        status, admin, admin_cookie = self.request("POST", "/api/auth/login", {
            "role": "admin", "password": "admin111",
        })
        self.assertEqual(status, 200)
        status, admin_orders, _ = self.request(
            "GET", "/api/admin/orders", cookie=admin_cookie,
        )
        self.assertEqual(status, 200)
        self.assertIn("total_paisa", admin_orders[0])
        self.assertIn("unit_price_paisa", admin_orders[0]["items"][0])
        status, registration, _ = self.request(
            "POST", "/api/admin/biometric/options", {},
            cookie=admin_cookie,
        )
        self.assertEqual(status, 200)
        self.assertIn("challenge_id", registration)
        self.assertIn("challenge", registration["options"])
        self.assertEqual(
            registration["options"]["authenticatorSelection"]["authenticatorAttachment"],
            "platform",
        )

    def test_enrolled_admin_requires_password_then_a_valid_biometric(self):
        with self.erp.connect() as conn:
            conn.execute(
                "INSERT INTO admin_credentials(credential_id, public_key, sign_count) VALUES (?, ?, 0)",
                (b"test-credential", b"unusable-test-key"),
            )
        status, login, pending_cookie = self.request("POST", "/api/auth/login", {
            "role": "admin", "password": "admin111",
        })
        self.assertEqual(status, 200)
        self.assertTrue(login["requires_biometric"])
        status, session, _ = self.request("GET", "/api/auth/session", cookie=pending_cookie)
        self.assertEqual(session["role"], "admin-pending")
        status, _, _ = self.request("GET", "/api/admin/orders", cookie=pending_cookie)
        self.assertEqual(status, 401)

        status, challenge, _ = self.request(
            "POST", "/api/auth/biometric/options", {}, cookie=pending_cookie,
        )
        self.assertEqual(status, 200)
        self.assertIn("challenge_id", challenge)
        status, _, _ = self.request("POST", "/api/auth/biometric/verify", {
            "challenge_id": challenge["challenge_id"],
            "credential": {
                "id": "dGVzdC1jcmVkZW50aWFs", "rawId": "dGVzdC1jcmVkZW50aWFs",
                "type": "public-key", "response": {
                    "clientDataJSON": "AA", "authenticatorData": "AA", "signature": "AA",
                },
                "clientExtensionResults": {},
            },
        }, cookie=pending_cookie)
        self.assertEqual(status, 403)
        status, _, _ = self.request("GET", "/api/admin/orders", cookie=pending_cookie)
        self.assertEqual(status, 401)

    def test_homepage_and_static_assets_are_served_with_security_headers(self):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=3)
        connection.request("GET", "/")
        response = connection.getresponse()
        document = response.read().decode("utf-8")
        self.assertEqual(response.status, 200)
        self.assertIn('id="role-app"', document)
        self.assertEqual(response.getheader("X-Content-Type-Options"), "nosniff")
        self.assertIn("frame-ancestors 'none'", response.getheader("Content-Security-Policy"))
        connection.close()

    def test_browser_api_rejects_cross_origin_state_changes(self):
        status, _, _ = self.request(
            "POST", "/api/buyer/orders", {"shop_id": 1, "items": []},
            origin="http://attacker.example",
        )
        self.assertEqual(status, 403)


if __name__ == "__main__":
    unittest.main()
