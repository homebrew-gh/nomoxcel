import { defineConfig } from "vitest/config";

// `src` holds the tests of the app's own maths; `tests` runs the app against a real server.
export default defineConfig({
  test: { include: ["src/**/*.test.ts", "tests/**/*.test.ts"], testTimeout: 30_000, hookTimeout: 60_000 },
});
