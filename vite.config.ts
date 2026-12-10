import { join, resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const ROOT = import.meta.dirname;

export default defineConfig({
  root: join(ROOT, "src", "ui"),
  plugins: [react()],
  build: { outDir: resolve(ROOT, "dist", "ui"), emptyOutDir: true },
  server: {
    host: "127.0.0.1",
    strictPort: true,
    // Vite's defaults are repeated because setting `deny` replaces them.
    fs: { deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/config/local/**", "**/data/**"] },
  },
});
