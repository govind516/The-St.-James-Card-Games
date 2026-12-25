import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const dirname = path.dirname(fileURLToPath(import.meta.url));
const serverTarget = process.env.VITE_SERVER_TARGET ?? "http://127.0.0.1:4000";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@stj/shared": path.resolve(dirname, "../shared/src/index.ts"),
      "@": path.resolve(dirname, "./src"),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    fs: {
      allow: [path.resolve(dirname, "..")],
    },
    proxy: {
      "/api": { target: serverTarget, changeOrigin: true },
      "/socket.io": { target: serverTarget, ws: true, changeOrigin: true },
    },
  },
  preview: {
    port: 4173,
    proxy: {
      "/api": { target: serverTarget, changeOrigin: true },
      "/socket.io": { target: serverTarget, ws: true, changeOrigin: true },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
  },
});
