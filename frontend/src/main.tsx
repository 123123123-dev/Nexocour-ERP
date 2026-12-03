import { createRoot } from "react-dom/client";
import App from "./app";
import "../../static/styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing React root element");

createRoot(root).render(<App />);
