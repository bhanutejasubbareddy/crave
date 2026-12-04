import { cp, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { defineConfig } from "vite";

let assetsDirectory;
let outputDirectory;

export default defineConfig({
  base: "/crave/",
  server: {
    proxy: {
      "/crave/api": {
        target: "http://localhost:3000",
        changeOrigin: false,
        rewrite: (requestPath) => requestPath.replace(/^\/crave/, ""),
      },
      "/api": {
        target: "http://localhost:3000",
        changeOrigin: false,
      },
    },
  },
  plugins: [
    {
      name: "copy-runtime-assets",
      apply: "build",
      configResolved(config) {
        assetsDirectory = resolve(config.root, "assets", "flash-vegetables");
        outputDirectory = resolve(config.root, config.build.outDir, "assets", "flash-vegetables");
      },
      async closeBundle() {
        await mkdir(outputDirectory, { recursive: true });
        await cp(
          resolve(assetsDirectory, "ATTRIBUTION.txt"),
          resolve(outputDirectory, "ATTRIBUTION.txt"),
        );
        await cp(
          resolve(assetsDirectory, "optimized"),
          resolve(outputDirectory, "optimized"),
          { recursive: true },
        );
      },
    },
  ],
});