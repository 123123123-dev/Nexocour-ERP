import { createRoot } from "react-dom/client";
import App from "./app";
import "../../static/styles.css";

try {
  window.localStorage.removeItem("nexocour-local-erp-v1");
} catch (error) {
  console.error("Could not remove obsolete browser-only ERP data:", error);
}

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("./sw.js").catch((error: unknown) => {
    console.error("Could not register the app service worker:", error);
  });
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing React root element");

createRoot(root).render(<App />);
