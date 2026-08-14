import { expect, test } from "@playwright/test";

import {
  buildAdminAnalytics,
  buildAnalyticsPeriodRange,
  classifyAnalyticsIssues,
  isInternalAnalyticsEvent,
  partitionAnalyticsEventsByAudience,
  PUBLIC_LAUNCH_AT_ISO,
  readAnalyticsPeriod,
  type AdminAnalyticsEvent,
} from "../../src/lib/analytics/adminAnalytics";

const BASE_TIME = Date.parse("2026-07-16T08:00:00.000Z");

test.describe("admin analytics logic", () => {
  test("counts an ordered launch funnel without double-counting aliases", () => {
    const events = [
      event("actor-a", "onboarding_intro_view", 0, { source: "instagram_bio" }),
      event("actor-a", "onboarding_intro_view", 1, { source: "instagram_bio" }),
      event("actor-a", "onboarding_photo_select_click", 2),
      event("actor-a", "onboarding_photo_submitted", 3),
      event("actor-a", "photo_submitted", 4),
      event("actor-a", "evening_delivery_reserved", 5),
      event("actor-a", "onboarding_delivery_arrived", 6),
      event("actor-a", "onboarding_delivery_opened", 7),
      event("actor-a", "onboarding_completed", 8),
      event("actor-b", "onboarding_intro_view", 0),
      event("actor-b", "onboarding_photo_select_click", 1),
      event("actor-c", "onboarding_delivery_arrived", 0),
      event("actor-d", "onboarding_intro_view", 0),
      event("actor-d", "onboarding_photo_submitted", 1),
    ];

    const result = buildAdminAnalytics(events);

    expect(result.funnel.map((step) => step.users)).toEqual([3, 2, 1, 1, 1, 1]);
    expect(result.funnel[1]).toMatchObject({
      previousUsers: 3,
      fromPreviousRate: 66.7,
    });
    expect(result.overview.find((item) => item.key === "first_photo")).toMatchObject({
      users: 2,
      events: 2,
    });
    expect(result.retention).toMatchObject({
      photoSubmitters: 2,
      repeatSubmitters: 0,
      returningDaySubmitters: 0,
    });
    expect(result.overview.find((item) => item.key === "evening_reserved")).toMatchObject({
      users: 1,
      events: 1,
    });
  });

  test("measures selection-first onboarding from preview choice to photo and commit", () => {
    const complete = [
      "onboarding_intro_view",
      "onboarding_preview_started",
      "onboarding_preview_shown",
      "onboarding_preview_selected",
      "onboarding_photo_invite_click",
      "onboarding_photo_submitted",
      "onboarding_preview_committed",
    ];
    const events = [
      ...complete.map((eventName, index) =>
        event("complete", eventName, index, {
          submissionId: "preview-complete",
        }),
      ),
      ...complete.slice(0, 6).map((eventName, index) =>
        event("submitted", eventName, 10 + index, {
          submissionId: "preview-submitted",
        }),
      ),
      ...complete.slice(0, 4).map((eventName, index) =>
        event("selected-only", eventName, 20 + index, {
          submissionId: "preview-selected-only",
        }),
      ),
      event("selected-only", "onboarding_photo_submitted", 25, {
        submissionId: "another-attempt",
      }),
      event("skipped", "onboarding_intro_view", 30, {
        submissionId: "preview-skipped",
      }),
      event("skipped", "onboarding_preview_started", 31, {
        submissionId: "preview-skipped",
      }),
      event("skipped", "onboarding_preview_shown", 32, {
        submissionId: "preview-skipped",
      }),
      event("skipped", "onboarding_preview_skipped", 33, {
        submissionId: "preview-skipped",
      }),
      event("out-of-order", "onboarding_intro_view", 40, {
        submissionId: "preview-out-of-order",
      }),
      event("out-of-order", "onboarding_photo_submitted", 41, {
        submissionId: "preview-out-of-order",
      }),
      event("out-of-order", "onboarding_preview_started", 42, {
        submissionId: "preview-out-of-order",
      }),
      event("out-of-order", "onboarding_preview_shown", 43, {
        submissionId: "preview-out-of-order",
      }),
      event("out-of-order", "onboarding_preview_selected", 44, {
        submissionId: "preview-out-of-order",
      }),
      event("legacy-flow", "onboarding_intro_view", 50),
      event("legacy-flow", "onboarding_photo_submitted", 51),
    ];

    const result = buildAdminAnalytics(events).previewOnboarding;

    expect(result.funnel.map((step) => step.users)).toEqual([
      5, 5, 5, 4, 2, 2, 1,
    ]);
    expect(result.skipped).toMatchObject({
      users: 1,
      events: 1,
    });
    expect(result.conversion).toEqual({
      selectedUsers: 4,
      photoSubmittedUsers: 2,
      committedUsers: 1,
      selectedToPhotoSubmittedRate: 50,
      selectedToCommittedRate: 25,
    });
  });

  test("measures the current photo-first onboarding separately from the legacy preview", () => {
    const photoFirstEvents = (
      actorId: string,
      startAt: number,
      completion: "shown" | "selected" | "saved" | "skipped",
    ) => {
      const bundleId = `bundle-${actorId}`;
      const events = [
        event(actorId, "onboarding_intro_view", startAt),
        event(actorId, "onboarding_kuji_intro_view", startAt + 1, {
          metadata: { flow_version: "onboarding_own_photo_first_v3" },
        }),
        event(actorId, "onboarding_photo_submitted", startAt + 2, {
          submissionId: `submission-${actorId}`,
        }),
        event(actorId, "onboarding_preview_shown", startAt + 3, {
          submissionId: `submission-${actorId}`,
          metadata: {
            delivery_bundle_id: bundleId,
            candidate_count: 4,
            flow_version: "onboarding_own_photo_first_v3",
          },
        }),
      ];

      if (completion === "selected" || completion === "saved") {
        events.push(
          event(actorId, "onboarding_delivery_choice_selected", startAt + 4, {
            metadata: {
              delivery_bundle_id: bundleId,
              candidate_count: 4,
            },
          }),
        );
      }
      if (completion === "saved") {
        events.push(
          event(actorId, "onboarding_delivery_choice_saved", startAt + 5, {
            metadata: {
              delivery_bundle_id: bundleId,
              candidate_count: 4,
            },
          }),
        );
      }
      if (completion === "skipped") {
        events.push(
          event(actorId, "onboarding_delivery_choice_skipped", startAt + 4, {
            metadata: {
              delivery_bundle_id: bundleId,
              candidate_count: 4,
            },
          }),
        );
      }

      return events;
    };
    const events = [
      event("saved", "onboarding_photo_submitted", -1, {
        submissionId: "legacy-submission-saved",
      }),
      ...photoFirstEvents("saved", 0, "saved"),
      ...photoFirstEvents("selected", 10, "selected"),
      ...photoFirstEvents("shown", 20, "shown"),
      ...photoFirstEvents("skipped", 30, "skipped"),
      event("intro-only", "onboarding_intro_view", 40, {
        metadata: { flow_version: "onboarding_own_photo_first_v3" },
      }),
    ];

    const result = buildAdminAnalytics(events);

    expect(result.photoFirstOnboarding.funnel.map((step) => step.users)).toEqual([
      4, 4, 4, 2, 1,
    ]);
    expect(result.photoFirstOnboarding.funnel[1]).toMatchObject({
      events: 4,
      users: 4,
    });
    expect(result.photoFirstOnboarding.skipped).toMatchObject({
      users: 1,
      events: 1,
    });
    expect(result.previewOnboarding.funnel[3]).toMatchObject({ users: 0 });
  });

  test("counts one saved photo once across related events", () => {
    const events = [
      event("actor-a", "onboarding_photo_submitted", 0, {
        submissionId: "same-photo",
      }),
      event("actor-a", "home_exchange_share_photo_confirmed", 1, {
        submissionId: "same-photo",
      }),
    ];

    expect(buildAdminAnalytics(events).retention).toMatchObject({
      photoSubmitters: 1,
      repeatSubmitters: 0,
      returningDaySubmitters: 0,
    });
  });

  test("links onboarding journey identity to the next-day anonymous revisit and resubmission", () => {
    const journeyId = "onbj_33333333-3333-4333-8333-333333333333";
    const events = [
      event("same-browser", "onboarding_photo_submitted", 0, {
        submissionId: "first-photo",
        metadata: { journey_id: journeyId },
      }),
      event("same-browser", "home_viewed", 24 * 60, {
        route: "/home",
        surface: "home",
      }),
      event("same-browser", "home_exchange_share_photo_confirmed", 24 * 60 + 1, {
        submissionId: "second-photo",
      }),
    ];

    expect(
      buildAdminAnalytics(
        events,
        new Date(BASE_TIME + 3 * 24 * 60 * 60_000),
      ).retention,
    ).toMatchObject({
      photoSubmitters: 1,
      repeatSubmitters: 1,
      d1EligibleSubmitters: 1,
      d1Revisiters: 1,
      d1ReturnSubmitters: 1,
      d1ExchangeReturnSubmitters: 1,
      d1RevisitRate: 100,
      d1ReturnRate: 100,
      d1ExchangeReturnRate: 100,
    });
  });

  test("does not count a later adjacent-day pair as first-submit D1", () => {
    const events = [
      event("actor-a", "onboarding_photo_submitted", 0, {
        submissionId: "day-zero",
      }),
      event("actor-a", "home_exchange_share_photo_confirmed", 2 * 24 * 60, {
        submissionId: "day-two",
      }),
      event("actor-a", "home_exchange_share_photo_confirmed", 3 * 24 * 60, {
        submissionId: "day-three",
      }),
    ];

    expect(
      buildAdminAnalytics(
        events,
        new Date(BASE_TIME + 5 * 24 * 60 * 60_000),
      ).retention,
    ).toMatchObject({
      repeatSubmitters: 1,
      returningDaySubmitters: 1,
      d1EligibleSubmitters: 1,
      d1ReturnSubmitters: 0,
      d1ExchangeReturnSubmitters: 0,
      d1ReturnRate: 0,
      d1ExchangeReturnRate: 0,
    });
  });

  test("separates next-day record continuation from exchange continuation", () => {
    const events = [
      event("record-only", "onboarding_photo_submitted", 0, {
        submissionId: "record-first",
      }),
      event("record-only", "home_exchange_share_photo_declined", 24 * 60, {
        submissionId: "record-private",
      }),
      event("exchange", "onboarding_photo_submitted", 0, {
        submissionId: "exchange-first",
      }),
      event("exchange", "home_exchange_share_photo_confirmed", 24 * 60, {
        submissionId: "exchange-second",
      }),
    ];

    expect(
      buildAdminAnalytics(
        events,
        new Date(BASE_TIME + 3 * 24 * 60 * 60_000),
      ).retention,
    ).toMatchObject({
      d1EligibleSubmitters: 2,
      d1ReturnSubmitters: 2,
      d1ExchangeReturnSubmitters: 1,
      d1ReturnRate: 100,
      d1ExchangeReturnRate: 50,
    });
  });

  test("builds privacy-safe individual journeys across onboarding and evening four-choice flows", () => {
    const journeyId = "onbj_44444444-4444-4444-8444-444444444444";
    const onboardingChoice = {
      journey_id: journeyId,
      delivery_bundle_id: "onboarding-bundle",
      delivery_date_key: "2026-07-16",
      candidate_count: 4,
    };
    const eveningChoice = {
      delivery_bundle_id: "evening-bundle",
      delivery_date_key: "2026-07-16",
      candidate_count: 4,
    };
    const savedEveningChoice = {
      delivery_bundle_id: "evening-saved-bundle",
      delivery_date_key: "2026-07-16",
      candidate_count: 4,
    };
    const events = [
      event("embedded-browser", "onboarding_photo_submitted", 0, {
        submissionId: "first-photo",
        metadata: { journey_id: journeyId },
      }),
      event("safari-browser", "onboarding_delivery_opened", 1, {
        metadata: onboardingChoice,
      }),
      event("safari-browser", "onboarding_delivery_choice_selected", 2, {
        metadata: onboardingChoice,
      }),
      event("safari-browser", "onboarding_delivery_choice_saved", 3, {
        metadata: onboardingChoice,
      }),
      event("safari-browser", "route_viewed", 5, {
        route: "/cats",
        surface: "cats",
      }),
      event("safari-browser", "app_opened", 24 * 60, {
        route: "/home",
        surface: "home",
      }),
      event("safari-browser", "home_exchange_share_photo_declined", 24 * 60 + 1, {
        submissionId: "later-private-photo",
      }),
      event("evening-skip", "home_exchange_share_photo_confirmed", 10, {
        submissionId: "evening-first-photo",
      }),
      event("evening-skip", "evening_delivery_choices_shown", 11, {
        metadata: eveningChoice,
      }),
      event("evening-skip", "evening_delivery_choice_selected", 12, {
        metadata: eveningChoice,
      }),
      event("evening-skip", "evening_delivery_choice_skipped", 13, {
        metadata: eveningChoice,
      }),
      event("evening-saved", "home_exchange_share_photo_confirmed", 20, {
        submissionId: "evening-saved-first-photo",
      }),
      event("evening-saved", "evening_delivery_choices_shown", 21, {
        metadata: savedEveningChoice,
      }),
      event("evening-saved", "evening_delivery_choice_selected", 22, {
        metadata: savedEveningChoice,
      }),
      event("evening-saved", "evening_delivery_choice_saved", 23, {
        metadata: savedEveningChoice,
      }),
      event("evening-saved", "evening_choice_own_record_clicked", 24, {
        metadata: savedEveningChoice,
      }),
      event("evening-saved", "route_viewed", 25, {
        route: "/cats",
        surface: "cats",
      }),
    ];

    const cases = buildAdminAnalytics(events).journeyCases;
    const onboardingCase = cases.find(
      (journeyCase) => journeyCase.fourChoiceSurface === "onboarding",
    );
    const skippedEveningCase = cases.find(
      (journeyCase) =>
        journeyCase.fourChoiceSurface === "evening" &&
        journeyCase.fourChoiceResolution === "skipped",
    );
    const savedEveningCase = cases.find(
      (journeyCase) =>
        journeyCase.fourChoiceSurface === "evening" &&
        journeyCase.fourChoiceResolution === "saved",
    );

    expect(cases).toHaveLength(3);
    expect(onboardingCase).toMatchObject({
      firstRecordedAt: new Date(BASE_TIME).toISOString(),
      fourChoiceSurface: "onboarding",
      fourChoiceShownAt: new Date(BASE_TIME + 1 * 60_000).toISOString(),
      fourChoiceSelectedAt: new Date(BASE_TIME + 2 * 60_000).toISOString(),
      fourChoiceResolution: "saved",
      fourChoiceResolvedAt: new Date(BASE_TIME + 3 * 60_000).toISOString(),
      ownRecordCtaClickedAt: null,
      ownCatViewedAt: new Date(BASE_TIME + 5 * 60_000).toISOString(),
      ownCatViewViaCta: false,
      laterRevisitedAt: new Date(
        BASE_TIME + 24 * 60 * 60_000,
      ).toISOString(),
      laterRecordedAt: new Date(
        BASE_TIME + (24 * 60 + 1) * 60_000,
      ).toISOString(),
    });
    expect(skippedEveningCase).toMatchObject({
      fourChoiceSurface: "evening",
      fourChoiceResolution: "skipped",
      ownRecordCtaClickedAt: null,
      ownCatViewedAt: null,
      laterRevisitedAt: null,
      laterRecordedAt: null,
    });
    expect(savedEveningCase).toMatchObject({
      fourChoiceSurface: "evening",
      fourChoiceResolution: "saved",
      ownRecordCtaClickedAt: new Date(
        BASE_TIME + 24 * 60_000,
      ).toISOString(),
      ownCatViewedAt: new Date(BASE_TIME + 25 * 60_000).toISOString(),
      ownCatViewViaCta: true,
    });
    const serialized = JSON.stringify(cases);
    expect(serialized).not.toContain("embedded-browser");
    expect(serialized).not.toContain("safari-browser");
    expect(serialized).not.toContain("evening-skip");
    expect(serialized).not.toContain("evening-saved");
    expect(serialized).not.toContain(journeyId);
    expect(serialized).not.toContain("onboarding-bundle");
  });

  test("limits individual journeys to ten anonymous case numbers", () => {
    const events = Array.from({ length: 12 }, (_, index) =>
      event(`actor-${index}`, "onboarding_photo_submitted", index, {
        submissionId: `photo-${index}`,
      }),
    );

    const cases = buildAdminAnalytics(events).journeyCases;

    expect(cases).toHaveLength(10);
    expect(cases.map((journeyCase) => journeyCase.caseNumber)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
    expect(Object.keys(cases[0] ?? {})).not.toContain("actorId");
  });

  test("uses source_param to distinguish Threads from untagged direct traffic", () => {
    const events = [
      event("threads-user", "onboarding_intro_view", 0, {
        source: "direct",
        metadata: { source_param: "threads" },
      }),
      event("direct-user", "onboarding_intro_view", 1, { source: "direct" }),
    ];

    expect(buildAdminAnalytics(events).sourceBreakdown).toEqual([
      {
        source: "threads",
        introUsers: 1,
        submittedUsers: 0,
        openedUsers: 0,
        reservedUsers: 0,
      },
      {
        source: "direct",
        introUsers: 1,
        submittedUsers: 0,
        openedUsers: 0,
        reservedUsers: 0,
      },
    ]);
  });

  test("stitches embedded and external browsers into one onboarding journey", () => {
    const journeyId = "onbj_00000000-0000-4000-8000-000000000001";
    const events = [
      event("line-browser", "onboarding_intro_view", 0, {
        source: "instagram_bio",
        metadata: {
          journey_id: journeyId,
          browser_context: "line",
        },
        inAppBrowser: true,
      }),
      event("safari-browser", "onboarding_photo_select_click", 1, {
        source: "instagram_bio",
        metadata: {
          journey_id: journeyId,
          browser_context: "browser",
        },
      }),
      event("safari-browser", "onboarding_photo_submitted", 2, {
        source: "instagram_bio",
        metadata: { journey_id: journeyId },
      }),
      event("safari-browser", "onboarding_delivery_arrived", 3, {
        source: "instagram_bio",
        metadata: { journey_id: journeyId },
      }),
      event("safari-browser", "onboarding_delivery_opened", 4, {
        source: "instagram_bio",
        metadata: { journey_id: journeyId },
      }),
    ];

    const result = buildAdminAnalytics(events);

    expect(result.funnel.slice(0, 5).map((step) => step.users)).toEqual([
      1, 1, 1, 1, 1,
    ]);
    expect(result.sourceBreakdown).toEqual([
      {
        source: "instagram_bio",
        introUsers: 1,
        submittedUsers: 1,
        openedUsers: 1,
        reservedUsers: 0,
      },
    ]);
  });

  test("groups impact events and privacy-safe environment labels", () => {
    const events = [
      event("actor-a", "photo_upload_error", 0, {
        errorCode: "onboarding_photo_save_failed",
        metadata: { device_os: "android", browser_context: "line" },
        inAppBrowser: true,
      }),
      event("actor-a", "photo_upload_error", 1, {
        errorCode: "onboarding_photo_save_failed",
        metadata: { device_os: "android", browser_context: "line" },
        inAppBrowser: true,
      }),
      event("actor-b", "evening_delivery_check_failed", 2, {
        metadata: { device_os: "ios", browser_context: "browser" },
      }),
    ];

    const result = buildAdminAnalytics(events);

    expect(result.overview.find((item) => item.key === "needs_attention")).toMatchObject({
      users: 2,
      events: 3,
    });
    expect(result.errorSummary[0]).toMatchObject({
      eventName: "photo_upload_error",
      errorCode: "onboarding_photo_save_failed",
      users: 1,
      events: 2,
    });
    expect(result.environment.devices).toEqual([
      { key: "android", users: 1 },
      { key: "ios", users: 1 },
    ]);
    expect(result.environment.contexts).toEqual([
      { key: "browser", users: 1 },
      { key: "line", users: 1 },
    ]);
  });

  test("collapses duplicate telemetry into logical incidents", () => {
    const events = [
      event("onboarding-user", "onboarding_delivery_error", 0, {
        errorCode: "onboarding_delivery_failed_after_photo_save",
      }),
      event("onboarding-user", "photo_upload_error", 0.01, {
        errorCode: "onboarding_delivery_failed_after_photo_save",
      }),
      event("evening-user", "evening_delivery_check_failed", 1),
      event("evening-user", "evening_delivery_check_timeout", 1.001),
      event("evening-user", "evening_delivery_check_failed", 1.002),
    ];

    const result = buildAdminAnalytics(
      events,
      new Date(BASE_TIME + 10 * 60_000),
    );

    expect(result.overview.find((item) => item.key === "needs_attention")).toMatchObject({
      users: 2,
      events: 2,
    });
    expect(result.errorSummary).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          eventName: "onboarding_delivery_failure",
          incidents: 1,
          events: 2,
          users: 1,
        }),
        expect.objectContaining({
          eventName: "evening_delivery_check_failure",
          incidents: 1,
          events: 3,
          users: 1,
        }),
      ]),
    );
  });

  test("moves a user-visible recovery out of unresolved incidents", () => {
    const events = [
      event("recovered-user", "onboarding_delivery_error", 0, {
        errorCode: "onboarding_delivery_failed_after_photo_save",
      }),
      event("recovered-user", "photo_upload_error", 0.01, {
        errorCode: "onboarding_delivery_failed_after_photo_save",
      }),
      event("recovered-user", "onboarding_sleeping_photo_delivered", 0.05),
      event("recovered-user", "onboarding_delivery_arrived", 0.1),
      event("blocked-user", "onboarding_sleeping_photo_delivered", 1),
      event("blocked-user", "onboarding_delivery_blocked", 1.1, {
        metadata: { reason: "no_delivery_photo" },
      }),
    ];

    const issues = classifyAnalyticsIssues(events);
    const result = buildAdminAnalytics(
      events,
      new Date(BASE_TIME + 10 * 60_000),
    );

    expect(issues.incidents.recovered).toHaveLength(1);
    expect(issues.incidents.recovered[0]).toMatchObject({
      eventName: "onboarding_delivery_failure",
    });
    expect(issues.incidents.actionable).toHaveLength(1);
    expect(issues.incidents.actionable[0]).toMatchObject({
      eventName: "onboarding_delivery_failure",
    });
    expect(result.overview.find((item) => item.key === "needs_attention")).toMatchObject({
      users: 1,
      events: 1,
    });
  });

  test("treats completed reentry as expected and an original retry as recovered", () => {
    const events = [
      event("completed-user", "onboarding_completed_reentry_blocked", 0),
      event("recovered-original", "photo_original_preservation_failed", 1, {
        errorCode: "storage_upload_failed",
      }),
      event("recovered-original", "photo_original_preserved", 1.25),
      event("unresolved-original", "photo_original_preservation_failed", 2, {
        errorCode: "storage_upload_failed",
      }),
    ];

    const issues = classifyAnalyticsIssues(events);
    const result = buildAdminAnalytics(events);

    expect(issues.expected).toHaveLength(1);
    expect(issues.expected[0]).toMatchObject({
      event_name: "onboarding_completed_reentry_blocked",
    });
    expect(issues.incidents.recovered).toHaveLength(1);
    expect(issues.incidents.recovered[0]).toMatchObject({
      eventName: "photo_original_preservation_failed",
    });
    expect(issues.incidents.actionable).toHaveLength(1);
    expect(issues.incidents.actionable[0]).toMatchObject({
      eventName: "photo_original_preservation_failed",
    });
    expect(result.overview.find((item) => item.key === "needs_attention")).toMatchObject({
      users: 1,
      events: 1,
    });
  });

  test("keeps exchange cleanup reentry as an actionable incident", () => {
    const events = [
      event("exchange-user", "onboarding_completed_reentry_blocked", 0, {
        surface: "exchange",
      }),
    ];

    const issues = classifyAnalyticsIssues(events);
    const result = buildAdminAnalytics(
      events,
      new Date(BASE_TIME + 10 * 60_000),
    );

    expect(issues.expected).toHaveLength(0);
    expect(issues.incidents.actionable).toHaveLength(1);
    expect(result.operationalStatus).toMatchObject({
      level: "action",
      unresolvedIncidents: 1,
      freshIncidents: 1,
      expectedReentrySurge: null,
    });
  });

  test("elevates repeated reentry guards to a watch-level rolling surge", () => {
    const events = Array.from({ length: 8 }, (_, index) =>
      event("looping-user", "onboarding_completed_reentry_blocked", index),
    );
    const latestAt = new Date(BASE_TIME + 7 * 60_000).toISOString();

    const issues = classifyAnalyticsIssues(events);
    const result = buildAdminAnalytics(
      events,
      new Date(BASE_TIME + 10 * 60_000),
    );

    expect(issues.incidents.actionable).toHaveLength(0);
    expect(result.overview.find((item) => item.key === "needs_attention")).toMatchObject({
      users: 0,
      events: 0,
    });
    expect(result.operationalStatus).toMatchObject({
      level: "watch",
      unresolvedIncidents: 0,
      latestAt,
      expectedReentrySurge: {
        events: 8,
        actors: 1,
        maxEventsPerActor: 8,
        latestAt,
        windowMinutes: 60,
      },
    });
  });

  test("starts the recent reentry surge at exactly 20 events across actors", () => {
    const events = Array.from({ length: 20 }, (_, index) =>
      event(
        `returning-${index}`,
        "onboarding_completed_reentry_blocked",
        index,
      ),
    );
    const now = new Date(BASE_TIME + 30 * 60_000);

    const belowBoundary = buildAdminAnalytics(events.slice(0, 19), now);
    const atBoundary = buildAdminAnalytics(events, now);

    expect(belowBoundary.operationalStatus).toMatchObject({
      level: "ok",
      expectedReentrySurge: null,
    });
    expect(atBoundary.operationalStatus).toMatchObject({
      level: "watch",
      expectedReentrySurge: {
        events: 20,
        actors: 20,
        maxEventsPerActor: 1,
      },
    });
  });

  test("does not keep a launch-period reentry surge yellow after its rolling window", () => {
    const events = Array.from({ length: 20 }, (_, index) =>
      event(`old-reentry-${index}`, "onboarding_completed_reentry_blocked", index),
    );

    const result = buildAdminAnalytics(
      events,
      new Date(BASE_TIME + 2 * 60 * 60_000),
    );

    expect(result.operationalStatus).toMatchObject({
      level: "ok",
      expectedReentrySurge: null,
    });
  });

  test("does not collapse unidentified reentries into one actor", () => {
    const events = Array.from({ length: 8 }, (_, index) => ({
      ...event("placeholder", "onboarding_completed_reentry_blocked", index),
      anonymous_id: null,
      session_id: null,
    }));

    const result = buildAdminAnalytics(
      events,
      new Date(BASE_TIME + 10 * 60_000),
    );

    expect(result.operationalStatus).toMatchObject({
      level: "ok",
      expectedReentrySurge: null,
    });
  });

  test("keeps scattered reentry guards below the surge threshold", () => {
    const events = Array.from({ length: 7 }, (_, index) =>
      event(
        `returning-${index}`,
        "onboarding_completed_reentry_blocked",
        index,
      ),
    );

    const result = buildAdminAnalytics(
      events,
      new Date(BASE_TIME + 10 * 60_000),
    );

    expect(result.operationalStatus).toMatchObject({
      level: "ok",
      expectedReentrySurge: null,
    });
  });

  test("uses action only for fresh or spreading unresolved incidents", () => {
    const events = [
      event("actor-a", "onboarding_delivery_blocked", 0, {
        metadata: { reason: "no_delivery_photo" },
      }),
    ];

    expect(
      buildAdminAnalytics(events, new Date(BASE_TIME + 20 * 60_000))
        .operationalStatus,
    ).toMatchObject({ level: "action", freshIncidents: 1 });
    expect(
      buildAdminAnalytics(events, new Date(BASE_TIME + 40 * 60_000))
        .operationalStatus,
    ).toMatchObject({ level: "watch", freshIncidents: 0 });
  });

  test("supports a rolling 60 minute launch window", () => {
    const now = new Date("2026-07-16T08:30:00.000Z");
    const range = buildAnalyticsPeriodRange("60m", now);

    expect(readAnalyticsPeriod("60m")).toBe("60m");
    expect(range.to.toISOString()).toBe("2026-07-16T08:30:00.000Z");
    expect(range.from.toISOString()).toBe("2026-07-16T07:30:00.000Z");
  });

  test("defaults to the public launch window", () => {
    const now = new Date("2026-07-17T13:30:00.000Z");
    const range = buildAnalyticsPeriodRange("launch", now);

    expect(readAnalyticsPeriod(null)).toBe("launch");
    expect(readAnalyticsPeriod("invalid")).toBe("launch");
    expect(range.from.toISOString()).toBe(PUBLIC_LAUNCH_AT_ISO);
    expect(range.to.toISOString()).toBe("2026-07-17T13:30:00.000Z");
  });

  test("separates internal traffic from product users", () => {
    const internalIds = new Set(["admin-browser"]);
    const context = {
      adminUserId: "admin-user",
      internalAnonymousIds: internalIds,
    };

    expect(
      isInternalAnalyticsEvent(
        event("admin-browser", "onboarding_intro_view", 0),
        context,
      ),
    ).toBe(true);
    expect(
      isInternalAnalyticsEvent(
        event("qa-reset", "onboarding_intro_view", 0, {
          metadata: { traffic_kind: "internal" },
        }),
        context,
      ),
    ).toBe(true);
    expect(
      isInternalAnalyticsEvent(
        event("public-user", "onboarding_intro_view", 0),
        context,
      ),
    ).toBe(false);
  });

  test("propagates an internal classification across a shared journey", () => {
    const journeyId = "onbj_77777777-7777-4777-8777-777777777777";
    const internalStart = event("admin-browser", "onboarding_intro_view", 0, {
      route: "/admin/analytics",
      metadata: { journey_id: journeyId },
    });
    const continuedJourney = event(
      "external-browser",
      "onboarding_photo_submitted",
      1,
      { metadata: { journey_id: journeyId } },
    );
    const publicJourney = event("public-user", "onboarding_intro_view", 2, {
      metadata: {
        journey_id: "onbj_88888888-8888-4888-8888-888888888888",
      },
    });

    const result = partitionAnalyticsEventsByAudience(
      [internalStart, continuedJourney, publicJourney],
      {
        adminUserId: "admin-user",
        internalAnonymousIds: new Set(),
      },
    );

    expect(result.internalEvents).toEqual([internalStart, continuedJourney]);
    expect(result.productEvents).toEqual([publicJourney]);
  });

  test("keeps only unresolved failures in needs-attention counts", () => {
    const events = [
      event("fallback-user", "anonymous_auth_failed", 0, {
        errorCode: "sign_in_failed",
        errorMessage: "Anonymous sign-ins are disabled",
      }),
      event("no-session", "cat_gallery_restore_failed", 1, {
        errorCode: "AuthSessionMissingError",
        metadata: { has_session: false },
      }),
      event("ios-browser", "app_error", 1.5, {
        errorCode: "TypeError",
        errorMessage:
          "undefined is not an object (evaluating window.webkit.messageHandlers)",
      }),
      event("recovered-user", "evening_delivery_check_timeout", 2, {
        errorCode: "timeout",
        sessionId: "delivery-session",
      }),
      event("recovered-user", "evening_delivery_check_succeeded", 2.1, {
        sessionId: "delivery-session",
      }),
      event("blocked-user", "photo_upload_error", 3, {
        errorCode: "decode_failed",
      }),
    ];

    const issues = classifyAnalyticsIssues(events);
    const result = buildAdminAnalytics(events);

    expect(issues.expected).toHaveLength(3);
    expect(issues.recovered).toHaveLength(1);
    expect(issues.actionable).toHaveLength(1);
    expect(result.overview.find((item) => item.key === "needs_attention")).toMatchObject({
      users: 1,
      events: 1,
    });
  });

  test("separates new onboarding, returning, and handoff funnels", () => {
    const journeyId = "onbj_11111111-1111-4111-8111-111111111111";
    const events = [
      event("new-user", "onboarding_intro_view", 0),
      event("new-user", "onboarding_photo_select_click", 1),
      event("new-user", "onboarding_photo_submitted", 2),
      event("new-user", "onboarding_delivery_arrived", 3),
      event("new-user", "onboarding_delivery_opened", 4),
      event("new-user", "onboarding_completed", 5),
      event("returning-user", "onboarding_completed", 0),
      event("returning-user", "evening_delivery_reserved", 1, {
        metadata: { journey_id: journeyId },
      }),
      event("returning-user", "evening_delivery_check_started", 2),
      event("returning-user", "evening_delivery_check_succeeded", 3),
      event("returning-user", "envelope_shown", 4, { route: "/home", surface: "home" }),
      event("returning-user", "delivery_opened", 5),
      event("handoff-user", "onboarding_external_browser_handoff_created", 0, {
        metadata: { journey_id: journeyId },
      }),
      event("handoff-user", "route_viewed", 1, {
        route: "/onboarding/continue",
        surface: "onboarding",
        metadata: { journey_id: journeyId },
      }),
      event("handoff-user", "onboarding_handoff_restored", 2, {
        metadata: { journey_id: journeyId },
      }),
    ];

    const result = buildAdminAnalytics(events);

    expect(result.newOnboardingFunnel.slice(0, 6).map((step) => step.users)).toEqual([
      1, 1, 1, 1, 1, 1,
    ]);
    expect(result.returningFunnel.map((step) => step.users)).toEqual([1, 1, 1, 1, 1]);
    expect(result.handoffFunnel.map((step) => step.users)).toEqual([1, 1, 1, 0]);
  });

  test("scopes the four-choice funnel to actor, delivery day, variant, and bundle", () => {
    const assignedFour = (
      deliveryDateKey: string,
      bundleId: string,
      servedVariant: "four_choice_v1" | "single_v1",
      servedCount: number,
    ) => ({
      delivery_date_key: deliveryDateKey,
      delivery_bundle_id: bundleId,
      assigned_variant: "four_choice_v1",
      served_variant: servedVariant,
      requested_count: 4,
      served_count: servedCount,
    });
    const choice = (deliveryDateKey: string, bundleId: string) => ({
      delivery_date_key: deliveryDateKey,
      delivery_bundle_id: bundleId,
      experience_version: "evening_choice_v1",
      candidate_count: 4,
    });
    const events = [
      event("actor-a", "evening_delivery_check_succeeded", 0, {
        metadata: assignedFour(
          "2026-07-16",
          "bundle-a-16",
          "four_choice_v1",
          4,
        ),
      }),
      event("actor-a", "evening_delivery_check_succeeded", 0.01, {
        metadata: assignedFour(
          "2026-07-16",
          "bundle-a-16",
          "four_choice_v1",
          4,
        ),
      }),
      event("actor-a", "evening_delivery_choices_shown", 0.1, {
        metadata: choice("2026-07-16", "bundle-a-16"),
      }),
      event("actor-a", "evening_delivery_choice_selected", 0.2, {
        metadata: choice("2026-07-16", "bundle-a-16"),
      }),
      event("actor-a", "evening_delivery_choice_saved", 0.3, {
        metadata: choice("2026-07-16", "bundle-a-16"),
      }),
      event("actor-a", "evening_delivery_check_succeeded", 1, {
        metadata: assignedFour(
          "2026-07-17",
          "bundle-a-17",
          "four_choice_v1",
          4,
        ),
      }),
      event("actor-a", "evening_delivery_choices_shown", 1.1, {
        metadata: choice("2026-07-17", "bundle-a-17"),
      }),
      event("actor-a", "evening_delivery_choices_dismissed", 1.2, {
        metadata: choice("2026-07-17", "bundle-a-17"),
      }),
      event("actor-b", "evening_delivery_check_succeeded", 2, {
        metadata: assignedFour(
          "2026-07-16",
          "bundle-b-16",
          "single_v1",
          1,
        ),
      }),
      event("actor-b", "evening_delivery_choices_shown", 2.1, {
        metadata: choice("2026-07-16", "bundle-b-16"),
      }),
      event("actor-c", "evening_delivery_check_succeeded", 3, {
        metadata: {
          delivery_date_key: "2026-07-16",
          delivery_bundle_id: "bundle-c-16",
          assigned_variant: "single_v1",
          served_variant: "single_v1",
          requested_count: 1,
          served_count: 1,
        },
      }),
      event("actor-a", "evening_delivery_choice_saved", 4, {
        metadata: choice("2026-07-16", "wrong-bundle"),
      }),
      event("actor-a", "evening_delivery_choice_saved", 5, {
        metadata: choice("2026-07-18", "bundle-a-16"),
      }),
    ];

    const result = buildAdminAnalytics(events);
    const metrics = Object.fromEntries(
      result.fourChoiceHealth.metrics.map((metric) => [metric.key, metric]),
    );

    expect(metrics.four_choice_assigned).toMatchObject({
      cohorts: 3,
      actors: 2,
      events: 4,
    });
    expect(metrics.four_choice_exact_four_served).toMatchObject({
      cohorts: 2,
      actors: 1,
      events: 3,
    });
    expect(metrics.four_choice_fallback_single).toMatchObject({
      cohorts: 1,
      actors: 1,
      events: 1,
    });
    expect(metrics.four_choice_choices_shown).toMatchObject({ cohorts: 2 });
    expect(metrics.four_choice_choice_selected).toMatchObject({ cohorts: 1 });
    expect(metrics.four_choice_choice_saved).toMatchObject({ cohorts: 1 });
    expect(metrics.four_choice_dismissed).toMatchObject({ cohorts: 1 });
    expect(
      result.fourChoiceHealth.funnel.map((step) => step.cohorts),
    ).toEqual([3, 2, 2, 1, 1]);
    expect(result.fourChoiceHealth.funnel[1]).toMatchObject({
      previousCohorts: 3,
      fromPreviousRate: 66.7,
      fromAssignedRate: 66.7,
    });
    expect(result.returningFunnel.map((step) => step.key)).toEqual([
      "evening_reserved",
      "evening_check_started",
      "evening_check_succeeded",
      "evening_envelope",
      "evening_opened",
    ]);
  });

  test("counts explicit and automatic four-choice skips separately", () => {
    const assignedFour = (deliveryDateKey: string, bundleId: string) => ({
      delivery_date_key: deliveryDateKey,
      delivery_bundle_id: bundleId,
      assigned_variant: "four_choice_v1",
      served_variant: "four_choice_v1",
      requested_count: 4,
      served_count: 4,
    });
    const choice = (deliveryDateKey: string, bundleId: string) => ({
      delivery_date_key: deliveryDateKey,
      delivery_bundle_id: bundleId,
      experience_version: "evening_choice_v1",
      candidate_count: 4,
    });
    const events = [
      event("explicit-skip", "evening_delivery_check_succeeded", 0, {
        metadata: assignedFour("2026-07-16", "bundle-explicit"),
      }),
      event("explicit-skip", "evening_delivery_choices_shown", 1, {
        metadata: choice("2026-07-16", "bundle-explicit"),
      }),
      event("explicit-skip", "evening_delivery_choice_skipped", 2, {
        metadata: choice("2026-07-16", "bundle-explicit"),
      }),
      event("automatic-skip", "evening_delivery_check_succeeded", 3, {
        metadata: assignedFour("2026-07-16", "bundle-automatic"),
      }),
      event("automatic-skip", "evening_delivery_choice_auto_skipped", 4, {
        metadata: choice("2026-07-16", "bundle-automatic"),
      }),
    ];

    const metrics = Object.fromEntries(
      buildAdminAnalytics(events).fourChoiceHealth.metrics.map((metric) => [
        metric.key,
        metric,
      ]),
    );

    expect(metrics.four_choice_skipped).toMatchObject({
      cohorts: 1,
      actors: 1,
      events: 1,
    });
    expect(metrics.four_choice_auto_skipped).toMatchObject({
      cohorts: 1,
      actors: 1,
      events: 1,
    });
  });

  test("treats expired handoff followed by app progress as recovered", () => {
    const journeyId = "onbj_22222222-2222-4222-8222-222222222222";
    const events = [
      event("handoff-user", "onboarding_handoff_restore_failed", 0, {
        errorCode: "handoff_expired",
        errorMessage: "handoff_expired",
        metadata: { journey_id: journeyId, error: "handoff_expired" },
        route: "/onboarding/continue",
        surface: "onboarding",
      }),
      event("handoff-user", "home_viewed", 1, {
        route: "/home",
        surface: "home",
      }),
      event("handoff-user", "delivery_opened", 2),
    ];

    const issues = classifyAnalyticsIssues(events);
    const result = buildAdminAnalytics(events);

    expect(issues.recovered).toHaveLength(1);
    expect(issues.actionable).toHaveLength(0);
    expect(result.overview.find((item) => item.key === "needs_attention")).toMatchObject({
      users: 0,
      events: 0,
    });
  });
});

function event(
  actorId: string,
  eventName: string,
  minuteOffset: number,
  options: {
    source?: string;
    errorCode?: string | null;
    errorMessage?: string | null;
    metadata?: Record<string, unknown>;
    inAppBrowser?: boolean;
    sessionId?: string;
    submissionId?: string;
    route?: string;
    surface?: string;
  } = {},
): AdminAnalyticsEvent {
  return {
    event_name: eventName,
    source: options.source ?? "direct",
    anonymous_id: actorId,
    user_id: null,
    session_id: options.sessionId ?? `session-${actorId}`,
    submission_id: options.submissionId ?? null,
    route: options.route ?? (eventName.startsWith("onboarding_") ? "/onboarding" : "/home"),
    surface: options.surface ?? (eventName.startsWith("onboarding_") ? "onboarding" : "home"),
    is_in_app_browser: options.inAppBrowser ?? false,
    is_standalone_pwa: false,
    error_code: options.errorCode ?? null,
    error_message: options.errorMessage ?? null,
    metadata: options.metadata ?? {},
    created_at: new Date(BASE_TIME + minuteOffset * 60_000).toISOString(),
  };
}
