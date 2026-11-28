// Copies Excalidraw fonts next to the app so Mindora works fully offline
// (no CDN requests for fonts).
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "node_modules/@excalidraw/excalidraw/dist/prod/fonts");
const dest = join(root, "public/excalidraw-assets/fonts");

if (!existsSync(src)) {
  console.error("Excalidraw fonts not found. Run npm install first.");
  process.exit(1);
}
mkdirSync(dest, { recursive: true });
cpSync(src, dest, { recursive: true });
console.log("Copied Excalidraw fonts to public/excalidraw-assets/fonts");
