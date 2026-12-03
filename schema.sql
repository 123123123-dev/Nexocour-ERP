PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS branches (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    currency TEXT NOT NULL DEFAULT 'PKR'
);

CREATE TABLE IF NOT EXISTS profiles (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'operator',
    branch_id INTEGER NOT NULL REFERENCES branches(id)
);

CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    sku TEXT NOT NULL,
    name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'General',
    price_paisa INTEGER NOT NULL CHECK (price_paisa >= 0),
    cost_paisa INTEGER NOT NULL CHECK (cost_paisa >= 0),
    qty_on_hand INTEGER NOT NULL DEFAULT 0 CHECK (qty_on_hand >= 0),
    reorder_level INTEGER NOT NULL DEFAULT 5 CHECK (reorder_level >= 0),
    active INTEGER NOT NULL DEFAULT 1,
    UNIQUE(branch_id, sku)
);

CREATE TABLE IF NOT EXISTS suppliers (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    name TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS customers (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    name TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS staff (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    name TEXT NOT NULL,
    monthly_salary_paisa INTEGER NOT NULL CHECK (monthly_salary_paisa >= 0),
    commission_percent REAL NOT NULL DEFAULT 0 CHECK (commission_percent >= 0 AND commission_percent <= 100),
    active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS purchase_orders (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'partial', 'received')),
    total_paisa INTEGER NOT NULL CHECK (total_paisa >= 0),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS purchase_order_items (
    id INTEGER PRIMARY KEY,
    purchase_order_id INTEGER NOT NULL REFERENCES purchase_orders(id),
    product_id INTEGER NOT NULL REFERENCES products(id),
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    received_quantity INTEGER NOT NULL DEFAULT 0 CHECK (received_quantity >= 0),
    unit_cost_paisa INTEGER NOT NULL CHECK (unit_cost_paisa >= 0)
);

CREATE TABLE IF NOT EXISTS invoices (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    invoice_no TEXT NOT NULL UNIQUE,
    customer_name TEXT NOT NULL DEFAULT '',
    customer_phone TEXT NOT NULL DEFAULT '',
    staff_id INTEGER REFERENCES staff(id),
    subtotal_paisa INTEGER NOT NULL CHECK (subtotal_paisa >= 0),
    total_paisa INTEGER NOT NULL CHECK (total_paisa >= 0),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS invoice_items (
    id INTEGER PRIMARY KEY,
    invoice_id INTEGER NOT NULL REFERENCES invoices(id),
    product_id INTEGER NOT NULL REFERENCES products(id),
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    unit_price_paisa INTEGER NOT NULL CHECK (unit_price_paisa >= 0),
    unit_cost_paisa INTEGER NOT NULL CHECK (unit_cost_paisa >= 0)
);

CREATE TABLE IF NOT EXISTS ledger_entries (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    transaction_id TEXT NOT NULL,
    account_code TEXT NOT NULL,
    account_name TEXT NOT NULL,
    entry_date TEXT NOT NULL,
    description TEXT NOT NULL,
    reference TEXT NOT NULL DEFAULT '',
    debit_paisa INTEGER NOT NULL DEFAULT 0 CHECK (debit_paisa >= 0),
    credit_paisa INTEGER NOT NULL DEFAULT 0 CHECK (credit_paisa >= 0),
    CHECK ((debit_paisa = 0) != (credit_paisa = 0))
);

CREATE INDEX IF NOT EXISTS ledger_date_idx ON ledger_entries(branch_id, entry_date);
CREATE INDEX IF NOT EXISTS products_branch_idx ON products(branch_id, active, name);

CREATE TABLE IF NOT EXISTS expenses (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    category TEXT NOT NULL,
    description TEXT NOT NULL,
    amount_paisa INTEGER NOT NULL CHECK (amount_paisa > 0),
    payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'card', 'bank_transfer')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    customer_name TEXT NOT NULL,
    customer_phone TEXT NOT NULL DEFAULT '',
    service TEXT NOT NULL,
    starts_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'booked' CHECK (status IN ('booked', 'completed', 'cancelled')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS payroll_runs (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    period_start TEXT NOT NULL,
    period_end TEXT NOT NULL,
    total_paisa INTEGER NOT NULL CHECK (total_paisa >= 0),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS payroll_items (
    id INTEGER PRIMARY KEY,
    payroll_run_id INTEGER NOT NULL REFERENCES payroll_runs(id),
    staff_id INTEGER NOT NULL REFERENCES staff(id),
    base_paisa INTEGER NOT NULL CHECK (base_paisa >= 0),
    sales_paisa INTEGER NOT NULL CHECK (sales_paisa >= 0),
    commission_paisa INTEGER NOT NULL CHECK (commission_paisa >= 0),
    total_paisa INTEGER NOT NULL CHECK (total_paisa >= 0)
);

CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    action TEXT NOT NULL,
    entity TEXT NOT NULL,
    entity_id TEXT NOT NULL DEFAULT '',
    details TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_credentials (
    id INTEGER PRIMARY KEY,
    credential_id BLOB NOT NULL UNIQUE,
    public_key BLOB NOT NULL,
    sign_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS auth_sessions (
    token_hash TEXT PRIMARY KEY,
    role TEXT NOT NULL,
    expires_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_login_attempts (
    client_hash TEXT PRIMARY KEY,
    failures INTEGER NOT NULL,
    locked_until REAL NOT NULL
);

CREATE INDEX IF NOT EXISTS auth_sessions_expiry_idx ON auth_sessions(expires_at);

CREATE TABLE IF NOT EXISTS auth_challenges (
    token_hash TEXT NOT NULL,
    challenge_id TEXT NOT NULL,
    purpose TEXT NOT NULL,
    challenge BLOB NOT NULL,
    rp_id TEXT NOT NULL,
    origin TEXT NOT NULL,
    expires_at REAL NOT NULL,
    PRIMARY KEY (token_hash, challenge_id)
);

CREATE TABLE IF NOT EXISTS customer_shops (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    phone TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS order_products (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    unit TEXT NOT NULL CHECK (unit IN ('kg', 'piece')),
    price_per_unit_paisa INTEGER NOT NULL CHECK (price_per_unit_paisa >= 0),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS shop_orders (
    id INTEGER PRIMARY KEY,
    order_number TEXT NOT NULL UNIQUE,
    shop_id INTEGER NOT NULL REFERENCES customer_shops(id),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paid', 'cancelled')),
    total_paisa INTEGER NOT NULL CHECK (total_paisa >= 0),
    paid_paisa INTEGER NOT NULL DEFAULT 0 CHECK (paid_paisa >= 0 AND paid_paisa <= total_paisa),
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS shop_order_items (
    id INTEGER PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES shop_orders(id),
    product_id INTEGER REFERENCES order_products(id),
    product_name TEXT NOT NULL,
    unit TEXT NOT NULL CHECK (unit IN ('kg', 'piece')),
    quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
    unit_price_paisa INTEGER NOT NULL CHECK (unit_price_paisa >= 0),
    line_total_paisa INTEGER NOT NULL CHECK (line_total_paisa >= 0)
);

CREATE TABLE IF NOT EXISTS shop_shipments (
    id INTEGER PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES shop_orders(id),
    order_item_id INTEGER REFERENCES shop_order_items(id),
    total_weight_milli INTEGER NOT NULL CHECK (total_weight_milli > 0),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS shop_shipment_trays (
    id INTEGER PRIMARY KEY,
    shipment_id INTEGER NOT NULL REFERENCES shop_shipments(id),
    tray_number INTEGER NOT NULL CHECK (tray_number > 0),
    weight_milli INTEGER NOT NULL CHECK (weight_milli > 0),
    UNIQUE(shipment_id, tray_number)
);

CREATE TABLE IF NOT EXISTS shop_payments (
    id INTEGER PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES shop_orders(id),
    amount_paisa INTEGER NOT NULL CHECK (amount_paisa > 0),
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS shop_orders_date_idx ON shop_orders(created_at, shop_id);
CREATE INDEX IF NOT EXISTS shop_order_items_order_idx ON shop_order_items(order_id);
CREATE INDEX IF NOT EXISTS shop_shipments_order_idx ON shop_shipments(order_id, created_at);
CREATE INDEX IF NOT EXISTS shop_shipment_trays_shipment_idx ON shop_shipment_trays(shipment_id);
