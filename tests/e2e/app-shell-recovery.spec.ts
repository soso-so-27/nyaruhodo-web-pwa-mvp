import {
  devices,
  expect,
  test,
  type Page,
  type Request,
} from "@playwright/test";

import { isAppShellResourceError } from "../../src/lib/pwa/recoverAppShell";
import { formatAppErrorDiagnostic } from "../../src/app/error";

type AnalyticsRequest = {
  headers: Record<string, string>;
  rows: Array<Record<string, unknown>>;
  url: string;
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

test.describe("app shell recovery", () => {
  test("recognizes stale deployment chunk failures", () => {
    expect(isAppShellResourceError(new Error("Loading chunk 312 failed"))).toBe(
      true,
    );
    expect(
      isAppShellResourceError(
        new TypeError("Failed to fetch dynamically imported module"),
      ),
    ).toBe(true);
    expect(isAppShellResourceError(new Error("invalid local record"))).toBe(
      false,
    );
  });

  test("formats a bounded diagnostic without hiding the digest", () => {
    const error = Object.assign(new Error("home hydration failed"), {
      digest: "abc123",
    });

    expect(formatAppErrorDiagnostic(error)).toBe(
      "Error: home hydration failed / abc123",
    );
  });

  test("explains an unknown route and provides a clear way home", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      ...devices["iPhone 14"],
      baseURL: process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000",
    });
    const page = await context.newPage();

    await page.goto("/this-page-does-not-exist");

    await expect(
      page.getByText("このページは見つかりませんでした"),
    ).toBeVisible();
    await expect(
      page.getByText("保存済みの写真や記録には影響ありません。", {
        exact: false,
      }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "ホームへ戻る" })).toHaveAttribute(
      "href",
      "/home",
    );
    await context.close();
  });
});

test.describe("analytics delivery recovery", () => {
  test("sends a null-user queue with the anonymous client even when auth stalls", async ({
    page,
  }) => {
    const eventName = "analytics_null_only_auth_stall_probe";
    await seedLegacyAnalyticsEvents(page, [eventName]);
    await page.addInitScript(() => {
      window.localStorage.setItem(
        "nyaruhodo_supabase_auth",
        JSON.stringify({
          access_token: "expired-null-only-access-token",
          refresh_token: "expired-null-only-refresh-token",
          expires_in: 1,
          expires_at: Math.floor(Date.now() / 1000) - 60,
          token_type: "bearer",
          user: {
            id: "33333333-3333-4333-8333-333333333333",
            aud: "authenticated",
            role: "authenticated",
            app_metadata: {},
            user_metadata: {},
            created_at: new Date().toISOString(),
          },
        }),
      );
    });

    const requests: AnalyticsRequest[] = [];
    await page.route("**/auth/v1/token*", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      await route.fulfill({
        contentType: "application/json",
        status: 503,
        body: JSON.stringify({ message: "delayed auth failure" }),
      });
    });
    for (const table of ["app_events", "product_analytics_events"]) {
      await page.route(`**/rest/v1/${table}*`, async (route) => {
        requests.push(readAnalyticsRequest(route.request()));
        await route.fulfill({ status: 201, body: "[]" });
      });
    }

    await page.goto("/about");

    await expect
      .poll(() => countNamedRows(requests, eventName), { timeout: 3_000 })
      .toBe(2);
    const expectedAnonymousAuthorization = `Bearer ${process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY}`;
    for (const request of requests.filter((candidate) =>
      candidate.rows.some(
        (row) => row.name === eventName || row.event_name === eventName,
      ),
    )) {
      expect(request.headers.authorization).toBe(
        expectedAnonymousAuthorization,
      );
    }
  });

  test("retries both sinks idempotently after reconnect and drains every batch", async ({
    page,
  }) => {
    const legacyNames = Array.from(
      { length: 30 },
      (_, index) => `analytics_retry_probe_${index}`,
    );
    await seedLegacyAnalyticsEvents(page, legacyNames);

    const productRequests: AnalyticsRequest[] = [];
    const appRequests: AnalyticsRequest[] = [];
    let allowProductWrites = false;

    await page.route("**/rest/v1/product_analytics_events*", async (route) => {
      productRequests.push(readAnalyticsRequest(route.request()));
      if (!allowProductWrites) {
        await route.fulfill({
          contentType: "application/json",
          status: 500,
          body: JSON.stringify({
            code: "XX000",
            message: "temporary compatibility sink failure",
          }),
        });
        return;
      }

      await route.fulfill({
        contentType: "application/json",
        status: 201,
        body: "[]",
      });
    });
    await page.route("**/rest/v1/app_events*", async (route) => {
      appRequests.push(readAnalyticsRequest(route.request()));
      await route.fulfill({
        contentType: "application/json",
        status: 201,
        body: "[]",
      });
    });

    await page.goto("/about");

    await expect
      .poll(() => countNamedRows(appRequests, legacyNames[0]!))
      .toBeGreaterThan(0);

    const persistedBeforeRetry = await readQueuedEvents(page);
    const persistedLegacy = persistedBeforeRetry.filter((event) =>
      legacyNames.includes(String(event.name)),
    );
    expect(persistedLegacy).toHaveLength(legacyNames.length);
    expect(
      persistedLegacy.every((event) => UUID_PATTERN.test(String(event.id))),
    ).toBe(true);

    allowProductWrites = true;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));

    await expect
      .poll(() => uniqueNamedRows(appRequests, "event_name", legacyNames).size)
      .toBe(legacyNames.length);
    await expect
      .poll(() => uniqueNamedRows(productRequests, "name", legacyNames).size)
      .toBe(legacyNames.length);
    await expect
      .poll(async () =>
        (await readQueuedEvents(page)).filter((event) =>
          legacyNames.includes(String(event.name)),
        ).length,
      )
      .toBe(0);

    const firstProductIds = idsForName(productRequests, "name", legacyNames[0]!);
    const firstAppIds = idsForName(appRequests, "event_name", legacyNames[0]!);
    expect(firstProductIds.length).toBeGreaterThanOrEqual(2);
    expect(firstAppIds.length).toBeGreaterThanOrEqual(2);
    expect(new Set([...firstProductIds, ...firstAppIds]).size).toBe(1);
    expect(UUID_PATTERN.test(firstProductIds[0]!)).toBe(true);

    for (const request of [...productRequests, ...appRequests]) {
      expect(new URL(request.url).searchParams.has("on_conflict")).toBe(false);
      expect(request.headers.prefer ?? "").not.toContain(
        "resolution=ignore-duplicates",
      );
    }
  });

  test("recovers a mixed duplicate batch without dropping fresh rows", async ({
    page,
  }) => {
    const names = ["analytics_duplicate_probe", "analytics_fresh_probe"];
    await seedLegacyAnalyticsEvents(page, names);

    const appRequests: AnalyticsRequest[] = [];
    let appBatchCalls = 0;
    await page.route("**/rest/v1/app_events*", async (route) => {
      const request = readAnalyticsRequest(route.request());
      appRequests.push(request);
      if (request.rows.length > 1 && appBatchCalls === 0) {
        appBatchCalls += 1;
        await route.fulfill({
          contentType: "application/json",
          status: 409,
          body: JSON.stringify({
            code: "23505",
            message:
              'duplicate key value violates unique constraint "app_events_pkey"',
          }),
        });
        return;
      }
      if (request.rows[0]?.event_name === names[0]) {
        await route.fulfill({
          contentType: "application/json",
          status: 409,
          body: JSON.stringify({
            code: "23505",
            message:
              'duplicate key value violates unique constraint "app_events_pkey"',
          }),
        });
        return;
      }
      await route.fulfill({ status: 201, body: "[]" });
    });
    await page.route("**/rest/v1/product_analytics_events*", async (route) => {
      await route.fulfill({ status: 201, body: "[]" });
    });

    await page.goto("/about");

    await expect
      .poll(async () =>
        (await readQueuedEvents(page)).filter((event) =>
          names.includes(String(event.name)),
        ).length,
      )
      .toBe(0);
    expect(countNamedRows(appRequests, names[0]!)).toBe(2);
    expect(countNamedRows(appRequests, names[1]!)).toBe(2);
    expect(appRequests.some((request) => request.rows.length === 1)).toBe(true);
  });

  test("sends anonymous rows when auth session lookup temporarily fails", async ({
    page,
  }) => {
    const boundName = "analytics_auth_lookup_bound_probe";
    const anonymousName = "analytics_auth_lookup_anonymous_probe";
    await seedLegacyAnalyticsEvents(
      page,
      [boundName, anonymousName],
      "22222222-2222-4222-8222-222222222222",
    );
    await page.addInitScript((name) => {
      const queue = JSON.parse(
        window.localStorage.getItem("analytics_event_queue") ?? "[]",
      ) as Array<Record<string, unknown>>;
      const anonymousEvent = queue.find((event) => event.name === name);
      if (anonymousEvent) {
        anonymousEvent.user_id = null;
      }
      window.localStorage.setItem("analytics_event_queue", JSON.stringify(queue));
    }, anonymousName);
    await page.addInitScript(() => {
      window.localStorage.setItem(
        "nyaruhodo_supabase_auth",
        JSON.stringify({
          access_token: "expired-e2e-access-token",
          refresh_token: "expired-e2e-refresh-token",
          expires_in: 1,
          expires_at: Math.floor(Date.now() / 1000) - 60,
          token_type: "bearer",
          user: {
            id: "22222222-2222-4222-8222-222222222222",
            aud: "authenticated",
            role: "authenticated",
            app_metadata: {},
            user_metadata: {},
            created_at: new Date().toISOString(),
          },
        }),
      );
    });

    const productRequests: AnalyticsRequest[] = [];
    const appRequests: AnalyticsRequest[] = [];
    let authTokenRequests = 0;
    await page.route("**/auth/v1/token*", async (route) => {
      authTokenRequests += 1;
      await route.fulfill({
        contentType: "application/json",
        status: 503,
        body: JSON.stringify({ message: "temporary auth failure" }),
      });
    });
    await page.route("**/rest/v1/product_analytics_events*", async (route) => {
      productRequests.push(readAnalyticsRequest(route.request()));
      await route.fulfill({ status: 201, body: "[]" });
    });
    await page.route("**/rest/v1/app_events*", async (route) => {
      appRequests.push(readAnalyticsRequest(route.request()));
      await route.fulfill({ status: 201, body: "[]" });
    });

    await page.goto("/about");

    await expect
      .poll(() => countNamedRows(appRequests, anonymousName))
      .toBe(1);
    await expect
      .poll(() => countNamedRows(productRequests, anonymousName))
      .toBe(1);
    expect(countNamedRows(productRequests, boundName)).toBe(0);
    expect(countNamedRows(appRequests, boundName)).toBe(0);
    expect(
      (await readQueuedEvents(page)).some((event) => event.name === boundName),
    ).toBe(true);
    expect(authTokenRequests).toBeGreaterThan(0);
  });

  test("includes an anonymous event appended while auth lookup is pending", async ({
    page,
  }) => {
    const boundName = "analytics_pending_auth_bound_probe";
    const appendedName = "analytics_pending_auth_anonymous_probe";
    await seedLegacyAnalyticsEvents(
      page,
      [boundName],
      "44444444-4444-4444-8444-444444444444",
    );
    await page.addInitScript(() => {
      window.localStorage.setItem(
        "nyaruhodo_supabase_auth",
        JSON.stringify({
          access_token: "expired-pending-auth-access-token",
          refresh_token: "expired-pending-auth-refresh-token",
          expires_in: 1,
          expires_at: Math.floor(Date.now() / 1000) - 60,
          token_type: "bearer",
          user: {
            id: "44444444-4444-4444-8444-444444444444",
            aud: "authenticated",
            role: "authenticated",
            app_metadata: {},
            user_metadata: {},
            created_at: new Date().toISOString(),
          },
        }),
      );
    });

    const requests: AnalyticsRequest[] = [];
    let authTokenRequests = 0;
    await page.route("**/auth/v1/token*", async (route) => {
      authTokenRequests += 1;
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      await route.fulfill({
        contentType: "application/json",
        status: 503,
        body: JSON.stringify({ message: "delayed auth failure" }),
      });
    });
    for (const table of ["app_events", "product_analytics_events"]) {
      await page.route(`**/rest/v1/${table}*`, async (route) => {
        requests.push(readAnalyticsRequest(route.request()));
        await route.fulfill({ status: 201, body: "[]" });
      });
    }

    await page.goto("/about");
    await expect.poll(() => authTokenRequests).toBeGreaterThan(0);
    await page.evaluate((eventName) => {
      const queue = JSON.parse(
        window.localStorage.getItem("analytics_event_queue") ?? "[]",
      ) as Array<Record<string, unknown>>;
      queue.push({
        name: eventName,
        occurred_at: "2026-08-12T00:00:01.000Z",
        anonymous_id: "pending-auth-analytics-actor",
        session_id: "pending-auth-analytics-session",
        user_id: null,
        route: "/about",
        source: "direct",
        properties: { appended_while_auth_pending: true },
      });
      window.localStorage.setItem("analytics_event_queue", JSON.stringify(queue));
    }, appendedName);

    await expect
      .poll(() => countNamedRows(requests, appendedName), { timeout: 3_000 })
      .toBe(2);
    expect(countNamedRows(requests, boundName)).toBe(0);
    expect(
      (await readQueuedEvents(page)).some((event) => event.name === boundName),
    ).toBe(true);
  });

  test("retries a retained queue when the document becomes visible", async ({
    page,
  }) => {
    const eventName = "analytics_visibility_retry_probe";
    await seedLegacyAnalyticsEvents(page, [eventName]);

    let allowAppWrites = false;
    const appRequests: AnalyticsRequest[] = [];

    await page.route("**/rest/v1/product_analytics_events*", async (route) => {
      await route.fulfill({
        contentType: "application/json",
        status: 201,
        body: "[]",
      });
    });
    await page.route("**/rest/v1/app_events*", async (route) => {
      appRequests.push(readAnalyticsRequest(route.request()));
      if (!allowAppWrites) {
        await route.fulfill({
          contentType: "application/json",
          status: 503,
          body: JSON.stringify({
            code: "XX000",
            message: "temporary analytics sink failure",
          }),
        });
        return;
      }

      await route.fulfill({
        contentType: "application/json",
        status: 201,
        body: "[]",
      });
    });

    await page.goto("/about");
    await expect
      .poll(() => countNamedRows(appRequests, eventName))
      .toBeGreaterThan(0);
    const attemptsBeforeVisibility = countNamedRows(appRequests, eventName);
    allowAppWrites = true;

    await page.evaluate(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    await expect
      .poll(() => countNamedRows(appRequests, eventName))
      .toBeGreaterThan(attemptsBeforeVisibility);
    await expect
      .poll(async () =>
        (await readQueuedEvents(page)).some(
          (event) => event.name === eventName,
        ),
      )
      .toBe(false);
  });

  test("sends current-account rows and drops only a previous-account row", async ({
    page,
  }) => {
    const currentUserId = "55555555-5555-4555-8555-555555555555";
    const staleUserId = "66666666-6666-4666-8666-666666666666";
    const currentName = "analytics_current_account_probe";
    const staleName = "analytics_previous_account_probe";
    const anonymousName = "analytics_current_session_anonymous_probe";
    const accessToken = "analytics-current-user-token";

    await page.addInitScript(
      ({
        anonymousEventName,
        currentEventName,
        currentSessionUserId,
        previousEventName,
        previousUserId,
        sessionAccessToken,
      }) => {
        const occurredAt = "2026-08-12T00:00:00.000Z";
        window.localStorage.setItem(
          "analytics_event_queue",
          JSON.stringify([
            {
              name: currentEventName,
              occurred_at: occurredAt,
              anonymous_id: "account-switch-analytics-actor",
              session_id: "account-switch-analytics-session",
              user_id: currentSessionUserId,
              route: "/about",
              source: "direct",
              properties: { sequence: 0 },
            },
            {
              name: previousEventName,
              occurred_at: occurredAt,
              anonymous_id: "account-switch-analytics-actor",
              session_id: "account-switch-analytics-session",
              user_id: previousUserId,
              route: "/about",
              source: "direct",
              properties: { sequence: 1 },
            },
            {
              name: anonymousEventName,
              occurred_at: occurredAt,
              anonymous_id: "account-switch-analytics-actor",
              session_id: "account-switch-analytics-session",
              user_id: null,
              route: "/about",
              source: "direct",
              properties: { sequence: 2 },
            },
          ]),
        );
        window.localStorage.setItem(
          "nyaruhodo_supabase_auth",
          JSON.stringify({
            access_token: sessionAccessToken,
            refresh_token: "analytics-current-user-refresh-token",
            expires_in: 3600,
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            token_type: "bearer",
            user: {
              id: currentSessionUserId,
              aud: "authenticated",
              role: "authenticated",
              app_metadata: {},
              user_metadata: {},
              created_at: new Date().toISOString(),
            },
          }),
        );
      },
      {
        anonymousEventName: anonymousName,
        currentEventName: currentName,
        currentSessionUserId: currentUserId,
        previousEventName: staleName,
        previousUserId: staleUserId,
        sessionAccessToken: accessToken,
      },
    );

    const productRequests: AnalyticsRequest[] = [];
    const appRequests: AnalyticsRequest[] = [];
    await page.route("**/rest/v1/product_analytics_events*", async (route) => {
      productRequests.push(readAnalyticsRequest(route.request()));
      await route.fulfill({ status: 201, body: "[]" });
    });
    await page.route("**/rest/v1/app_events*", async (route) => {
      appRequests.push(readAnalyticsRequest(route.request()));
      await route.fulfill({ status: 201, body: "[]" });
    });

    await page.goto("/about");

    for (const requests of [appRequests, productRequests]) {
      await expect.poll(() => countNamedRows(requests, currentName)).toBe(1);
      await expect.poll(() => countNamedRows(requests, anonymousName)).toBe(1);
      expect(countNamedRows(requests, staleName)).toBe(0);

      const currentRows = requests.flatMap((request) =>
        request.rows.filter(
          (row) => row.name === currentName || row.event_name === currentName,
        ),
      );
      const anonymousRows = requests.flatMap((request) =>
        request.rows.filter(
          (row) =>
            row.name === anonymousName || row.event_name === anonymousName,
        ),
      );
      expect(currentRows).toHaveLength(1);
      expect(currentRows[0]?.user_id).toBe(currentUserId);
      expect(anonymousRows).toHaveLength(1);
      expect(anonymousRows[0]?.user_id).toBeNull();

      const authenticatedRequests = requests.filter((request) =>
        request.rows.some(
          (row) => row.name === currentName || row.event_name === currentName,
        ),
      );
      expect(authenticatedRequests).toHaveLength(1);
      expect(authenticatedRequests[0]?.headers.authorization).toBe(
        `Bearer ${accessToken}`,
      );
    }

    await expect
      .poll(async () =>
        (await readQueuedEvents(page)).filter((event) =>
          [currentName, staleName, anonymousName].includes(String(event.name)),
        ).length,
      )
      .toBe(0);
  });

  test("drops an account-bound event after sign-out without blocking newer analytics", async ({
    page,
  }) => {
    const staleEventName = "analytics_stale_account_probe";
    const liveEventName = "analytics_after_stale_probe";
    await page.addInitScript(
      ({ anonymousEventName, accountEventName }) => {
        const occurredAt = "2026-08-12T00:00:00.000Z";
        window.localStorage.setItem(
          "analytics_event_queue",
          JSON.stringify([
            {
              name: accountEventName,
              occurred_at: occurredAt,
              anonymous_id: "signed-out-analytics-actor",
              session_id: "signed-out-analytics-session",
              user_id: "11111111-1111-4111-8111-111111111111",
              route: "/about",
              source: "direct",
              properties: { sequence: 0 },
            },
            {
              name: anonymousEventName,
              occurred_at: occurredAt,
              anonymous_id: "signed-out-analytics-actor",
              session_id: "signed-out-analytics-session",
              user_id: null,
              route: "/about",
              source: "direct",
              properties: { sequence: 1 },
            },
          ]),
        );
      },
      {
        accountEventName: staleEventName,
        anonymousEventName: liveEventName,
      },
    );

    const productRequests: AnalyticsRequest[] = [];
    const appRequests: AnalyticsRequest[] = [];
    await page.route("**/rest/v1/product_analytics_events*", async (route) => {
      productRequests.push(readAnalyticsRequest(route.request()));
      await route.fulfill({
        contentType: "application/json",
        status: 201,
        body: "[]",
      });
    });
    await page.route("**/rest/v1/app_events*", async (route) => {
      appRequests.push(readAnalyticsRequest(route.request()));
      await route.fulfill({
        contentType: "application/json",
        status: 201,
        body: "[]",
      });
    });

    await page.goto("/about");
    await page.evaluate(() => window.dispatchEvent(new Event("online")));

    await expect
      .poll(async () =>
        (await readQueuedEvents(page)).some(
          (event) => event.name === staleEventName,
        ),
      )
      .toBe(false);
    await expect
      .poll(() => productRequests.length + appRequests.length)
      .toBeGreaterThan(0);

    expect(countNamedRows(productRequests, staleEventName)).toBe(0);
    expect(countNamedRows(appRequests, staleEventName)).toBe(0);
    expect(countNamedRows(productRequests, liveEventName)).toBe(1);
    expect(countNamedRows(appRequests, liveEventName)).toBe(1);
  });
});

async function seedLegacyAnalyticsEvents(
  page: Page,
  names: string[],
  userId: string | null = null,
) {
  await page.addInitScript(({ eventNames, queuedUserId }) => {
    const occurredAt = "2026-08-12T00:00:00.000Z";
    window.localStorage.setItem(
      "analytics_event_queue",
      JSON.stringify(
        eventNames.map((name, index) => ({
          name,
          occurred_at: occurredAt,
          anonymous_id: "legacy-analytics-actor",
          session_id: "legacy-analytics-session",
          user_id: queuedUserId,
          route: "/about",
          source: "direct",
          properties: { sequence: index },
        })),
      ),
    );
  }, { eventNames: names, queuedUserId: userId });
}

function readAnalyticsRequest(request: Request): AnalyticsRequest {
  const body = JSON.parse(request.postData() ?? "[]") as unknown;
  return {
    headers: request.headers(),
    rows: Array.isArray(body)
      ? (body as Array<Record<string, unknown>>)
      : [body as Record<string, unknown>],
    url: request.url(),
  };
}

function countNamedRows(requests: AnalyticsRequest[], name: string) {
  return requests.reduce(
    (count, request) =>
      count +
      request.rows.filter(
        (row) => row.name === name || row.event_name === name,
      ).length,
    0,
  );
}

function uniqueNamedRows(
  requests: AnalyticsRequest[],
  nameKey: "name" | "event_name",
  names: string[],
) {
  const expectedNames = new Set(names);
  return new Set(
    requests.flatMap((request) =>
      request.rows
        .filter((row) => expectedNames.has(String(row[nameKey])))
        .map((row) => String(row[nameKey])),
    ),
  );
}

function idsForName(
  requests: AnalyticsRequest[],
  nameKey: "name" | "event_name",
  name: string,
) {
  return requests.flatMap((request) =>
    request.rows
      .filter((row) => row[nameKey] === name)
      .map((row) => String(row.id)),
  );
}

async function readQueuedEvents(page: Page) {
  return page.evaluate(() =>
    JSON.parse(
      window.localStorage.getItem("analytics_event_queue") ?? "[]",
    ) as Array<Record<string, unknown>>,
  );
}
