import { defineConfig } from "vite";

export default defineConfig({
  // GitHub Pages hosts this project under /crave/, not the domain root.
  // A relative base keeps built JS, CSS, and asset URLs working there.
  base: "./",
});
