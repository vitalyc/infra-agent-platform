import { defineConfig } from "vite";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  server: {
    port: 5176,
    strictPort: true,
    cors: true,
    proxy: {
      "/api": { target: "http://127.0.0.1:8090", changeOrigin: true },
      "/auth": { target: "http://127.0.0.1:8090", changeOrigin: true },
    },
  },
  build: {
    lib: {
      entry: path.resolve(__dirname, "src/hbs-hosts-page.js"),
      formats: ["iife"],
      name: "VoHbsHostsPilot",
      fileName: () => "index.js",
    },
    outDir: path.resolve(__dirname, "../../public/products/hbs-hosts"),
    emptyOutDir: true,
  },
});
