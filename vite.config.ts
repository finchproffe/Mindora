import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// `base: "./"` makes the build work from any sub-path, e.g.
// https://<user>.github.io/Mindora/ on GitHub Pages.
export default defineConfig({
  base: "./",
  plugins: [react()],
  define: {
    "process.env.IS_PREACT": JSON.stringify("false"),
  },
  // escape non-ASCII characters in the bundle (keeps output pure ASCII)
  esbuild: { charset: "ascii" },
  build: {
    chunkSizeWarningLimit: 6000,
  },
});
