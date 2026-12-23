import { cp, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { defineConfig } from "vite";

let assetsDirectory;
let outputDirectory;

export default defineConfig({
  base: "/crave/",
  server: {
    host: "0.0.0.0",
    port: 3000,
    allowedHosts: true,
    hmr: false,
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
        const rootAssetsDir = resolve(assetsDirectory, "..");
        const outAssetsDir = resolve(outputDirectory, "..");
        await cp(
          resolve(rootAssetsDir, "crave-logo.svg"),
          resolve(outAssetsDir, "crave-logo.svg"),
        );
        await cp(
          resolve(rootAssetsDir, "brands"),
          resolve(outAssetsDir, "brands"),
          { recursive: true },
        );
      },
    },
  ],
});
