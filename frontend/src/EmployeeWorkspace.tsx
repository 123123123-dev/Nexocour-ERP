import { useEffect, useState } from "react";

interface Shop {
  id: number;
  name: string;
}

interface Product {
  id: number;
  name: string;
  unit: "kg" | "piece";
}

interface Tray {
  tray_number: number;
  weight_milli: number;
}

interface Shipment {
  total_weight_milli: number;
  trays: Tray[];
}

interface OrderItem {
  id: number;
  product_name: string;
  unit: "kg" | "piece";
  quantity_milli: number;
  shipped_weight_milli: number;
  shipments: Shipment[];
}

interface Order {
  id: number;
  shop_id: number;
  shop_name: string;
  order_number: string;
  created_at: string;
  notes: string;
  items: OrderItem[];
  shipments: Array<{ order_item_id: number | null; total_weight_milli: number }>;
}

interface OrderLine {
  productId: string;
  quantity: string;
}

async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...options,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...options?.headers },
  });
  if (!response.headers.get("content-type")?.includes("json")) {
    throw new Error("The live GitHub Pages site has no ERP API. Employee work requires the Python backend.");
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "The request could not be completed.");
  return result as T;
}

function today() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function weight(milli: number) {
  return `${(milli / 1000).toFixed(3).replace(/\.?0+$/, "")} kg`;
}

function quantity(milli: number, unit: Product["unit"]) {
  return unit === "piece" ? `${milli / 1000} ${milli === 1000 ? "piece" : "pieces"}` : weight(milli);
}

function orderTime(value: string) {
  const date = new Date(/(?:Z|[+-]\d\d:\d\d)$/i.test(value) ? value : `${value.replace(" ", "T")}Z`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export default function EmployeeWorkspace() {
  const [shops, setShops] = useState<Shop[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [tab, setTab] = useState("orders");
  const [selectedDate, setSelectedDate] = useState(today());
  const [selectedShop, setSelectedShop] = useState("");
  const [lines, setLines] = useState<OrderLine[]>([{ productId: "", quantity: "1" }]);
  const [trayCounts, setTrayCounts] = useState<Record<string, string[]>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function loadOrders(date = selectedDate) {
    const result = await api<Order[]>(`/api/employee/orders?date=${encodeURIComponent(date)}`);
    setOrders(result);
  }

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      api<Shop[]>("/api/employee/shops"),
      api<Product[]>("/api/employee/products"),
      api<Order[]>(`/api/employee/orders?date=${encodeURIComponent(selectedDate)}`),
    ]).then(([nextShops, nextProducts, nextOrders]) => {
      if (cancelled) return;
      setShops(nextShops);
      setProducts(nextProducts);
      setOrders(nextOrders);
      setLines([{ productId: nextProducts[0] ? String(nextProducts[0].id) : "", quantity: "1" }]);
    }).catch((cause: unknown) => {
      if (!cancelled) setError(cause instanceof Error ? cause.message : "Unable to load employee orders.");
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, []);

  async function recordShipment(event: React.FormEvent<HTMLFormElement>, orderId: number, itemId: number, key: string) {
    event.preventDefault();
    setError("");
    const weights = trayCounts[key] || [""];
    try {
      await api(`/api/employee/orders/${orderId}/items/${itemId}/shipments`, {
        method: "POST",
        body: JSON.stringify({ weights }),
      });
      setMessage("Shipment recorded");
      setTrayCounts((current) => ({ ...current, [key]: [""] }));
      await loadOrders();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to record shipment.");
    }
  }

  async function submitOrder(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const formData = new FormData(event.currentTarget);
    const productIds = lines.map((line) => Number(line.productId));
    if (new Set(productIds).size !== productIds.length) {
      setError("Each product can only be listed once per order.");
      return;
    }
    try {
      const result = await api<{ order_number: string }>("/api/employee/orders", {
        method: "POST",
        body: JSON.stringify({
          shop_id: Number(formData.get("shop_id")),
          items: lines.map((line) => ({ product_id: Number(line.productId), quantity: line.quantity })),
          notes: String(formData.get("notes") || "").trim(),
        }),
      });
      setMessage(`Order ${result.order_number} submitted`);
      setTab("orders");
      await loadOrders();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to submit the order.");
    }
  }

  async function changePassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form).entries());
    if (data.new_password !== data.confirm_password) {
      setError("The new passwords do not match.");
      return;
    }
    try {
      await api("/api/auth/change-password", { method: "POST", body: JSON.stringify({ ...data, target_role: "employee" }) });
      form.reset();
      setMessage("Employee password updated");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to update the password.");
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

  const filteredOrders = orders.filter((order) => !selectedShop || order.shop_id === Number(selectedShop));

  return (
    <div className="role-page">
      <header className="role-toolbar">
        <span className="role-brand"><span className="role-brand-mark">N</span><span>NEXOCOUR<small>BRANCH ORDER DESK</small></span></span>
        <div className="role-toolbar-actions"><span className="pill success">Employee</span><button className="button secondary small" onClick={signOut}>Sign out</button></div>
      </header>
      <nav className="role-nav" aria-label="Employee sections">
        <button className={tab === "orders" ? "active" : ""} onClick={() => setTab("orders")}>Order queue</button>
        <button className={tab === "new-order" ? "active" : ""} onClick={() => setTab("new-order")}>New order</button>
        <button className={tab === "security" ? "active" : ""} onClick={() => setTab("security")}>Password</button>
      </nav>
      {message && <p className="role-secure-note" role="status">{message}</p>}
      {error && <div className="error-panel" role="alert"><strong>Could not complete the request</strong><p>{error}</p></div>}
      {loading ? <div className="role-empty">Loading employee workspace…</div> : (
        <>
          {tab === "orders" && (
            <>
              <div className="role-main-heading"><div><div className="eyebrow">NEXOCOUR / EMPLOYEE</div><h1>Branch order queue</h1><p>Review requests and record each tray sent. Prices and balances stay private.</p></div><button className="button primary" onClick={() => setTab("new-order")}>＋ New order</button></div>
              <section className="role-card-panel role-date-filter">
                <label>Order date<input className="order-date-input" type="date" value={selectedDate} onChange={(event) => setSelectedDate(event.target.value)} /></label>
                <label>Shop<select className="order-date-input" value={selectedShop} onChange={(event) => setSelectedShop(event.target.value)}><option value="">All shops</option>{shops.map((shop) => <option key={shop.id} value={shop.id}>{shop.name}</option>)}</select></label>
                <button className="button secondary" onClick={() => loadOrders().catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Unable to load orders."))}>Show orders</button>
              </section>
              <section className="role-card-panel"><div className="role-panel-title"><div><h2>Orders to prepare</h2><p>{filteredOrders.length} order{filteredOrders.length === 1 ? "" : "s"} · {selectedDate}</p></div></div>
                {!filteredOrders.length ? <div className="role-empty">No orders match this shop and date.</div> : (
                  <div className="role-table-wrap"><table><thead><tr><th>Shop</th><th>Order</th><th>Requested products</th><th>Order time</th><th>Trays sent &amp; total weight</th><th>Print</th></tr></thead><tbody>
                    {filteredOrders.map((order) => <tr key={order.id}>
                      <td><strong>{order.shop_name}</strong></td><td>{order.order_number}</td>
                      <td>{order.items.map((item) => <div key={item.id}>{item.product_name} · {quantity(item.quantity_milli, item.unit)}</div>)}</td>
                      <td>{orderTime(order.created_at)}</td>
                      <td>{order.items.map((item) => {
                        const key = `${order.id}:${item.id}`;
                        const weights = trayCounts[key] || [""];
                        return <div className="product-shipment" key={item.id}>
                          <strong>{item.product_name}</strong><small>Requested: {quantity(item.quantity_milli, item.unit)}</small>
                          {item.shipments.length ? item.shipments.map((shipment, index) => <div className="shipment-record" key={`${key}:${index}`}><strong>Shipment {index + 1} · {shipment.trays.length} tray{shipment.trays.length === 1 ? "" : "s"} · {weight(shipment.total_weight_milli)}</strong><small>{shipment.trays.map((tray) => `Tray ${tray.tray_number}: ${weight(tray.weight_milli)}`).join(" · ")}</small></div>) : <span className="pill neutral">No trays recorded</span>}
                          {item.unit === "kg" && <details className="shipment-entry"><summary>Record trays sent</summary>
                            <form onSubmit={(event) => recordShipment(event, order.id, item.id, key)}>
                              {weights.map((value, index) => <label className="tray-weight-input" key={`${key}-tray-${index}`}>Tray {index + 1} weight (kg)<input type="number" min="0.001" max="999999999" step="0.001" required value={value} onChange={(event) => setTrayCounts((current) => ({ ...current, [key]: weights.map((weightValue, weightIndex) => weightIndex === index ? event.target.value : weightValue) }))} /></label>)}
                              <div className="role-toolbar-actions"><button className="button small secondary" type="button" onClick={() => setTrayCounts((current) => ({ ...current, [key]: [...weights, ""] }))}>＋ Add tray</button><button className="button small primary">Save shipment</button></div>
                            </form>
                          </details>}
                        </div>;
                      })}</td>
                      <td><button className="button small secondary" onClick={() => window.print()}>Print list</button></td>
                    </tr>)}
                  </tbody></table></div>
                )}
              </section>
            </>
          )}
          {tab === "new-order" && (
            <>
              <div className="role-main-heading"><div><div className="eyebrow">NEXOCOUR / EMPLOYEE</div><h1>Create a branch order</h1><p>Prices are private and are not printed.</p></div></div>
              {!shops.length ? <div className="role-empty">No active shops are available.</div> : (
                <section className="role-card-panel"><form className="role-form-grid" onSubmit={submitOrder}>
                  <label className="full-width">Branch<select name="shop_id" required>{shops.map((shop) => <option key={shop.id} value={shop.id}>{shop.name}</option>)}</select></label>
                  {!products.length ? <div className="role-empty full-width">No priced products are available yet.</div> : <div className="order-lines full-width">
                    {lines.map((line, index) => {
                      const product = products.find((item) => String(item.id) === line.productId) || products[0];
                      const unit = product?.unit || "kg";
                      return <div className="order-line" key={`employee-line-${index}`}>
                        <label>Product<select value={line.productId} required onChange={(event) => {
                          const selected = products.find((item) => String(item.id) === event.target.value);
                          setLines((current) => current.map((item, lineIndex) => lineIndex === index ? { productId: event.target.value, quantity: selected?.unit === "piece" ? "1" : "1.000" } : item));
                        }}>{products.map((item) => <option key={item.id} value={item.id} disabled={lines.some((other, otherIndex) => otherIndex !== index && other.productId === String(item.id))}>{item.name}</option>)}</select></label>
                        <label>Weight / quantity<input type="number" min={unit === "kg" ? "0.001" : "1"} step={unit === "kg" ? "0.001" : "1"} required value={line.quantity} onChange={(event) => setLines((current) => current.map((item, lineIndex) => lineIndex === index ? { ...item, quantity: event.target.value } : item))} /></label>
                        <span className="line-unit">{unit === "kg" ? "kg" : "pieces"}</span>
                        {lines.length > 1 && <button className="line-remove" type="button" aria-label="Remove product" onClick={() => setLines((current) => current.filter((_, lineIndex) => lineIndex !== index))}>×</button>}
                      </div>;
                    })}
                  </div>}
                  {products.length > lines.length && <button className="button secondary full-width" type="button" onClick={() => {
                    const next = products.find((product) => !lines.some((line) => line.productId === String(product.id)));
                    if (next) setLines((current) => [...current, { productId: String(next.id), quantity: next.unit === "piece" ? "1" : "1.000" }]);
                  }}>＋ Add another product</button>}
                  <label className="full-width">Order notes<input name="notes" maxLength={500} placeholder="Optional delivery or packing instructions" /></label>
                  <button className="button primary full-width" type="submit" disabled={!products.length}>Submit order</button>
                </form></section>
              )}
            </>
          )}
          {tab === "security" && (
            <>
              <div className="role-main-heading"><div><div className="eyebrow">NEXOCOUR / EMPLOYEE</div><h1>Employee password</h1><p>Changing the password signs out other employee sessions.</p></div></div>
              <section className="role-card-panel"><form className="role-form-grid" onSubmit={changePassword}>
                <label>Current password<input name="current_password" type="password" autoComplete="current-password" minLength={8} required /></label>
                <label>New password<input name="new_password" type="password" autoComplete="new-password" minLength={8} maxLength={128} required /></label>
                <label>Confirm new password<input name="confirm_password" type="password" autoComplete="new-password" minLength={8} maxLength={128} required /></label>
                <button className="button primary full-width">Change employee password</button>
              </form></section>
            </>
          )}
        </>
      )}
    </div>
  );
}
