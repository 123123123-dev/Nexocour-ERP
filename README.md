# Nexocour ERP

A branch-focused ERP for bakery and confectionery orders. The order portal supports buyer requests, employee packing lists, product prices, and shop payment balances. The existing business workspace also includes inventory, POS, purchasing, double-entry accounting, bookings, and payroll.

## Run locally

```bash
python3 -m pip install -r requirements.txt
python3 server.py
```

Open [http://127.0.0.1:8000](http://127.0.0.1:8000). The Python API stores data in SQLite at `data/erp.sqlite3` (override with `ERP_DB_PATH`) and binds to loopback.

The plain app URL opens the workspace chooser. Direct links use `?workspace=admin`, `?workspace=employee`, or `?workspace=buyer`; add `&section=products` (Admin) or `&section=new-order` (Employee) to open a specific section.

## Frontend development

The React/TypeScript entry is in `frontend/src`. Run `npm install` once, start the Python server with `python3 server.py`, then run `npm run dev` in another terminal. Vite serves the frontend on port 5173 and proxies API requests to port 8000. Run `npm run build` to generate the static frontend in `static/` for deployment. Existing screen workflows are currently kept working through `static/app.js` while they are migrated into React.

## First sign-in

The home screen offers three workspaces:

- **Admin** — password-protected management for shops, products, prices, sales, payments, and access settings.
- **Buyer** — an open order form for selecting a shop and submitting product quantities.
- **Employee** — password-protected shop orders and price-free, printable packing lists.

Initial passwords are **`admin111`** for Admin and **`employ111`** for Employee. Change these from the Admin **Security** tab before entering real business data. Passwords are stored as salted, iterated hashes, and sign-in is rate-limited.

## Shop orders and catalogue

- Eleven example shops (Anbala 1–11) and starter sweets are created automatically. Add, rename, restore, or archive shops and products in Admin.
- Enter selling prices per kilogram or piece in the Admin-only product catalogue. Products without a price cannot be ordered. Buyer and employee APIs omit product prices and order balances entirely.
- Buyers can submit an order; employees can view and filter the shop order queue, submit additional orders, and record shipments separately for each ordered product. For each product (for example, Gulab Jamun), employees enter the weight in kg of every tray sent; the app displays shipment and cumulative product weights as well as the overall order total. Employees can print price-free order sheets, and Admin can view product-specific shipment history.
- Admin shows daily sales, payments collected, and outstanding balances. Amounts start blurred and can be revealed with the eye control. Recording a partial or final payment updates the shop's balance.
- Archived products and shops are retained so existing order history stays intact.

## Existing ERP workspace

With the Python API and a persistent database configured, administrators can use **Business ERP** for the existing point-of-sale and operations tools:

- Product and stock management, supplier purchase orders, and goods receiving with weighted-average-cost updates.
- POS checkout with cash/card/bank-transfer splits, stock validation, invoices, and balanced double-entry postings.
- Expense vouchers, trial balance, and date-filtered profit-and-loss reporting.
- Customer bookings and payroll runs with base salary and sales commission calculations.
- Audit events for operational writes and a responsive, keyboard-friendly browser interface.

## Security

All roles and permissions are enforced by the server, not just hidden in the interface. Financial and catalogue endpoints require the Admin role; employee and buyer order responses do not include prices or payment data. State-changing browser requests are same-origin checked, and session cookies are HTTP-only and same-site.

The development server intentionally binds to loopback. WebAuthn fingerprints require a supported authenticator and a secure browser origin; localhost is supported for local development.

Amounts are stored as integer paisa. The bakery-order ledger and the pre-existing POS/accounting workspace are separate workflows; bakery orders and payments are summarized in the Admin order dashboard.

## Storage and deployment

GitHub Pages redirects visitors to Vercel because Pages cannot run the ERP API. Vercel serves the Vite frontend and the Python API. Configure `SUPABASE_DB_URL` in the Vercel project's Production environment with the Supabase PostgreSQL connection URI, then redeploy. The API also accepts `DATABASE_URL` or `POSTGRES_URL`. Set `APP_ORIGIN` to the exact public HTTPS origin if using a custom domain. Keep database credentials private. Existing browser-only records are cleared on app startup and are not migrated; the Supabase database becomes the source of truth.
