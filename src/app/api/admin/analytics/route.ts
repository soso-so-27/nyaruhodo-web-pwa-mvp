import { NextResponse } from "next/server";

import { requireAdminAccess } from "../../../../lib/adminAccess";
import {
  buildAdminAnalytics,
  buildAnalyticsPeriodRange,
  classifyAnalyticsIssues,
  partitionAnalyticsEventsByAudience,
  readAnalyticsJourneyId,
  readAnalyticsAudience,
  readAnalyticsPeriod,
  type AdminAnalyticsEvent,
} from "../../../../lib/analytics/adminAnalytics";
import {
  applyInternalIdentityFilters,
  isPagedRowsConsistencyError,
  prepareDescendingKeysetPage,
  readPagedRows,
  verifyStableTotalCount,
} from "../../../../lib/analytics/readPagedRows";
import { createSupabaseAdminClient } from "../../../../lib/supabase/admin";

export const dynamic = "force-dynamic";

const EVENT_QUERY_LIMIT = 20000;
const EVENT_QUERY_PAGE_SIZE = 1000;
const DIAGNOSTIC_EVENT_NAMES = [
  "image_load_completed",
  "photo_sw_cache_configured",
  "photo_sw_cache_hit",
] as const;

type InternalIdentityRow = {
  id: string;
  anonymous_id: string | null;
  created_at: string;
};

type AnalyticsEventQueryRow = AdminAnalyticsEvent & {
  id: string;
};

export async function GET(request: Request) {
  const access = await requireAdminAccess(request);

  if (!access.allowed) {
    return NextResponse.json(
      { error: access.error },
      { status: access.status },
    );
  }

  const supabase = createSupabaseAdminClient();

  if (!supabase) {
    return NextResponse.json(
      { error: "admin_config_missing" },
      { status: 503 },
    );
  }

  const url = new URL(request.url);
  const period = readAnalyticsPeriod(url.searchParams.get("period"));
  const audience = readAnalyticsAudience(url.searchParams.get("audience"));
  const generatedAt = new Date();
  const range = buildAnalyticsPeriodRange(period, generatedAt);
  const linkedAdminRead = await readInternalIdentityRows({
    supabase,
    adminUserId: access.user.id,
    snapshotToIso: generatedAt.toISOString(),
  });

  if (linkedAdminRead.error || linkedAdminRead.totalCount === null) {
    return NextResponse.json(
      {
        error: isPagedRowsConsistencyError(linkedAdminRead.error)
          ? "analytics_dataset_changed_retry"
          : "analytics_internal_identity_query_failed",
      },
      { status: isPagedRowsConsistencyError(linkedAdminRead.error) ? 409 : 500 },
    );
  }

  const internalAnonymousIds = new Set(
    (linkedAdminRead.rows ?? [])
      .map((row) => row.anonymous_id)
      .filter((value): value is string => Boolean(value)),
  );
  const requestingAnonymousId = readAnonymousIdHeader(request);
  if (requestingAnonymousId) {
    internalAnonymousIds.add(requestingAnonymousId);
  }

  const diagnosticFilter = `(${DIAGNOSTIC_EVENT_NAMES.map((name) => `"${name}"`).join(",")})`;
  const analyticsRead = await readAnalyticsEvents({
    supabase,
    fromIso: range.from.toISOString(),
    toIso: range.to.toISOString(),
    diagnosticFilter,
  });

  if (analyticsRead.error) {
    return NextResponse.json(
      {
        error: isPagedRowsConsistencyError(analyticsRead.error)
          ? "analytics_dataset_changed_retry"
          : "analytics_query_failed",
      },
      { status: isPagedRowsConsistencyError(analyticsRead.error) ? 409 : 500 },
    );
  }

  const internalIdentityStabilityError = await verifyStableTotalCount({
    expectedTotalCount: linkedAdminRead.totalCount,
    readCount: () =>
      readInternalIdentityCount({
        supabase,
        adminUserId: access.user.id,
        snapshotToIso: generatedAt.toISOString(),
      }),
  });
  if (internalIdentityStabilityError) {
    return NextResponse.json(
      {
        error: isPagedRowsConsistencyError(internalIdentityStabilityError)
          ? "analytics_dataset_changed_retry"
          : "analytics_internal_identity_query_failed",
      },
      {
        status: isPagedRowsConsistencyError(internalIdentityStabilityError)
          ? 409
          : 500,
      },
    );
  }

  const readableEvents = (
    (analyticsRead.rows ?? []) as AdminAnalyticsEvent[]
  ).filter((event) => Boolean(event.event_name));
  const { internalEvents, productEvents } = partitionAnalyticsEventsByAudience(
    readableEvents,
    {
      adminUserId: access.user.id,
      internalAnonymousIds,
    },
  );
  const events = audience === "internal" ? internalEvents : productEvents;
  const summary = buildAdminAnalytics(events, generatedAt);
  const issues = classifyAnalyticsIssues(events);

  return NextResponse.json({
    period,
    audience,
    generatedAt: generatedAt.toISOString(),
    range: {
      from: range.from.toISOString(),
      to: range.to.toISOString(),
    },
    totalEvents: events.length,
    eventLimitReached: analyticsRead.limitReached,
    internalIdentityLimitReached: linkedAdminRead.limitReached,
    diagnosticEventsExcluded: true,
    audienceCounts: {
      productEvents: productEvents.length,
      internalEvents: internalEvents.length,
      internalActors: internalAnonymousIds.size,
    },
    ...summary,
    recentErrors: issues.incidents.actionable
      .slice(0, 30)
      .map((incident) => ({
        ...toSafeEvent(incident.representativeEvent),
        createdAt: incident.latestAt,
        eventName: incident.eventName,
        errorCode: incident.errorCode,
        incidentEvents: incident.events.length,
        incidentFirstAt: incident.firstAt,
      })),
    recentEvents: events.slice(0, 50).map(toSafeEvent),
  });
}

async function readInternalIdentityRows({
  supabase,
  adminUserId,
  snapshotToIso,
}: {
  supabase: NonNullable<ReturnType<typeof createSupabaseAdminClient>>;
  adminUserId: string;
  snapshotToIso: string;
}) {
  return readPagedRows<InternalIdentityRow>({
    limit: EVENT_QUERY_LIMIT,
    pageSize: EVENT_QUERY_PAGE_SIZE,
    probeLimit: true,
    readCount: () =>
      readInternalIdentityCount({
        supabase,
        adminUserId,
        snapshotToIso,
      }),
    readCursor: (row) => ({
      createdAt: row.created_at,
      id: row.id,
    }),
    fetchPage: async ({ cursor, limit }) => {
      const query = applyInternalIdentityFilters(
        supabase
          .from("app_events")
          .select("id, anonymous_id, created_at"),
        { adminUserId, snapshotToIso },
      );

      const { data, error } = await prepareDescendingKeysetPage(
        query,
        cursor,
        limit,
      );

      return { data: (data ?? []) as InternalIdentityRow[], error };
    },
  });
}

function readInternalIdentityCount({
  supabase,
  adminUserId,
  snapshotToIso,
}: {
  supabase: NonNullable<ReturnType<typeof createSupabaseAdminClient>>;
  adminUserId: string;
  snapshotToIso: string;
}) {
  return applyInternalIdentityFilters(
    supabase
      .from("app_events")
      .select("id", { count: "exact", head: true }),
    { adminUserId, snapshotToIso },
  );
}

async function readAnalyticsEvents({
  supabase,
  fromIso,
  toIso,
  diagnosticFilter,
}: {
  supabase: NonNullable<ReturnType<typeof createSupabaseAdminClient>>;
  fromIso: string;
  toIso: string;
  diagnosticFilter: string;
}) {
  return readPagedRows<AnalyticsEventQueryRow>({
    limit: EVENT_QUERY_LIMIT,
    pageSize: EVENT_QUERY_PAGE_SIZE,
    probeLimit: true,
    readCount: () =>
      supabase
        .from("app_events")
        .select("id", { count: "exact", head: true })
        .gte("created_at", fromIso)
        .lt("created_at", toIso)
        .not("event_name", "in", diagnosticFilter),
    readCursor: (row) => ({
      createdAt: row.created_at,
      id: row.id,
    }),
    fetchPage: async ({ cursor, limit }) => {
      const query = supabase
        .from("app_events")
        .select(
          "id, event_name, source, anonymous_id, user_id, session_id, submission_id, route, surface, is_in_app_browser, is_standalone_pwa, error_code, error_message, metadata, created_at",
        )
        .gte("created_at", fromIso)
        .lt("created_at", toIso)
        .not("event_name", "in", diagnosticFilter);

      const { data, error } = await prepareDescendingKeysetPage(
        query,
        cursor,
        limit,
      );

      return { data: (data ?? []) as AnalyticsEventQueryRow[], error };
    },
  });
}

function readAnonymousIdHeader(request: Request) {
  const value = request.headers.get("x-analytics-anonymous-id")?.trim() ?? "";
  return value && value.length <= 128 && /^[a-zA-Z0-9-]+$/.test(value)
    ? value
    : null;
}

function toSafeEvent(event: AdminAnalyticsEvent) {
  return {
    createdAt: event.created_at,
    eventName: event.event_name,
    source: event.source ?? "unknown",
    route: event.route,
    surface: event.surface,
    errorCode: event.error_code,
    errorMessage: event.error_message,
    anonymousId: shortenId(event.anonymous_id),
    userId: shortenId(event.user_id),
    journeyId: shortenId(readAnalyticsJourneyId(event)),
    submissionId: shortenId(event.submission_id),
  };
}

function shortenId(value: string | null) {
  if (!value) {
    return null;
  }

  return value.length <= 10 ? value : `${value.slice(0, 6)}...${value.slice(-4)}`;
}
