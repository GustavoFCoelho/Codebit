import { defineConfig } from "@playwright/test";
// The tests pass this environment to the app they open: it never starts the
// ComfyUI installed on this computer.
process.env.CODEBIT_COMFYUI_AUTOSTART = "0";
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60000,
  workers: 1,
  reporter: "list",
  use: { trace: "retain-on-failure" },
  outputDir: "test-results",
});
