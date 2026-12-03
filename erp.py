import os
import re
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path


ROOT = Path(__file__).resolve().parent
DEFAULT_DB = ROOT / "data" / "erp.sqlite3"
MAX_SQLITE_INTEGER = 9_223_372_036_854_775_807


class ERPError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


class _PostgresCursor:
    def __init__(self, cursor, returning_id=False):
        self._cursor = cursor
        self._returning_id = returning_id
        self._id_loaded = False
        self._lastrowid = None

    @staticmethod
    def _normalize(row):
        if row is None:
            return None
        normalized = {}
        for key, value in row.items():
            if isinstance(value, datetime):
                value = value.isoformat(sep=" ")
            elif isinstance(value, date):
                value = value.isoformat()
            elif isinstance(value, Decimal):
                value = int(value) if value == value.to_integral_value() else float(value)
            normalized[key] = value
        return normalized

    @property
    def lastrowid(self):
        if self._returning_id and not self._id_loaded:
            row = self.fetchone()
            self._lastrowid = row["id"] if row else None
            self._id_loaded = True
        return self._lastrowid

    @property
    def rowcount(self):
        return self._cursor.rowcount

    def fetchone(self):
        return self._normalize(self._cursor.fetchone())

    def fetchall(self):
        return [self._normalize(row) for row in self._cursor.fetchall()]


class _PostgresConnection:
    def __init__(self, connection, psycopg):
        self._connection = connection
        self._psycopg = psycopg

    @staticmethod
    def _prepare(sql, params=(), returning_id=False):
        statement = sql.strip()
        if statement.upper().startswith("PRAGMA "):
            return None, params, False
        ignore_conflict = bool(re.match(r"INSERT\s+OR\s+IGNORE\s+INTO\b", statement, re.I))
        statement = re.sub(
            r"INSERT\s+OR\s+IGNORE\s+INTO\b", "INSERT INTO", statement, flags=re.I
        )
        statement = re.sub(
            r"date\(([\w.]+)\)\s*(=|>=|<=)\s*date\(\?\)",
            r"(\1)::date \2 (%s)::date",
            statement,
            flags=re.I,
        )
        statement = statement.replace("?", "%s")
        if ignore_conflict:
            statement = f"{statement} ON CONFLICT DO NOTHING"
        returning = returning_id and bool(re.match(r"INSERT\s+INTO\b", statement, re.I))
        if returning and not re.search(r"\bRETURNING\b", statement, re.I):
            table = re.match(r"INSERT\s+INTO\s+([a-z_]\w*)", statement, re.I).group(1)
            if table.lower() not in {
                "app_settings", "auth_login_attempts", "auth_sessions", "auth_challenges",
            }:
                statement = f"{statement} RETURNING id"
            else:
                returning = False
        return statement, params, returning

    @staticmethod
    def _database_error(exc):
        raise sqlite3.DatabaseError(
            "The database request could not be completed"
        ) from exc

    def execute(self, sql, params=()):
        statement, values, returning = self._prepare(sql, params, returning_id=True)
        if statement is None:
            return _PostgresCursor(_EmptyCursor())
        try:
            return _PostgresCursor(self._connection.execute(statement, values), returning)
        except self._psycopg.IntegrityError as exc:
            raise sqlite3.IntegrityError(str(exc).splitlines()[0]) from exc
        except self._psycopg.Error as exc:
            self._database_error(exc)

    def executemany(self, sql, rows):
        statement, _, _ = self._prepare(sql)
        if statement is None:
            return _PostgresCursor(_EmptyCursor())
        try:
            return _PostgresCursor(self._connection.executemany(statement, rows))
        except self._psycopg.IntegrityError as exc:
            raise sqlite3.IntegrityError(str(exc).splitlines()[0]) from exc
        except self._psycopg.Error as exc:
            self._database_error(exc)

    def executescript(self, script):
        for statement in script.split(";"):
            if statement.strip():
                self.execute(statement)

    def commit(self):
        try:
            self._connection.commit()
        except self._psycopg.Error as exc:
            self._database_error(exc)

    def rollback(self):
        self._connection.rollback()

    def close(self):
        self._connection.close()


class _EmptyCursor:
    lastrowid = None
    rowcount = 0

    @staticmethod
    def fetchone():
        return None

    @staticmethod
    def fetchall():
        return []


def paisa(value, field="amount"):
    try:
        number = Decimal(str(value))
    except (InvalidOperation, TypeError, ValueError):
        raise ERPError(f"{field} must be a valid amount")
    if not number.is_finite():
        raise ERPError(f"{field} must be a valid amount")
    if number < 0:
        raise ERPError(f"{field} cannot be negative")
    try:
        result = int((number * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    except InvalidOperation as exc:
        raise ERPError(f"{field} is too large") from exc
    if result > MAX_SQLITE_INTEGER:
        raise ERPError(f"{field} is too large")
    return result


def amount_from_paisa(value):
    return round(int(value) / 100, 2)


class ERP:
    def __init__(self, db_path=None):
        configured_url = (
            os.environ.get("SUPABASE_DB_URL")
            or os.environ.get("DATABASE_URL")
            or os.environ.get("POSTGRES_URL")
        )
        self.database_url = configured_url if db_path is None else None
        self.db_path = None if self.database_url else Path(
            db_path or os.environ.get("ERP_DB_PATH", DEFAULT_DB)
        )
        if self.db_path:
            self.db_path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.initialize()
        if self.db_path and os.name == "posix":
            self.db_path.chmod(0o600)

    @contextmanager
    def connect(self):
        if self.database_url:
            try:
                import psycopg
                from psycopg.rows import dict_row
            except ImportError as exc:
                raise RuntimeError(
                    "Install psycopg to use the configured Supabase database"
                ) from exc
            try:
                raw_conn = psycopg.connect(
                    self.database_url, row_factory=dict_row, prepare_threshold=None,
                )
            except psycopg.Error as exc:
                raise sqlite3.DatabaseError(
                    "The database request could not be completed"
                ) from exc
            conn = _PostgresConnection(raw_conn, psycopg)
        else:
            conn = sqlite3.connect(self.db_path)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA foreign_keys = ON")
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def initialize(self):
        with self.connect() as conn:
            schema = (ROOT / "schema.sql").read_text(encoding="utf-8")
            if self.database_url:
                schema = schema.replace("PRAGMA foreign_keys = ON;", "")
                schema = schema.replace(" COLLATE NOCASE", "")
                schema = re.sub(
                    r"\bINTEGER PRIMARY KEY\b",
                    "BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY",
                    schema,
                    flags=re.I,
                )
                schema = re.sub(r"\bINTEGER\b", "BIGINT", schema, flags=re.I)
                schema = re.sub(r"\bREAL\b", "DOUBLE PRECISION", schema, flags=re.I)
                schema = re.sub(r"\bBLOB\b", "BYTEA", schema, flags=re.I)
                schema = re.sub(
                    r"\bTEXT NOT NULL DEFAULT CURRENT_TIMESTAMP\b",
                    "TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP",
                    schema,
                    flags=re.I,
                )
                schema += """
                CREATE UNIQUE INDEX IF NOT EXISTS customer_shops_name_lower_idx
                    ON customer_shops(LOWER(name));
                CREATE UNIQUE INDEX IF NOT EXISTS order_products_name_lower_idx
                    ON order_products(LOWER(name));
                """
            conn.executescript(schema)
            if self.database_url:
                item_column = conn.execute(
                    """SELECT 1 FROM information_schema.columns
                       WHERE table_schema=current_schema()
                         AND table_name='shop_shipments'
                         AND column_name='order_item_id'"""
                ).fetchone()
            else:
                item_column = any(
                    column["name"] == "order_item_id"
                    for column in conn.execute("PRAGMA table_info(shop_shipments)")
                )
            if not item_column:
                column_type = "BIGINT" if self.database_url else "INTEGER"
                conn.execute(
                    f"""ALTER TABLE shop_shipments ADD COLUMN order_item_id
                        {column_type} REFERENCES shop_order_items(id)"""
                )
            conn.execute(
                """CREATE INDEX IF NOT EXISTS shop_shipments_order_item_idx
                   ON shop_shipments(order_item_id)"""
            )
            exists = conn.execute("SELECT id FROM branches LIMIT 1").fetchone()
            if exists:
                self._seed_customer_defaults(conn)
                return
            conn.execute("INSERT INTO branches(name) VALUES ('Main Branch')")
            branch_id = conn.execute("SELECT id FROM branches").fetchone()["id"]
            conn.execute(
                "INSERT INTO profiles(name, role, branch_id) VALUES (?, ?, ?)",
                ("Local Operator", "admin", branch_id),
            )
            products = [
                ("SKU-1001", "Everyday Shampoo", "Personal Care", 65000, 40000, 18, 5),
                ("SKU-1002", "Herbal Conditioner", "Personal Care", 82500, 52500, 12, 4),
                ("SKU-1003", "Vitamin C Serum", "Skin Care", 145000, 90000, 8, 3),
            ]
            conn.executemany(
                """INSERT INTO products
                   (branch_id, sku, name, category, price_paisa, cost_paisa, qty_on_hand, reorder_level)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                [(branch_id, *product) for product in products],
            )
            conn.execute(
                "INSERT INTO suppliers(branch_id, name, phone) VALUES (?, ?, ?)",
                (branch_id, "Nexus Wholesale", "+923001234567"),
            )
            conn.execute(
                """INSERT INTO staff(branch_id, name, monthly_salary_paisa, commission_percent)
                   VALUES (?, ?, ?, ?)""",
                (branch_id, "Store Associate", 4500000, 2.5),
            )
            seed_value = sum(item[4] * item[5] for item in products)
            self._post(conn, branch_id, "opening-balance", date.today().isoformat(),
                       "Opening inventory", "OPENING", [
                           ("1200", "Inventory", seed_value, 0),
                           ("3000", "Opening Equity", 0, seed_value),
                       ])
            self._seed_customer_defaults(conn)

    @staticmethod
    def _seed_customer_defaults(conn):
        conn.executemany(
            "INSERT OR IGNORE INTO customer_shops(name) VALUES (?)",
            [(f"Anbala {number}",) for number in range(1, 12)],
        )
        conn.executemany(
            "INSERT OR IGNORE INTO order_products(name, unit, price_per_unit_paisa) VALUES (?, ?, 0)",
            [(name, unit) for name, unit in [
                ("Gulab Jamun", "kg"),
                ("Barfi", "kg"),
                ("Ladoo", "kg"),
                ("Jalebi", "kg"),
                ("Rasgulla", "kg"),
                ("Samosa", "piece"),
            ]],
        )

    @staticmethod
    def _audit(conn, branch_id, action, entity, entity_id="", details=""):
        conn.execute(
            """INSERT INTO audit_logs(branch_id, action, entity, entity_id, details)
               VALUES (?, ?, ?, ?, ?)""",
            (branch_id, action, entity, str(entity_id), str(details)),
        )

    @staticmethod
    def _post(conn, branch_id, transaction_id, entry_date, description, reference, lines):
        if sum(line[2] for line in lines) != sum(line[3] for line in lines):
            raise ERPError("Accounting transaction is not balanced", 500)
        conn.executemany(
            """INSERT INTO ledger_entries
               (branch_id, transaction_id, account_code, account_name, entry_date,
                description, reference, debit_paisa, credit_paisa)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            [(branch_id, transaction_id, code, name, entry_date, description, reference, debit, credit)
             for code, name, debit, credit in lines if debit or credit],
        )

    @staticmethod
    def _rows(conn, query, params=()):
        return [dict(row) for row in conn.execute(query, params).fetchall()]

    def dashboard(self):
        with self.connect() as conn:
            products = self._rows(conn, "SELECT * FROM products WHERE branch_id=1 AND active=1 ORDER BY name")
            today = date.today().isoformat()
            totals = conn.execute(
                """SELECT COUNT(*) AS invoice_count, COALESCE(SUM(total_paisa),0) AS sales
                   FROM invoices WHERE branch_id=1 AND date(created_at)=date(?)""", (today,)
            ).fetchone()
            return {
                "branch": dict(conn.execute("SELECT * FROM branches WHERE id=1").fetchone()),
                "products": len(products),
                "low_stock": sum(p["qty_on_hand"] <= p["reorder_level"] for p in products),
                "today_sales": amount_from_paisa(totals["sales"]),
                "today_transactions": totals["invoice_count"],
                "recent_invoices": self._rows(conn, "SELECT * FROM invoices WHERE branch_id=1 ORDER BY id DESC LIMIT 5"),
                "low_stock_items": [p for p in products if p["qty_on_hand"] <= p["reorder_level"]],
            }

    def list_products(self):
        with self.connect() as conn:
            return self._rows(conn, "SELECT * FROM products WHERE branch_id=1 AND active=1 ORDER BY name")

    def create_product(self, data):
        name, sku = str(data.get("name", "")).strip(), str(data.get("sku", "")).strip()
        if not name or not sku:
            raise ERPError("Product name and SKU are required")
        price = paisa(data.get("price"), "price")
        cost = paisa(data.get("cost"), "cost")
        quantity = self._positive_int(data.get("quantity", 0), "quantity", allow_zero=True)
        reorder = self._positive_int(data.get("reorder_level", 5), "reorder level", allow_zero=True)
        with self.connect() as conn:
            try:
                cursor = conn.execute(
                    """INSERT INTO products(branch_id, sku, name, category, price_paisa, cost_paisa,
                       qty_on_hand, reorder_level) VALUES (1, ?, ?, ?, ?, ?, ?, ?)""",
                    (sku, name, str(data.get("category") or "General").strip(), price, cost, quantity, reorder),
                )
            except sqlite3.IntegrityError as exc:
                raise ERPError("That SKU already exists") from exc
            if quantity and cost:
                self._post(conn, 1, f"product-{cursor.lastrowid}", date.today().isoformat(),
                           "Initial stock", sku, [
                               ("1200", "Inventory", quantity * cost, 0),
                               ("3000", "Opening Equity", 0, quantity * cost),
                           ])
            self._audit(conn, 1, "created", "product", cursor.lastrowid, name)
            return cursor.lastrowid

    def list_suppliers(self):
        with self.connect() as conn:
            return self._rows(conn, "SELECT * FROM suppliers WHERE branch_id=1 ORDER BY name")

    def create_supplier(self, data):
        name = str(data.get("name", "")).strip()
        if not name:
            raise ERPError("Supplier name is required")
        with self.connect() as conn:
            cursor = conn.execute(
                "INSERT INTO suppliers(branch_id, name, phone) VALUES (1, ?, ?)",
                (name, str(data.get("phone") or "").strip()),
            )
            self._audit(conn, 1, "created", "supplier", cursor.lastrowid, name)
            return cursor.lastrowid

    @staticmethod
    def _positive_int(value, field, allow_zero=False):
        try:
            if isinstance(value, bool):
                raise ValueError
            number = int(value)
            if Decimal(str(value)) != number:
                raise ValueError
        except (InvalidOperation, TypeError, ValueError, OverflowError):
            raise ERPError(f"{field} must be a whole number")
        if number < 0 or (number == 0 and not allow_zero):
            raise ERPError(f"{field} must be {'zero or more' if allow_zero else 'greater than zero'}")
        if number > MAX_SQLITE_INTEGER:
            raise ERPError(f"{field} is too large")
        return number

    def create_purchase_order(self, data):
        supplier_id = self._positive_int(data.get("supplier_id"), "supplier")
        items = data.get("items")
        if not isinstance(items, list) or not items:
            raise ERPError("Add at least one product to the purchase order")
        with self.connect() as conn:
            if not conn.execute("SELECT 1 FROM suppliers WHERE id=? AND branch_id=1", (supplier_id,)).fetchone():
                raise ERPError("Supplier not found", 404)
            normalized, total = [], 0
            for item in items:
                product_id = self._positive_int(item.get("product_id"), "product")
                quantity = self._positive_int(item.get("quantity"), "quantity")
                unit_cost = paisa(item.get("unit_cost"), "unit cost")
                if not conn.execute("SELECT 1 FROM products WHERE id=? AND branch_id=1", (product_id,)).fetchone():
                    raise ERPError("Product not found", 404)
                normalized.append((product_id, quantity, unit_cost))
                total += quantity * unit_cost
            cursor = conn.execute(
                "INSERT INTO purchase_orders(branch_id, supplier_id, total_paisa) VALUES (1, ?, ?)",
                (supplier_id, total),
            )
            conn.executemany(
                """INSERT INTO purchase_order_items
                   (purchase_order_id, product_id, quantity, unit_cost_paisa) VALUES (?, ?, ?, ?)""",
                [(cursor.lastrowid, *item) for item in normalized],
            )
            self._audit(conn, 1, "created", "purchase_order", cursor.lastrowid, f"total_paisa={total}")
            return cursor.lastrowid

    def list_purchase_orders(self):
        with self.connect() as conn:
            orders = self._rows(
                conn, """SELECT po.*, s.name AS supplier_name FROM purchase_orders po
                         JOIN suppliers s ON s.id=po.supplier_id
                         WHERE po.branch_id=1 ORDER BY po.id DESC"""
            )
            for order in orders:
                order["items"] = self._rows(
                    conn, """SELECT poi.*, p.name AS product_name FROM purchase_order_items poi
                             JOIN products p ON p.id=poi.product_id WHERE poi.purchase_order_id=?""",
                    (order["id"],),
                )
            return orders

    def receive_purchase_order(self, order_id, data):
        received = data.get("items")
        if not isinstance(received, list) or not received:
            raise ERPError("Specify the quantities received")
        with self.connect() as conn:
            order = conn.execute(
                "SELECT * FROM purchase_orders WHERE id=? AND branch_id=1", (order_id,)
            ).fetchone()
            if not order:
                raise ERPError("Purchase order not found", 404)
            lines, total = [], 0
            for line in received:
                item_id = self._positive_int(line.get("item_id"), "purchase order item")
                quantity = self._positive_int(line.get("quantity"), "received quantity")
                item = conn.execute(
                    """SELECT poi.*, p.qty_on_hand, p.cost_paisa, p.name
                       FROM purchase_order_items poi JOIN products p ON p.id=poi.product_id
                       WHERE poi.id=? AND poi.purchase_order_id=?""", (item_id, order_id)
                ).fetchone()
                if not item or item["received_quantity"] + quantity > item["quantity"]:
                    raise ERPError("Received quantity exceeds the outstanding order quantity")
                new_quantity = item["qty_on_hand"] + quantity
                new_cost = (item["qty_on_hand"] * item["cost_paisa"] +
                            quantity * item["unit_cost_paisa"] + new_quantity // 2) // new_quantity
                conn.execute(
                    "UPDATE products SET qty_on_hand=?, cost_paisa=? WHERE id=?",
                    (new_quantity, new_cost, item["product_id"]),
                )
                conn.execute(
                    "UPDATE purchase_order_items SET received_quantity=received_quantity+? WHERE id=?",
                    (quantity, item_id),
                )
                received_value = quantity * item["unit_cost_paisa"]
                total += received_value
                lines.append((item["product_id"], item["name"], quantity, new_cost, received_value))
            remaining = conn.execute(
                "SELECT COUNT(*) AS count FROM purchase_order_items WHERE purchase_order_id=? AND received_quantity<quantity",
                (order_id,),
            ).fetchone()["count"]
            conn.execute(
                "UPDATE purchase_orders SET status=? WHERE id=?",
                ("partial" if remaining else "received", order_id),
            )
            self._post(conn, 1, f"grn-{uuid.uuid4().hex[:12]}", date.today().isoformat(),
                       f"Goods received for PO-{order_id}", f"PO-{order_id}", [
                           ("1200", "Inventory", total, 0), ("2000", "Accounts Payable", 0, total),
                       ])
            self._audit(conn, 1, "received_goods", "purchase_order", order_id, f"received_paisa={total}")
            return {"received_paisa": total, "items": lines}

    def checkout(self, data):
        items, payments = data.get("items"), data.get("payments")
        if not isinstance(items, list) or not items:
            raise ERPError("Add at least one item to the sale")
        if not isinstance(payments, list) or not payments:
            raise ERPError("Add at least one payment method")
        allowed = {"cash": ("1000", "Cash"), "card": ("1010", "Card Clearing"),
                   "bank_transfer": ("1020", "Bank")}
        with self.connect() as conn:
            lines, total, cogs = [], 0, 0
            for item in items:
                product_id = self._positive_int(item.get("product_id"), "product")
                quantity = self._positive_int(item.get("quantity"), "quantity")
                product = conn.execute(
                    "SELECT * FROM products WHERE id=? AND branch_id=1 AND active=1", (product_id,)
                ).fetchone()
                if not product:
                    raise ERPError("Product not found", 404)
                if product["qty_on_hand"] < quantity:
                    raise ERPError(f"Insufficient stock for {product['name']}")
                line_total = quantity * product["price_paisa"]
                total += line_total
                cogs += quantity * product["cost_paisa"]
                lines.append((product, quantity, line_total))
            normalized_payments, paid = [], 0
            for payment in payments:
                method = payment.get("method")
                if method not in allowed:
                    raise ERPError("Payment method must be cash, card, or bank_transfer")
                value = paisa(payment.get("amount"), "payment amount")
                if value:
                    normalized_payments.append((method, value))
                    paid += value
            if paid != total:
                raise ERPError("Payment splits must equal the invoice total")
            staff_id = data.get("staff_id")
            if staff_id is not None and not conn.execute(
                "SELECT 1 FROM staff WHERE id=? AND branch_id=1 AND active=1", (staff_id,)
            ).fetchone():
                raise ERPError("Staff member not found", 404)
            customer_name = str(data.get("customer_name") or "").strip()
            customer_phone = str(data.get("customer_phone") or "").strip()
            invoice_no = f"NX-{date.today():%y%m%d}-{uuid.uuid4().hex[:6].upper()}"
            cursor = conn.execute(
                """INSERT INTO invoices
                   (branch_id, invoice_no, customer_name, customer_phone, staff_id, subtotal_paisa, total_paisa)
                   VALUES (1, ?, ?, ?, ?, ?, ?)""",
                (invoice_no, customer_name, customer_phone, staff_id, total, total),
            )
            invoice_id = cursor.lastrowid
            for product, quantity, _ in lines:
                conn.execute(
                    """INSERT INTO invoice_items(invoice_id, product_id, quantity, unit_price_paisa, unit_cost_paisa)
                       VALUES (?, ?, ?, ?, ?)""",
                    (invoice_id, product["id"], quantity, product["price_paisa"], product["cost_paisa"]),
                )
                conn.execute("UPDATE products SET qty_on_hand=qty_on_hand-? WHERE id=?",
                             (quantity, product["id"]))
            transaction_id = f"sale-{invoice_id}"
            ledger_lines = [(allowed[method][0], allowed[method][1], amount, 0)
                            for method, amount in normalized_payments]
            ledger_lines += [("4000", "Sales Revenue", 0, total),
                             ("5000", "Cost of Goods Sold", cogs, 0),
                             ("1200", "Inventory", 0, cogs)]
            self._post(conn, 1, transaction_id, date.today().isoformat(),
                       "Point of sale", invoice_no, ledger_lines)
            self._audit(conn, 1, "created", "invoice", invoice_id, invoice_no)
            return {"id": invoice_id, "invoice_no": invoice_no, "total_paisa": total,
                    "total": amount_from_paisa(total), "customer_name": customer_name,
                    "customer_phone": customer_phone}

    def create_expense(self, data):
        category = str(data.get("category", "")).strip()
        description = str(data.get("description", "")).strip()
        method = data.get("payment_method")
        if not category or not description:
            raise ERPError("Expense category and description are required")
        methods = {"cash": ("1000", "Cash"), "card": ("1010", "Card Clearing"),
                   "bank_transfer": ("1020", "Bank")}
        if method not in methods:
            raise ERPError("Choose cash, card, or bank transfer")
        amount = paisa(data.get("amount"), "expense amount")
        if not amount:
            raise ERPError("Expense amount must be greater than zero")
        with self.connect() as conn:
            cursor = conn.execute(
                """INSERT INTO expenses(branch_id, category, description, amount_paisa, payment_method)
                   VALUES (1, ?, ?, ?, ?)""", (category, description, amount, method)
            )
            expense_code = {"Rent": "6100", "Utilities": "6110", "Salaries": "6120",
                            "Marketing": "6130"}.get(category, "6190")
            self._post(conn, 1, f"expense-{cursor.lastrowid}", date.today().isoformat(),
                       description, f"EXP-{cursor.lastrowid}", [
                           (expense_code, category, amount, 0),
                           (methods[method][0], methods[method][1], 0, amount),
                       ])
            self._audit(conn, 1, "created", "expense", cursor.lastrowid, description)
            return cursor.lastrowid

    @staticmethod
    def _date_filter(start, end):
        if start:
            try:
                date.fromisoformat(start)
            except ValueError:
                raise ERPError("Start date must use YYYY-MM-DD")
        if end:
            try:
                date.fromisoformat(end)
            except ValueError:
                raise ERPError("End date must use YYYY-MM-DD")
        if start and end and start > end:
            raise ERPError("Start date must not be after end date")

    def trial_balance(self, start="", end=""):
        self._date_filter(start, end)
        clauses, params = ["branch_id=1"], []
        if start:
            clauses.append("entry_date>=?")
            params.append(start)
        if end:
            clauses.append("entry_date<=?")
            params.append(end)
        with self.connect() as conn:
            rows = self._rows(
                conn, f"""SELECT account_code, account_name, SUM(debit_paisa) AS debit_paisa,
                           SUM(credit_paisa) AS credit_paisa FROM ledger_entries
                           WHERE {' AND '.join(clauses)} GROUP BY account_code, account_name
                           ORDER BY account_code""", params,
            )
            for row in rows:
                row["debit"] = amount_from_paisa(row["debit_paisa"])
                row["credit"] = amount_from_paisa(row["credit_paisa"])
            return {"rows": rows, "debit_total": amount_from_paisa(sum(r["debit_paisa"] for r in rows)),
                    "credit_total": amount_from_paisa(sum(r["credit_paisa"] for r in rows))}

    def profit_loss(self, start="", end=""):
        self._date_filter(start, end)
        clauses, params = ["branch_id=1"], []
        if start:
            clauses.append("entry_date>=?")
            params.append(start)
        if end:
            clauses.append("entry_date<=?")
            params.append(end)
        with self.connect() as conn:
            rows = self._rows(
                conn, f"""SELECT account_code, account_name, SUM(debit_paisa) AS debit,
                           SUM(credit_paisa) AS credit FROM ledger_entries
                           WHERE {' AND '.join(clauses)} AND
                           (account_code LIKE '4%' OR account_code LIKE '5%' OR account_code LIKE '6%')
                           GROUP BY account_code, account_name ORDER BY account_code""", params,
            )
            revenue = sum(r["credit"] - r["debit"] for r in rows if r["account_code"].startswith("4"))
            expenses = sum(r["debit"] - r["credit"] for r in rows if r["account_code"].startswith(("5", "6")))
            return {"revenue": amount_from_paisa(revenue), "expenses": amount_from_paisa(expenses),
                    "net_profit": amount_from_paisa(revenue - expenses),
                    "rows": [{**row, "amount": amount_from_paisa(
                        row["credit"] - row["debit"] if row["account_code"].startswith("4")
                        else row["debit"] - row["credit"])} for row in rows]}

    def list_bookings(self):
        with self.connect() as conn:
            return self._rows(conn, "SELECT * FROM bookings WHERE branch_id=1 ORDER BY starts_at")

    def create_booking(self, data):
        name, service, starts_at = (str(data.get(field, "")).strip()
                                    for field in ("customer_name", "service", "starts_at"))
        if not name or not service or not starts_at:
            raise ERPError("Customer, service, and booking time are required")
        with self.connect() as conn:
            cursor = conn.execute(
                """INSERT INTO bookings(branch_id, customer_name, customer_phone, service, starts_at)
                   VALUES (1, ?, ?, ?, ?)""",
                (name, str(data.get("customer_phone") or "").strip(), service, starts_at),
            )
            self._audit(conn, 1, "created", "booking", cursor.lastrowid, service)
            return cursor.lastrowid

    def list_staff(self):
        with self.connect() as conn:
            return self._rows(conn, "SELECT * FROM staff WHERE branch_id=1 AND active=1 ORDER BY name")

    def create_staff(self, data):
        name = str(data.get("name", "")).strip()
        if not name:
            raise ERPError("Staff name is required")
        salary = paisa(data.get("monthly_salary"), "monthly salary")
        try:
            commission = float(data.get("commission_percent", 0))
        except (TypeError, ValueError):
            raise ERPError("Commission must be a percentage")
        if not 0 <= commission <= 100:
            raise ERPError("Commission must be between 0 and 100")
        with self.connect() as conn:
            cursor = conn.execute(
                """INSERT INTO staff(branch_id, name, monthly_salary_paisa, commission_percent)
                   VALUES (1, ?, ?, ?)""", (name, salary, commission)
            )
            self._audit(conn, 1, "created", "staff", cursor.lastrowid, name)
            return cursor.lastrowid

    def create_payroll(self, data):
        start, end = str(data.get("period_start", "")), str(data.get("period_end", ""))
        self._date_filter(start, end)
        if not start or not end:
            raise ERPError("Payroll start and end dates are required")
        with self.connect() as conn:
            staff = self._rows(conn, "SELECT * FROM staff WHERE branch_id=1 AND active=1 ORDER BY id")
            results, total = [], 0
            for person in staff:
                sales = conn.execute(
                    """SELECT COALESCE(SUM(total_paisa),0) AS sales FROM invoices
                       WHERE staff_id=? AND date(created_at)>=date(?) AND date(created_at)<=date(?)""",
                    (person["id"], start, end),
                ).fetchone()["sales"]
                base = round(person["monthly_salary_paisa"] *
                             ((date.fromisoformat(end) - date.fromisoformat(start)).days + 1) / 30)
                commission = round(sales * person["commission_percent"] / 100)
                amount = base + commission
                results.append((person["id"], base, sales, commission, amount, person["name"]))
                total += amount
            cursor = conn.execute(
                """INSERT INTO payroll_runs(branch_id, period_start, period_end, total_paisa)
                   VALUES (1, ?, ?, ?)""", (start, end, total)
            )
            conn.executemany(
                """INSERT INTO payroll_items
                   (payroll_run_id, staff_id, base_paisa, sales_paisa, commission_paisa, total_paisa)
                   VALUES (?, ?, ?, ?, ?, ?)""",
                [(cursor.lastrowid, staff_id, base, sales, commission, amount)
                 for staff_id, base, sales, commission, amount, _ in results],
            )
            if total:
                self._post(conn, 1, f"payroll-{cursor.lastrowid}", date.today().isoformat(),
                           "Payroll accrual", f"PAY-{cursor.lastrowid}", [
                               ("6120", "Salaries Expense", total, 0),
                               ("2100", "Payroll Payable", 0, total),
                           ])
            self._audit(conn, 1, "created", "payroll_run", cursor.lastrowid, f"total_paisa={total}")
            return {"id": cursor.lastrowid, "total": amount_from_paisa(total),
                    "items": [{"staff_name": r[5], "base": amount_from_paisa(r[1]),
                               "sales": amount_from_paisa(r[2]), "commission": amount_from_paisa(r[3]),
                               "total": amount_from_paisa(r[4])} for r in results]}

    def list_customer_shops(self, include_inactive=False, public=False):
        with self.connect() as conn:
            clause = "" if include_inactive else "WHERE active=1"
            columns = "id, name" if public else "id, name, phone, active"
            return self._rows(
                conn, f"SELECT {columns} FROM customer_shops {clause} ORDER BY id"
            )

    def create_customer_shop(self, data):
        name = str(data.get("name", "")).strip()
        phone = str(data.get("phone") or "").strip()
        if not name or len(name) > 100 or len(phone) > 40:
            raise ERPError("Shop name is required and must be at most 100 characters")
        with self.connect() as conn:
            try:
                cursor = conn.execute(
                    "INSERT INTO customer_shops(name, phone) VALUES (?, ?)", (name, phone)
                )
            except sqlite3.IntegrityError as exc:
                raise ERPError("A shop with that name already exists") from exc
            self._audit(conn, 1, "created", "customer_shop", cursor.lastrowid, name)
            return cursor.lastrowid

    def update_customer_shop(self, shop_id, data, active=None):
        shop_id = self._positive_int(shop_id, "shop")
        with self.connect() as conn:
            shop = conn.execute("SELECT * FROM customer_shops WHERE id=?", (shop_id,)).fetchone()
            if not shop:
                raise ERPError("Shop not found", 404)
            name = str(data.get("name", shop["name"])).strip()
            phone = str(data.get("phone", shop["phone"])).strip()
            if not name or len(name) > 100 or len(phone) > 40:
                raise ERPError("Shop name is required and must be at most 100 characters")
            new_active = int(shop["active"] if active is None else active)
            try:
                conn.execute(
                    "UPDATE customer_shops SET name=?, phone=?, active=? WHERE id=?",
                    (name, phone, new_active, shop_id),
                )
            except sqlite3.IntegrityError as exc:
                raise ERPError("A shop with that name already exists") from exc
            self._audit(conn, 1, "updated", "customer_shop", shop_id, name)

    def list_order_products(self, include_prices=False, include_inactive=False):
        with self.connect() as conn:
            clauses = [] if include_inactive else ["active=1"]
            if not include_inactive:
                clauses.append("price_per_unit_paisa > 0")
            where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
            columns = "id, name, unit, active, price_per_unit_paisa" if include_prices else "id, name, unit, active"
            return self._rows(
                conn, f"SELECT {columns} FROM order_products {where} ORDER BY name"
            )

    def create_order_product(self, data):
        name = str(data.get("name", "")).strip()
        unit = data.get("unit")
        price = paisa(data.get("price"), "product price")
        if not name or len(name) > 100:
            raise ERPError("Product name is required and must be at most 100 characters")
        if unit not in ("kg", "piece"):
            raise ERPError("Product unit must be kg or piece")
        with self.connect() as conn:
            try:
                cursor = conn.execute(
                    "INSERT INTO order_products(name, unit, price_per_unit_paisa) VALUES (?, ?, ?)",
                    (name, unit, price),
                )
            except sqlite3.IntegrityError as exc:
                raise ERPError("A product with that name already exists") from exc
            self._audit(conn, 1, "created", "order_product", cursor.lastrowid, name)
            return cursor.lastrowid

    def update_order_product(self, product_id, data, active=None):
        product_id = self._positive_int(product_id, "product")
        with self.connect() as conn:
            product = conn.execute("SELECT * FROM order_products WHERE id=?", (product_id,)).fetchone()
            if not product:
                raise ERPError("Product not found", 404)
            name = str(data.get("name", product["name"])).strip()
            unit = data.get("unit", product["unit"])
            price = paisa(data.get("price", product["price_per_unit_paisa"] / 100), "product price")
            new_active = int(product["active"] if active is None else active)
            if not name or len(name) > 100:
                raise ERPError("Product name is required and must be at most 100 characters")
            if unit not in ("kg", "piece"):
                raise ERPError("Product unit must be kg or piece")
            try:
                conn.execute(
                    """UPDATE order_products SET name=?, unit=?, price_per_unit_paisa=?, active=?
                       WHERE id=?""", (name, unit, price, new_active, product_id),
                )
            except sqlite3.IntegrityError as exc:
                raise ERPError("A product with that name already exists") from exc
            self._audit(conn, 1, "updated", "order_product", product_id, name)

    def create_shop_order(self, data):
        shop_id = self._positive_int(data.get("shop_id"), "shop")
        items = data.get("items")
        if not isinstance(items, list) or not items or len(items) > 100:
            raise ERPError("Add between 1 and 100 products to the order")
        if any(not isinstance(item, dict) for item in items):
            raise ERPError("Each order line must be a product and quantity")
        notes = str(data.get("notes") or "").strip()
        if len(notes) > 500:
            raise ERPError("Order notes must be 500 characters or fewer")
        with self.connect() as conn:
            shop = conn.execute(
                "SELECT name FROM customer_shops WHERE id=? AND active=1", (shop_id,)
            ).fetchone()
            if not shop:
                raise ERPError("This shop is no longer available", 404)
            normalized, total = [], 0
            seen = set()
            for item in items:
                product_id = self._positive_int(item.get("product_id"), "product")
                if product_id in seen:
                    raise ERPError("Each product can only be listed once per order")
                seen.add(product_id)
                try:
                    quantity = Decimal(str(item.get("quantity", "")))
                except (InvalidOperation, TypeError, ValueError) as exc:
                    raise ERPError("Product weight or quantity must be a valid number") from exc
                if not quantity.is_finite() or quantity <= 0 or quantity > 999999:
                    raise ERPError("Product weight or quantity must be greater than zero")
                if quantity.as_tuple().exponent < -3:
                    raise ERPError("Product weight or quantity can have at most three decimal places")
                milli = int(quantity * 1000)
                product = conn.execute(
                    """SELECT id, name, unit, price_per_unit_paisa FROM order_products
                       WHERE id=? AND active=1 AND price_per_unit_paisa>0""", (product_id,)
                ).fetchone()
                if not product:
                    raise ERPError("Product not found or price not configured", 404)
                if product["unit"] == "piece" and milli % 1000:
                    raise ERPError("Quantity for piece-based products must be a whole number")
                if milli < 1:
                    raise ERPError("Product weight or quantity must be at least 0.001")
                line_total = (product["price_per_unit_paisa"] * milli + 500) // 1000
                if line_total > MAX_SQLITE_INTEGER or total > MAX_SQLITE_INTEGER - line_total:
                    raise ERPError("Order total is too large")
                normalized.append((product, milli, line_total))
                total += line_total
            order_number = f"AN-{date.today():%y%m%d}-{uuid.uuid4().hex[:8].upper()}"
            cursor = conn.execute(
                """INSERT INTO shop_orders(order_number, shop_id, total_paisa, notes)
                   VALUES (?, ?, ?, ?)""", (order_number, shop_id, total, notes),
            )
            order_id = cursor.lastrowid
            conn.executemany(
                """INSERT INTO shop_order_items
                   (order_id, product_id, product_name, unit, quantity_milli, unit_price_paisa,
                    line_total_paisa) VALUES (?, ?, ?, ?, ?, ?, ?)""",
                [(order_id, product["id"], product["name"], product["unit"], milli,
                  product["price_per_unit_paisa"], line_total)
                 for product, milli, line_total in normalized],
            )
            self._audit(conn, 1, "created", "shop_order", order_id, order_number)
            return {"id": order_id, "order_number": order_number, "item_count": len(normalized)}

    def list_shop_orders(self, order_date="", shop_id=None, include_prices=False):
        if order_date:
            self._date_filter(order_date, order_date)
        clauses, params = [], []
        if order_date:
            clauses.append("date(o.created_at)=date(?)")
            params.append(order_date)
        if shop_id is not None:
            clauses.append("o.shop_id=?")
            params.append(self._positive_int(shop_id, "shop"))
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        with self.connect() as conn:
            orders = self._rows(
                conn, f"""SELECT o.id, o.order_number, o.shop_id, s.name AS shop_name,
                    o.status, o.total_paisa, o.paid_paisa, o.notes, o.created_at
                    FROM shop_orders o JOIN customer_shops s ON s.id=o.shop_id
                    {where} ORDER BY o.id DESC LIMIT 300""", params,
            )
            for order in orders:
                order["balance_paisa"] = order["total_paisa"] - order["paid_paisa"]
                order["items"] = self._rows(
                    conn, """SELECT id, product_name, unit, quantity_milli,
                        unit_price_paisa, line_total_paisa FROM shop_order_items
                        WHERE order_id=? ORDER BY id""", (order["id"],),
                )
                for item in order["items"]:
                    item["shipments"] = []
                    item["shipped_weight_milli"] = 0
                order["shipments"] = self._rows(
                    conn,
                    """SELECT ss.id, ss.order_item_id, oi.product_name,
                              ss.total_weight_milli, ss.created_at
                       FROM shop_shipments ss
                       LEFT JOIN shop_order_items oi ON oi.id=ss.order_item_id
                       WHERE ss.order_id=? ORDER BY ss.id""",
                    (order["id"],),
                )
                order["shipped_weight_milli"] = 0
                for shipment in order["shipments"]:
                    shipment["trays"] = self._rows(
                        conn,
                        """SELECT tray_number, weight_milli FROM shop_shipment_trays
                           WHERE shipment_id=? ORDER BY tray_number""",
                        (shipment["id"],),
                    )
                    order["shipped_weight_milli"] += shipment["total_weight_milli"]
                    item = next(
                        (candidate for candidate in order["items"]
                         if candidate["id"] == shipment["order_item_id"]),
                        None,
                    )
                    if item:
                        item["shipments"].append(shipment)
                        item["shipped_weight_milli"] += shipment["total_weight_milli"]
                if not include_prices:
                    for item in order["items"]:
                        item.pop("unit_price_paisa")
                        item.pop("line_total_paisa")
                    for key in ("total_paisa", "paid_paisa", "balance_paisa"):
                        order.pop(key)
                    order.pop("status")
            return orders

    def record_shop_shipment(self, order_id, order_item_id, data):
        order_id = self._positive_int(order_id, "order")
        order_item_id = self._positive_int(order_item_id, "ordered product")
        raw_weights = data.get("weights")
        if not isinstance(raw_weights, list) or not 1 <= len(raw_weights) <= 100:
            raise ERPError("Enter the weight for between 1 and 100 trays")
        weights = []
        total_weight = 0
        for raw_weight in raw_weights:
            try:
                weight = Decimal(str(raw_weight))
            except (InvalidOperation, TypeError, ValueError) as exc:
                raise ERPError("Each tray weight must be a valid number in kg") from exc
            if not weight.is_finite() or weight <= 0:
                raise ERPError("Each tray weight must be greater than zero")
            if weight.as_tuple().exponent < -3:
                raise ERPError("Tray weights can have at most three decimal places")
            if weight > Decimal(MAX_SQLITE_INTEGER) / 1000:
                raise ERPError("Total shipment weight is too large")
            weight_milli = int(weight * 1000)
            if weight_milli < 1:
                raise ERPError("Each tray must weigh at least 0.001 kg")
            if total_weight > MAX_SQLITE_INTEGER - weight_milli:
                raise ERPError("Total shipment weight is too large")
            weights.append(weight_milli)
            total_weight += weight_milli

        with self.connect() as conn:
            order = conn.execute(
                "SELECT status FROM shop_orders WHERE id=?", (order_id,)
            ).fetchone()
            if not order:
                raise ERPError("Order not found", 404)
            if order["status"] == "cancelled":
                raise ERPError("Cannot record a shipment for a cancelled order")
            item = conn.execute(
                """SELECT product_name FROM shop_order_items
                   WHERE id=? AND order_id=?""",
                (order_item_id, order_id),
            ).fetchone()
            if not item:
                raise ERPError("Product is not part of this order", 404)
            cursor = conn.execute(
                """INSERT INTO shop_shipments(order_id, order_item_id, total_weight_milli)
                   VALUES (?, ?, ?)""",
                (order_id, order_item_id, total_weight),
            )
            conn.executemany(
                """INSERT INTO shop_shipment_trays
                   (shipment_id, tray_number, weight_milli) VALUES (?, ?, ?)""",
                [(cursor.lastrowid, number, weight)
                 for number, weight in enumerate(weights, start=1)],
            )
            self._audit(
                conn, 1, "recorded", "shop_shipment", cursor.lastrowid,
                f"order_id={order_id}; order_item_id={order_item_id}; "
                f"trays={len(weights)}; weight_milli={total_weight}",
            )
            return {
                "id": cursor.lastrowid,
                "order_id": order_id,
                "order_item_id": order_item_id,
                "product_name": item["product_name"],
                "tray_count": len(weights),
                "total_weight_milli": total_weight,
            }

    def order_dashboard(self, order_date=""):
        order_date = order_date or date.today().isoformat()
        self._date_filter(order_date, order_date)
        with self.connect() as conn:
            totals = conn.execute(
                """SELECT COALESCE(SUM(total_paisa), 0) AS sales, COUNT(*) AS order_count
                    FROM shop_orders WHERE status!='cancelled' AND date(created_at)=date(?)""",
                (order_date,),
            ).fetchone()
            collections = conn.execute(
                """SELECT COALESCE(SUM(amount_paisa), 0) AS collected
                   FROM shop_payments WHERE date(created_at)=date(?)""",
                (order_date,),
            ).fetchone()["collected"]
            outstanding = conn.execute(
                """SELECT COALESCE(SUM(total_paisa-paid_paisa), 0) AS outstanding
                   FROM shop_orders WHERE status='open'"""
            ).fetchone()["outstanding"]
            shops = self._rows(conn, """SELECT s.id, s.name, s.phone,
                COALESCE((SELECT SUM(o.total_paisa) FROM shop_orders o
                    WHERE o.shop_id=s.id AND o.status!='cancelled'
                    AND date(o.created_at)=date(?)), 0) AS sales_paisa,
                COALESCE((SELECT SUM(p.amount_paisa) FROM shop_payments p
                    JOIN shop_orders o ON o.id=p.order_id
                    WHERE o.shop_id=s.id AND date(p.created_at)=date(?)), 0) AS collected_paisa,
                COALESCE((SELECT SUM(o.total_paisa-o.paid_paisa) FROM shop_orders o
                    WHERE o.shop_id=s.id AND o.status='open'), 0) AS balance_paisa
                FROM customer_shops s WHERE s.active=1 ORDER BY s.id""",
                (order_date, order_date))
            return {
                "date": order_date, "sales_paisa": totals["sales"],
                "collected_paisa": collections, "outstanding_paisa": outstanding,
                "order_count": totals["order_count"], "shops": shops,
            }

    def order_history(self):
        end_date = date.today() - timedelta(days=1)
        start_date = end_date - timedelta(days=13)
        start, end = start_date.isoformat(), end_date.isoformat()
        days = {
            (start_date + timedelta(days=offset)).isoformat(): {
                "date": (start_date + timedelta(days=offset)).isoformat(),
                "sales_paisa": 0,
                "order_count": 0,
                "collected_paisa": 0,
                "outstanding_paisa": 0,
            }
            for offset in range(14)
        }
        with self.connect() as conn:
            orders = self._rows(
                conn,
                """SELECT date(created_at) AS order_date,
                          COALESCE(SUM(total_paisa), 0) AS sales_paisa,
                          COUNT(*) AS order_count
                   FROM shop_orders
                   WHERE status!='cancelled'
                     AND date(created_at)>=date(?) AND date(created_at)<=date(?)
                   GROUP BY date(created_at)""",
                (start, end),
            )
            payments = self._rows(
                conn,
                """SELECT date(created_at) AS payment_date,
                          COALESCE(SUM(amount_paisa), 0) AS collected_paisa
                   FROM shop_payments
                   WHERE date(created_at)>=date(?) AND date(created_at)<=date(?)
                   GROUP BY date(created_at)""",
                (start, end),
            )
            outstanding = self._rows(
                conn,
                """SELECT date(created_at) AS order_date,
                          COALESCE(SUM(total_paisa-paid_paisa), 0) AS outstanding_paisa
                   FROM shop_orders
                   WHERE status='open'
                     AND date(created_at)>=date(?) AND date(created_at)<=date(?)
                   GROUP BY date(created_at)""",
                (start, end),
            )
        for row in orders:
            day = days.get(str(row["order_date"]))
            if day:
                day["sales_paisa"] = row["sales_paisa"]
                day["order_count"] = row["order_count"]
        for row in payments:
            day = days.get(str(row["payment_date"]))
            if day:
                day["collected_paisa"] = row["collected_paisa"]
        for row in outstanding:
            day = days.get(str(row["order_date"]))
            if day:
                day["outstanding_paisa"] = row["outstanding_paisa"]
        return list(days.values())

    def record_shop_payment(self, order_id, data):
        order_id = self._positive_int(order_id, "order")
        amount = paisa(data.get("amount"), "payment amount")
        note = str(data.get("note") or "").strip()
        if not amount:
            raise ERPError("Payment must be greater than zero")
        if len(note) > 250:
            raise ERPError("Payment note must be 250 characters or fewer")
        with self.connect() as conn:
            order = conn.execute("SELECT * FROM shop_orders WHERE id=?", (order_id,)).fetchone()
            if not order:
                raise ERPError("Order not found", 404)
            balance = order["total_paisa"] - order["paid_paisa"]
            if amount > balance:
                raise ERPError("Payment cannot exceed the remaining balance")
            paid = order["paid_paisa"] + amount
            conn.execute(
                "INSERT INTO shop_payments(order_id, amount_paisa, note) VALUES (?, ?, ?)",
                (order_id, amount, note),
            )
            conn.execute(
                "UPDATE shop_orders SET paid_paisa=?, status=? WHERE id=?",
                (paid, "paid" if paid == order["total_paisa"] else "open", order_id),
            )
            self._audit(conn, 1, "payment", "shop_order", order_id, f"amount_paisa={amount}")
            return {"paid_paisa": paid, "balance_paisa": order["total_paisa"] - paid,
                    "status": "paid" if paid == order["total_paisa"] else "open"}
