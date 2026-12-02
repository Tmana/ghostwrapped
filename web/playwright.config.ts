import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { defineConfig } from "@playwright/test";

// WSL without sudo: NSS libs extracted locally (see README "Testing").
const libs = `${homedir()}/.local/share/pw-libs/root/usr/lib/x86_64-linux-gnu`;
if (existsSync(libs)) {
  // Set in the runner process so Playwright's host check and the spawned workers both see it.
  process.env.LD_LIBRARY_PATH = `${libs}:${libs}/nss:${process.env.LD_LIBRARY_PATH ?? ""}`;
}

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  use: { baseURL: "http://127.0.0.1:5199" },
  webServer: { command: "npx vite --port 5199 --strictPort --host 127.0.0.1", url: "http://127.0.0.1:5199", reuseExistingServer: true },
});
