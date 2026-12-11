import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    fileParallelism: false,
    env: { NODE_ENV: "test", ANTHROPIC_API_KEY: "", DATA_DIR: "./.test-data" },
  },
});
