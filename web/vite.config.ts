import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  worker: { format: "es" },
  server: { fs: { allow: [".."] } },
  test: { environment: "node", include: ["src/**/*.test.ts"] },
} as any);
