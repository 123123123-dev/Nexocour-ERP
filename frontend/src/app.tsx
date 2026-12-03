import { useEffect, useState } from "react";

type ProtectedWorkspace = "admin" | "employee";

export default function App() {
  const [workspace, setWorkspace] = useState(
    () => new URLSearchParams(window.location.search).get("workspace"),
  );
  const [authState, setAuthState] = useState<"checking" | "sign-in" | "ready" | "error">("checking");
  const [signInRole, setSignInRole] = useState<ProtectedWorkspace>("admin");
  const [loginError, setLoginError] = useState("");

  useEffect(() => {
    const handlePopState = () => window.location.reload();
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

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
          throw new Error("The live GitHub Pages site has no ERP API. Sign-in requires the Python backend.");
        }
        if (!response.ok) throw new Error("Could not check the current sign-in session.");
        return response.json();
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
    if (document.querySelector("script[data-legacy-app]")) return;
    const script = document.createElement("script");
    script.src = new URL(/* @vite-ignore */ "../app.js", import.meta.url).href;
    script.dataset.legacyApp = "true";
    script.async = false;
    document.body.append(script);
  }, [authState, workspace]);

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
        throw new Error("The live GitHub Pages site has no ERP API. Sign-in requires the Python backend.");
      }
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Sign-in failed.");
      window.location.reload();
    } catch (error) {
      setLoginError(error instanceof Error ? error.message : "Sign-in failed.");
    }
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
        {workspace === "admin" || workspace === "employee" ? (
          <div className="role-shell">
            <header className="role-header">
              <span className="role-brand"><span className="role-brand-mark">N</span><span>NEXOCOUR<small>BRANCH ORDER DESK</small></span></span>
              <button className="button secondary" type="button" onClick={() => openWorkspace("buyer")}>All workspaces</button>
            </header>
            {authState === "checking" && <section className="role-login-box"><h1>Checking sign-in…</h1></section>}
            {authState === "sign-in" && (
              <section className="role-login-box">
                <div className="eyebrow">{signInRole === "admin" ? "ADMINISTRATOR ACCESS" : "EMPLOYEE ACCESS"}</div>
                <h1>{signInRole === "admin" ? "Welcome back" : "Employee sign in"}</h1>
                <p>{signInRole === "admin" ? "Enter the administrator password to access branch settings, product prices, and financial records." : "Enter the shared employee password to view and prepare branch orders."}</p>
                <form className="role-form-grid" onSubmit={submitSignIn}>
                  <label>Password<input name="password" type="password" autoComplete="current-password" required maxLength={128} /></label>
                  {loginError && <p className="error-message" role="alert">{loginError}</p>}
                  <button className="button primary" type="submit">Unlock {signInRole === "admin" ? "administrator" : "employee"} workspace</button>
                </form>
                {signInRole === "admin" && <p className="role-secure-note">Once a device fingerprint is enrolled, Admin sign-in also requires device verification.</p>}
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
