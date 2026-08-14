import { defineConfig } from "@playwright/test";

process.env.PLAYWRIGHT_REQUIRE_LOCAL_SUPABASE ??= "1";

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "analytics-rls.spec.ts",
  workers: 1,
  projects: [{ name: "desktop" }],
});
