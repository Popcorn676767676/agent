import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: [
      "tests/owner-studio-access.test.ts",
      "tests/early-access.test.ts",
      "tests/admin-early-access.test.ts",
      "tests/d1.test.ts",
      "tests/live-markets.test.ts",
      "tests/watch-market.test.ts",
      "tests/api.test.ts",
      "tests/worker.test.ts",
      "tests/security.test.ts",
      "tests/store.test.ts",
      "tests/rpc-logs.test.ts",
      "tests/telegram-alerts.test.ts",
      "tests/readiness.test.ts",
      "tests/contracts.test.ts",
      "tests/signer-execution.test.ts",
    ],
    setupFiles: ["tests/d1-setup.ts"],
    testTimeout: 30000,
    hookTimeout: 60000,
    maxWorkers: 1,
  },
});
