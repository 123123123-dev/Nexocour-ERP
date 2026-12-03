import ipaddress
import json
import mimetypes
import re
import sqlite3
from datetime import date
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from auth import AuthManager
from erp import ERP, ERPError


ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
erp = None
auth = None
SESSION_COOKIE = "nexocour_session"
PENDING_COOKIE = "nexocour_admin_pending"
SESSION_SECONDS = 8 * 60 * 60


class Handler(BaseHTTPRequestHandler):
    server_version = "NexocourERP"
    sys_version = ""

    def send_json(self, status, payload, headers=()):
        body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self._security_headers()
        for name, value in headers:
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def _security_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self'; style-src 'self'; "
            "connect-src 'self'; img-src 'self' data:; object-src 'none'; "
            "base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
        )

    def read_json(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError as exc:
            raise ERPError("Invalid request body size") from exc
        if length < 1 or length > 1_000_000:
            raise ERPError("Request body must be between 1 byte and 1 MB")
        try:
            data = json.loads(self.rfile.read(length))
        except (ValueError, json.JSONDecodeError) as exc:
            raise ERPError("Request body must be valid JSON") from exc
        if not isinstance(data, dict):
            raise ERPError("Request body must be a JSON object")
        return data

    def session_token(self):
        return self.cookie_value(SESSION_COOKIE)

    def pending_token(self):
        return self.cookie_value(PENDING_COOKIE)

    def cookie_value(self, name):
        cookie = SimpleCookie()
        try:
            cookie.load(self.headers.get("Cookie", ""))
        except CookieError:
            return ""
        morsel = cookie.get(name)
        return morsel.value if morsel else ""

    def current_role(self):
        return auth.role_for(self.session_token())

    def require_role(self, required):
        role = self.current_role()
        if role is None:
            self.send_json(401, {"error": "Please sign in to continue"})
            return False
        if role != required:
            self.send_json(403, {"error": "You do not have permission to access this section"})
            return False
        return True

    def verify_origin(self):
        origin = self.headers.get("Origin")
        if not origin:
            self.send_json(403, {"error": "Request origin is required"})
            return False
        parsed_origin = urlparse(origin)
        parsed_host = urlparse(f"//{self.headers.get('Host', '')}")
        try:
            host_is_loopback = (
                parsed_host.hostname == "localhost"
                or ipaddress.ip_address(parsed_host.hostname).is_loopback
            )
        except ValueError:
            host_is_loopback = False
        if (
            parsed_origin.scheme not in ("http", "https")
            or parsed_origin.netloc != self.headers.get("Host", "")
            or parsed_origin.path
            or parsed_origin.query
            or parsed_origin.fragment
            or not host_is_loopback
        ):
            self.send_json(403, {"error": "Request origin is not allowed"})
            return False
        return True

    def session_cookie(self, token, name=SESSION_COOKIE, max_age=SESSION_SECONDS):
        secure = urlparse(self.headers.get("Origin", "")).scheme == "https"
        value = (
            f"{name}={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={max_age}"
        )
        return value + ("; Secure" if secure else "")

    def do_GET(self):
        parsed = urlparse(self.path)
        query = parse_qs(parsed.query)
        try:
            if parsed.path == "/api/auth/session":
                role = self.current_role()
                if role is None and auth.role_for(self.pending_token()) == "admin-pending":
                    role = "admin-pending"
                return self.send_json(200, {
                    "role": role, "biometric_available": auth.has_biometrics(),
                })
            if parsed.path == "/api/buyer/shops":
                return self.send_json(200, erp.list_customer_shops(public=True))
            if parsed.path == "/api/buyer/products":
                return self.send_json(200, erp.list_order_products())
            if parsed.path.startswith("/api/employee/"):
                if not self.require_role("employee"):
                    return
                if parsed.path == "/api/employee/shops":
                    return self.send_json(200, erp.list_customer_shops(public=True))
                if parsed.path == "/api/employee/products":
                    return self.send_json(200, erp.list_order_products())
                if parsed.path == "/api/employee/orders":
                    return self.send_json(200, erp.list_shop_orders(
                        query.get("date", [""])[0] or date.today().isoformat(),
                        include_prices=False,
                    ))
            if parsed.path.startswith("/api/admin/"):
                if not self.require_role("admin"):
                    return
                if parsed.path == "/api/admin/shops":
                    return self.send_json(200, erp.list_customer_shops(include_inactive=True))
                if parsed.path == "/api/admin/products":
                    return self.send_json(200, erp.list_order_products(
                        include_prices=True, include_inactive=True,
                    ))
                if parsed.path == "/api/admin/orders":
                    return self.send_json(200, erp.list_shop_orders(
                        query.get("date", [""])[0] or date.today().isoformat(),
                        include_prices=True,
                    ))
                if parsed.path == "/api/admin/dashboard":
                    return self.send_json(200, erp.order_dashboard(query.get("date", [""])[0]))
                if parsed.path == "/api/admin/biometric":
                    return self.send_json(200, {"available": auth.has_biometrics()})
            if parsed.path.startswith("/api/"):
                if not self.require_role("admin"):
                    return
                legacy_routes = {
                    "/api/dashboard": lambda: erp.dashboard(),
                    "/api/products": lambda: erp.list_products(),
                    "/api/suppliers": lambda: erp.list_suppliers(),
                    "/api/purchase-orders": lambda: erp.list_purchase_orders(),
                    "/api/bookings": lambda: erp.list_bookings(),
                    "/api/staff": lambda: erp.list_staff(),
                    "/api/reports/trial-balance": lambda: erp.trial_balance(
                        query.get("from", [""])[0], query.get("to", [""])[0]
                    ),
                    "/api/reports/profit-loss": lambda: erp.profit_loss(
                        query.get("from", [""])[0], query.get("to", [""])[0]
                    ),
                }
                if parsed.path in legacy_routes:
                    return self.send_json(200, legacy_routes[parsed.path]())
                return self.send_json(404, {"error": "Endpoint not found"})
            return self.serve_static(parsed.path)
        except ERPError as exc:
            return self.send_json(exc.status, {"error": str(exc)})
        except (sqlite3.Error, OSError) as exc:
            self.log_error("GET request failed: %s", exc)
            return self.send_json(500, {"error": "The request could not be completed"})

    def do_POST(self):
        parsed = urlparse(self.path)
        if not self.verify_origin():
            return
        token = self.session_token()
        try:
            if parsed.path == "/api/auth/login":
                data = self.read_json()
                token = auth.login(data.get("role"), data.get("password"), self.client_address[0])
                requires_biometric = auth.role_for(token) == "admin-pending"
                cookie_name = PENDING_COOKIE if requires_biometric else SESSION_COOKIE
                max_age = 120 if requires_biometric else SESSION_SECONDS
                return self.send_json(200, {
                    "role": "admin", "requires_biometric": requires_biometric,
                }, [
                    ("Set-Cookie", self.session_cookie(token, cookie_name, max_age)),
                    ("Set-Cookie", self.session_cookie("", SESSION_COOKIE, 0)
                     if requires_biometric else self.session_cookie("", PENDING_COOKIE, 0)),
                ])
            if parsed.path == "/api/auth/logout":
                auth.logout(token)
                auth.logout(self.pending_token())
                return self.send_json(200, {"ok": True}, [
                    ("Set-Cookie", self.session_cookie("", SESSION_COOKIE, 0)),
                    ("Set-Cookie", self.session_cookie("", PENDING_COOKIE, 0)),
                ])
            if parsed.path == "/api/auth/change-password":
                role = self.current_role()
                if role is None:
                    return self.send_json(401, {"error": "Please sign in to continue"})
                data = self.read_json()
                auth.change_password(
                    token, role, data.get("current_password"), data.get("new_password"),
                    data.get("target_role"),
                )
                return self.send_json(200, {"ok": True})
            if parsed.path == "/api/auth/biometric/options":
                self.read_json()
                return self.send_json(200, auth.authentication_options(
                    self.pending_token(), self.headers.get("Host", ""),
                    self.headers.get("Origin", ""),
                ))
            if parsed.path == "/api/auth/biometric/verify":
                data = self.read_json()
                token = auth.finish_authentication(
                    self.pending_token(), self.headers.get("Host", ""),
                    self.headers.get("Origin", ""), data,
                )
                return self.send_json(200, {"role": "admin"}, [
                    ("Set-Cookie", self.session_cookie(token)),
                    ("Set-Cookie", self.session_cookie("", PENDING_COOKIE, 0)),
                ])
            if parsed.path.startswith("/api/employee/"):
                if not self.require_role("employee"):
                    return
                data = self.read_json()
                if parsed.path == "/api/employee/orders":
                    result = erp.create_shop_order(data)
                    return self.send_json(201, result)
                return self.send_json(404, {"error": "Endpoint not found"})
            if parsed.path.startswith("/api/buyer/"):
                if parsed.path != "/api/buyer/orders":
                    return self.send_json(404, {"error": "Endpoint not found"})
                result = erp.create_shop_order(self.read_json())
                return self.send_json(201, result)
            if parsed.path.startswith("/api/admin/"):
                if not self.require_role("admin"):
                    return
                if parsed.path == "/api/admin/biometric/options":
                    return self.send_json(200, auth.registration_options(
                        token, self.headers.get("Host", ""), self.headers.get("Origin", "")
                    ))
                if parsed.path == "/api/admin/biometric/register":
                    auth.finish_registration(
                        token, self.headers.get("Host", ""), self.headers.get("Origin", ""),
                        self.read_json(),
                    )
                    return self.send_json(201, {"ok": True})
                if parsed.path == "/api/admin/shops":
                    return self.send_json(201, {"id": erp.create_customer_shop(self.read_json())})
                match = re.fullmatch(r"/api/admin/shops/([1-9][0-9]*)", parsed.path)
                if match:
                    erp.update_customer_shop(int(match.group(1)), self.read_json())
                    return self.send_json(200, {"ok": True})
                match = re.fullmatch(r"/api/admin/shops/([1-9][0-9]*)/delete", parsed.path)
                if match:
                    erp.update_customer_shop(int(match.group(1)), {}, active=0)
                    return self.send_json(200, {"ok": True})
                if parsed.path == "/api/admin/products":
                    return self.send_json(201, {"id": erp.create_order_product(self.read_json())})
                match = re.fullmatch(r"/api/admin/products/([1-9][0-9]*)", parsed.path)
                if match:
                    erp.update_order_product(int(match.group(1)), self.read_json())
                    return self.send_json(200, {"ok": True})
                match = re.fullmatch(r"/api/admin/products/([1-9][0-9]*)/delete", parsed.path)
                if match:
                    erp.update_order_product(int(match.group(1)), {}, active=0)
                    return self.send_json(200, {"ok": True})
                match = re.fullmatch(r"/api/admin/orders/([1-9][0-9]*)/payments", parsed.path)
                if match:
                    return self.send_json(201, erp.record_shop_payment(
                        int(match.group(1)), self.read_json(),
                    ))
                if parsed.path == "/api/admin/biometric/remove":
                    auth.remove_biometrics()
                    return self.send_json(200, {"ok": True})
                return self.send_json(404, {"error": "Endpoint not found"})
            if not self.require_role("admin"):
                return
            data = self.read_json()
            if parsed.path == "/api/products":
                result = {"id": erp.create_product(data)}
            elif parsed.path == "/api/suppliers":
                result = {"id": erp.create_supplier(data)}
            elif parsed.path == "/api/purchase-orders":
                result = {"id": erp.create_purchase_order(data)}
            elif parsed.path.startswith("/api/purchase-orders/") and parsed.path.endswith("/receive"):
                order_id = int(parsed.path.split("/")[-2])
                result = erp.receive_purchase_order(order_id, data)
            elif parsed.path == "/api/checkout":
                result = erp.checkout(data)
            elif parsed.path == "/api/expenses":
                result = {"id": erp.create_expense(data)}
            elif parsed.path == "/api/bookings":
                result = {"id": erp.create_booking(data)}
            elif parsed.path == "/api/staff":
                result = {"id": erp.create_staff(data)}
            elif parsed.path == "/api/payroll":
                result = erp.create_payroll(data)
            else:
                return self.send_json(404, {"error": "Endpoint not found"})
            return self.send_json(201, result)
        except ERPError as exc:
            return self.send_json(exc.status, {"error": str(exc)})
        except (ValueError, TypeError):
            return self.send_json(400, {"error": "Invalid request data"})
        except sqlite3.IntegrityError as exc:
            self.log_error("POST request conflicted with existing data: %s", exc)
            return self.send_json(409, {"error": "That item could not be saved because it is already in use"})
        except (sqlite3.Error, OSError) as exc:
            self.log_error("POST request failed: %s", exc)
            return self.send_json(500, {"error": "The request could not be completed"})

    def do_DELETE(self):
        if not self.verify_origin():
            return
        if not self.require_role("admin"):
            return
        parsed = urlparse(self.path)
        if parsed.path != "/api/admin/biometric":
            return self.send_json(404, {"error": "Endpoint not found"})
        try:
            auth.remove_biometrics()
            return self.send_json(200, {"ok": True})
        except (sqlite3.Error, OSError) as exc:
            self.log_error("DELETE request failed: %s", exc)
            return self.send_json(500, {"error": "The request could not be completed"})

    def serve_static(self, requested_path):
        relative = "index.html" if requested_path == "/" else requested_path.lstrip("/")
        target = (STATIC / relative).resolve()
        if not target.is_relative_to(STATIC.resolve()) or not target.is_file():
            return self.send_json(404, {"error": "Not found"})
        content = target.read_bytes()
        self.send_response(200)
        self.send_header(
            "Content-Type", mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        )
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-cache")
        self._security_headers()
        self.end_headers()
        self.wfile.write(content)

    def log_message(self, fmt, *args):
        print(f"{self.address_string()} - {fmt % args}")


if __name__ == "__main__":
    erp = ERP()
    auth = AuthManager(erp)
    print("Nexocour ERP is available at http://127.0.0.1:8000")
    ThreadingHTTPServer(("127.0.0.1", 8000), Handler).serve_forever()
