import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// The site is served from the repository root by GitHub Pages, so the build
// writes index.html and assets/ one level up, next to globe/, the app
// screenshots and the legal pages (which Vite leaves alone).
export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": path.resolve(__dirname, "./src") } },
  build: {
    outDir: "..",
    emptyOutDir: false,
    assetsDir: "assets",
    chunkSizeWarningLimit: 900,
  },
});
