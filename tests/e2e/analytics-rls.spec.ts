import { expect, test } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import fs from "node:fs";
import path from "node:path";
import {
  prepareDescendingKeysetPage,
  readPagedRows,
  type DescendingKeysetCursor,
} from "../../src/lib/analytics/readPagedRows";

const ANALYTICS_TABLES = [
  "product_analytics_events",
  "app_events",
] as const;

type AnalyticsTable = (typeof ANALYTICS_TABLES)[number];

type ScenarioIds = {
  anonNull: string;
  anonOther: string;
  authNull: string;
  authOwn: string;
  authOther: string;
  duplicateAllowed: string;
};

type TestUser = {
  email: string;
  id: string;
  password: string;
};

type AppEventKeysetRow = {
  created_at: string;
  id: string;
};

const localSupabase = readLocalSupabaseConfig();
const requireLocalSupabase = process.env.PLAYWRIGHT_REQUIRE_LOCAL_SUPABASE === "1";

if (requireLocalSupabase && !localSupabase) {
  throw new Error(
    "analytics RLS E2E requires loopback Supabase URL, anon key, and service-role key",
  );
}

test.describe("analytics event RLS", () => {
  test.setTimeout(60_000);

  test.skip(
    !localSupabase,
    "Loopback Supabase URL, anon key, and service role key are required.",
  );

  test("keeps both event sinks insert-only and scopes user_id", async () => {
    const config = localSupabase!;
    const adminSupabase = createSupabaseClient(
      config.url,
      config.serviceRoleKey,
    );
    const anonSupabase = createSupabaseClient(config.url, config.anonKey);
    const authenticatedSupabase = createSupabaseClient(
      config.url,
      config.anonKey,
    );
    const runId = crypto.randomUUID();
    const createdUserIds: string[] = [];
    const scenarioIdsByTable = new Map<AnalyticsTable, ScenarioIds>();

    try {
      const ownUser = await createTestUser(adminSupabase, runId, "own");
      createdUserIds.push(ownUser.id);
      const otherUser = await createTestUser(adminSupabase, runId, "other");
      createdUserIds.push(otherUser.id);

      const { data: signedIn, error: signInError } =
        await authenticatedSupabase.auth.signInWithPassword({
          email: ownUser.email,
          password: ownUser.password,
        });
      expect(signInError).toBeNull();
      expect(signedIn.user?.id).toBe(ownUser.id);

      for (const table of ANALYTICS_TABLES) {
        const ids = createScenarioIds();
        scenarioIdsByTable.set(table, ids);

        await expectInsertSuccess(
          anonSupabase,
          table,
          buildEventRow(table, ids.anonNull, null, runId, "anon-null"),
        );
        await expectInsertPrimaryKeyConflict(
          anonSupabase,
          table,
          buildEventRow(
            table,
            ids.anonNull,
            null,
            runId,
            "anon-null-duplicate",
          ),
        );
        await expectInsertRlsViolation(
          anonSupabase,
          table,
          buildEventRow(
            table,
            ids.anonOther,
            otherUser.id,
            runId,
            "anon-other",
          ),
        );
        await expectInsertSuccess(
          authenticatedSupabase,
          table,
          buildEventRow(table, ids.authNull, null, runId, "auth-null"),
        );
        await expectInsertSuccess(
          authenticatedSupabase,
          table,
          buildEventRow(
            table,
            ids.authOwn,
            ownUser.id,
            runId,
            "auth-own",
          ),
        );
        await expectInsertRlsViolation(
          authenticatedSupabase,
          table,
          buildEventRow(
            table,
            ids.authOther,
            otherUser.id,
            runId,
            "auth-other",
          ),
        );

        const duplicateRow = buildEventRow(
          table,
          ids.duplicateAllowed,
          ownUser.id,
          runId,
          "duplicate-first",
        );
        await expectInsertSuccess(authenticatedSupabase, table, duplicateRow);
        await expectInsertPrimaryKeyConflict(
          authenticatedSupabase,
          table,
          buildEventRow(
            table,
            ids.duplicateAllowed,
            ownUser.id,
            runId,
            "duplicate-second",
          ),
        );
        await expectInsertRlsViolation(
          anonSupabase,
          table,
          buildEventRow(
            table,
            ids.duplicateAllowed,
            otherUser.id,
            runId,
            "forged-existing-id",
          ),
        );

        const existingIds = [
          ids.anonNull,
          ids.authNull,
          ids.authOwn,
          ids.duplicateAllowed,
        ];
        await expectBrowserCannotRead(anonSupabase, table, existingIds);
        await expectBrowserCannotRead(
          authenticatedSupabase,
          table,
          existingIds,
        );
        await expectBrowserCannotMutate(
          anonSupabase,
          adminSupabase,
          table,
          ids.anonNull,
        );
        await expectBrowserCannotMutate(
          authenticatedSupabase,
          adminSupabase,
          table,
          ids.authOwn,
        );

        await expectExactServiceRoleRows(
          adminSupabase,
          table,
          ids,
          ownUser.id,
        );
      }
    } finally {
      for (const [table, ids] of scenarioIdsByTable) {
        const { error } = await adminSupabase
          .from(table)
          .delete()
          .in("id", Object.values(ids));
        expect.soft(error).toBeNull();
      }

      for (const userId of createdUserIds.reverse()) {
        const { error } = await adminSupabase.auth.admin.deleteUser(userId);
        expect.soft(error).toBeNull();
      }
    }
  });

  test("reads app_events through the real descending keyset query without losing microseconds", async () => {
    const config = localSupabase!;
    const adminSupabase = createSupabaseClient(
      config.url,
      config.serviceRoleKey,
    );
    const runId = crypto.randomUUID();
    const anonymousId = `e2e-analytics-keyset-${runId}`;
    const eventName = `e2e_analytics_keyset_${runId}`;
    const idBase = crypto.randomUUID().slice(0, -1);
    const ids = {
      newest: `${idBase}1`,
      tiedHigher: `${idBase}3`,
      tiedLower: `${idBase}2`,
      oldest: `${idBase}4`,
    };
    const controlledIds = Object.values(ids);
    // UUID order intentionally opposes timestamp order, while the tied rows
    // force the `created_at.eq + id.lt` arm of the PostgREST `.or(...)` cursor.
    const controlledRows = [
      {
        id: ids.newest,
        created_at: "2026-08-14T01:23:45.123900+00:00",
      },
      {
        id: ids.tiedHigher,
        created_at: "2026-08-14T01:23:45.123500+00:00",
      },
      {
        id: ids.tiedLower,
        created_at: "2026-08-14T01:23:45.123500+00:00",
      },
      {
        id: ids.oldest,
        created_at: "2026-08-14T01:23:45.123100+00:00",
      },
    ];
    const expectedIds = [
      ids.newest,
      ids.tiedHigher,
      ids.tiedLower,
      ids.oldest,
    ];

    const readCount = async () => {
      const { count, error } = await adminSupabase
        .from("app_events")
        .select("id", { count: "exact", head: true })
        .eq("event_name", eventName)
        .eq("anonymous_id", anonymousId)
        .in("id", controlledIds);
      return { count, error };
    };
    const fetchPage = async ({
      cursor,
      limit,
    }: {
      cursor: DescendingKeysetCursor | null;
      limit: number;
    }) => {
      const query = adminSupabase
        .from("app_events")
        .select("id, created_at")
        .eq("event_name", eventName)
        .eq("anonymous_id", anonymousId)
        .in("id", controlledIds);
      const { data, error } = await prepareDescendingKeysetPage(
        query,
        cursor,
        limit,
      );
      return { data: data as AppEventKeysetRow[] | null, error };
    };

    try {
      const { error: insertError } = await adminSupabase
        .from("app_events")
        .insert(
          controlledRows.map((row) => ({
            ...row,
            anonymous_id: anonymousId,
            event_name: eventName,
            metadata: { scenario: "descending-keyset-db-integration" },
            route: "/e2e/analytics-keyset",
            session_id: anonymousId,
            source: "unknown",
          })),
        );
      expect(insertError).toBeNull();

      const fullRead = await readPagedRows<AppEventKeysetRow>({
        limit: controlledRows.length,
        pageSize: 1,
        probeLimit: true,
        readCount,
        readCursor: (row) => ({ createdAt: row.created_at, id: row.id }),
        fetchPage,
      });

      expect(fullRead.error).toBeNull();
      expect(fullRead.totalCount).toBe(controlledRows.length);
      expect(fullRead.limitReached).toBe(false);
      expect(fullRead.rows?.map((row) => row.id)).toEqual(expectedIds);
      expect(
        new Set(fullRead.rows?.map((row) => row.created_at)).size,
      ).toBe(3);
      expect(
        new Set(fullRead.rows?.map((row) => Date.parse(row.created_at))).size,
      ).toBe(1);

      const limitedRead = await readPagedRows<AppEventKeysetRow>({
        limit: 3,
        pageSize: 1,
        probeLimit: true,
        readCount,
        readCursor: (row) => ({ createdAt: row.created_at, id: row.id }),
        fetchPage,
      });

      expect(limitedRead.error).toBeNull();
      expect(limitedRead.totalCount).toBe(controlledRows.length);
      expect(limitedRead.limitReached).toBe(true);
      expect(limitedRead.rows?.map((row) => row.id)).toEqual(
        expectedIds.slice(0, 3),
      );
    } finally {
      const { error: cleanupError } = await adminSupabase
        .from("app_events")
        .delete()
        .eq("event_name", eventName)
        .eq("anonymous_id", anonymousId)
        .in("id", controlledIds);
      expect.soft(cleanupError).toBeNull();
      const cleanupCount = await readCount();
      expect.soft(cleanupCount.error).toBeNull();
      expect.soft(cleanupCount.count).toBe(0);
    }
  });
});

async function expectInsertSuccess(
  supabase: SupabaseClient,
  table: AnalyticsTable,
  row: Record<string, unknown>,
) {
  const { error } = await supabase.from(table).insert(row);
  expect(error).toBeNull();
}

async function expectInsertRlsViolation(
  supabase: SupabaseClient,
  table: AnalyticsTable,
  row: Record<string, unknown>,
) {
  const { error } = await supabase.from(table).insert(row);
  expect(error?.code).toBe("42501");
}

async function expectInsertPrimaryKeyConflict(
  supabase: SupabaseClient,
  table: AnalyticsTable,
  row: Record<string, unknown>,
) {
  const { error } = await supabase.from(table).insert(row);
  expect(error?.code).toBe("23505");
  expect(error?.message).toContain(`${table}_pkey`);
}

async function expectBrowserCannotRead(
  supabase: SupabaseClient,
  table: AnalyticsTable,
  ids: string[],
) {
  const { data, error } = await supabase
    .from(table)
    .select("id")
    .in("id", ids);

  expect(error?.code).toBe("42501");
  expect(data).toBeNull();
}

async function expectBrowserCannotMutate(
  supabase: SupabaseClient,
  adminSupabase: SupabaseClient,
  table: AnalyticsTable,
  id: string,
) {
  const updatePayload =
    table === "product_analytics_events"
      ? { name: "e2e_analytics_rls_mutation_blocked" }
      : { event_name: "e2e_analytics_rls_mutation_blocked" };
  const { error: updateError } = await supabase
    .from(table)
    .update(updatePayload)
    .eq("id", id);
  expect(updateError).toBeTruthy();

  const { error: deleteError } = await supabase.from(table).delete().eq("id", id);
  expect(deleteError).toBeTruthy();

  const { data, error } = await adminSupabase
    .from(table)
    .select(table === "product_analytics_events" ? "id, name" : "id, event_name")
    .eq("id", id)
    .single();
  expect(error).toBeNull();
  expect(data?.id).toBe(id);
  expect(JSON.stringify(data)).not.toContain("mutation_blocked");
}

async function expectExactServiceRoleRows(
  adminSupabase: SupabaseClient,
  table: AnalyticsTable,
  ids: ScenarioIds,
  ownUserId: string,
) {
  const { data, error } = await adminSupabase
    .from(table)
    .select("id, user_id")
    .in("id", Object.values(ids))
    .order("id", { ascending: true });
  expect(error).toBeNull();

  const expectedRows = [
    { id: ids.anonNull, user_id: null },
    { id: ids.authNull, user_id: null },
    { id: ids.authOwn, user_id: ownUserId },
    { id: ids.duplicateAllowed, user_id: ownUserId },
  ].sort((left, right) => left.id.localeCompare(right.id));
  expect(data).toEqual(expectedRows);

  const { count, error: countError } = await adminSupabase
    .from(table)
    .select("id", { count: "exact", head: true })
    .eq("id", ids.duplicateAllowed);
  expect(countError).toBeNull();
  expect(count).toBe(1);
}

async function createTestUser(
  adminSupabase: SupabaseClient,
  runId: string,
  label: string,
): Promise<TestUser> {
  const email = `analytics-rls-${label}-${runId}@example.com`;
  const password = `Analytics-${crypto.randomUUID()}-Aa1!`;
  const { data, error } = await adminSupabase.auth.admin.createUser({
    email,
    email_confirm: true,
    password,
  });
  expect(error).toBeNull();
  expect(data.user?.id).toBeTruthy();

  return {
    email,
    id: data.user!.id,
    password,
  };
}

function createScenarioIds(): ScenarioIds {
  return {
    anonNull: crypto.randomUUID(),
    anonOther: crypto.randomUUID(),
    authNull: crypto.randomUUID(),
    authOwn: crypto.randomUUID(),
    authOther: crypto.randomUUID(),
    duplicateAllowed: crypto.randomUUID(),
  };
}

function buildEventRow(
  table: AnalyticsTable,
  id: string,
  userId: string | null,
  runId: string,
  scenario: string,
) {
  const common = {
    id,
    anonymous_id: `e2e-analytics-rls-${runId}`,
    session_id: `e2e-analytics-rls-${runId}`,
    source: "unknown",
    user_id: userId,
  };

  if (table === "product_analytics_events") {
    return {
      ...common,
      name: "e2e_analytics_rls_probe",
      properties: { scenario },
      route: "/e2e/analytics-rls",
    };
  }

  return {
    ...common,
    event_name: "e2e_analytics_rls_probe",
    metadata: { scenario },
    route: "/e2e/analytics-rls",
  };
}

function createSupabaseClient(url: string, key: string) {
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

function readLocalSupabaseConfig() {
  const env = readLocalEnv();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceRoleKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY;

  if (url && !isLoopbackUrl(url)) {
    throw new Error(
      "analytics DB E2E refuses a non-loopback or invalid Supabase URL",
    );
  }

  if (!url || !anonKey || !serviceRoleKey) {
    return null;
  }

  return { anonKey, serviceRoleKey, url };
}

function readLocalEnv() {
  const envPath = path.join(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) {
    return {} as Record<string, string>;
  }

  return Object.fromEntries(
    fs
      .readFileSync(envPath, "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#") && line.includes("="))
      .map((line) => {
        const separator = line.indexOf("=");
        const key = line.slice(0, separator).trim();
        const value = line
          .slice(separator + 1)
          .trim()
          .replace(/^['"]|['"]$/g, "");
        return [key, value];
      }),
  );
}

function isLoopbackUrl(value: string) {
  try {
    const hostname = new URL(value).hostname;
    return (
      hostname === "127.0.0.1" ||
      hostname === "localhost" ||
      hostname === "[::1]"
    );
  } catch {
    return false;
  }
}
