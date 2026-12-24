import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import pkg from "./package.json" with { type: "json" };

// Port 1466 is claimed in ~/Dev/DevEnv/registry/ports.tsv. strictPort so a collision fails
// loudly instead of silently sliding to another port and confusing whoever is
// watching 1466.
export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  clearScreen: false,
  server: { port: 1466, strictPort: true },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // The AppImage bundles what this emits; relative base so it loads under
    // Tauri's custom scheme as well as over http.
    assetsDir: "assets",
    rollupOptions: {
      output: {
        manualChunks(id) {
          const norm = id.replace(/\\/g, "/");
          if (
            norm.includes("/node_modules/react/") ||
            norm.includes("/node_modules/react-dom/") ||
            norm.includes("/node_modules/scheduler/")
          ) {
            return "react-vendor";
          }
          if (norm.includes("/node_modules/@tanstack/")) {
            return "virtual-vendor";
          }
          return undefined;
        },
      },
    },
  },
  base: "./",
});
