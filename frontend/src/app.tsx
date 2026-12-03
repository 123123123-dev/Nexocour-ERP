import { useEffect, useState } from "react";
import EmployeeWorkspace from "./EmployeeWorkspace";
import AdminWorkspace from "./AdminWorkspace";

type ProtectedWorkspace = "admin" | "employee";
type BuyerShop = { id: number; name: string };
type BuyerProduct = { id: number; name: string; unit: "kg" | "piece" };
type BuyerLine = { productId: string; quantity: string };
type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
};

async function requestJson<T>(path: string, options?: RequestInit): Promise<T> {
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

export default function App() {
  const [workspace, setWorkspace] = useState(
    () => new URLSearchParams(window.location.search).get("workspace"),
  );
  const [authState, setAuthState] = useState<"checking" | "sign-in" | "ready" | "error">("checking");
  const [signInRole, setSignInRole] = useState<ProtectedWorkspace>("admin");
  const [loginError, setLoginError] = useState("");
  const [buyerShops, setBuyerShops] = useState<BuyerShop[]>([]);
  const [buyerProducts, setBuyerProducts] = useState<BuyerProduct[]>([]);
  const [buyerLines, setBuyerLines] = useState<BuyerLine[]>([{ productId: "", quantity: "1" }]);
  const [buyerLoading, setBuyerLoading] = useState(false);
  const [buyerError, setBuyerError] = useState("");
  const [buyerOrder, setBuyerOrder] = useState<{ orderNumber: string; shopName: string; lines: BuyerLine[] } | null>(null);
  const [installPrompt, setInstallPrompt] = useState<InstallPromptEvent | null>(null);
  const [installMessage, setInstallMessage] = useState("");
  const [isInstalled, setIsInstalled] = useState(false);

  useEffect(() => {
    const handlePopState = () => window.location.reload();
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  useEffect(() => {
    setIsInstalled(window.matchMedia("(display-mode: standalone)").matches);
    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as InstallPromptEvent);
    };
    const handleAppInstalled = () => {
      setIsInstalled(true);
      setInstallPrompt(null);
      setInstallMessage("");
    };
    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    window.addEventListener("appinstalled", handleAppInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
      window.removeEventListener("appinstalled", handleAppInstalled);
    };
  }, []);

  async function installApp() {
    if (!installPrompt) {
      const isAppleMobile = /iPhone|iPad|iPod/.test(navigator.userAgent)
        || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
      if (isAppleMobile) {
        setInstallMessage("To install, open this page in Safari, tap Share, then choose Add to Home Screen.");
      } else if (!window.isSecureContext) {
        setInstallMessage("Direct installation requires a secure HTTPS connection.");
      } else if ("serviceWorker" in navigator && !navigator.serviceWorker.controller) {
        setInstallMessage("Install support is being prepared. Refresh this page, then tap Install app again.");
      } else {
        setInstallMessage("This browser has not made its install prompt available. Try its Install app option from the browser menu.");
      }
      return;
    }

    try {
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice;
      setInstallPrompt(null);
      if (choice.outcome === "accepted") setInstallMessage("");
    } catch (error) {
      setInstallMessage(error instanceof Error ? error.message : "The app could not be installed from this browser.");
    }
  }

  useEffect(() => {
    if (!workspace) return;

    if (workspace !== "admin" && workspace !== "employee") {
      setAuthState("ready");
      return;
    }

    let cancelled = false;
    setSignInRole(workspace);
    setAuthState("checking");
    fetch("/api/auth/session", { credentials: "same-origin" })
      .then(async (response) => {
        if (!response.headers.get("content-type")?.includes("json")) {
          throw new Error("The ERP API returned an invalid response. Please try again later.");
        }
        const result: { role: string | null; error?: string } = await response.json();
        if (!response.ok) throw new Error(result.error || "Could not check the current sign-in session.");
        return result;
      })
      .then((session: { role: string | null }) => {
        if (cancelled) return;
        const authorized = session.role === workspace
          || (workspace === "admin" && session.role === "admin-pending");
        if (authorized) setAuthState("ready");
        else setAuthState("sign-in");
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoginError(error instanceof Error ? error.message : "Unable to connect to the ERP server.");
        setAuthState("error");
      });

    return () => { cancelled = true; };
  }, [workspace]);

  useEffect(() => {
    if (authState !== "ready" || !workspace) return;
    if (workspace === "buyer" || workspace === "employee") return;
    if (workspace === "admin" && new URLSearchParams(window.location.search).get("section") !== "security") return;
    if (document.querySelector("script[data-legacy-app]")) return;
    const script = document.createElement("script");
    script.src = new URL(/* @vite-ignore */ "../app.js", import.meta.url).href;
    script.dataset.legacyApp = "true";
    script.async = false;
    document.body.append(script);
  }, [authState, workspace]);

  useEffect(() => {
    if (workspace !== "buyer") return;
    let cancelled = false;
    setBuyerLoading(true);
    Promise.all([
      requestJson<BuyerShop[]>("/api/buyer/shops"),
      requestJson<BuyerProduct[]>("/api/buyer/products"),
    ]).then(([shops, products]) => {
      if (cancelled) return;
      setBuyerShops(shops);
      setBuyerProducts(products);
      setBuyerLines([{ productId: products[0] ? String(products[0].id) : "", quantity: "1" }]);
    }).catch((error: unknown) => {
      if (!cancelled) setBuyerError(error instanceof Error ? error.message : "Unable to load the order form.");
    }).finally(() => {
      if (!cancelled) setBuyerLoading(false);
    });
    return () => { cancelled = true; };
  }, [workspace]);

  function openWorkspace(role: "admin" | "employee" | "buyer") {
    const url = new URL(window.location.href);
    url.searchParams.set("workspace", role);
    if (role === "admin") url.searchParams.set("section", "dashboard");
    else if (role === "employee") url.searchParams.set("section", "orders");
    else url.searchParams.delete("section");
    window.history.pushState({}, "", `${url.pathname}${url.search}${url.hash}`);
    setWorkspace(role);
  }

  async function submitSignIn(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoginError("");
    const form = event.currentTarget;
    const password = new FormData(form).get("password");
    if (typeof password !== "string") return;
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: signInRole, password }),
      });
      if (!response.headers.get("content-type")?.includes("json")) {
        throw new Error("The ERP API returned an invalid response. Please try again later.");
      }
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Sign-in failed.");
      window.location.reload();
    } catch (error) {
      setLoginError(error instanceof Error ? error.message : "Sign-in failed.");
    }
  }

  async function submitBuyerOrder(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBuyerError("");
    const formData = new FormData(event.currentTarget);
    const shopId = Number(formData.get("shop_id"));
    const notes = String(formData.get("notes") || "").trim();
    const productIds = buyerLines.map((line) => Number(line.productId));
    if (new Set(productIds).size !== productIds.length) {
      setBuyerError("Each product can only be listed once per order.");
      return;
    }
    const lines = buyerLines.map((line) => ({
      product_id: Number(line.productId),
      quantity: line.quantity,
    }));
    try {
      const result = await requestJson<{ order_number: string }>("/api/buyer/orders", {
        method: "POST",
        body: JSON.stringify({ shop_id: shopId, items: lines, notes }),
      });
      const shop = buyerShops.find((item) => item.id === shopId);
      setBuyerOrder({ orderNumber: result.order_number, shopName: shop?.name || "Selected shop", lines: [...buyerLines] });
    } catch (error) {
      setBuyerError(error instanceof Error ? error.message : "Unable to submit the order.");
    }
  }

  function returnHome() {
    const url = new URL(window.location.href);
    url.searchParams.delete("workspace");
    url.searchParams.delete("section");
    window.history.pushState({}, "", `${url.pathname}${url.search}${url.hash}`);
    setWorkspace(null);
  }

  const installButton = !isInstalled && (
    <button className="button secondary install-button" type="button" onClick={installApp}>
      Install app
    </button>
  );

  return (
    <>
      <main id="role-app" className="role-app" aria-live="polite">
        {installMessage && (
          <div className="install-notice" role="status">
            <span>{installMessage}</span>
            <button type="button" aria-label="Dismiss install message" onClick={() => setInstallMessage("")}>×</button>
          </div>
        )}
        <p className="local-storage-warning" role="note">Browser-only mode: data stays in this browser, is not synced or securely protected, and may be visible to anyone using this device. Clearing browser data or switching browsers/devices can lose it. Do not store sensitive information.</p>
        {!workspace && (
          <div className="role-shell">
            <header className="role-header">
              <span className="role-brand"><span className="role-brand-mark">N</span><span>NEXOCOUR<small>BRANCH ORDER DESK</small></span></span>
              <div className="role-header-actions">{installButton}<span className="role-header-note"><i className="branch-dot" /> Saved on this device</span></div>
            </header>
            <div className="role-heading"><div className="eyebrow">WELCOME TO NEXOCOUR</div><h1>Your branches. One clear view.</h1>
              <p>Prepare branch orders, manage your sweets catalogue, and keep every payment accounted for. Choose how you would like to continue.</p>
            </div>
            <section className="role-grid" aria-label="Choose a workspace">
              <button className="role-card" onClick={() => openWorkspace("admin")}>
                <span className="role-card-icon">⌑</span><strong>Administrator</strong>
                <p>Manage branches, the catalogue, prices, payment collection, passwords, and reports.</p><small>Local access · Sign in →</small>
              </button>
              <button className="role-card" onClick={() => openWorkspace("buyer")}>
                <span className="role-card-icon">＋</span><strong>Buyer</strong>
                <p>Choose your branch, place a product and quantity request, and print your order confirmation.</p><small>Open order portal →</small>
              </button>
              <button className="role-card" onClick={() => openWorkspace("employee")}>
                <span className="role-card-icon">▤</span><strong>Employee</strong>
                <p>Find a shop's orders, enter quantities, record packing details, and print price-free order sheets.</p><small>Local access · Sign in →</small>
              </button>
            </section>
          </div>
        )}
        {workspace === "buyer" && (
          <div className="role-shell">
            <header className="role-header">
              <span className="role-brand"><span className="role-brand-mark">N</span><span>NEXOCOUR<small>BRANCH ORDER DESK</small></span></span>
              <div className="role-header-actions">{installButton}<button className="button secondary" type="button" onClick={returnHome}>All workspaces</button></div>
            </header>
            {buyerLoading && <section className="role-login-box"><h1>Loading order form…</h1></section>}
            {!buyerLoading && buyerError && <section className="role-login-box"><h1>Could not load orders</h1><p role="alert">{buyerError}</p><button className="button secondary" onClick={returnHome}>All workspaces</button></section>}
            {!buyerLoading && !buyerError && buyerOrder && (
              <section className="role-login-box buyer-confirmation">
                <div className="eyebrow">ORDER RECEIVED</div>
                <h1>Thank you. Your order is in.</h1>
                <p>Order <strong>{buyerOrder.orderNumber}</strong> for <strong>{buyerOrder.shopName}</strong></p>
                <ul>{buyerOrder.lines.map((line, index) => {
                  const product = buyerProducts.find((item) => String(item.id) === line.productId);
                  return <li key={`${line.productId}-${index}`}>{product?.name || "Product"}: {line.quantity} {product?.unit === "piece" ? "pieces" : "kg"}</li>;
                })}</ul>
                <div className="role-toolbar-actions"><button className="button primary" onClick={() => window.print()}>Print order</button><button className="button secondary" onClick={returnHome}>All workspaces</button></div>
              </section>
            )}
            {!buyerLoading && !buyerError && !buyerOrder && (
              <>
                <div className="role-main-heading"><div><div className="eyebrow">NEXOCOUR / BUYER</div><h1>Place a branch order</h1>                <p>Choose your branch and requested quantities. Prices are not shown on this form; browser storage is not private or secure.</p></div></div>
                {!buyerShops.length ? <div className="role-empty">No active shops are available for ordering.</div> : (
                  <section className="role-card-panel">
                    <form className="role-form-grid" onSubmit={submitBuyerOrder}>
                      <label className="full-width">Branch<select name="shop_id" required>{buyerShops.map((shop) => <option key={shop.id} value={shop.id}>{shop.name}</option>)}</select></label>
                      {buyerProducts.length === 0 ? <div className="role-empty full-width">No priced products are available yet.</div> : (
                        <div className="order-lines full-width">
                          {buyerLines.map((line, index) => {
                            const product = buyerProducts.find((item) => String(item.id) === line.productId) || buyerProducts[0];
                            const unit = product?.unit || "kg";
                            return (
                              <div className="order-line" key={`buyer-line-${index}`}>
                                <label>Product<select value={line.productId} required onChange={(event) => {
                                  const selected = buyerProducts.find((item) => String(item.id) === event.target.value);
                                  setBuyerLines((current) => current.map((item, lineIndex) => lineIndex === index
                                    ? { productId: event.target.value, quantity: selected?.unit === "piece" ? "1" : "1.000" }
                                    : item));
                                }}>
                                  {buyerProducts.map((item) => <option key={item.id} value={item.id} disabled={buyerLines.some((other, otherIndex) => otherIndex !== index && other.productId === String(item.id))}>{item.name}</option>)}
                                </select></label>
                                <label>Weight / quantity<input type="number" min={unit === "kg" ? "0.001" : "1"} step={unit === "kg" ? "0.001" : "1"} required value={line.quantity} onChange={(event) => setBuyerLines((current) => current.map((item, lineIndex) => lineIndex === index ? { ...item, quantity: event.target.value } : item))} /></label>
                                <span className="line-unit">{unit === "kg" ? "kg" : "pieces"}</span>
                                {buyerLines.length > 1 && <button className="line-remove" type="button" aria-label="Remove product" onClick={() => setBuyerLines((current) => current.filter((_, lineIndex) => lineIndex !== index))}>×</button>}
                              </div>
                            );
                          })}
                        </div>
                      )}
                      {buyerProducts.length > buyerLines.length && <button className="button secondary full-width" type="button" onClick={() => {
                        const next = buyerProducts.find((product) => !buyerLines.some((line) => line.productId === String(product.id)));
                        if (next) setBuyerLines((current) => [...current, { productId: String(next.id), quantity: next.unit === "piece" ? "1" : "1.000" }]);
                      }}>＋ Add another product</button>}
                      <label className="full-width">Order notes<input name="notes" maxLength={500} placeholder="Optional delivery or packing instructions" /></label>
                      {buyerError && <p className="error-message full-width" role="alert">{buyerError}</p>}
                      <button className="button primary full-width" type="submit" disabled={!buyerProducts.length}>Submit order</button>
                    </form>
                  </section>
                )}
              </>
            )}
          </div>
        )}
        {workspace === "employee" && authState === "ready" && <EmployeeWorkspace />}
        {workspace === "admin" && authState === "ready"
          && new URLSearchParams(window.location.search).get("section") !== "security"
          && <AdminWorkspace />}
        {(workspace === "admin" || workspace === "employee") && authState !== "ready" ? (
          <div className="role-shell">
            <header className="role-header">
              <span className="role-brand"><span className="role-brand-mark">N</span><span>NEXOCOUR<small>BRANCH ORDER DESK</small></span></span>
              <div className="role-header-actions">{installButton}<button className="button secondary" type="button" onClick={() => openWorkspace("buyer")}>All workspaces</button></div>
            </header>
            {authState === "checking" && <section className="role-login-box"><h1>Checking sign-in…</h1></section>}
            {authState === "sign-in" && (
              <section className="role-login-box">
                <div className="eyebrow">{signInRole === "admin" ? "ADMINISTRATOR ACCESS" : "EMPLOYEE ACCESS"}</div>
                <h1>{signInRole === "admin" ? "Welcome back" : "Employee sign in"}</h1>
                <p>{signInRole === "admin" ? "Enter the local administrator password to manage shops, product prices, and orders." : "Enter the local employee password to view and prepare branch orders."}</p>
                <p className="role-secure-note">First-use password: <code>{signInRole === "admin" ? "admin111" : "employ111"}</code>. Change it in the local access settings.</p>
                <form className="role-form-grid" onSubmit={submitSignIn}>
                  <label>Password<input name="password" type="password" autoComplete="current-password" required maxLength={128} /></label>
                  {loginError && <p className="error-message" role="alert">{loginError}</p>}
                  <button className="button primary" type="submit">Unlock {signInRole === "admin" ? "administrator" : "employee"} workspace</button>
                </form>
                <p className="local-storage-warning" role="note">Browser-only sign-in is not secure authentication. Data is stored on this device and may be visible to anyone using it.</p>
              </section>
            )}
            {authState === "error" && <section className="role-login-box"><h1>Unable to connect</h1><p role="alert">{loginError}</p></section>}
          </div>
        ) : null}
      </main>
      <div id="app-shell" className="app-shell" hidden>
        <aside className="sidebar">
          <a className="brand" href="./" aria-label="Nexocour ERP home">
            <span className="brand-mark">N</span>
            <span><strong>NEXOCOUR</strong><small>OPERATIONS SUITE</small></span>
          </a>
          <div className="branch-switch"><span className="branch-dot" /><span id="branch-name">Main Branch</span><span className="chevron">⌄</span></div>
          <div className="nav-label">WORKSPACE</div>
          <nav id="navigation" aria-label="Main navigation">
            <button className="nav-item active" data-view="dashboard"><span className="nav-icon">⌂</span>Overview</button>
            <button className="nav-item" data-view="pos"><span className="nav-icon">▣</span>Point of sale</button>
            <button className="nav-item" data-view="inventory"><span className="nav-icon">▤</span>Inventory</button>
            <button className="nav-item" data-view="suppliers"><span className="nav-icon">⇄</span>Suppliers &amp; buying</button>
            <button className="nav-item" data-view="accounting"><span className="nav-icon">◷</span>Accounting</button>
            <button className="nav-item" data-view="bookings"><span className="nav-icon">▦</span>Bookings</button>
            <button className="nav-item" data-view="payroll"><span className="nav-icon">♙</span>People &amp; payroll</button>
          </nav>
          <div className="sidebar-footer">
            <span className="avatar">LO</span>
            <span className="profile"><strong>Local Operator</strong><small>Administrator</small></span>
            <span className="more">···</span>
          </div>
        </aside>
        <main className="main">
          <header className="topbar">
            <div className="breadcrumbs"><span>Workspace</span><span className="crumb-separator">/</span><strong id="page-title">Overview</strong></div>
            <div className="top-actions"><button className="text-button role-home-back" id="admin-home-button" type="button">← Admin home</button><span className="today-label" id="today-label" /><span className="top-divider" /><span className="status-indicator"><i />System operational</span></div>
          </header>
          <section id="content" className="content" aria-live="polite" />
        </main>
      </div>
      <div id="toast" className="toast" role="status" />
      <div id="modal-root" />
    </>
  );
}
