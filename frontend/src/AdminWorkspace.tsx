import { useEffect, useState } from "react";

interface Shop {
  id: number;
  name: string;
  phone: string;
  active: boolean;
  sales_paisa?: number;
  collected_paisa?: number;
  balance_paisa?: number;
}

interface Product {
  id: number;
  name: string;
  unit: "kg" | "piece";
  active: boolean;
  price_per_unit_paisa: number;
}

interface OrderItem {
  id: number;
  product_name: string;
  unit: "kg" | "piece";
  quantity_milli: number;
}

interface Order {
  id: number;
  order_number: string;
  shop_name: string;
  created_at: string;
  total_paisa: number;
  paid_paisa: number;
  balance_paisa: number;
  notes: string;
  items: OrderItem[];
}

interface Summary {
  sales_paisa: number;
  collected_paisa: number;
  outstanding_paisa: number;
  order_count: number;
  shops: Shop[];
}

interface HistoryDay {
  date: string;
  sales_paisa: number;
  order_count: number;
  collected_paisa: number;
  outstanding_paisa: number;
}

async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...options,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...options?.headers },
  });
  if (!response.headers.get("content-type")?.includes("json")) {
    throw new Error("The ERP API returned an invalid response. Please try again later.");
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "The request could not be completed.");
  return result as T;
}

function money(paisa: number) {
  return new Intl.NumberFormat("en-PK", { style: "currency", currency: "PKR", maximumFractionDigits: 2 }).format(paisa / 100);
}

function today() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function openRoute(workspace: string, section: string) {
  const url = new URL(window.location.href);
  url.searchParams.set("workspace", workspace);
  url.searchParams.set("section", section);
  window.location.assign(url.href);
}

export default function AdminWorkspace() {
  const section = new URLSearchParams(window.location.search).get("section") || "dashboard";
  const [tab, setTab] = useState(["dashboard", "shops", "products"].includes(section) ? section : "dashboard");
  const [date, setDate] = useState(today());
  const [summary, setSummary] = useState<Summary | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [history, setHistory] = useState<HistoryDay[]>([]);
  const [shops, setShops] = useState<Shop[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [shopEditor, setShopEditor] = useState<{ id?: number; name: string; phone: string } | null>(null);
  const [productEditor, setProductEditor] = useState<{ id?: number; name: string; unit: "kg" | "piece"; price: string } | null>(null);
  const [payments, setPayments] = useState<Record<number, string>>({});
  const [showMoney, setShowMoney] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  function navigateTab(next: string) {
    if (next === "security") return openRoute("admin", "security");
    const url = new URL(window.location.href);
    url.searchParams.set("workspace", "admin");
    url.searchParams.set("section", next);
    window.history.pushState({}, "", `${url.pathname}${url.search}${url.hash}`);
    setTab(next);
  }

  async function loadDashboard(selectedDate = date) {
    const [nextSummary, nextOrders, nextHistory] = await Promise.all([
      api<Summary>(`/api/admin/dashboard?date=${encodeURIComponent(selectedDate)}`),
      api<Order[]>(`/api/admin/orders?date=${encodeURIComponent(selectedDate)}`),
      api<HistoryDay[]>("/api/admin/history"),
    ]);
    setSummary(nextSummary);
    setOrders(nextOrders);
    setHistory(nextHistory);
  }

  async function loadDirectory() {
    const [nextShops, nextProducts] = await Promise.all([
      api<Shop[]>("/api/admin/shops"), api<Product[]>("/api/admin/products"),
    ]);
    setShops(nextShops);
    setProducts(nextProducts);
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    const load = tab === "dashboard" ? loadDashboard() : loadDirectory();
    load.catch((cause: unknown) => {
      if (!cancelled) setError(cause instanceof Error ? cause.message : "Unable to load Admin data.");
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [tab]);

  async function showSelectedDate() {
    setLoading(true);
    setError("");
    try {
      await loadDashboard(date);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load the selected date.");
    } finally {
      setLoading(false);
    }
  }

  async function recordPayment(event: React.FormEvent<HTMLFormElement>, orderId: number) {
    event.preventDefault();
    setError("");
    try {
      await api(`/api/admin/orders/${orderId}/payments`, {
        method: "POST",
        body: JSON.stringify({ amount: payments[orderId], note: "" }),
      });
      setMessage("Payment recorded and balance updated");
      setPayments((current) => ({ ...current, [orderId]: "" }));
      await loadDashboard(date);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to record payment.");
    }
  }

  async function saveShop(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const values = Object.fromEntries(new FormData(event.currentTarget).entries());
    try {
      await api(shopEditor?.id ? `/api/admin/shops/${shopEditor.id}` : "/api/admin/shops", {
        method: "POST", body: JSON.stringify(values),
      });
      setShopEditor(null);
      setMessage(shopEditor?.id ? "Shop updated" : "Shop added");
      await loadDirectory();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save shop.");
    }
  }

  async function archiveShop(shop: Shop) {
    if (!window.confirm(`Archive ${shop.name}? Existing orders will be retained.`)) return;
    setError("");
    try {
      await api(`/api/admin/shops/${shop.id}/delete`, { method: "POST", body: JSON.stringify({}) });
      setMessage("Shop archived; order history retained");
      await loadDirectory();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to archive shop.");
    }
  }

  async function saveProduct(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const values = Object.fromEntries(new FormData(event.currentTarget).entries());
    try {
      await api(productEditor?.id ? `/api/admin/products/${productEditor.id}` : "/api/admin/products", {
        method: "POST", body: JSON.stringify(values),
      });
      setProductEditor(null);
      setMessage(productEditor?.id ? "Product and price updated" : "Product added");
      await loadDirectory();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save product.");
    }
  }

  async function archiveProduct(product: Product) {
    if (!window.confirm(`Archive ${product.name}? Existing order history will be retained.`)) return;
    setError("");
    try {
      await api(`/api/admin/products/${product.id}/delete`, { method: "POST", body: JSON.stringify({}) });
      setMessage("Product archived; order history retained");
      await loadDirectory();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to archive product.");
    }
  }

  async function signOut() {
    try {
      await api("/api/auth/logout", { method: "POST", body: JSON.stringify({}) });
    } finally {
      const url = new URL(window.location.href);
      url.searchParams.delete("workspace");
      url.searchParams.delete("section");
      window.location.assign(`${url.pathname}${url.search}`);
    }
  }

  const hiddenValue = (value: string) => <span className={`sensitive-value ${showMoney ? "revealed" : ""}`}>{value}</span>;

  return (
    <div className="role-page">
      <header className="role-toolbar">
        <span className="role-brand"><span className="role-brand-mark">N</span><span>NEXOCOUR<small>BRANCH ORDER DESK</small></span></span>
        <div className="role-toolbar-actions"><button className="button secondary small" type="button" disabled title="Business ERP requires its Python backend and a server database.">Business ERP · server required</button><button className="button secondary small" onClick={signOut}>Sign out</button></div>
      </header>
      <nav className="role-nav" aria-label="Administrator sections">
        <button className={tab === "dashboard" ? "active" : ""} onClick={() => navigateTab("dashboard")}>Overview</button>
        <button className={tab === "shops" ? "active" : ""} onClick={() => navigateTab("shops")}>Shops</button>
        <button className={tab === "products" ? "active" : ""} onClick={() => navigateTab("products")}>Products &amp; prices</button>
        <button onClick={() => navigateTab("security")}>Security</button>
      </nav>
      {message && <p className="role-secure-note" role="status">{message}</p>}
      {error && <div className="error-panel" role="alert"><strong>Could not complete the request</strong><p>{error}</p></div>}
      {loading ? <div className="role-empty">Loading Admin workspace…</div> : (
        <>
          {tab === "dashboard" && summary && (
            <>
              <div className="role-main-heading"><div><div className="eyebrow">NEXOCOUR / ADMINISTRATOR</div><h1>Branch overview</h1><p>Daily orders, recorded collections, and outstanding balances.</p></div><button className="button secondary" onClick={() => setShowMoney((value) => !value)}>{showMoney ? "◉ Hide amounts" : "◎ Reveal amounts"}</button></div>
              <section className="role-card-panel role-date-filter"><label>Sales date<input className="order-date-input" type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label><button className="button secondary" onClick={showSelectedDate}>View day</button></section>
              <section className="role-stats">
                <article className="role-stat"><span className="role-stat-label">Order sales</span><strong className="role-stat-value">{hiddenValue(money(summary.sales_paisa))}</strong><small className="role-stat-note">{summary.order_count} orders · selected day</small></article>
                <article className="role-stat"><span className="role-stat-label">Collected</span><strong className="role-stat-value">{hiddenValue(money(summary.collected_paisa))}</strong><small className="role-stat-note">Payments received that day</small></article>
                <article className="role-stat"><span className="role-stat-label">Outstanding</span><strong className="role-stat-value">{hiddenValue(money(summary.outstanding_paisa))}</strong><small className="role-stat-note">All unpaid branch orders</small></article>
                <article className="role-stat"><span className="role-stat-label">Active shops</span><strong className="role-stat-value">{summary.shops.length}</strong><small className="role-stat-note">Across your branches</small></article>
              </section>
              <section className="role-card-panel"><div className="role-panel-title"><div><h2>Shop orders</h2><p>Record payments; balances recalculate automatically.</p></div></div>
                {!orders.length ? <div className="role-empty">No orders for this date.</div> : <div className="role-table-wrap"><table><thead><tr><th>Order</th><th>Shop</th><th>Requested items</th><th>Sale</th><th>Paid / due</th><th>Record payment</th></tr></thead><tbody>
                  {orders.map((order) => <tr key={order.id}><td><strong>{order.order_number}</strong></td><td>{order.shop_name}</td><td>{order.items.map((item) => <div key={item.id}>{item.product_name} · {item.unit === "kg" ? `${item.quantity_milli / 1000} kg` : `${item.quantity_milli / 1000} pieces`}</div>)}</td>
                    <td>{hiddenValue(money(order.total_paisa))}</td><td>{hiddenValue(`${money(order.paid_paisa)} paid · ${money(order.balance_paisa)} due`)}</td>
                    <td>{order.balance_paisa > 0 ? <form className="role-inline-form" onSubmit={(event) => recordPayment(event, order.id)}><input className="payment-input" type="number" name="amount" step="0.01" min="0.01" max={(order.balance_paisa / 100).toFixed(2)} required value={payments[order.id] || ""} onChange={(event) => setPayments((current) => ({ ...current, [order.id]: event.target.value }))} /><button className="button small primary">Record</button></form> : <span className="pill success">Paid</span>}</td>
                  </tr>)}
                </tbody></table></div>}
              </section>
              <section className="role-card-panel"><div className="role-panel-title"><div><h2>Shop balances</h2><p>Sales and unpaid amounts for active shops.</p></div></div><div className="role-table-wrap"><table><thead><tr><th>Shop</th><th>Daily sales</th><th>Collected today</th><th>Outstanding</th></tr></thead><tbody>
                {summary.shops.map((shop) => <tr key={shop.id}><td>{shop.name}</td><td>{hiddenValue(money(shop.sales_paisa || 0))}</td><td>{hiddenValue(money(shop.collected_paisa || 0))}</td><td>{hiddenValue(money(shop.balance_paisa || 0))}</td></tr>)}
              </tbody></table></div></section>
              <section className="role-card-panel"><div className="role-panel-title"><div><h2>Last 14 days</h2><p>Previous days' orders and collections.</p></div></div><div className="role-table-wrap"><table><thead><tr><th>Date</th><th>Orders</th><th>Sales</th><th>Collected</th><th>Outstanding</th></tr></thead><tbody>
                {history.map((day) => <tr key={day.date}><td>{day.date}</td><td>{day.order_count}</td><td>{hiddenValue(money(day.sales_paisa))}</td><td>{hiddenValue(money(day.collected_paisa))}</td><td>{hiddenValue(money(day.outstanding_paisa))}</td></tr>)}
              </tbody></table></div></section>
            </>
          )}
          {tab === "shops" && (
            <>
              <div className="role-main-heading"><div><div className="eyebrow">NEXOCOUR / ADMINISTRATOR</div><h1>Manage shops</h1><p>Add, rename, and archive customer branches.</p></div><button className="button primary" onClick={() => setShopEditor({ name: "", phone: "" })}>＋ Add a shop</button></div>
              {shopEditor && <section className="role-card-panel"><form className="role-form-grid" onSubmit={saveShop}><label>Shop name<input name="name" maxLength={100} required defaultValue={shopEditor.name} /></label><label>Phone<input name="phone" maxLength={40} defaultValue={shopEditor.phone} /></label><div className="role-toolbar-actions"><button className="button primary">Save shop</button><button className="button secondary" type="button" onClick={() => setShopEditor(null)}>Cancel</button></div></form></section>}
              <section className="role-card-panel"><div className="role-table-wrap"><table><thead><tr><th>Shop</th><th>Contact</th><th>Status</th><th>Actions</th></tr></thead><tbody>
                {shops.map((shop) => <tr key={shop.id}><td>{shop.name}</td><td>{shop.phone || "—"}</td><td><span className={`pill ${shop.active ? "success" : "neutral"}`}>{shop.active ? "Active" : "Archived"}</span></td><td><div className="role-toolbar-actions"><button className="button small secondary" onClick={() => setShopEditor({ id: shop.id, name: shop.name, phone: shop.phone })}>Edit</button>{shop.active && <button className="button small secondary" onClick={() => archiveShop(shop)}>Archive</button>}</div></td></tr>)}
              </tbody></table></div></section>
            </>
          )}
          {tab === "products" && (
            <>
              <div className="role-main-heading"><div><div className="eyebrow">NEXOCOUR / ADMINISTRATOR</div><h1>Products &amp; prices</h1><p>Set selling prices per kilogram or piece.</p></div><button className="button primary" onClick={() => setProductEditor({ name: "", unit: "kg", price: "" })}>＋ Add product</button></div>
              {productEditor && <section className="role-card-panel"><form className="role-form-grid" onSubmit={saveProduct}><label>Product name<input name="name" maxLength={100} required defaultValue={productEditor.name} /></label><label>Sold by<select name="unit" defaultValue={productEditor.unit}><option value="kg">Kilograms</option><option value="piece">Pieces</option></select></label><label>Selling price (PKR)<input name="price" type="number" min="0" step="0.01" required defaultValue={productEditor.price} /></label><div className="role-toolbar-actions"><button className="button primary">Save product</button><button className="button secondary" type="button" onClick={() => setProductEditor(null)}>Cancel</button></div></form></section>}
              <section className="role-card-panel"><div className="role-table-wrap"><table><thead><tr><th>Product</th><th>Unit</th><th>Price</th><th>Status</th><th>Actions</th></tr></thead><tbody>
                {products.map((product) => <tr key={product.id}><td>{product.name}</td><td>{product.unit === "kg" ? "Kilograms" : "Pieces"}</td><td>{money(product.price_per_unit_paisa)}</td><td><span className={`pill ${product.active ? product.price_per_unit_paisa ? "success" : "warning" : "neutral"}`}>{!product.active ? "Archived" : product.price_per_unit_paisa ? "Orderable" : "Set a price"}</span></td><td><div className="role-toolbar-actions"><button className="button small secondary" onClick={() => setProductEditor({ id: product.id, name: product.name, unit: product.unit, price: (product.price_per_unit_paisa / 100).toFixed(2) })}>Edit</button>{product.active && <button className="button small secondary" onClick={() => archiveProduct(product)}>Archive</button>}</div></td></tr>)}
              </tbody></table></div></section>
            </>
          )}
        </>
      )}
    </div>
  );
}
