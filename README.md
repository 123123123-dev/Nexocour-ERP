# Nexocour ERP

A branch-focused ERP for bakery and confectionery orders. The order portal supports buyer requests, employee packing lists, product prices, and shop payment balances. The existing business workspace also includes inventory, POS, purchasing, double-entry accounting, bookings, and payroll.

## Run locally

```bash
python3 -m pip install -r requirements.txt
python3 server.py
```

Open [http://127.0.0.1:8000](http://127.0.0.1:8000). The branch order portal saves its data in the current browser. The legacy Python API uses SQLite at `data/erp.sqlite3` (override with `ERP_DB_PATH`) and binds to loopback.

The plain app URL opens the workspace chooser. Direct links use `?workspace=admin`, `?workspace=employee`, or `?workspace=buyer`; add `&section=products` (Admin) or `&section=new-order` (Employee) to open a specific section.

## Frontend development

The React/TypeScript entry is in `frontend/src`. Run `npm install` once, start the Python server with `python3 server.py`, then run `npm run dev` in another terminal. Vite serves the frontend on port 5173 and proxies API requests to port 8000. Run `npm run build` to generate the static frontend in `static/` for deployment. Existing screen workflows are currently kept working through `static/app.js` while they are migrated into React.

## First sign-in

The home screen offers three workspaces:

- **Admin** — local management for shops, products, prices, sales, payments, and access settings.
- **Buyer** — an open order form for selecting a shop and submitting product quantities.
- **Employee** — shop orders and price-free, printable packing lists.

Initial local passwords are **`admin111`** for Admin and **`employ111`** for Employee. These only separate workspace screens; browser-only passwords and data are accessible to anyone using the browser and do not provide real security.

## Shop orders and catalogue

- Eleven example shops (Anbala 1–11) and starter sweets are created automatically. Add, rename, restore, or archive shops and products in Admin.
- Enter selling prices per kilogram or piece in the Admin product catalogue. Products without a price cannot be ordered. Buyer and employee screens omit price fields, but browser storage is not private or secure.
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

In browser-only mode, role screens and passwords do not provide secure access control, and saved data is accessible to anyone using the browser. Do not use this mode for sensitive financial or customer data. The separate Python backend enforces roles server-side when configured.

The development server intentionally binds to loopback. WebAuthn fingerprints require a supported authenticator and a secure browser origin; localhost is supported for local development.

Amounts are stored as integer paisa. The bakery-order ledger and the pre-existing POS/accounting workspace are separate workflows; bakery orders and payments are summarized in the Admin order dashboard.

## Storage and deployment

GitHub Pages redirects visitors to the Vercel deployment because Pages cannot run the ERP API. The branch order portal stores shops, product prices, orders, payments, and shipments in the current browser's local storage; these features do not require a database. Browser data is device-specific, is not securely protected, and is not shared with other users. Clearing browser data or switching devices/browsers can lose it. Do not store sensitive information in browser-only mode.

The legacy Business ERP workspace still uses the Python API and requires a persistent PostgreSQL database. To enable it, create a Supabase project and set `SUPABASE_DB_URL` in Vercel to its pooled PostgreSQL connection URI, then redeploy. Keep the URI private. Browser-local records are not automatically copied to Supabase.
