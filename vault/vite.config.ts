import { defineConfig } from "vite";

// Products are served from Bulletin under a .dot name, so use relative asset paths.
export default defineConfig({
  base: "./",
  build: {
    target: "es2022",
    outDir: "dist",
    chunkSizeWarningLimit: 600,
    // Some gateways serve .mjs with a type browsers refuse to run, which would break the PDF worker.
    rollupOptions: { output: { assetFileNames: (a) => (a.names[0]?.endsWith(".mjs") ? "assets/[name]-[hash].js" : "assets/[name]-[hash][extname]") } },
  },
  server: { host: "127.0.0.1", port: 5174 },
});
