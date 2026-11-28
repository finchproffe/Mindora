import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

// Serve Excalidraw fonts from our own site instead of a CDN, so Mindora
// works offline. Must be set before the editor module loads.
window.EXCALIDRAW_ASSET_PATH = new URL("./excalidraw-assets/", document.baseURI).href;

const [{ default: App }] = await Promise.all([import("./App"), import("./styles.css")]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}
