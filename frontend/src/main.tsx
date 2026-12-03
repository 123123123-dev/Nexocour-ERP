import { createRoot } from "react-dom/client";
import App from "./app";
import { localStorageApi } from "./localStorageApi";
import "../../static/styles.css";

const browserFetch = window.fetch.bind(window);
const localFetch: typeof window.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input.toString(), window.location.href);
  if (url.origin === window.location.origin && url.pathname.startsWith("/api/")) {
    return localStorageApi(input, init);
  }
  return browserFetch(input, init);
};
window.fetch = localFetch;

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("./sw.js").catch((error: unknown) => {
    console.error("Could not register the app service worker:", error);
  });
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing React root element");

createRoot(root).render(<App />);
