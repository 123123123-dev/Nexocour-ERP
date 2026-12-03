# Nexocour ERP

A locally hosted, branch-focused ERP for bakery and confectionery orders. The order portal supports buyer requests, employee packing lists, administrator-only product prices, and shop payment balances. The existing business workspace also includes inventory, POS, purchasing, double-entry accounting, bookings, and payroll.

## Run locally

```bash
python3 -m pip install -r requirements.txt
python3 server.py
```

Open [http://127.0.0.1:8000](http://127.0.0.1:8000). SQLite data is stored in `data/erp.sqlite3`; set `ERP_DB_PATH` to use another database file. The app binds to loopback and is designed to run on a trusted local computer.

The plain app URL opens the workspace chooser. Direct links use `?workspace=admin`, `?workspace=employee`, or `?workspace=buyer`; add `&section=products` (Admin) or `&section=new-order` (Employee) to open a specific section. The Business ERP workspace uses `?workspace=erp&section=pos`. Protected links still require the matching sign-in.

## Frontend development

The React/TypeScript entry is in `frontend/src`. Run `npm install` once, start the Python server with `python3 server.py`, then run `npm run dev` in another terminal. Vite serves the frontend on port 5173 and proxies API requests to port 8000. Run `npm run build` to generate the static frontend in `static/` for deployment. Existing screen workflows are currently kept working through `static/app.js` while they are migrated into React.

## First sign-in

The home screen offers three workspaces:

- **Admin** — password-protected management for shops, products, prices, sales, payments, and access settings.
- **Buyer** — an open order form for selecting a shop and submitting product quantities.
- **Employee** — password-protected shop orders and price-free, printable packing lists.

Initial passwords are **`admin111`** for Admin and **`employ111`** for Employee. Change these from the Admin **Security** tab before entering real business data. Passwords are stored as salted, iterated hashes, and sign-in is rate-limited. Changing the shared employee password signs out other employee sessions.

On a supported browser and device, an administrator can enroll a device fingerprint/passkey from **Security**. After enrollment, every Admin sign-in requires both the password and device user verification. Add a replacement device before removing existing devices. The browser or device may offer its secure PIN instead of a fingerprint; biometric enrollment is not available on every device.

## Shop orders and catalogue

- Eleven example shops (Anbala 1–11) and starter sweets are created automatically. Add, rename, restore, or archive shops and products in Admin.
- Enter selling prices per kilogram or piece in the Admin-only product catalogue. Products without a price cannot be ordered. The buyer and employee APIs omit product prices and order balances entirely.
- Buyers can submit an order; employees can view and filter the shop order queue, submit additional orders, and record shipments separately for each ordered product. For each product (for example, Gulab Jamun), employees enter the weight in kg of every tray sent; the app displays shipment and cumulative product weights as well as the overall order total. Employees can print price-free order sheets, and Admin can view product-specific shipment history.
- Admin shows daily sales, payments collected, and outstanding balances. Amounts start blurred and can be revealed with the eye control. Recording a partial or final payment updates the shop's balance.
- Archived products and shops are retained so existing order history stays intact.

## Existing ERP workspace

Administrators can open **Business ERP** for the existing point-of-sale and operations tools:

- Product and stock management, supplier purchase orders, and goods receiving with weighted-average-cost updates.
- POS checkout with cash/card/bank-transfer splits, stock validation, invoices, and balanced double-entry postings.
- Expense vouchers, trial balance, and date-filtered profit-and-loss reporting.
- Customer bookings and payroll runs with base salary and sales commission calculations.
- Audit events for operational writes and a responsive, keyboard-friendly browser interface.

## Security

All roles and permissions are enforced by the local server, not just hidden in the interface. Financial and catalogue endpoints require the Admin role; employee and buyer order responses do not include prices or payment data. State-changing browser requests are same-origin checked, and session cookies are HTTP-only and same-site.

The development server intentionally binds to loopback. WebAuthn fingerprints require a supported authenticator and a secure browser origin; localhost is supported for local development.

Amounts are stored as integer paisa. The bakery-order ledger and the pre-existing POS/accounting workspace are separate workflows; bakery orders and payments are summarized in the Admin order dashboard.

## Deploy to Vercel with Supabase

The Vercel entrypoint is `app.py`. It requires a persistent PostgreSQL database; the app deliberately returns an unavailable response instead of falling back to temporary serverless storage when the database URL is missing.

1. Create a Supabase project and copy its PostgreSQL connection URI. Use the pooled connection URI when available.
2. Import this GitHub repository into Vercel and deploy it with the Python runtime.
3. In the Vercel project's encrypted environment variables, set `SUPABASE_DB_URL` to the connection URI. Set `APP_ORIGIN` to the exact public HTTPS origin, for example `https://erp.example.com`. Do not commit either value or paste database credentials into source code.
4. Redeploy after setting environment variables. On its first request, the app creates the schema and default shops/products in Supabase. It does not import data from a local SQLite database.
5. Sign in with the initial passwords above, change both immediately, and enroll a device passkey/fingerprint from Admin Security. The browser may ask for the device PIN instead of a fingerprint.

Authentication sessions, biometric challenges, login rate limits, orders, catalogue, and payments are stored in PostgreSQL so they work across serverless instances. Keep the Supabase database backed up and restrict access to its connection URI. A deployment cannot be completed until a Vercel project and Supabase database are provisioned and their secrets are configured.
