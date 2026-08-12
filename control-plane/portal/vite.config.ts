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
    // Everything the portal reaches that is NOT served by Vite must be proxied to
    // control-plane, otherwise dev mode 404s the moment apiFetch redirects to /login.
    proxy: Object.fromEntries(
      [
        "/api",
        "/auth",
        "/products",
        "/login",
        "/log-viewer",
        "/log-upload-viewer",
        "/css",
        "/js",
        "/favicon.png",
      ].map((p) => [p, { target: "http://127.0.0.1:8090", changeOrigin: true }]),
    ),
  },
});
