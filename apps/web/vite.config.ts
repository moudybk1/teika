import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  // Relative asset URLs, so the build also works from a project sub-path on GitHub Pages.
  base: "./",
  plugins: [react()],
  // Some wallet-kit dependencies (randombytes via @near-js/crypto) expect the
  // Node.js `global` object, which browsers don't have.
  define: {
    global: "globalThis",
  },
  optimizeDeps: {
    esbuildOptions: {
      define: {
        global: "globalThis",
      },
    },
  },
  server: {
    port: 5173,
    host: "127.0.0.1",
  },
  build: {
    outDir: "dist",
    sourcemap: false,
  },
});
