const content = document.querySelector("#content");
const toast = document.querySelector("#toast");
const roleApp = document.querySelector("#role-app");
const appShell = document.querySelector("#app-shell");
const titles = {
  dashboard: "Overview", pos: "Point of sale", inventory: "Inventory",
  suppliers: "Suppliers & buying", accounting: "Accounting",
  bookings: "Bookings", payroll: "People & payroll",
};
const workspaceSections = {
  admin: ["dashboard", "shops", "products", "security"],
  employee: ["orders", "new-order", "security"],
  buyer: [],
  erp: Object.keys(titles),
};
const state = {
  view: "dashboard", products: [], cart: [], toastTimer: null, role: null,
  screen: "home", workspace: null, adminTab: "dashboard", employeeTab: "orders",
  shops: [], orderProducts: [], orders: [], selectedDate: null,
  selectedShopId: "", biometricAvailable: false, showMoney: false,
};
const money = (paisa) => new Intl.NumberFormat("en-PK", {
  style: "currency", currency: "PKR", maximumFractionDigits: 2,
}).format((Number(paisa) || 0) / 100);
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[char]));
const today = () => new Date().toISOString().slice(0, 10);

function readWorkspaceRoute() {
  const params = new URLSearchParams(window.location.search);
  const workspace = params.get("workspace");
  if (!Object.hasOwn(workspaceSections, workspace)) return { workspace: null };
  const fallback = workspace === "admin" ? "dashboard"
    : workspace === "employee" ? "orders"
      : workspace === "erp" ? "dashboard" : null;
  const requestedSection = params.get("section");
  const section = workspaceSections[workspace].includes(requestedSection)
    ? requestedSection : fallback;
  return { workspace, section };
}

function updateWorkspaceRoute(workspace, section = null, replace = false) {
  state.workspace = workspace;
  const url = new URL(window.location.href);
  if (!workspace) {
    url.searchParams.delete("workspace");
    url.searchParams.delete("section");
  } else {
    url.searchParams.set("workspace", workspace);
    if (section) url.searchParams.set("section", section);
    else url.searchParams.delete("section");
  }
  const method = replace ? "replaceState" : "pushState";
  window.history[method]({}, "", `${url.pathname}${url.search}${url.hash}`);
}

function applyWorkspaceRoute(route) {
  state.workspace = route.workspace;
  if (route.workspace === "admin" && route.section) state.adminTab = route.section;
  if (route.workspace === "employee" && route.section) state.employeeTab = route.section;
  if (route.workspace === "erp" && route.section) state.view = route.section;
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...options.headers },
  });
  if (!response.headers.get("content-type")?.includes("json")) {
    const message = window.location.hostname.endsWith("github.io")
      ? "The live GitHub Pages site does not have the ERP API. Sign-in and data features require the Python backend and PostgreSQL database."
      : `The server returned an unexpected response (${response.status}).`;
    throw new Error(message);
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Request failed");
  return result;
}

function renderBiometricChallenge() {
  state.role = "admin-pending";
  roleApp.innerHTML = `<div class="role-shell"><header class="role-header">${portalBrand()}
    <button class="button secondary" data-action="logout">Cancel sign in</button></header>
    <section class="role-login-box"><div class="eyebrow">SECOND FACTOR REQUIRED</div>
    <h1>Verify your device</h1><p>Your administrator password was accepted. Confirm your device fingerprint or passkey to unlock Admin.</p>
    <div class="role-login-actions"><button class="button primary" data-action="biometric-login">⌁ Continue with device fingerprint</button></div>
    <p class="role-secure-note">If the prompt expired, sign in again with your administrator password to start a new verification.</p></section></div>`;
}

function notify(message, error = false) {
  toast.textContent = message;
  toast.classList.toggle("error", error);
  toast.classList.add("visible");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toast.classList.remove("visible"), 3200);
}

function pageHeading(title, subtitle, action = "") {
  return `<div class="page-heading"><div><div class="eyebrow">NEXUSCORE / ${escapeHtml(title.toUpperCase())}</div><h1>${escapeHtml(title)}</h1><p>${escapeHtml(subtitle)}</p></div>${action}</div>`;
}

function emptyState(message) {
  return `<div class="empty-state"><span class="empty-icon">◇</span><p>${escapeHtml(message)}</p></div>`;
}

function statCard(label, value, note, icon) {
  return `<article class="stat-card"><div class="stat-top"><span>${escapeHtml(label)}</span><i>${icon}</i></div><strong>${value}</strong><small>${escapeHtml(note)}</small></article>`;
}

function table(headers, rows, emptyMessage = "Nothing to show yet.") {
  if (!rows.length) return emptyState(emptyMessage);
  return `<div class="table-wrap"><table><thead><tr>${headers.map((header) => `<th>${header}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
}

async function render(view = state.view) {
  state.view = view;
  document.querySelectorAll(".nav-item").forEach((item) => item.classList.toggle("active", item.dataset.view === view));
  document.querySelector("#page-title").textContent = titles[view];
  try {
    const renderers = {
      dashboard: renderDashboard, pos: renderPOS, inventory: renderInventory,
      suppliers: renderSuppliers, accounting: renderAccounting,
      bookings: renderBookings, payroll: renderPayroll,
    };
    await renderers[view]();
  } catch (error) {
    content.innerHTML = `<div class="error-panel"><strong>Could not load this section</strong><p>${escapeHtml(error.message)}</p><button class="button secondary" data-action="refresh">Try again</button></div>`;
  }
}

async function renderDashboard() {
  const data = await api("/api/dashboard");
  document.querySelector("#branch-name").textContent = data.branch.name;
  const invoiceRows = data.recent_invoices.map((item) => `<tr><td class="mono">${escapeHtml(item.invoice_no)}</td><td>${escapeHtml(item.customer_name || "Walk-in")}</td><td>${new Date(item.created_at + "Z").toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</td><td class="align-right">${money(item.total_paisa)}</td><td><span class="pill success">Paid</span></td></tr>`);
  const lowRows = data.low_stock_items.slice(0, 5).map((item) => `<tr><td><strong>${escapeHtml(item.name)}</strong><small class="cell-sub">${escapeHtml(item.sku)}</small></td><td>${escapeHtml(item.category)}</td><td><span class="pill ${item.qty_on_hand === 0 ? "danger" : "warning"}">${item.qty_on_hand} left</span></td><td>${item.reorder_level} units</td></tr>`);
  content.innerHTML = `${pageHeading("Good day", "Here is what is happening at your branch today.", `<button class="button primary" data-view="pos">＋ New sale</button>`)}
    <div class="stats-grid">${statCard("Today's sales", money(data.today_sales * 100), `${data.today_transactions} completed transactions`, "↗")}
    ${statCard("Active products", data.products, "Across this branch", "▤")}
    ${statCard("Needs attention", data.low_stock, "Items at or below reorder point", "⚑")}
    ${statCard("Branch status", `<span class="live-value">Live</span>`, "Inventory &amp; books in sync", "◉")}</div>
    <div class="section-grid"><section class="panel"><div class="panel-heading"><div><h2>Recent transactions</h2><p>Your latest point-of-sale activity</p></div><button class="text-button" data-view="pos">Open POS →</button></div>
    ${table(["Invoice", "Customer", "Time", "Total", "Status"], invoiceRows, "Completed sales will appear here.")}</section>
    <section class="panel"><div class="panel-heading"><div><h2>Inventory watch</h2><p>Items at or under their reorder point</p></div><button class="text-button" data-view="inventory">View stock →</button></div>
    ${table(["Product", "Category", "On hand", "Reorder at"], lowRows, "Stock levels are healthy.")}</section></div>`;
}

function cartTotal() {
  return state.cart.reduce((total, item) => total + item.price_paisa * item.quantity, 0);
}

function addToCart(id) {
  const product = state.products.find((item) => item.id === Number(id));
  if (!product) return;
  const existing = state.cart.find((item) => item.id === product.id);
  if (existing) {
    if (existing.quantity >= product.qty_on_hand) return notify("No more stock available for this item.", true);
    existing.quantity += 1;
  } else {
    if (product.qty_on_hand < 1) return notify("This product is out of stock.", true);
    state.cart.push({ ...product, quantity: 1 });
  }
  updateCart();
}

function updateCart() {
  const cart = document.querySelector("#cart-items");
  if (!cart) return;
  cart.innerHTML = state.cart.length ? state.cart.map((item) => `<div class="cart-row">
    <div class="cart-product"><strong>${escapeHtml(item.name)}</strong><small>${money(item.price_paisa)} each</small></div>
    <div class="qty-control"><button data-action="decrease" data-id="${item.id}" aria-label="Decrease quantity">−</button><span>${item.quantity}</span><button data-action="increase" data-id="${item.id}" aria-label="Increase quantity">＋</button></div>
    <strong class="cart-line-total">${money(item.price_paisa * item.quantity)}</strong>
  </div>`).join("") : `<div class="cart-empty">Your cart is waiting<br><small>Choose a product to get started</small></div>`;
  const total = cartTotal();
  document.querySelector("#cart-subtotal").textContent = money(total);
  document.querySelector("#cart-total").textContent = money(total);
  document.querySelector("#cash-amount").value = (total / 100).toFixed(2);
  document.querySelector("#card-amount").value = "0.00";
  document.querySelector("#bank-amount").value = "0.00";
  document.querySelector("#checkout-button").disabled = !state.cart.length;
}

async function renderPOS() {
  state.products = await api("/api/products");
  state.staff = await api("/api/staff");
  const products = state.products.map((item) => `<button class="product-tile" data-action="add-item" data-id="${item.id}" ${item.qty_on_hand <= 0 ? "disabled" : ""}>
    <span class="product-category">${escapeHtml(item.category)}</span><strong>${escapeHtml(item.name)}</strong><span class="product-sku">${escapeHtml(item.sku)} · ${item.qty_on_hand} in stock</span><b>${money(item.price_paisa)}</b></button>`).join("");
  content.innerHTML = `${pageHeading("Point of sale", "Build a sale, split payment, and issue a customer invoice.", `<span class="shortcut-hint"><kbd>F2</kbd> Search <kbd>F9</kbd> Checkout</span>`)}
  <div class="pos-layout"><section class="pos-catalog"><div class="search-wrap"><span>⌕</span><input id="product-search" placeholder="Search products by name or SKU…" autocomplete="off"><kbd>F2</kbd></div><div id="product-grid" class="product-grid">${products || emptyState("Add products in Inventory to begin selling.")}</div></section>
  <aside class="cart-panel"><div class="cart-heading"><div><h2>Current sale</h2><p>${state.cart.length} line item${state.cart.length === 1 ? "" : "s"}</p></div><button class="icon-button" data-action="clear-cart" title="Clear cart">×</button></div>
  <div id="cart-items" class="cart-items"></div><div class="customer-fields"><label>Customer name <input id="customer-name" placeholder="Walk-in customer"></label><label>WhatsApp / phone <input id="customer-phone" placeholder="+92 300 1234567" inputmode="tel"></label><label>Sales associate <select id="sale-staff"><option value="">Not assigned</option>${state.staff.map((person) => `<option value="${person.id}">${escapeHtml(person.name)}</option>`).join("")}</select></label></div>
  <div class="totals"><div><span>Subtotal</span><strong id="cart-subtotal">${money(0)}</strong></div><div class="total-row"><span>Total due</span><strong id="cart-total">${money(0)}</strong></div></div>
  <div class="payment-fields"><div class="payment-title">Payment split <span>PKR</span></div><label>Cash <input id="cash-amount" type="number" min="0" step="0.01" value="0.00"></label><label>Card <input id="card-amount" type="number" min="0" step="0.01" value="0.00"></label><label>Bank transfer <input id="bank-amount" type="number" min="0" step="0.01" value="0.00"></label></div>
  <button id="checkout-button" class="button primary checkout-button" data-action="checkout" disabled>Complete sale <span>F9</span></button></aside></div>`;
  updateCart();
}

function filterPOS() {
  const query = document.querySelector("#product-search").value.toLowerCase();
  const matches = state.products.filter((item) => `${item.name} ${item.sku} ${item.category}`.toLowerCase().includes(query));
  document.querySelector("#product-grid").innerHTML = matches.map((item) => `<button class="product-tile" data-action="add-item" data-id="${item.id}" ${item.qty_on_hand <= 0 ? "disabled" : ""}>
    <span class="product-category">${escapeHtml(item.category)}</span><strong>${escapeHtml(item.name)}</strong><span class="product-sku">${escapeHtml(item.sku)} · ${item.qty_on_hand} in stock</span><b>${money(item.price_paisa)}</b></button>`).join("") || emptyState("No products match your search.");
}

async function renderInventory() {
  const products = await api("/api/products");
  state.products = products;
  const rows = products.map((item) => `<tr><td class="mono">${escapeHtml(item.sku)}</td><td><strong>${escapeHtml(item.name)}</strong><small class="cell-sub">${escapeHtml(item.category)}</small></td><td>${money(item.price_paisa)}</td><td>${money(item.cost_paisa)}</td><td><span class="pill ${item.qty_on_hand <= item.reorder_level ? "warning" : "success"}">${item.qty_on_hand}</span></td><td>${item.reorder_level}</td></tr>`);
  content.innerHTML = `${pageHeading("Inventory", "Manage products, pricing, stock levels, and reorder points.", `<button class="button primary" data-action="show-product-form">＋ Add product</button>`)}
    <div class="stats-grid compact-stats">${statCard("Active products", products.length, "In this branch", "▤")}${statCard("Low stock", products.filter((p) => p.qty_on_hand <= p.reorder_level).length, "At or below reorder level", "⚑")}${statCard("Stock value", money(products.reduce((sum, p) => sum + p.qty_on_hand * p.cost_paisa, 0)), "At weighted average cost", "◈")}</div>
    <section class="panel"><div class="panel-heading"><div><h2>Product catalogue</h2><p>Inventory quantities update automatically on checkout and goods receipt.</p></div></div>${table(["SKU", "Product", "Selling price", "Average cost", "On hand", "Reorder at"], rows, "No products yet.")}</section>`;
}

async function renderSuppliers() {
  const [suppliers, products, orders] = await Promise.all([api("/api/suppliers"), api("/api/products"), api("/api/purchase-orders")]);
  state.products = products;
  const orderRows = orders.map((order) => {
    const received = order.items.every((item) => item.received_quantity >= item.quantity);
    const items = order.items.map((item) => `${escapeHtml(item.product_name)} (${item.received_quantity}/${item.quantity})`).join(", ");
    return `<tr><td class="mono">PO-${order.id}</td><td>${escapeHtml(order.supplier_name)}</td><td>${items}</td><td>${money(order.total_paisa)}</td><td><span class="pill ${received ? "success" : "warning"}">${escapeHtml(order.status)}</span></td><td>${received ? "—" : `<button class="button small secondary" data-action="receive-order" data-id="${order.id}">Receive goods</button>`}</td></tr>`;
  });
  content.innerHTML = `${pageHeading("Suppliers & buying", "Create purchase orders and receive goods into weighted-average inventory.")}
    <div class="section-grid"><section class="panel"><div class="panel-heading"><div><h2>New purchase order</h2><p>Order quantities at expected supplier cost.</p></div></div>
      <form id="po-form" class="form-grid"><label>Supplier<select name="supplier_id" required>${suppliers.map((s) => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join("")}</select></label>
      <label>Product<select name="product_id" required>${products.map((p) => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join("")}</select></label>
      <label>Quantity<input name="quantity" type="number" min="1" value="10" required></label><label>Unit cost (PKR)<input name="unit_cost" type="number" min="0" step="0.01" required></label>
      <button class="button primary form-submit">Create purchase order</button></form></section>
      <section class="panel"><div class="panel-heading"><div><h2>Add supplier</h2><p>Keep supplier details in your branch directory.</p></div></div>
      <form id="supplier-form" class="form-grid"><label>Supplier name<input name="name" required placeholder="Business name"></label><label>Phone<input name="phone" inputmode="tel" placeholder="+92"></label><button class="button secondary form-submit">Save supplier</button></form></section></div>
      <section class="panel"><div class="panel-heading"><div><h2>Purchase orders</h2><p>Goods receipt posts inventory and accounts payable entries.</p></div></div>${table(["PO", "Supplier", "Items received", "Order total", "Status", "Action"], orderRows, "Purchase orders will appear here.")}</section>`;
}

async function renderAccounting() {
  const from = document.querySelector("#report-from")?.value || new Date().toISOString().slice(0, 8) + "01";
  const to = document.querySelector("#report-to")?.value || today();
  const [tb, pl] = await Promise.all([
    api(`/api/reports/trial-balance?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
    api(`/api/reports/profit-loss?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
  ]);
  const rows = tb.rows.map((row) => `<tr><td class="mono">${escapeHtml(row.account_code)}</td><td>${escapeHtml(row.account_name)}</td><td class="align-right">${money(row.debit_paisa)}</td><td class="align-right">${money(row.credit_paisa)}</td></tr>`);
  const plRows = pl.rows.map((row) => `<tr><td>${escapeHtml(row.account_name)}</td><td class="align-right">${money(row.amount * 100)}</td></tr>`);
  content.innerHTML = `${pageHeading("Accounting", "Double-entry books, expense vouchers, and date-filtered financial reports.")}
  <section class="panel report-filter"><div><strong>Reporting period</strong><small>Filter both reports by posting date</small></div><label>From <input id="report-from" type="date" value="${from}"></label><label>To <input id="report-to" type="date" value="${to}"></label><button class="button secondary" data-action="run-report">Run reports</button></section>
  <div class="section-grid accounting-grid"><section class="panel"><div class="panel-heading"><div><h2>Trial balance</h2><p>Debits and credits must agree.</p></div></div>${table(["Code", "Account", "Debit", "Credit"], rows, "No postings in this period.")}<div class="report-total"><strong>Total</strong><strong>${money(tb.debit_total * 100)}</strong><strong>${money(tb.credit_total * 100)}</strong></div></section>
  <section class="panel"><div class="panel-heading"><div><h2>Profit &amp; loss</h2><p>Revenue less cost of sales and operating expenses.</p></div></div><div class="pl-summary"><div><span>Revenue</span><strong>${money(pl.revenue * 100)}</strong></div><div><span>Expenses</span><strong>${money(pl.expenses * 100)}</strong></div><div class="net-profit"><span>Net profit</span><strong>${money(pl.net_profit * 100)}</strong></div></div>${table(["Account", "Amount"], plRows, "No income or expenses in this period.")}</section></div>
  <section class="panel"><div class="panel-heading"><div><h2>Record an expense</h2><p>Expense vouchers post immediately to the double-entry ledger.</p></div></div><form id="expense-form" class="expense-form">
  <label>Category<select name="category"><option>Rent</option><option>Utilities</option><option>Salaries</option><option>Marketing</option><option>Other</option></select></label><label>Description<input name="description" required placeholder="e.g. Monthly electricity bill"></label><label>Amount (PKR)<input name="amount" type="number" min="0.01" step="0.01" required></label><label>Payment method<select name="payment_method"><option value="cash">Cash</option><option value="card">Card</option><option value="bank_transfer">Bank transfer</option></select></label><button class="button primary">Post expense</button></form></section>`;
}

async function renderBookings() {
  const bookings = await api("/api/bookings");
  const rows = bookings.map((item) => `<tr><td><strong>${escapeHtml(item.customer_name)}</strong><small class="cell-sub">${escapeHtml(item.customer_phone)}</small></td><td>${escapeHtml(item.service)}</td><td>${escapeHtml(item.starts_at.replace("T", " "))}</td><td><span class="pill ${item.status === "booked" ? "success" : "neutral"}">${escapeHtml(item.status)}</span></td></tr>`);
  content.innerHTML = `${pageHeading("Bookings", "Schedule and track customer appointments for your branch.")}
  <section class="panel"><div class="panel-heading"><div><h2>New booking</h2><p>Capture the customer, service, and appointment time.</p></div></div><form id="booking-form" class="booking-form">
  <label>Customer<input name="customer_name" required></label><label>Phone<input name="customer_phone" inputmode="tel"></label><label>Service<input name="service" required placeholder="Consultation"></label><label>Date &amp; time<input name="starts_at" type="datetime-local" required></label><button class="button primary">Create booking</button></form></section>
  <section class="panel"><div class="panel-heading"><div><h2>Appointments</h2><p>Upcoming branch bookings</p></div></div>${table(["Customer", "Service", "Appointment", "Status"], rows, "No appointments scheduled.")}</section>`;
}

async function renderPayroll() {
  const staff = await api("/api/staff");
  const rows = staff.map((person) => `<tr><td><strong>${escapeHtml(person.name)}</strong></td><td>${money(person.monthly_salary_paisa)}</td><td>${Number(person.commission_percent).toFixed(2)}%</td></tr>`);
  content.innerHTML = `${pageHeading("People & payroll", "Manage staff and calculate salary plus attributable sales commission.")}
  <div class="section-grid"><section class="panel"><div class="panel-heading"><div><h2>Generate payroll</h2><p>Commission is based on sales attributed to each associate.</p></div></div><form id="payroll-form" class="form-grid">
  <label>Period start<input name="period_start" type="date" value="${new Date().toISOString().slice(0, 8) + "01"}" required></label><label>Period end<input name="period_end" type="date" value="${today()}" required></label><button class="button primary form-submit">Calculate payroll</button></form><div id="payroll-result"></div></section>
  <section class="panel"><div class="panel-heading"><div><h2>Add team member</h2><p>Configure monthly salary and sales commission.</p></div></div><form id="staff-form" class="form-grid">
  <label>Full name<input name="name" required></label><label>Monthly salary (PKR)<input name="monthly_salary" type="number" min="0" step="0.01" required></label><label>Commission (%)<input name="commission_percent" type="number" min="0" max="100" step="0.01" value="0"></label><button class="button secondary form-submit">Add staff member</button></form></section></div>
  <section class="panel"><div class="panel-heading"><div><h2>Team directory</h2><p>Active staff members and compensation settings</p></div></div>${table(["Name", "Monthly salary", "Commission"], rows, "No team members yet.")}</section>`;
}

async function handleSubmit(form) {
  const data = Object.fromEntries(new FormData(form).entries());
  if (form.id === "po-form") {
    data.supplier_id = Number(data.supplier_id);
    data.items = [{ product_id: Number(data.product_id), quantity: Number(data.quantity), unit_cost: Number(data.unit_cost) }];
    await api("/api/purchase-orders", { method: "POST", body: JSON.stringify(data) });
    notify("Purchase order created");
    return render();
  }
  const endpoints = {
    "supplier-form": "/api/suppliers", "expense-form": "/api/expenses",
    "booking-form": "/api/bookings", "staff-form": "/api/staff",
  };
  if (endpoints[form.id]) {
    await api(endpoints[form.id], { method: "POST", body: JSON.stringify(data) });
    notify("Saved successfully");
    return render();
  }
  if (form.id === "payroll-form") {
    const result = await api("/api/payroll", { method: "POST", body: JSON.stringify(data) });
    document.querySelector("#payroll-result").innerHTML = `<div class="payroll-result"><div class="panel-heading"><div><h3>Payroll run #${result.id}</h3><p>Payable total ${money(result.total * 100)}</p></div><button class="button small secondary" data-action="print">Print slips</button></div>${table(["Staff member", "Base pay", "Attributed sales", "Commission", "Total pay"], result.items.map((item) => `<tr><td>${escapeHtml(item.staff_name)}</td><td>${money(item.base * 100)}</td><td>${money(item.sales * 100)}</td><td>${money(item.commission * 100)}</td><td><strong>${money(item.total * 100)}</strong></td></tr>`), "No staff in payroll.")}</div>`;
    notify("Payroll calculated and posted");
  }
}

async function checkout() {
  if (!state.cart.length) return;
  const amount = (id) => Number(document.querySelector(id).value || 0);
  const total = cartTotal() / 100;
  const payments = [
    { method: "cash", amount: amount("#cash-amount") },
    { method: "card", amount: amount("#card-amount") },
    { method: "bank_transfer", amount: amount("#bank-amount") },
  ].filter((payment) => payment.amount > 0);
  if (Math.round(payments.reduce((sum, payment) => sum + payment.amount, 0) * 100) !== Math.round(total * 100)) {
    return notify("Payment split must equal the total due.", true);
  }
  const payload = {
    items: state.cart.map((item) => ({ product_id: item.id, quantity: item.quantity })),
    payments,
    customer_name: document.querySelector("#customer-name").value,
    customer_phone: document.querySelector("#customer-phone").value,
    staff_id: document.querySelector("#sale-staff").value || null,
  };
  try {
    const invoice = await api("/api/checkout", { method: "POST", body: JSON.stringify(payload) });
    state.cart = [];
    await renderPOS();
    const phone = invoice.customer_phone.replace(/\D/g, "");
    const message = encodeURIComponent(`Thank you for shopping with us! Your invoice ${invoice.invoice_no} total is ${money(invoice.total_paisa)}.`);
    const whatsapp = phone ? `https://wa.me/${phone}?text=${message}` : "";
    document.querySelector("#modal-root").innerHTML = `<div class="modal-backdrop"><section class="success-modal"><button class="modal-close" data-action="close-modal">×</button><div class="success-mark">✓</div><div class="eyebrow">SALE COMPLETED</div><h2>Invoice issued</h2><p class="invoice-number">${escapeHtml(invoice.invoice_no)}</p><strong class="invoice-total">${money(invoice.total_paisa)}</strong><p>Inventory and double-entry ledger updated.</p><div class="modal-actions"><button class="button secondary" data-action="copy-invoice" data-message="${escapeHtml(`Thank you for shopping with us! Invoice ${invoice.invoice_no}, total ${money(invoice.total_paisa)}.`)}">Copy reminder</button>${whatsapp ? `<a class="button primary" href="${whatsapp}" target="_blank" rel="noopener noreferrer">Open WhatsApp</a>` : ""}<button class="button secondary" data-action="close-modal">Done</button></div></section></div>`;
  } catch (error) {
    notify(error.message, true);
  }
}

async function receiveOrder(id) {
  const orders = await api("/api/purchase-orders");
  const order = orders.find((item) => item.id === Number(id));
  if (!order) throw new Error("Purchase order not found");
  const items = order.items.filter((item) => item.received_quantity < item.quantity)
    .map((item) => ({ item_id: item.id, quantity: item.quantity - item.received_quantity }));
  await api(`/api/purchase-orders/${id}/receive`, { method: "POST", body: JSON.stringify({ items }) });
  notify("Goods received; weighted average cost updated");
  await render();
}

function portalBrand() {
  return `<span class="role-brand"><span class="role-brand-mark">N</span><span>NEXOCOUR<small>BRANCH ORDER DESK</small></span></span>`;
}

function renderRoleHome() {
  state.role = null;
  appShell.hidden = true;
  roleApp.hidden = false;
  roleApp.innerHTML = `<div class="role-shell">
    <header class="role-header">${portalBrand()}<span class="role-header-note"><i class="branch-dot"></i> Secure, local-first operations</span></header>
    <div class="role-heading"><div class="eyebrow">WELCOME TO NEXOCOUR</div><h1>Your branches. One clear view.</h1>
    <p>Prepare branch orders, manage your sweets catalogue, and keep every payment accounted for. Choose how you would like to continue.</p></div>
    <section class="role-grid" aria-label="Choose a workspace">
      <button class="role-card" data-action="select-role" data-role="admin"><span class="role-card-icon">⌑</span>
      <strong>Administrator</strong><p>Manage branches, the catalogue, prices, payment collection, passwords, and reports.</p><small>Protected · Sign in →</small></button>
      <button class="role-card" data-action="select-role" data-role="buyer"><span class="role-card-icon">＋</span>
      <strong>Buyer</strong><p>Choose your branch, place a product and quantity request, and print your order confirmation.</p><small>Open order portal →</small></button>
      <button class="role-card" data-action="select-role" data-role="employee"><span class="role-card-icon">▤</span>
      <strong>Employee</strong><p>Find a shop's orders, enter quantities, record packing details, and print price-free order sheets.</p><small>Password protected · Sign in →</small></button>
    </section>
    <p class="role-footnote">For your security, product prices and payment balances are only available inside the administrator workspace.</p>
  </div>`;
}

function renderSignIn(role) {
  state.role = null;
  const isAdmin = role === "admin";
  roleApp.innerHTML = `<div class="role-shell"><header class="role-header">${portalBrand()}
    <button class="button secondary" data-action="go-home">← All workspaces</button></header>
    <section class="role-login-box"><div class="eyebrow">${isAdmin ? "ADMINISTRATOR ACCESS" : "EMPLOYEE ACCESS"}</div>
    <h1>${isAdmin ? "Welcome back" : "Employee sign in"}</h1>
    <p>${isAdmin ? "Enter the administrator password to access branch settings, product prices, and financial records." : "Enter the shared employee password to view and prepare branch orders."}</p>
    <form id="role-login-form" data-role="${role}"><label>Password<input name="password" type="password" autocomplete="${isAdmin ? "current-password" : "current-password"}" required autofocus maxlength="128"></label>
    <div class="role-login-actions"><button class="button primary" type="submit">Unlock ${isAdmin ? "administrator" : "employee"} workspace</button></div></form>
    ${isAdmin ? `<p class="role-secure-note">First sign-in: change the initial password <code>admin111</code> in Security settings. Employee initial password: <code>employ111</code>. Once a device fingerprint is enrolled, Admin sign-in requires both the password and fingerprint.</p>` : ""}
    </section></div>`;
  roleApp.querySelector("input")?.focus();
}

function portalToolbar(role, title) {
  return `<header class="role-toolbar">${portalBrand()}<div class="role-toolbar-actions">
    <span class="pill success">${escapeHtml(title)}</span>
    ${role === "admin" ? `<button class="button secondary small" data-action="legacy">Business ERP</button>` : ""}
    <button class="button secondary small" data-action="${role === "buyer" ? "go-home" : "logout"}">${role === "buyer" ? "All workspaces" : "Sign out"}</button></div></header>`;
}

function roleHeading(title, subtitle, action = "") {
  return `<div class="role-main-heading"><div><div class="eyebrow">NEXOCOUR / ${escapeHtml(title.toUpperCase())}</div>
    <h1>${escapeHtml(title)}</h1><p>${escapeHtml(subtitle)}</p></div>${action}</div>`;
}

function roleTable(headers, rows, emptyMessage) {
  if (!rows.length) return `<div class="role-empty">${escapeHtml(emptyMessage)}</div>`;
  return `<div class="role-table-wrap"><table><thead><tr>${headers.map((header) => `<th>${header}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
}

function adminNav(active) {
  const items = [["dashboard", "Overview"], ["shops", "Shops"], ["products", "Products & prices"], ["security", "Security"]];
  return `<nav class="role-nav" aria-label="Administrator sections">${items.map(([id, label]) =>
    `<button class="${active === id ? "active" : ""}" data-action="admin-tab" data-tab="${id}">${label}</button>`
  ).join("")}</nav>`;
}

function employeeNav(active) {
  const items = [["orders", "Order queue"], ["new-order", "New order"], ["security", "Password"]];
  return `<nav class="role-nav" aria-label="Employee sections">${items.map(([id, label]) =>
    `<button class="${active === id ? "active" : ""}" data-action="employee-tab" data-tab="${id}">${label}</button>`
  ).join("")}</nav>`;
}

async function loadPortalOptions() {
  const prefix = state.role === "employee" ? "/api/employee" : "/api/buyer";
  const [shops, products] = await Promise.all([
    api(`${prefix}/shops`), api(`${prefix}/products`),
  ]);
  state.shops = shops;
  state.orderProducts = products;
}

async function showPortal() {
  roleApp.hidden = false;
  appShell.hidden = true;
  if (!state.workspace) {
    renderRoleHome();
    return;
  }
  if (state.workspace === "buyer") {
    state.role = "buyer";
    await roleBuyer();
    return;
  }
  const session = await api("/api/auth/session");
  state.biometricAvailable = session.biometric_available;
  if (session.role === "admin" && state.workspace === "erp") {
    state.role = "admin";
    roleApp.hidden = true;
    appShell.hidden = false;
    await render(state.view);
  } else if (session.role === "admin" && state.workspace === "admin") {
    state.role = "admin";
    await renderAdmin();
  } else if (session.role === "admin-pending" && ["admin", "erp"].includes(state.workspace)) {
    state.role = "admin-pending";
    renderBiometricChallenge();
  } else if (session.role === "employee" && state.workspace === "employee") {
    state.role = "employee";
    await loadPortalOptions();
    await renderEmployee();
  } else {
    renderSignIn(state.workspace === "employee" ? "employee" : "admin");
  }
}

async function renderAdmin() {
  state.role = "admin";
  appShell.hidden = true;
  const tab = state.adminTab;
  let page;
  try {
    if (tab === "shops") page = await renderAdminShops();
    else if (tab === "products") page = await renderAdminProducts();
    else if (tab === "security") page = await renderAdminSecurity();
    else page = await renderAdminDashboard();
  } catch (error) {
    page = `<div class="error-panel"><strong>Could not load this section</strong><p>${escapeHtml(error.message)}</p><button class="button secondary" data-action="refresh-portal">Try again</button></div>`;
  }
  roleApp.innerHTML = `<div class="role-page">${portalToolbar("admin", "Administrator")}
    ${adminNav(tab)}${page}</div>`;
}

async function renderAdminDashboard() {
  const selectedDate = state.selectedDate || today();
  const [summary, orders, history] = await Promise.all([
    api(`/api/admin/dashboard?date=${encodeURIComponent(selectedDate)}`),
    api(`/api/admin/orders?date=${encodeURIComponent(selectedDate)}`),
    api("/api/admin/history"),
  ]);
  const blur = state.showMoney ? "revealed" : "";
  const orderRows = orders.map((order) => {
    const items = order.items.map((item) =>
      `${escapeHtml(item.product_name)} · ${escapeHtml(formatOrderQuantity(item.quantity_milli, item.unit))}`
    ).join("<br>") + (order.notes ? `<small class="cell-sub">Note: ${escapeHtml(order.notes)}</small>` : "");
    const shipments = order.items.map((item) =>
      productShipmentHtml(item, false)
    ).join("") + order.shipments.filter((shipment) => !shipment.order_item_id).map((shipment) =>
      `<div class="shipment-record"><strong>Earlier unassigned delivery · ${formatWeight(shipment.total_weight_milli)}</strong></div>`
    ).join("");
    const balance = order.balance_paisa > 0;
    return `<tr><td><strong class="mono">${escapeHtml(order.order_number)}</strong><small class="cell-sub">${escapeHtml(formatTime(order.created_at))}</small></td>
      <td><strong>${escapeHtml(order.shop_name)}</strong></td><td>${items}</td>
      <td><span class="sensitive-value ${blur}">${money(order.total_paisa)}</span></td>
      <td><span class="pill ${balance ? "warning" : "success"}">${balance ? "Due" : "Paid"}</span><small class="cell-sub"><span class="sensitive-value ${blur}">${money(order.paid_paisa)} received · ${money(order.balance_paisa)} due</span></small></td>
      <td>${shipments}</td>
      <td>${balance ? `<form class="role-inline-form payment-form" data-order-id="${order.id}"><input class="payment-input" name="amount" type="number" step="0.01" min="0.01" max="${(order.balance_paisa / 100).toFixed(2)}" placeholder="Amount (PKR)" aria-label="Payment amount for ${escapeHtml(order.order_number)}" required><input name="note" type="hidden" value=""><button class="button small primary">Record</button></form>` : "—"}</td>
      <td><button class="button small secondary" data-action="print-order" data-order-id="${order.id}" data-order-role="admin">Print list</button></td></tr>`;
  });
  const shopRows = summary.shops.map((shop) => `<tr><td><strong>${escapeHtml(shop.name)}</strong></td>
    <td><span class="sensitive-value ${blur}">${money(shop.sales_paisa)}</span></td>
    <td><span class="sensitive-value ${blur}">${money(shop.collected_paisa)}</span></td>
    <td><span class="sensitive-value ${blur}">${money(shop.balance_paisa)}</span></td>
    <td><span class="pill ${shop.balance_paisa ? "warning" : "success"}">${shop.balance_paisa ? "Has balance" : "Settled"}</span></td></tr>`);
  const historyRows = history.map((day) => {
    const daysAgo = Math.round((new Date(`${today()}T12:00:00`) - new Date(`${day.date}T12:00:00`)) / 86400000);
    const relativeDay = daysAgo === 1 ? "Yesterday" : `${daysAgo} days ago`;
    const formattedDay = new Date(`${day.date}T12:00:00`).toLocaleDateString([], {
      weekday: "short", month: "short", day: "numeric",
    });
    return `<tr><td><strong>${escapeHtml(formattedDay)}</strong><small class="cell-sub">${relativeDay}</small></td>
      <td>${day.order_count}</td>
      <td><span class="sensitive-value ${blur}">${money(day.sales_paisa)}</span></td>
      <td><span class="sensitive-value ${blur}">${money(day.collected_paisa)}</span></td>
      <td><span class="sensitive-value ${blur}">${money(day.outstanding_paisa)}</span></td>
      <td><button class="button small secondary" data-action="admin-history-date" data-date="${escapeHtml(day.date)}">View orders</button></td></tr>`;
  });
  return `${roleHeading("Branch overview", "Daily orders, recorded collections, and outstanding balances. Product and sales figures stay hidden until you reveal them.",
    `<button class="button secondary" data-action="reveal-money" aria-label="${state.showMoney ? "Hide" : "Reveal"} financial totals">${state.showMoney ? "◉ Hide amounts" : "◎ Reveal amounts"}</button>`)}
    <section class="role-card-panel role-date-filter"><label>Sales date <input class="order-date-input" id="admin-date" type="date" value="${escapeHtml(selectedDate)}"></label><button class="button secondary" data-action="admin-date">View day</button></section>
    <section class="role-stats">
      ${roleStat("Order sales", money(summary.sales_paisa), `${summary.order_count} orders · selected day`, blur)}
      ${roleStat("Collected", money(summary.collected_paisa), "Payments received that day", blur)}
      ${roleStat("Outstanding", money(summary.outstanding_paisa), "All unpaid branch orders", blur)}
      ${roleStat("Active shops", summary.shops.length, "Across your branches", "")}
    </section>
    <section class="role-card-panel"><div class="role-panel-title"><div><h2>Shop orders</h2><p>Record the amount received; remaining balances recalculate automatically.</p></div></div>
      ${roleTable(["Order", "Shop", "Requested items", "Sale", "Payment", "Trays sent", "Record payment", "Print"], orderRows, "No orders for this date.")}</section>
    <section class="role-card-panel"><div class="role-panel-title"><div><h2>Shop balances</h2><p>Unpaid amounts are private to administrators.</p></div></div>
      ${roleTable(["Shop", "Daily sales", "Collected today", "Outstanding", "Account"], shopRows, "No active shops.")}</section>
    <section class="role-card-panel"><div class="role-panel-title"><div><h2>Last 14 days</h2><p>Yesterday through 14 days ago · collections are counted on the day money was received; outstanding is the current unpaid balance for orders created that day.</p></div></div>
      ${roleTable(["Day", "Orders", "Bills created", "Paid that day", "Outstanding on bills", "Orders"], historyRows, "No order or payment activity in this period.")}</section>`;
}

function roleStat(label, value, note, blur) {
  return `<article class="role-stat"><span class="role-stat-label">${escapeHtml(label)}</span>
    <strong class="role-stat-value sensitive-value ${blur}" ${blur ? `data-action="reveal-money" tabindex="0" role="button" aria-label="Reveal ${escapeHtml(label)}"` : ""}>${value}</strong>
    <small class="role-stat-note">${escapeHtml(note)}</small></article>`;
}

async function renderAdminShops() {
  state.shops = await api("/api/admin/shops");
  const rows = state.shops.map((shop) => `<tr><td><strong>${escapeHtml(shop.name)}</strong></td><td>${escapeHtml(shop.phone || "—")}</td>
    <td><span class="pill ${shop.active ? "success" : "neutral"}">${shop.active ? "Active" : "Archived"}</span></td>
    <td><button class="button small secondary" data-action="edit-shop" data-id="${shop.id}">Edit</button>
    <button class="button small secondary" data-action="toggle-shop" data-id="${shop.id}" data-active="${shop.active}">${shop.active ? "Archive" : "Restore"}</button></td></tr>`);
  return `${roleHeading("Manage shops", "Add, rename, and archive customer branches. Archived shops and their existing orders stay in your records.",
    `<button class="button primary" data-action="add-shop">＋ Add a shop</button>`)}
    <section class="role-card-panel"><div class="role-panel-title"><div><h2>Branch directory</h2><p>Start-up list includes Anbala 1 through Anbala 11.</p></div></div>
    ${roleTable(["Shop", "Contact", "Availability", "Manage"], rows, "Add your first shop to get started.")}</section>`;
}

async function renderAdminProducts() {
  state.orderProducts = await api("/api/admin/products");
  const rows = state.orderProducts.map((product) => `<tr><td><strong>${escapeHtml(product.name)}</strong></td>
    <td>${product.unit === "kg" ? "Kilograms" : "Pieces"}</td><td>${money(product.price_per_unit_paisa)}</td>
    <td><span class="pill ${product.active ? product.price_per_unit_paisa ? "success" : "warning" : "neutral"}">${!product.active ? "Archived" : product.price_per_unit_paisa ? "Orderable" : "Set a price"}</span></td>
    <td><button class="button small secondary" data-action="edit-product" data-id="${product.id}">Edit</button>
    <button class="button small secondary" data-action="toggle-product" data-id="${product.id}" data-active="${product.active}">${product.active ? "Archive" : "Restore"}</button></td></tr>`);
  return `${roleHeading("Products & prices", "Set selling prices per kilogram or piece. Only priced, active products can be ordered.",
    `<button class="button primary" data-action="add-product">＋ Add a product</button>`)}
    <section class="role-card-panel"><div class="role-panel-title"><div><h2>Bakery catalogue</h2><p>Gulab Jamun, Barfi, Ladoo, Jalebi, Rasgulla, and Samosa are ready to configure.</p></div></div>
    ${roleTable(["Product", "Sold by", "Selling price", "Availability", "Manage"], rows, "Add a product to your catalogue.")}</section>`;
}

async function renderAdminSecurity() {
  const bio = await api("/api/admin/biometric");
  state.biometricAvailable = bio.available;
  return `${roleHeading("Security & access", "Change administrator and employee passwords, and enroll a device fingerprint for administrator sign-in.")}
    <div class="section-grid"><section class="role-card-panel"><div class="role-panel-title"><div><h2>Change a password</h2><p>Passwords are securely hashed. Updating the employee password signs out other employees.</p></div></div>
      <form class="role-form-grid password-change-form"><label>Account<select name="target_role"><option value="admin">Administrator</option><option value="employee">Employee</option></select></label>
      <label>Current administrator password<input name="current_password" type="password" autocomplete="current-password" minlength="8" required></label>
      <label>New password<input name="new_password" type="password" autocomplete="new-password" minlength="8" maxlength="128" required></label>
      <label>Confirm new password<input name="confirm_password" type="password" autocomplete="new-password" minlength="8" maxlength="128" required></label>
      <button class="button primary full-width">Save password</button></form>
      <p class="role-secure-note">The initial admin password is <code>admin111</code>; change it before using the ERP with business data.</p></section>
    <section class="role-card-panel"><div class="role-panel-title"><div><h2>Device fingerprint</h2><p>Uses your device's built-in passkey / biometric authenticator. Nexocour stores only the public verification key.</p></div></div>
      <p><span class="pill ${bio.available ? "success" : "neutral"}">${bio.available ? "Fingerprint enrolled" : "No fingerprint enrolled"}</span></p>
      <div class="role-toolbar-actions"><button class="button primary" data-action="register-biometric">${bio.available ? "＋ Add another device" : "＋ Enroll a device"}</button>
      ${bio.available ? `<button class="button secondary" data-action="remove-biometric">Remove all devices</button>` : ""}</div>
      <p class="role-secure-note">After enrollment, Admin sign-in requires both password and device verification. The browser may use a secure device PIN instead of a fingerprint. Enroll a replacement device before removing all registered devices.</p></section></div>`;
}

async function renderEmployee() {
  state.role = "employee";
  appShell.hidden = true;
  let page;
  try {
    if (state.employeeTab === "new-order") page = await renderOrderForm("employee");
    else if (state.employeeTab === "security") page = renderEmployeeSecurity();
    else page = await renderEmployeeOrders();
  } catch (error) {
    page = `<div class="error-panel"><strong>Could not load this section</strong><p>${escapeHtml(error.message)}</p><button class="button secondary" data-action="refresh-portal">Try again</button></div>`;
  }
  roleApp.innerHTML = `<div class="role-page">${portalToolbar("employee", "Employee")}
    ${employeeNav(state.employeeTab)}${page}</div>`;
}

async function renderEmployeeOrders() {
  const selectedDate = state.selectedDate || today();
  state.orders = await api(`/api/employee/orders?date=${encodeURIComponent(selectedDate)}`);
  const filtered = state.selectedShopId
    ? state.orders.filter((order) => order.shop_id === Number(state.selectedShopId))
    : state.orders;
  const shopOptions = state.shops.map((shop) =>
    `<option value="${shop.id}" ${String(shop.id) === String(state.selectedShopId) ? "selected" : ""}>${escapeHtml(shop.name)}</option>`
  ).join("");
  const rows = filtered.map((order) => `<tr><td><strong>${escapeHtml(order.shop_name)}</strong></td>
    <td>${escapeHtml(order.order_number)}</td><td>${order.items.map((item) =>
      `${escapeHtml(item.product_name)} · ${escapeHtml(formatOrderQuantity(item.quantity_milli, item.unit))}`
    ).join("<br>")}</td><td>${escapeHtml(formatTime(order.created_at))}</td>
    <td>${order.items.map((item) => productShipmentHtml(item, true, order.id)).join("")}
      ${order.shipments.filter((shipment) => !shipment.order_item_id).map((shipment) =>
        `<div class="shipment-record"><strong>Earlier unassigned delivery · ${formatWeight(shipment.total_weight_milli)}</strong></div>`
      ).join("")}</td>
    <td><button class="button small secondary" data-action="print-order" data-order-id="${order.id}" data-order-role="employee">Print list</button></td></tr>`);
  return `${roleHeading("Branch order queue", "Choose a shop to see exactly what was requested. Prices, payments, and balances are private to administrators.",
    `<button class="button primary" data-action="employee-tab" data-tab="new-order">＋ New order</button>`)}
    <section class="role-card-panel role-date-filter"><label>Order date <input class="order-date-input" id="employee-date" type="date" value="${escapeHtml(selectedDate)}"></label>
      <label>Shop <select class="order-date-input" id="employee-shop"><option value="">All shops</option>${shopOptions}</select></label>
      <button class="button secondary" data-action="employee-filter">Show orders</button></section>
    <section class="role-card-panel"><div class="role-panel-title"><div><h2>Orders to prepare</h2><p>${filtered.length} order${filtered.length === 1 ? "" : "s"} · ${escapeHtml(selectedDate)}</p></div></div>
    ${roleTable(["Shop", "Order", "Requested products", "Order time", "Trays sent & total weight", "Print"], rows, "No orders match this shop and date.")}</section>`;
}

function formatWeight(milli) {
  return `${(Number(milli || 0) / 1000).toFixed(3).replace(/\.?0+$/, "")} kg`;
}

function shipmentSummaryHtml(shipments, shippedWeight) {
  if (!shipments.length) return `<span class="pill neutral">No trays recorded</span>`;
  const records = shipments.map((shipment, index) => {
    const trays = shipment.trays.map((tray) =>
      `Tray ${tray.tray_number}: ${formatWeight(tray.weight_milli)}`
    ).join(" · ");
    return `<div class="shipment-record"><strong>Shipment ${index + 1} · ${shipment.trays.length} tray${shipment.trays.length === 1 ? "" : "s"} · ${formatWeight(shipment.total_weight_milli)}</strong><small>${trays}</small></div>`;
  }).join("");
  return `<div class="shipment-history">${records}<strong class="shipment-total">Total sent: ${formatWeight(shippedWeight)}</strong></div>`;
}

function productShipmentHtml(item, allowRecord, orderId) {
  return `<div class="product-shipment"><strong>${escapeHtml(item.product_name)}</strong>
    <small>Requested: ${escapeHtml(formatOrderQuantity(item.quantity_milli, item.unit))}</small>
    ${shipmentSummaryHtml(item.shipments || [], item.shipped_weight_milli)}
    ${allowRecord ? shipmentFormHtml(orderId, item.id) : ""}</div>`;
}

function shipmentTrayInputHtml(number) {
  return `<div class="tray-weight-input"><label>Tray ${number} weight (kg)<input name="tray_weight" type="number" min="0.001" max="999999999" step="0.001" required></label>
    ${number > 1 ? `<button class="line-remove" type="button" data-action="remove-shipment-tray" aria-label="Remove tray ${number}">×</button>` : ""}</div>`;
}

function shipmentFormHtml(orderId, orderItemId) {
  return `<details class="shipment-entry"><summary>Record trays sent</summary>
    <form class="shipment-form" data-order-id="${orderId}" data-order-item-id="${orderItemId}">
      <div class="tray-weight-list">${shipmentTrayInputHtml(1)}</div>
      <div class="role-toolbar-actions"><button class="button small secondary" type="button" data-action="add-shipment-tray">＋ Add tray</button>
        <button class="button small primary">Save shipment</button></div>
    </form></details>`;
}

async function renderOrderForm(role) {
  await loadPortalOptions();
  if (!state.shops.length) return `${roleHeading("New order", "No active shops are available. Ask the administrator to add one.")}<div class="role-empty">An administrator must add a shop before an order can be placed.</div>`;
  const isEmployee = role === "employee";
  const lines = state.orderProducts.length ? `<div class="order-lines">${orderLineHtml()}</div>` : `<div class="role-empty">No products have a selling price yet. An administrator must activate and price products before orders can be placed.</div>`;
  return `${roleHeading(isEmployee ? "Create a branch order" : "Place your branch order",
    "Choose a shop and enter each product's weight in kilograms or quantity in pieces. Prices are not shown on the order form or printout.")}
    <section class="role-card-panel"><div class="role-panel-title"><div><h2>Order details</h2><p>Only products with an administrator-set price are available to order.</p></div></div>
      <form id="shop-order-form" data-role="${role}" class="role-form-grid">
        <label class="full-width">Branch / customer shop<select name="shop_id" required>${state.shops.map((shop) => `<option value="${shop.id}">${escapeHtml(shop.name)}</option>`).join("")}</select></label>
        <div class="full-width">${lines}</div>
        ${state.orderProducts.length ? `<button type="button" class="button secondary full-width" data-action="add-order-line">＋ Add another product</button>` : ""}
        <label class="full-width">Order notes <input name="notes" maxlength="500" placeholder="Optional delivery or packing instructions"></label>
        ${state.orderProducts.length ? `<button class="button primary full-width" type="submit">Submit order &amp; print list</button>` : ""}
      </form></section>`;
}

function orderLineHtml(selectedProductId = state.orderProducts[0]?.id) {
  if (!state.orderProducts.length) return "";
  const product = state.orderProducts.find((item) => item.id === Number(selectedProductId))
    || state.orderProducts[0];
  return `<div class="order-line" data-order-line><label>Product<select name="product_id" data-product-select required>
    ${state.orderProducts.map((item) => `<option value="${item.id}" data-unit="${item.unit}" ${item.id === product.id ? "selected" : ""}>${escapeHtml(item.name)}</option>`).join("")}</select></label>
    <label>Weight / quantity<input name="quantity" type="number" min="${product.unit === "kg" ? "0.001" : "1"}" step="${product.unit === "kg" ? "0.001" : "1"}" value="${product.unit === "kg" ? "1.000" : "1"}" required></label>
    <span class="line-unit">${product.unit === "kg" ? "kg" : "pieces"}</span>
    <button class="line-remove" type="button" data-action="remove-order-line" aria-label="Remove this product">×</button></div>`;
}

function renderEmployeeSecurity() {
  return `${roleHeading("Employee password", "Update the employee password. Other signed-in employee sessions will be revoked.")}
    <section class="role-card-panel"><form class="role-form-grid password-change-form">
      <label>Current employee password<input name="current_password" type="password" autocomplete="current-password" minlength="8" required></label>
      <label>New password<input name="new_password" type="password" autocomplete="new-password" minlength="8" maxlength="128" required></label>
      <label>Confirm new password<input name="confirm_password" type="password" autocomplete="new-password" minlength="8" maxlength="128" required></label>
      <button class="button primary full-width">Change employee password</button></form></section>`;
}

function formatOrderQuantity(milli, unit) {
  if (unit === "piece") return `${milli / 1000} ${milli === 1000 ? "piece" : "pieces"}`;
  return `${(milli / 1000).toFixed(3).replace(/\.?0+$/, "")} kg`;
}

function formatTime(value) {
  const timestamp = String(value);
  const normalized = /(?:Z|[+-]\d\d:\d\d)$/i.test(timestamp)
    ? timestamp
    : `${timestamp.replace(" ", "T")}Z`;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toLocaleString([], {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

async function biometricRequestOptions() {
  if (!window.PublicKeyCredential || !navigator.credentials) {
    throw new Error("This browser does not support device biometric sign-in.");
  }
  const result = await api("/api/auth/biometric/options", {
    method: "POST", body: JSON.stringify({}),
  });
  const options = result.options;
  options.challenge = decodeBase64Url(options.challenge);
  options.allowCredentials?.forEach((item) => { item.id = decodeBase64Url(item.id); });
  return result;
}

function decodeBase64Url(value) {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const decoded = atob(base64 + "=".repeat((4 - base64.length % 4) % 4));
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0)).buffer;
}

function encodeBase64Url(value) {
  const bytes = new Uint8Array(value);
  let binary = "";
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function serializeCredential(credential) {
  const response = credential.response;
  return {
    id: credential.id,
    rawId: encodeBase64Url(credential.rawId),
    type: credential.type,
    authenticatorAttachment: credential.authenticatorAttachment,
    response: {
      clientDataJSON: encodeBase64Url(response.clientDataJSON),
      ...(response.attestationObject ? { attestationObject: encodeBase64Url(response.attestationObject) } : {}),
      ...(response.authenticatorData ? { authenticatorData: encodeBase64Url(response.authenticatorData) } : {}),
      ...(response.signature ? { signature: encodeBase64Url(response.signature) } : {}),
      ...(response.userHandle ? { userHandle: encodeBase64Url(response.userHandle) } : {}),
      ...(response.getTransports ? { transports: response.getTransports() } : {}),
    },
    clientExtensionResults: credential.getClientExtensionResults(),
  };
}

function showPrintSheet(order, role = "employee") {
  const privateClass = role === "buyer" ? "Your branch order" : "Branch order";
  const items = order.items.map((item) => `<tr><td>${escapeHtml(item.product_name)}</td><td>${escapeHtml(formatOrderQuantity(item.quantity_milli, item.unit))}</td></tr>`).join("");
  const notes = order.notes ? `<p><strong>Notes:</strong> ${escapeHtml(order.notes)}</p>` : "";
  const shipments = role === "employee" && order.shipped_weight_milli
    ? `<section class="print-shipments"><h2>Recorded shipments</h2>${order.items.map((item) =>
      item.shipments?.length
        ? `<p><strong>${escapeHtml(item.product_name)}:</strong> ${item.shipments.map((shipment, index) =>
          `Shipment ${index + 1}: ${shipment.trays.map((tray) =>
            `Tray ${tray.tray_number} — ${formatWeight(tray.weight_milli)}`
          ).join(", ")} · Total ${formatWeight(shipment.total_weight_milli)}`
        ).join("; ")} · Product total ${formatWeight(item.shipped_weight_milli)}</p>`
        : ""
    ).join("")}<strong>All products total weight sent: ${formatWeight(order.shipped_weight_milli)}</strong></section>`
    : "";
  const sheet = `<div class="print-layer" role="dialog" aria-modal="true" aria-label="Printable order">
    <article class="print-sheet"><div class="print-sheet-heading"><div><h1>${privateClass}</h1>
      <p>${escapeHtml(order.shop_name)}</p><p>Order ${escapeHtml(order.order_number)}</p></div>
      <p>${escapeHtml(formatTime(order.created_at || new Date().toISOString()))}</p></div>
      <table><thead><tr><th>Product</th><th>Weight / quantity</th></tr></thead><tbody>${items}</tbody></table>
      ${notes}${shipments}<p>Prices and payment details are not included on this order sheet.</p>
      <div class="print-sheet-actions"><button class="button secondary" data-action="close-print">Close</button><button class="button primary" data-action="print-sheet">Print order</button></div>
    </article></div>`;
  roleApp.insertAdjacentHTML("beforeend", sheet);
}

function showRoleModal(title, body) {
  roleApp.insertAdjacentHTML("beforeend", `<div class="role-modal-backdrop" data-role-backdrop><section class="role-modal" role="dialog" aria-modal="true">
    <button class="modal-close" type="button" data-action="close-role-modal" aria-label="Close">×</button>
    <div class="eyebrow">ADMINISTRATOR</div><h2>${escapeHtml(title)}</h2>${body}</section></div>`);
}

async function openEditShop(id) {
  const shop = state.shops.find((item) => item.id === Number(id));
  if (!shop) throw new Error("Shop not found");
  showRoleModal("Edit shop", `<form class="role-form-grid shop-edit-form" data-id="${shop.id}">
    <label class="full-width">Shop name<input name="name" maxlength="100" required value="${escapeHtml(shop.name)}"></label>
    <label class="full-width">Contact phone<input name="phone" maxlength="40" value="${escapeHtml(shop.phone)}"></label>
    <button class="button primary full-width">Save shop</button></form>`);
}

async function openEditProduct(id) {
  const product = state.orderProducts.find((item) => item.id === Number(id));
  if (!product) throw new Error("Product not found");
  showRoleModal("Edit product and price", `<form class="role-form-grid product-edit-form" data-id="${product.id}">
    <label class="full-width">Product name<input name="name" maxlength="100" required value="${escapeHtml(product.name)}"></label>
    <label>Sold by<select name="unit"><option value="kg" ${product.unit === "kg" ? "selected" : ""}>Kilogram</option><option value="piece" ${product.unit === "piece" ? "selected" : ""}>Piece</option></select></label>
    <label>Selling price (PKR per selected unit)<input name="price" type="number" min="0" max="99999999" step="0.01" required value="${(product.price_per_unit_paisa / 100).toFixed(2)}"></label>
    <button class="button primary full-width">Save product</button></form>`);
}

function openNewProduct() {
  showRoleModal("Add a product", `<form class="role-form-grid product-create-form">
    <label class="full-width">Product name<input name="name" maxlength="100" required placeholder="e.g. Gulab Jamun"></label>
    <label>Sold by<select name="unit"><option value="kg">Kilogram</option><option value="piece">Piece</option></select></label>
    <label>Selling price (PKR per selected unit)<input name="price" type="number" min="0" max="99999999" step="0.01" required value="0.00"></label>
    <p class="role-secure-note full-width">Product prices are visible only to administrators. A product needs a non-zero price before it appears in order forms.</p>
    <button class="button primary full-width">Save product</button></form>`);
}

function openNewShop() {
  showRoleModal("Add a shop", `<form class="role-form-grid shop-create-form">
    <label class="full-width">Shop name<input name="name" maxlength="100" required placeholder="e.g. Anbala 12"></label>
    <label class="full-width">Contact phone<input name="phone" maxlength="40" placeholder="Optional"></label>
    <button class="button primary full-width">Save shop</button></form>`);
}

async function submitShopOrder(form) {
  const lines = [...form.querySelectorAll("[data-order-line]")].map((line) => ({
    product_id: Number(line.querySelector('[name="product_id"]').value),
    quantity: line.querySelector('[name="quantity"]').value,
  }));
  const data = {
    shop_id: Number(form.querySelector('[name="shop_id"]').value),
    items: lines,
    notes: form.querySelector('[name="notes"]').value.trim(),
  };
  const role = form.dataset.role;
  const result = await api(role === "employee" ? "/api/employee/orders" : "/api/buyer/orders", {
    method: "POST", body: JSON.stringify(data),
  });
  const shop = state.shops.find((item) => item.id === data.shop_id);
  const printableOrder = {
    ...result,
    shop_name: shop?.name || "Selected shop",
    notes: data.notes,
    created_at: new Date().toISOString(),
    items: data.items.map((line) => {
      const product = state.orderProducts.find((item) => item.id === line.product_id);
      return {
        product_name: product?.name || "Product",
        unit: product?.unit || "kg",
        quantity_milli: Math.round(Number(line.quantity) * 1000),
      };
    }),
  };
  notify(`Order ${result.order_number} submitted`);
  if (role === "employee") {
    state.employeeTab = "orders";
    await renderEmployee();
  } else {
    updateWorkspaceRoute(null);
    renderRoleHome();
  }
  showPrintSheet(printableOrder, role);
}

async function signOut() {
  try {
    await api("/api/auth/logout", { method: "POST", body: JSON.stringify({}) });
  } finally {
    state.role = null;
    state.cart = [];
    state.products = [];
    state.staff = [];
    state.shops = [];
    state.orderProducts = [];
    state.orders = [];
    state.showMoney = false;
    state.selectedDate = null;
    document.body.classList.remove("printing");
    roleApp.innerHTML = "";
    appShell.hidden = true;
    await showPortal();
  }
}

roleApp.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const id = button.dataset.id;
  try {
    switch (button.dataset.action) {
      case "select-role":
        updateWorkspaceRoute(button.dataset.role,
          button.dataset.role === "admin" ? "dashboard"
            : button.dataset.role === "employee" ? "orders" : null);
        if (button.dataset.role === "buyer") await showPortal();
        else renderSignIn(button.dataset.role);
        break;
      case "go-home": updateWorkspaceRoute(null); renderRoleHome(); break;
      case "logout": updateWorkspaceRoute(null); await signOut(); break;
      case "admin-tab":
        state.adminTab = button.dataset.tab;
        updateWorkspaceRoute("admin", state.adminTab);
        await renderAdmin();
        break;
      case "employee-tab":
        state.employeeTab = button.dataset.tab;
        updateWorkspaceRoute("employee", state.employeeTab);
        if (button.dataset.tab === "new-order") await loadPortalOptions();
        await renderEmployee();
        break;
      case "admin-date":
        state.selectedDate = document.querySelector("#admin-date")?.value || today();
        await renderAdmin();
        break;
      case "admin-history-date":
        state.selectedDate = button.dataset.date;
        await renderAdmin();
        break;
      case "employee-filter":
        state.selectedDate = document.querySelector("#employee-date")?.value || today();
        state.selectedShopId = document.querySelector("#employee-shop")?.value || "";
        await renderEmployee();
        break;
      case "add-shipment-tray": {
        const form = button.closest(".shipment-form");
        const list = form?.querySelector(".tray-weight-list");
        const trayCount = list?.querySelectorAll(".tray-weight-input").length || 0;
        if (!list || trayCount >= 100) {
          notify("A shipment can contain at most 100 trays", true);
          break;
        }
        list.insertAdjacentHTML("beforeend", shipmentTrayInputHtml(trayCount + 1));
        break;
      }
      case "remove-shipment-tray": {
        const list = button.closest(".tray-weight-list");
        button.closest(".tray-weight-input")?.remove();
        [...(list?.querySelectorAll(".tray-weight-input") || [])].forEach((row, index) => {
          row.querySelector("label").firstChild.nodeValue = `Tray ${index + 1} weight (kg)`;
          const remove = row.querySelector('[data-action="remove-shipment-tray"]');
          if (index === 0) remove?.remove();
          else remove?.setAttribute("aria-label", `Remove tray ${index + 1}`);
          if (index > 0 && !remove) {
            row.insertAdjacentHTML("beforeend", `<button class="line-remove" type="button" data-action="remove-shipment-tray" aria-label="Remove tray ${index + 1}">×</button>`);
          }
        });
        break;
      }
      case "reveal-money":
        state.showMoney = !state.showMoney;
        await renderAdmin();
        break;
      case "refresh-portal":
        if (state.role === "admin") await renderAdmin();
        else await renderEmployee();
        break;
      case "add-shop": openNewShop(); break;
      case "edit-shop": await openEditShop(id); break;
      case "toggle-shop": {
        const shop = state.shops.find((item) => item.id === Number(id));
        if (!shop) throw new Error("Shop not found");
        const action = button.dataset.active === "1" ? "delete" : "";
        if (action && !window.confirm(`Archive ${shop.name}? Past orders will remain in the records.`)) break;
        await api(`/api/admin/shops/${id}${action ? "/delete" : ""}`, {
          method: "POST", body: JSON.stringify({}),
        });
        notify(button.dataset.active === "1" ? "Shop archived; order history retained" : "Shop restored");
        await renderAdmin();
        break;
      }
      case "add-product": openNewProduct(); break;
      case "edit-product": await openEditProduct(id); break;
      case "toggle-product": {
        const product = state.orderProducts.find((item) => item.id === Number(id));
        if (!product) throw new Error("Product not found");
        const action = button.dataset.active === "1" ? "delete" : "";
        if (action && !window.confirm(`Archive ${product.name}? Past order history will be retained.`)) break;
        await api(`/api/admin/products/${id}${action ? "/delete" : ""}`, {
          method: "POST", body: JSON.stringify({}),
        });
        notify(button.dataset.active === "1" ? "Product archived; order history retained" : "Product restored");
        await renderAdmin();
        break;
      }
      case "register-biometric": await registerBiometric(); break;
      case "remove-biometric":
        if (!window.confirm("Remove all registered administrator devices?")) break;
        await api("/api/admin/biometric/remove", { method: "POST", body: JSON.stringify({}) });
        notify("Registered devices removed");
        await renderAdmin();
        break;
      case "legacy":
        state.view = "dashboard";
        updateWorkspaceRoute("erp", state.view);
        roleApp.hidden = true;
        appShell.hidden = false;
        document.querySelector("#admin-home-button").hidden = false;
        await render("dashboard");
        break;
      case "add-order-line": {
        const lines = roleApp.querySelector(".order-lines");
        if (!lines || state.orderProducts.length === 0) break;
        const selected = new Set([...lines.querySelectorAll('[name="product_id"]')]
          .map((select) => Number(select.value)));
        const product = state.orderProducts.find((item) => !selected.has(item.id));
        if (!product) {
          notify("Each product can only be added once. Change an existing line instead.", true);
          break;
        }
        lines.insertAdjacentHTML("beforeend", orderLineHtml(product.id));
        updateDuplicateProductOptions();
        break;
      }
      case "remove-order-line":
        if (roleApp.querySelectorAll("[data-order-line]").length <= 1) {
          notify("An order must include at least one product", true);
        } else button.closest("[data-order-line]").remove();
        break;
      case "print-order": {
        const orders = button.dataset.orderRole === "admin"
          ? await api(`/api/admin/orders?date=${encodeURIComponent(state.selectedDate || today())}`)
          : state.orders;
        const order = orders.find((item) => item.id === Number(button.dataset.orderId));
        if (!order) throw new Error("Order not found. Refresh the order list and try again.");
        showPrintSheet(order, state.role);
        break;
      }
      case "close-role-modal": button.closest("[data-role-backdrop]")?.remove(); break;
      case "close-print":
        button.closest(".print-layer")?.remove();
        document.body.classList.remove("printing");
        break;
      case "print-sheet":
        document.body.classList.add("printing");
        window.print();
        break;
      case "biometric-login":
        try {
          await biometricLogin();
        } catch (error) {
          renderBiometricChallenge();
          notify(error.message, true);
        }
        break;
    }
  } catch (error) {
    notify(error.message, true);
  }
});

roleApp.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  try {
    if (form.id === "role-login-form") {
      const body = Object.fromEntries(new FormData(form).entries());
      const result = await api("/api/auth/login", {
        method: "POST", body: JSON.stringify({ role: form.dataset.role, ...body }),
      });
      notify("Signed in successfully");
      if (result.requires_biometric) {
        state.role = "admin-pending";
        try {
          await biometricLogin();
        } catch (error) {
          renderBiometricChallenge();
          notify(error.message, true);
        }
      } else {
        await showPortal();
      }
    } else if (form.id === "shop-order-form") {
      if (!form.reportValidity()) return;
      await submitShopOrder(form);
    } else if (form.classList.contains("shop-create-form")) {
      const body = Object.fromEntries(new FormData(form).entries());
      await api("/api/admin/shops", { method: "POST", body: JSON.stringify(body) });
      notify("Shop added");
      await renderAdmin();
    } else if (form.classList.contains("shop-edit-form")) {
      const body = Object.fromEntries(new FormData(form).entries());
      await api(`/api/admin/shops/${form.dataset.id}`, { method: "POST", body: JSON.stringify(body) });
      notify("Shop updated");
      await renderAdmin();
    } else if (form.classList.contains("product-create-form")) {
      const body = Object.fromEntries(new FormData(form).entries());
      await api("/api/admin/products", { method: "POST", body: JSON.stringify(body) });
      notify("Product added");
      await renderAdmin();
    } else if (form.classList.contains("product-edit-form")) {
      const body = Object.fromEntries(new FormData(form).entries());
      await api(`/api/admin/products/${form.dataset.id}`, { method: "POST", body: JSON.stringify(body) });
      notify("Product and price updated");
      await renderAdmin();
    } else if (form.classList.contains("payment-form")) {
      const body = Object.fromEntries(new FormData(form).entries());
      await api(`/api/admin/orders/${form.dataset.orderId}/payments`, {
        method: "POST", body: JSON.stringify(body),
      });
      notify("Payment recorded and balance updated");
      await renderAdmin();
    } else if (form.classList.contains("shipment-form")) {
      const weights = [...form.querySelectorAll('[name="tray_weight"]')]
        .map((input) => input.value);
      const result = await api(
        `/api/employee/orders/${form.dataset.orderId}/items/${form.dataset.orderItemId}/shipments`,
        { method: "POST", body: JSON.stringify({ weights }) },
      );
      notify(`${result.product_name}: ${result.tray_count} tray${result.tray_count === 1 ? "" : "s"} recorded · ${formatWeight(result.total_weight_milli)} sent`);
      await renderEmployee();
    } else if (form.classList.contains("password-change-form")) {
      const body = Object.fromEntries(new FormData(form).entries());
      if (body.new_password !== body.confirm_password) {
        return notify("The new passwords do not match", true);
      }
      await api("/api/auth/change-password", { method: "POST", body: JSON.stringify(body) });
      form.reset();
      notify(body.target_role === "employee" ? "Employee password updated" : "Password updated");
      if (state.role === "admin") await renderAdmin();
    }
  } catch (error) {
    notify(error.message, true);
  }
});

roleApp.addEventListener("change", (event) => {
  if (event.target.matches("[data-product-select]")) {
    const option = event.target.selectedOptions[0];
    const line = event.target.closest("[data-order-line]");
    const input = line.querySelector('[name="quantity"]');
    const unit = option.dataset.unit;
    line.querySelector(".line-unit").textContent = unit === "kg" ? "kg" : "pieces";
    input.min = unit === "kg" ? "0.001" : "1";
    input.step = unit === "kg" ? "0.001" : "1";
    input.value = unit === "kg" ? "1.000" : "1";
    updateDuplicateProductOptions();
  }
});

function updateDuplicateProductOptions() {
  const selects = [...roleApp.querySelectorAll("[data-product-select]")];
  const selectedIds = selects.map((select) => select.value);
  selects.forEach((select, index) => {
    [...select.options].forEach((option) => {
      option.disabled = selectedIds.some((selected, otherIndex) =>
        otherIndex !== index && selected === option.value
      );
    });
  });
}

async function roleBuyer() {
  try {
    const page = await renderOrderForm("buyer");
    roleApp.innerHTML = `<div class="role-page">${portalToolbar("buyer", "Buyer portal")}${page}</div>`;
  } catch (error) {
    roleApp.innerHTML = `<div class="role-shell">${portalToolbar("buyer", "Buyer portal")}
      <div class="error-panel"><strong>Could not load the order form</strong><p>${escapeHtml(error.message)}</p>
      <button class="button secondary" data-action="select-role" data-role="buyer">Try again</button></div></div>`;
  }
}

async function registerBiometric() {
  if (!window.PublicKeyCredential || !navigator.credentials) {
    throw new Error("This browser does not support secure device fingerprint enrollment.");
  }
  const result = await api("/api/admin/biometric/options", {
    method: "POST", body: JSON.stringify({}),
  });
  const options = result.options;
  options.challenge = decodeBase64Url(options.challenge);
  options.user.id = decodeBase64Url(options.user.id);
  options.excludeCredentials?.forEach((item) => { item.id = decodeBase64Url(item.id); });
  const credential = await navigator.credentials.create({ publicKey: options });
  if (!credential) throw new Error("Device fingerprint enrollment was canceled.");
  await api("/api/admin/biometric/register", {
    method: "POST",
    body: JSON.stringify({
      challenge_id: result.challenge_id,
      credential: serializeCredential(credential),
    }),
  });
  notify("Administrator device enrolled successfully");
  await renderAdmin();
}

async function biometricLogin() {
  const result = await biometricRequestOptions();
  const credential = await navigator.credentials.get({ publicKey: result.options });
  if (!credential) throw new Error("Device fingerprint sign-in was canceled.");
  await api("/api/auth/biometric/verify", {
    method: "POST",
    body: JSON.stringify({
      challenge_id: result.challenge_id,
      credential: serializeCredential(credential),
    }),
  });
  await showPortal();
}

document.querySelector("#admin-home-button").addEventListener("click", async () => {
  updateWorkspaceRoute("admin", "dashboard");
  appShell.hidden = true;
  document.querySelector("#admin-home-button").hidden = true;
  roleApp.hidden = false;
  state.adminTab = "dashboard";
  await renderAdmin();
});

document.querySelector("#navigation").addEventListener("click", (event) => {
  const item = event.target.closest("[data-view]");
  if (item) {
    updateWorkspaceRoute("erp", item.dataset.view);
    render(item.dataset.view);
  }
});

content.addEventListener("click", async (event) => {
  const viewButton = event.target.closest("[data-view]");
  if (viewButton) {
    updateWorkspaceRoute("erp", viewButton.dataset.view);
    return render(viewButton.dataset.view);
  }
  const button = event.target.closest("[data-action]");
  if (!button) return;
  try {
    switch (button.dataset.action) {
      case "add-item": addToCart(button.dataset.id); break;
      case "increase": addToCart(button.dataset.id); break;
      case "decrease": {
        const item = state.cart.find((entry) => entry.id === Number(button.dataset.id));
        if (item) item.quantity -= 1;
        state.cart = state.cart.filter((entry) => entry.quantity > 0);
        updateCart();
        break;
      }
      case "clear-cart": state.cart = []; updateCart(); break;
      case "checkout": await checkout(); break;
      case "show-product-form":
        document.querySelector("#modal-root").innerHTML = `<div class="modal-backdrop"><form id="product-form" class="modal-form"><button type="button" class="modal-close" data-action="close-modal">×</button><div class="eyebrow">CATALOGUE</div><h2>Add a product</h2><label>Product name<input name="name" required></label><label>SKU / barcode<input name="sku" required></label><label>Category<input name="category" value="General"></label><div class="form-grid"><label>Selling price (PKR)<input name="price" type="number" min="0" step="0.01" required></label><label>Unit cost (PKR)<input name="cost" type="number" min="0" step="0.01" required></label></div><div class="form-grid"><label>Opening quantity<input name="quantity" type="number" min="0" value="0" required></label><label>Reorder point<input name="reorder_level" type="number" min="0" value="5" required></label></div><button class="button primary form-submit">Save product</button></form></div>`;
        break;
      case "receive-order": await receiveOrder(button.dataset.id); break;
      case "run-report": await renderAccounting(); break;
      case "refresh": await render(); break;
      case "close-modal": document.querySelector("#modal-root").innerHTML = ""; break;
      case "copy-invoice": await navigator.clipboard.writeText(button.dataset.message); notify("Invoice reminder copied"); break;
      case "print": window.print(); break;
    }
  } catch (error) {
    notify(error.message, true);
  }
});

content.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    if (event.target.id === "product-form") {
      const data = Object.fromEntries(new FormData(event.target).entries());
      await api("/api/products", { method: "POST", body: JSON.stringify(data) });
      document.querySelector("#modal-root").innerHTML = "";
      notify("Product added to inventory");
      await render("inventory");
    } else {
      await handleSubmit(event.target);
    }
  } catch (error) {
    notify(error.message, true);
  }
});

content.addEventListener("input", (event) => {
  if (event.target.id === "product-search") filterPOS();
});

document.addEventListener("keydown", (event) => {
  if (state.view !== "pos" || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.key === "F2") {
    event.preventDefault();
    document.querySelector("#product-search")?.focus();
  }
  if (event.key === "F9") {
    event.preventDefault();
    document.querySelector("#checkout-button")?.click();
  }
  if (event.key === "Escape") document.querySelector("#modal-root").innerHTML = "";
});

window.addEventListener("popstate", () => {
  applyWorkspaceRoute(readWorkspaceRoute());
  showPortal().catch((error) => {
    roleApp.hidden = false;
    appShell.hidden = true;
    roleApp.innerHTML = `<div class="role-shell">${roleHeading("Unable to start", "The ERP could not connect to its local data store.")}<div class="error-panel"><strong>Could not load Nexocour ERP</strong><p>${escapeHtml(error.message)}</p></div></div>`;
  });
});

document.querySelector("#today-label").textContent = new Intl.DateTimeFormat("en-PK", {
  weekday: "short", day: "numeric", month: "short", year: "numeric",
}).format(new Date());
applyWorkspaceRoute(readWorkspaceRoute());
showPortal().catch((error) => {
  roleApp.hidden = false;
  appShell.hidden = true;
  roleApp.innerHTML = `<div class="role-shell">${roleHeading("Unable to start", "The ERP could not connect to its local data store.")}<div class="error-panel"><strong>Could not load Nexocour ERP</strong><p>${escapeHtml(error.message)}</p><button class="button secondary" data-action="go-home">Try again</button></div></div>`;
});
