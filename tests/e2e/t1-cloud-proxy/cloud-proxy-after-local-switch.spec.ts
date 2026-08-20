import {
  expect,
  test,
  type Page,
  type Request,
  type Response,
} from "@playwright/test";

const CLOUD_BACKEND_ID = "t1-openhands-cloud";
const CLOUD_BACKEND_NAME = "OpenHands Cloud (T1)";
const CLOUD_BACKEND_LABEL = /^OpenHands Cloud \(T1\)(?: – .+)?$/;
const CLOUD_HOST = "https://app.all-hands.dev";
const LOCAL_BACKEND_ID = "default-local";
const HEALTH_PATH = "/api/keys/current";
const MIN_CYCLE_GAP_MS = 8_000;
const MIN_OBSERVATION_SPAN_MS = 18_000;
const REQUIRED_CYCLES = 3;

interface ObservedHealthRequest {
  timestamp: number;
}

function isCloudHealthRequest(request: Request): boolean {
  try {
    const url = new URL(request.url());
    return (
      request.method() === "GET" &&
      url.origin === new URL(CLOUD_HOST).origin &&
      url.pathname === HEALTH_PATH
    );
  } catch {
    return false;
  }
}

function logMilestone(message: string) {
  console.log(`T1: ${message}`);
}

async function activeBackendId(page: Page) {
  return page.evaluate(() => {
    const raw = window.sessionStorage.getItem("openhands-active-backend");
    return raw ? (JSON.parse(raw) as { backendId?: string }).backendId : null;
  });
}

async function selectBackend(page: Page, name: string) {
  const selector = page.getByTestId("backend-selector");
  await selector.getByRole("combobox").click();
  await selector
    .getByRole("option", { name: new RegExp(name, "i") })
    .click();
  await expect(page.getByTestId("home-chat-launcher")).toBeVisible({
    timeout: 20_000,
  });
}

function backendCombobox(page: Page) {
  return page.getByTestId("backend-selector").getByRole("combobox");
}

async function expectEffectiveBackend(page: Page, value: string | RegExp) {
  await expect(backendCombobox(page)).toHaveValue(value);
}

async function removeTestCloudBackend(page: Page) {
  if (page.isClosed()) return;

  try {
    if (await activeBackendId(page).catch(() => null) !== LOCAL_BACKEND_ID) {
      await selectBackend(page, "Local");
    }

    await page.getByTestId("backend-selector").click();
    await page.getByTestId("manage-backends-menu-item").click();
    const removeButton = page.getByTestId(
      `manage-backends-remove-${CLOUD_BACKEND_NAME}`,
    );
    if (await removeButton.isVisible({ timeout: 3_000 })) {
      await removeButton.click({ timeout: 3_000 });
      await page.getByTestId("confirm-button").click({ timeout: 3_000 });
    }
    await page
      .getByTestId("manage-backends-done")
      .click({ timeout: 3_000 });
  } catch {
    // Fall through to isolated-storage cleanup below. Cleanup must not hide
    // the reproduction assertion that caused the UI to become unavailable.
  } finally {
    // The browser context and launcher state directory are test-isolated. This
    // fallback guarantees credential removal even if failure left the UI
    // unable to complete its normal removal flow.
    if (!page.isClosed()) {
      await page
        .evaluate(({ cloudId, localId }) => {
          const raw = window.localStorage.getItem("openhands-backends");
          const backends = raw
            ? (JSON.parse(raw) as Array<{ id?: string }>)
            : [];
          window.localStorage.setItem(
            "openhands-backends",
            JSON.stringify(
              backends.filter((backend) => backend.id !== cloudId),
            ),
          );
          window.localStorage.removeItem("openhands-backend-health");
          const active = JSON.stringify({ backendId: localId });
          window.localStorage.setItem("openhands-active-backend", active);
          window.sessionStorage.setItem("openhands-active-backend", active);
        }, { cloudId: CLOUD_BACKEND_ID, localId: LOCAL_BACKEND_ID })
        .catch(() => undefined);
    }
  }

  if (page.isClosed()) return;
  await expect
    .poll(
      () =>
        page.evaluate((cloudId) => {
          const raw = window.localStorage.getItem("openhands-backends");
          const backends = raw
            ? (JSON.parse(raw) as Array<{ id?: string }>)
            : [];
          return backends.some((backend) => backend.id === cloudId);
        }, CLOUD_BACKEND_ID),
      { timeout: 3_000 },
    )
    .toBe(false);
}

test("inactive Cloud backend keeps health-checking after switching to Local (#15822)", async ({
  page,
}) => {
  const cloudApiKey = process.env.T1_OPENHANDS_CLOUD_API_KEY?.trim();
  const localApiKey = process.env.T1_SESSION_API_KEY?.trim();
  expect(
    cloudApiKey,
    "T1_OPENHANDS_CLOUD_API_KEY must be configured",
  ).toBeTruthy();
  expect(localApiKey, "T1_SESSION_API_KEY must be configured").toBeTruthy();

  await page.addInitScript(() => {
    window.localStorage.setItem("analytics-consent", "false");
    window.localStorage.setItem("openhands-telemetry-consent", "denied");
    window.localStorage.setItem("openhands-telemetry-first-use", "true");
    window.localStorage.setItem("openhands-onboarded", "1");
  });

  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("home-chat-launcher")).toBeVisible({
    timeout: 20_000,
  });
  await expectEffectiveBackend(page, "Local");
  logMilestone("local backend ready");

  const healthResponses: Array<{ timestamp: number; status: number }> = [];
  const observeHealthResponse = (response: Response) => {
    if (isCloudHealthRequest(response.request())) {
      const observation = { timestamp: Date.now(), status: response.status() };
      healthResponses.push(observation);
      logMilestone(
        `Cloud health request observed at ${new Date(observation.timestamp).toISOString()} with status ${observation.status}`,
      );
    }
  };
  let observePostSwitch: ((request: Request) => void) | undefined;
  let primaryError: unknown;

  try {
    // The Cloud UI uses OAuth device flow and cannot accept a pre-issued API
    // key. Register the credential through the same persisted backend registry
    // used by returning users, then exercise the real UI and health machinery.
    await page.evaluate(
      ({ cloudKey, cloudHost }) => {
        const raw = window.localStorage.getItem("openhands-backends");
        const existingBackends = raw
          ? (JSON.parse(raw) as Array<Record<string, unknown>>)
          : [];
        const localBackend = existingBackends.find(
          (backend) => backend.id === "default-local",
        );
        if (!localBackend) throw new Error("Launcher did not register Local");
        const cloudBackend = {
          id: "t1-openhands-cloud",
          name: "OpenHands Cloud (T1)",
          host: cloudHost,
          apiKey: cloudKey,
          kind: "cloud",
          authMode: "api-key",
        };
        window.localStorage.setItem(
          "openhands-backends",
          JSON.stringify([localBackend, cloudBackend]),
        );
        const active = JSON.stringify({ backendId: cloudBackend.id });
        window.localStorage.setItem("openhands-active-backend", active);
        window.sessionStorage.setItem("openhands-active-backend", active);
      },
      { cloudKey: cloudApiKey!, cloudHost: CLOUD_HOST },
    );
    logMilestone("Cloud backend registered");
    page.on("response", observeHealthResponse);

    await page.reload({ waitUntil: "domcontentloaded" });
    logMilestone("frontend reloaded with Cloud selected");
    await expect.poll(() => activeBackendId(page)).toBe(CLOUD_BACKEND_ID);
    await expectEffectiveBackend(page, CLOUD_BACKEND_LABEL);
    await expect
      .poll(
        () =>
          healthResponses.some(
            ({ status }) => status >= 200 && status < 300,
          ),
        {
          message: "real Cloud health check should succeed before switching",
          timeout: 30_000,
        },
      )
      .toBe(true);
    const initialHealthResponse = healthResponses.find(
      ({ status }) => status >= 200 && status < 300,
    );
    if (!initialHealthResponse) throw new Error("Cloud health did not succeed");
    logMilestone(
      `Cloud health confirmed at ${new Date(initialHealthResponse.timestamp).toISOString()} with status ${initialHealthResponse.status}`,
    );
    logMilestone("Cloud active");

    await selectBackend(page, "Local");
    logMilestone("switched to Local");
    await expectEffectiveBackend(page, "Local");
    logMilestone("Local active");

    // Ignore activation-time requests. Only native health cycles observed
    // after Local became active count toward the regression evidence.
    const postSwitchCycles: ObservedHealthRequest[] = [];
    let lastCycleAt = 0;
    observePostSwitch = (request: Request) => {
      if (!isCloudHealthRequest(request)) return;
      const timestamp = Date.now();
      if (timestamp - lastCycleAt >= MIN_CYCLE_GAP_MS) {
        postSwitchCycles.push({ timestamp });
        lastCycleAt = timestamp;
        logMilestone(
          `post-switch health request ${postSwitchCycles.length} at ${new Date(timestamp).toISOString()}`,
        );
      }
    };
    page.on("request", observePostSwitch);

    await expect
      .poll(() => postSwitchCycles.length, {
        message:
          "inactive Cloud backend should continue native 10-second health polling",
        timeout: 40_000,
        intervals: [500, 1_000],
      })
      .toBeGreaterThanOrEqual(REQUIRED_CYCLES);

    await expectEffectiveBackend(page, "Local");

    const firstCycle = postSwitchCycles.at(0);
    const lastRequiredCycle = postSwitchCycles.at(REQUIRED_CYCLES - 1);
    if (!firstCycle || !lastRequiredCycle) {
      throw new Error("Required Cloud health cycles were not recorded");
    }
    const observedSpan = lastRequiredCycle.timestamp - firstCycle.timestamp;
    expect(observedSpan).toBeGreaterThanOrEqual(MIN_OBSERVATION_SPAN_MS);

    logMilestone("reproduction confirmed");
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    page.off("response", observeHealthResponse);
    if (observePostSwitch) page.off("request", observePostSwitch);
    logMilestone("cleanup started");
    try {
      await removeTestCloudBackend(page);
      logMilestone("cleanup complete");
    } catch (cleanupError) {
      console.warn("T1: cleanup warning");
      if (!primaryError) throw cleanupError;
    }
  }
});
