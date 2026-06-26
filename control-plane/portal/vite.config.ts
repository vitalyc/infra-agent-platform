import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: "/portal/",
  build: {
    outDir: "../public/portal",
    emptyOutDir: true,
  },
  server: {
    port: 5175,
    proxy: {
      "/api": { target: "http://127.0.0.1:8090", changeOrigin: true },
      "/auth": { target: "http://127.0.0.1:8090", changeOrigin: true },
      "/products": { target: "http://127.0.0.1:8090", changeOrigin: true },
    },
  },
});
