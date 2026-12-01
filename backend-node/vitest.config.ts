import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@prisma/client": path.resolve(__dirname, "node_modules/.prisma-test-client/index.js"),
    },
  },
  test: {
    globals: true,
    environment: "node",
    include: ["tests/**/*.test.ts"],
    testTimeout: 30000,
    fileParallelism: false,
    env: {
      NODE_ENV: "test",
      POSTGRES_URL: "",
      DATABASE_URL: `file:${path.resolve(__dirname, "prisma/test.db").replace(/\\/g, "/")}`,
    },
  },
});
