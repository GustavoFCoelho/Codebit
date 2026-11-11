import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [
    react(),
    {
      name: "dev-csp",
      apply: "serve",
      transformIndexHtml(html: string) {
        return html.replace(
          "script-src 'self';",
          "script-src 'self' 'unsafe-inline';",
        );
      },
    },
  ],
  base: "./",
  server: { host: "127.0.0.1", port: 5173, strictPort: true },
  build: { outDir: "dist/renderer" },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // Tests never start the ComfyUI installed on this computer.
    env: { CODEBIT_COMFYUI_AUTOSTART: "0" },
  },
} as any);
