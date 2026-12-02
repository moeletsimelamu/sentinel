/// <reference types="vitest/config" />
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The dev server proxies /api to the backend so the refresh-token cookie stays first-party.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { "/api": { target: process.env.SENTINEL_API ?? "http://localhost:8088", changeOrigin: false } },
  },
  preview: {
    port: 4173,
    proxy: { "/api": { target: process.env.SENTINEL_API ?? "http://localhost:8088", changeOrigin: false } },
  },
  build: {
    rollupOptions: {
      output: {
        // Charts are the heaviest dependency; keep them out of the main chunk.
        manualChunks: (id) => (/node_modules[\\/](recharts|d3-|victory-vendor)/.test(id) ? "charts" : undefined),
      },
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["src/test-setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    css: false,
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/**/*.test.{ts,tsx}", "src/test/**", "src/main.tsx", "src/test-setup.ts"],
      reporter: ["text-summary", "lcov"],
    },
  },
});
