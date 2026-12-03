import { useEffect, useState } from "react";

export default function App() {
  const [workspace, setWorkspace] = useState(
    () => new URLSearchParams(window.location.search).get("workspace"),
  );

  useEffect(() => {
    const handlePopState = () => window.location.reload();
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  useEffect(() => {
    if (!workspace) return;
    if (document.querySelector("script[data-legacy-app]")) return;

    const script = document.createElement("script");
    script.src = new URL(/* @vite-ignore */ "../app.js", import.meta.url).href;
    script.dataset.legacyApp = "true";
    script.async = false;
    document.body.append(script);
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

  return (
    <>
      <main id="role-app" className="role-app" aria-live="polite">
        {!workspace && (
          <div className="role-shell">
            <header className="role-header">
              <span className="role-brand"><span className="role-brand-mark">N</span><span>NEXOCOUR<small>BRANCH ORDER DESK</small></span></span>
              <span className="role-header-note"><i className="branch-dot" /> Secure, local-first operations</span>
            </header>
            <div className="role-heading"><div className="eyebrow">WELCOME TO NEXOCOUR</div><h1>Your branches. One clear view.</h1>
              <p>Prepare branch orders, manage your sweets catalogue, and keep every payment accounted for. Choose how you would like to continue.</p>
            </div>
            <section className="role-grid" aria-label="Choose a workspace">
              <button className="role-card" onClick={() => openWorkspace("admin")}>
                <span className="role-card-icon">⌑</span><strong>Administrator</strong>
                <p>Manage branches, the catalogue, prices, payment collection, passwords, and reports.</p><small>Protected · Sign in →</small>
              </button>
              <button className="role-card" onClick={() => openWorkspace("buyer")}>
                <span className="role-card-icon">＋</span><strong>Buyer</strong>
                <p>Choose your branch, place a product and quantity request, and print your order confirmation.</p><small>Open order portal →</small>
              </button>
              <button className="role-card" onClick={() => openWorkspace("employee")}>
                <span className="role-card-icon">▤</span><strong>Employee</strong>
                <p>Find a shop's orders, enter quantities, record packing details, and print price-free order sheets.</p><small>Password protected · Sign in →</small>
              </button>
            </section>
            <p className="role-footnote">For your security, product prices and payment balances are only available inside the administrator workspace.</p>
          </div>
        )}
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
