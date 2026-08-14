import { expect, test } from "@playwright/test";

test("shows the launch dashboard in Japanese with actionable sections", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/api/admin/capabilities", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        isAdmin: true,
        testToolsEnabled: false,
        stockAdminEnabled: false,
      }),
    });
  });
  await page.route("**/api/admin/analytics?period=*", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(mockAnalyticsResponse),
    });
  });

  await page.goto("/admin/analytics");

  await expect(
    page.getByRole("heading", { name: "初動アナリティクス" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "公開後" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("button", { name: "公開側" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("heading", { name: "新規オンボ" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "現行ねこくじオンボ" }),
  ).toBeVisible();
  const photoFirstOnboardingSection = page.getByLabel("現行ねこくじオンボ");
  await expect(
    photoFirstOnboardingSection.getByText("選んだ1匹をねこだよりにした"),
  ).toBeVisible();
  await expect(
    photoFirstOnboardingSection.getByText("選ばずに完了した"),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "旧・選択先行オンボ" }),
  ).toBeVisible();
  const previewOnboardingSection = page.getByLabel("旧・選択先行オンボ");
  await expect(
    previewOnboardingSection.getByText("気になる1匹を選んだ"),
  ).toBeVisible();
  await expect(
    previewOnboardingSection.getByText("1匹選択 → 自分の写真を保存"),
  ).toBeVisible();
  await expect(
    previewOnboardingSection.getByText("2/3 ID", { exact: true }),
  ).toBeVisible();
  await expect(
    previewOnboardingSection.getByText("66.7%", { exact: true }),
  ).toBeVisible();
  await expect(
    previewOnboardingSection.getByText("プレビューを見送った"),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "初回夜便" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "引き継ぎ・復元" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "今夜のねこだより" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "4枚から1枚を選ぶ" }),
  ).toBeVisible();
  const fourChoiceSection = page.getByLabel("4枚から1枚を選ぶ");
  await expect(fourChoiceSection.getByText("4枚で配信").first()).toBeVisible();
  await expect(
    fourChoiceSection.getByText("1枚へフォールバック"),
  ).toBeVisible();
  await expect(fourChoiceSection.getByText("1/2 便", { exact: false })).toBeVisible();
  const journeySection = page.getByLabel("一人ずつの流れ");
  await expect(journeySection.getByText("ケース 01")).toBeVisible();
  await expect(journeySection.getByText(/オンボ・/)).toBeVisible();
  await expect(journeySection.getByText(/保存・/)).toBeVisible();
  await expect(journeySection.getByText(/導線後・/)).toBeVisible();
  await expect(journeySection.getByText("保存しない・", { exact: false })).toBeVisible();
  await expect(page.getByRole("heading", { name: "端末と入口" })).toBeVisible();
  await expect(
    page.getByLabel("どこから来たか").getByText("Instagram bio", { exact: true }),
  ).toBeVisible();
  await expect(
    page
      .getByLabel("どこから来たか")
      .getByText("流入元不明（srcなし）", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/数字は実人数ではなく/)).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "新しい未解決があります" }),
  ).toBeVisible();
  await expect(
    page.getByText("赤 直近30分の未解決、または60分で同じ失敗が2 ID以上"),
  ).toBeVisible();
  await expect(page.getByText("利用した人", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "写真をもう一度追加したか" })).toBeVisible();
  await expect(
    page
      .getByLabel("未解決の出来事")
      .getByText("写真の読み込み・保存失敗")
      .first(),
  ).toBeVisible();
  await expect(page.getByText("3イベントを1件に集約")).toBeVisible();
  const exportPayload = JSON.parse(
    (await page.locator("[data-codex-analytics-export]").textContent()) ?? "{}",
  );
  expect(exportPayload).toMatchObject({
    schemaVersion: 1,
    audience: "product",
    period: "launch",
    operationalStatus: { level: "action" },
    fourChoiceHealth: {
      metrics: expect.arrayContaining([
        expect.objectContaining({
          key: "four_choice_exact_four_served",
          cohorts: 2,
        }),
      ]),
    },
    previewOnboarding: {
      conversion: {
        selectedUsers: 3,
        photoSubmittedUsers: 2,
        committedUsers: 1,
        selectedToPhotoSubmittedRate: 66.7,
        selectedToCommittedRate: 33.3,
      },
    },
    photoFirstOnboarding: {
      funnel: expect.arrayContaining([
        expect.objectContaining({
          key: "photo_first_choice_saved",
          users: 2,
        }),
      ]),
      skipped: expect.objectContaining({ users: 1 }),
    },
    journeyCases: [
      expect.objectContaining({
        caseNumber: 1,
        fourChoiceSurface: "onboarding",
        fourChoiceResolution: "saved",
        ownCatViewViaCta: true,
      }),
      expect.objectContaining({
        caseNumber: 2,
        fourChoiceSurface: "evening",
        fourChoiceResolution: "skipped",
      }),
    ],
  });
  expect(exportPayload.recentEvents).toBeUndefined();
  await expect(page.getByText(/繝|縺|蜿/)).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: "artifacts/admin-analytics-launch.png",
    fullPage: true,
  });
});

test("explains a watch caused only by a recent reentry surge", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.route("**/api/admin/capabilities", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        isAdmin: true,
        testToolsEnabled: false,
        stockAdminEnabled: false,
      }),
    });
  });
  await page.route("**/api/admin/analytics?period=*", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        ...mockAnalyticsResponse,
        operationalStatus: {
          level: "watch",
          unresolvedIncidents: 0,
          affectedActors: 0,
          freshIncidents: 0,
          spreadIssueCount: 0,
          latestAt: "2026-07-17T13:25:00.000Z",
          expectedReentrySurge: {
            events: 20,
            actors: 4,
            maxEventsPerActor: 7,
            unidentifiedEvents: 2,
            latestAt: "2026-07-17T13:25:00.000Z",
            windowMinutes: 60,
          },
        },
      }),
    });
  });

  await page.goto("/admin/analytics");

  const statusPanel = page.locator(
    'section[aria-labelledby="operational-status-title"]',
  );
  await expect(
    statusPanel.getByRole("heading", {
      name: "完了後の再入場ガードが急増しています",
    }),
  ).toBeVisible();
  await expect(statusPanel.getByText(/未解決はありませんが、直近60分/)).toBeVisible();
  await expect(
    statusPanel.getByText("未解決なし・再入場急増なし"),
  ).toBeVisible();
  await expect(
    statusPanel.getByText(
      "完了後の再入場ガード: 20件 / 4 ID（IDなし 2件）・最多 7件/ID",
    ),
  ).toBeVisible();
  await expect(
    statusPanel.getByRole("heading", { name: "過去の未解決だけが残っています" }),
  ).toHaveCount(0);
  const latestLabel = statusPanel.locator("dt", { hasText: "最新" });
  await expect(latestLabel).toBeVisible();
  await expect(
    latestLabel.locator("xpath=following-sibling::dd"),
  ).toHaveText("07/17 22:25");
});

test("warns when event rows or internal identity rows are incomplete", async ({
  page,
}) => {
  await page.route("**/api/admin/capabilities", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        isAdmin: true,
        testToolsEnabled: false,
        stockAdminEnabled: false,
      }),
    });
  });
  await page.route("**/api/admin/analytics?period=*", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        ...mockAnalyticsResponse,
        eventLimitReached: true,
        internalIdentityLimitReached: true,
      }),
    });
  });

  await page.goto("/admin/analytics");

  await expect(
    page.getByText("20,000件の取得上限に達しています。この期間の数字は一部です。"),
  ).toBeVisible();
  await expect(
    page.getByText(
      "管理者端末の識別に使う記録が20,000件を超えています。公開側と管理者側の振り分けは一部不完全です。",
    ),
  ).toBeVisible();
});

test("offers a one-time Google login on the desktop admin page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.route("**/api/admin/capabilities", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        isAdmin: false,
        testToolsEnabled: false,
        stockAdminEnabled: false,
      }),
    });
  });

  let authorizeUrl = "";
  await page.route("**/auth/v1/authorize?**", async (route) => {
    authorizeUrl = route.request().url();
    await route.fulfill({ contentType: "text/plain", body: "oauth handoff" });
  });

  await page.goto("/admin/analytics");

  const loginButton = page.getByRole("button", { name: "管理者でログイン" });
  await expect(loginButton).toBeVisible();
  await loginButton.click();
  await expect.poll(() => authorizeUrl).not.toBe("");

  const parsedAuthorizeUrl = new URL(authorizeUrl);
  expect(parsedAuthorizeUrl.searchParams.get("provider")).toBe("google");
  expect(parsedAuthorizeUrl.searchParams.get("prompt")).toBe("select_account");
  const redirectTo = new URL(
    parsedAuthorizeUrl.searchParams.get("redirect_to") ?? "",
  );
  expect(redirectTo.pathname).toBe("/auth/callback");
  expect(redirectTo.searchParams.get("next")).toBe("/admin/analytics");
});

test("returns a cancelled desktop admin login to the admin login action", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.route("**/api/admin/capabilities", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        isAdmin: false,
        testToolsEnabled: false,
        stockAdminEnabled: false,
      }),
    });
  });

  await page.goto("/auth/callback?next=/admin/analytics");

  await expect(page).toHaveURL(/\/admin\/analytics\?error=auth$/);
  await expect(
    page.getByRole("button", { name: "管理者でログイン" }),
  ).toBeVisible();
});

const metric = (key: string, label: string, users: number, events = users) => ({
  key,
  label,
  users,
  events,
});

const mockAnalyticsResponse = {
  period: "launch",
  audience: "product",
  generatedAt: "2026-07-17T13:30:00.000Z",
  range: {
    from: "2026-07-17T08:00:00.000Z",
    to: "2026-07-17T13:30:00.000Z",
  },
  totalEvents: 48,
  eventLimitReached: false,
  internalIdentityLimitReached: false,
  overview: [
    metric("intro", "オンボを見た", 10),
    metric("first_photo", "最初の写真を保存した", 8),
    metric("instant_arrival", "最初のねこだよりがとどいた", 8),
    metric("instant_open", "最初のねこだよりを開いた", 7),
    metric("evening_reserved", "次の20時便を予約した", 5),
    metric("needs_attention", "要確認の識別ID", 1),
  ],
  funnel: [
    {
      ...metric("intro", "オンボを見た", 10),
      previousUsers: null,
      fromPreviousRate: null,
      fromStartRate: 100,
    },
    {
      ...metric("photo_picker", "写真をえらび始めた", 9),
      previousUsers: 10,
      fromPreviousRate: 90,
      fromStartRate: 90,
    },
  ],
  photoFirstOnboarding: {
    funnel: [
      {
        ...metric("photo_first_intro", "ねこくじの説明を見た", 5),
        previousUsers: null,
        fromPreviousRate: null,
        fromStartRate: 100,
      },
      {
        ...metric("photo_first_photo_submitted", "うちのこの写真を保存した", 4),
        previousUsers: 5,
        fromPreviousRate: 80,
        fromStartRate: 80,
      },
      {
        ...metric("photo_first_choices_shown", "4匹を表示した", 4),
        previousUsers: 4,
        fromPreviousRate: 100,
        fromStartRate: 80,
      },
      {
        ...metric("photo_first_choice_selected", "気になる1匹を選んだ", 3),
        previousUsers: 4,
        fromPreviousRate: 75,
        fromStartRate: 60,
      },
      {
        ...metric(
          "photo_first_choice_saved",
          "選んだ1匹をねこだよりにした",
          2,
        ),
        previousUsers: 3,
        fromPreviousRate: 66.7,
        fromStartRate: 40,
      },
    ],
    skipped: metric("photo_first_choice_skipped", "選ばずに完了した", 1),
  },
  previewOnboarding: {
    funnel: [
      {
        ...metric("preview_intro", "オンボを見た", 5),
        previousUsers: null,
        fromPreviousRate: null,
        fromStartRate: 100,
      },
      {
        ...metric("preview_started", "4匹を用意し始めた", 5),
        previousUsers: 5,
        fromPreviousRate: 100,
        fromStartRate: 100,
      },
      {
        ...metric("preview_shown", "4匹を表示した", 4),
        previousUsers: 5,
        fromPreviousRate: 80,
        fromStartRate: 80,
      },
      {
        ...metric("preview_selected", "気になる1匹を選んだ", 3),
        previousUsers: 4,
        fromPreviousRate: 75,
        fromStartRate: 60,
      },
      {
        ...metric("photo_invite", "自分の写真へ進んだ", 3),
        previousUsers: 3,
        fromPreviousRate: 100,
        fromStartRate: 60,
      },
      {
        ...metric(
          "preview_photo_submitted",
          "自分の写真を保存した",
          2,
        ),
        previousUsers: 3,
        fromPreviousRate: 66.7,
        fromStartRate: 40,
      },
      {
        ...metric("preview_committed", "選んだ1匹を確定した", 1),
        previousUsers: 2,
        fromPreviousRate: 50,
        fromStartRate: 20,
      },
    ],
    skipped: metric("preview_skipped", "プレビューを見送った", 1),
    conversion: {
      selectedUsers: 3,
      photoSubmittedUsers: 2,
      committedUsers: 1,
      selectedToPhotoSubmittedRate: 66.7,
      selectedToCommittedRate: 33.3,
    },
  },
  sourceBreakdown: [
    {
      source: "instagram_bio",
      introUsers: 10,
      submittedUsers: 8,
      openedUsers: 7,
      reservedUsers: 5,
    },
    {
      source: "direct",
      introUsers: 2,
      submittedUsers: 1,
      openedUsers: 1,
      reservedUsers: 0,
    },
  ],
  deliveryHealth: [
    metric("evening_reserved", "20時便を予約した", 5),
    metric("evening_check_started", "20時便の確認を開始", 0, 0),
    metric("evening_check_succeeded", "20時便が成立", 0, 0),
    metric("evening_check_failed", "20時便の確認失敗", 0, 0),
  ],
  fourChoiceHealth: {
    metrics: [
      {
        key: "four_choice_assigned",
        label: "4枚を割り当て",
        cohorts: 3,
        actors: 2,
        events: 3,
      },
      {
        key: "four_choice_exact_four_served",
        label: "4枚で配信",
        cohorts: 2,
        actors: 2,
        events: 2,
      },
      {
        key: "four_choice_fallback_single",
        label: "1枚へフォールバック",
        cohorts: 1,
        actors: 1,
        events: 1,
      },
      {
        key: "four_choice_choices_shown",
        label: "選択画面を表示",
        cohorts: 2,
        actors: 2,
        events: 2,
      },
      {
        key: "four_choice_choice_selected",
        label: "1枚を選択",
        cohorts: 1,
        actors: 1,
        events: 1,
      },
      {
        key: "four_choice_choice_saved",
        label: "選んだ1枚を保存",
        cohorts: 1,
        actors: 1,
        events: 1,
      },
      {
        key: "four_choice_dismissed",
        label: "選ばずに閉じた",
        cohorts: 1,
        actors: 1,
        events: 1,
      },
    ],
    funnel: [
      {
        key: "four_choice_assigned",
        label: "4枚を割り当て",
        cohorts: 3,
        actors: 2,
        events: 3,
        previousCohorts: null,
        fromPreviousRate: null,
        fromAssignedRate: 100,
      },
      {
        key: "four_choice_exact_four_served",
        label: "4枚で配信",
        cohorts: 2,
        actors: 2,
        events: 2,
        previousCohorts: 3,
        fromPreviousRate: 66.7,
        fromAssignedRate: 66.7,
      },
      {
        key: "four_choice_choices_shown",
        label: "選択画面を表示",
        cohorts: 2,
        actors: 2,
        events: 2,
        previousCohorts: 2,
        fromPreviousRate: 100,
        fromAssignedRate: 66.7,
      },
      {
        key: "four_choice_choice_selected",
        label: "1枚を選択",
        cohorts: 1,
        actors: 1,
        events: 1,
        previousCohorts: 2,
        fromPreviousRate: 50,
        fromAssignedRate: 33.3,
      },
      {
        key: "four_choice_choice_saved",
        label: "選んだ1枚を保存",
        cohorts: 1,
        actors: 1,
        events: 1,
        previousCohorts: 1,
        fromPreviousRate: 100,
        fromAssignedRate: 33.3,
      },
    ],
  },
  installHealth: [
    metric("install_invitation", "アプリ追加案内を表示", 5),
    metric("install_action", "追加手順へ進んだ", 2),
    metric("install_completed", "ブラウザが追加完了を通知", 1),
    metric("standalone_open", "PWAとして起動", 1),
  ],
  environment: {
    devices: [
      { key: "ios", users: 6 },
      { key: "android", users: 4 },
    ],
    contexts: [
      { key: "instagram", users: 7 },
      { key: "browser", users: 3 },
    ],
  },
  journeyCases: [
    {
      caseNumber: 1,
      firstRecordedAt: "2026-07-16T08:00:00.000Z",
      fourChoiceSurface: "onboarding",
      fourChoiceShownAt: "2026-07-16T08:01:00.000Z",
      fourChoiceSelectedAt: "2026-07-16T08:02:00.000Z",
      fourChoiceResolution: "saved",
      fourChoiceResolvedAt: "2026-07-16T08:03:00.000Z",
      ownRecordCtaClickedAt: "2026-07-16T08:04:00.000Z",
      ownCatViewedAt: "2026-07-16T08:05:00.000Z",
      ownCatViewViaCta: true,
      laterRevisitedAt: "2026-07-17T08:00:00.000Z",
      laterRecordedAt: "2026-07-17T08:01:00.000Z",
    },
    {
      caseNumber: 2,
      firstRecordedAt: "2026-07-16T09:00:00.000Z",
      fourChoiceSurface: "evening",
      fourChoiceShownAt: "2026-07-16T11:00:00.000Z",
      fourChoiceSelectedAt: "2026-07-16T11:01:00.000Z",
      fourChoiceResolution: "skipped",
      fourChoiceResolvedAt: "2026-07-16T11:02:00.000Z",
      ownRecordCtaClickedAt: null,
      ownCatViewedAt: null,
      ownCatViewViaCta: false,
      laterRevisitedAt: null,
      laterRecordedAt: null,
    },
  ],
  retention: {
    photoSubmitters: 8,
    repeatSubmitters: 5,
    returningDaySubmitters: 2,
    d1EligibleSubmitters: 6,
    d1Revisiters: 4,
    d1ReturnSubmitters: 0,
    d1ExchangeReturnSubmitters: 0,
    d1RevisitRate: 66.7,
    d1ReturnRate: 0,
    d1ExchangeReturnRate: 0,
  },
  operationalStatus: {
    level: "action",
    unresolvedIncidents: 1,
    affectedActors: 1,
    freshIncidents: 1,
    spreadIssueCount: 0,
    latestAt: "2026-07-17T13:20:00.000Z",
    expectedReentrySurge: null,
  },
  errorSummary: [
    {
      eventName: "photo_upload_error",
      errorCode: "onboarding_photo_save_failed",
      incidents: 1,
      events: 3,
      users: 1,
      latestAt: "2026-07-17T13:20:00.000Z",
    },
  ],
  issueSummary: {
    recovered: [],
    expected: [],
  },
  diagnosticEventsExcluded: true,
  audienceCounts: {
    productEvents: 48,
    internalEvents: 12,
    internalActors: 1,
  },
  recentErrors: [
    {
      createdAt: "2026-07-17T13:20:00.000Z",
      eventName: "photo_upload_error",
      source: "instagram_bio",
      route: "/onboarding",
      surface: "onboarding",
      errorCode: "onboarding_photo_save_failed",
      errorMessage: "decode failed",
      anonymousId: "actor...0001",
      userId: null,
      submissionId: null,
      incidentEvents: 3,
      incidentFirstAt: "2026-07-17T13:19:58.000Z",
    },
  ],
  recentEvents: [],
};
