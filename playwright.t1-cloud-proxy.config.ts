import { randomBytes } from "node:crypto";
import { defineConfig, devices } from "@playwright/test";

const sessionApiKey = randomBytes(32).toString("hex");
const frontendPort = process.env.T1_FRONTEND_PORT ?? "3102";
const backendURL = process.env.T1_BACKEND_URL ?? "http://127.0.0.1:18101";
const backendPort = new URL(backendURL).port || "18101";

function environmentWithoutCloudCredential(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (
      name !== "T1_OPENHANDS_CLOUD_API_KEY" &&
      name !== "OPENHANDS_CLOUD_API_KEY" &&
      value !== undefined
    ) {
      env[name] = value;
    }
  }
  return env;
}

const childProcessEnv = environmentWithoutCloudCredential();

process.env.T1_SESSION_API_KEY = sessionApiKey;

function shellQuote(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export default defineConfig({
  testDir: "./tests/e2e/t1-cloud-proxy",
  testMatch: /.*\.spec\.ts/,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  timeout: 120_000,
  reporter: [
    ["line"],
    ["json", { outputFile: "test-results-t1-cloud-proxy/results.json" }],
    [
      "html",
      { outputFolder: "playwright-report-t1-cloud-proxy", open: "never" },
    ],
  ],
  outputDir: "test-results-t1-cloud-proxy",
  use: {
    baseURL: `http://localhost:${frontendPort}/`,
    launchOptions: { env: childProcessEnv },
    screenshot: "off",
    trace: "off",
    video: "off",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    env: childProcessEnv,
    command:
      "node -e \"const fs=require('node:fs'); fs.rmSync('.tmp/t1-cloud-proxy-state',{recursive:true,force:true});\" && " +
      [
        "exec env",
        `OH_CANVAS_SAFE_STATE_DIR=${shellQuote(".tmp/t1-cloud-proxy-state")}`,
        `LOCAL_BACKEND_API_KEY=${shellQuote(sessionApiKey)}`,
        `OH_CANVAS_SAFE_BACKEND_PORT=${shellQuote(backendPort)}`,
        "VITE_DO_NOT_TRACK=1",
        "VITE_ENABLE_BROWSER_TOOLS=false",
        `VITE_FRONTEND_PORT=${shellQuote(frontendPort)}`,
        "node scripts/dev-safe.mjs",
      ].join(" "),
    url: `http://localhost:${frontendPort}/`,
    timeout: 120_000,
    reuseExistingServer: false,
    gracefulShutdown: { signal: "SIGTERM", timeout: 15_000 },
  },
});
