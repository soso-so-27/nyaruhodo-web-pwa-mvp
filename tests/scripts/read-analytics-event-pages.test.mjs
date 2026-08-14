import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import {
  applyInternalIdentityFilters,
  buildDescendingKeysetFilter,
  prepareDescendingKeysetPage,
  readAnalyticsEventPages,
  SUPABASE_REST_PAGE_SIZE,
  verifyStableTotalCount,
} from "../../scripts/lib/read-analytics-event-pages.mjs";

test("reads every analytics row across descending keyset pages", async () => {
  const source = makeRows(2501);
  const requests = [];

  const result = await readAnalyticsEventPages({
    limit: 20000,
    readCount: stableCount(source),
    fetchPage: async (request) => {
      requests.push(request);
      return {
        data: pageAfter(source, request.cursor, request.limit),
        error: null,
      };
    },
  });

  assert.equal(SUPABASE_REST_PAGE_SIZE, 1000);
  assert.deepEqual(requests, [
    { cursor: null, limit: 1000 },
    { cursor: readCursor(source[999]), limit: 1000 },
    { cursor: readCursor(source[1999]), limit: 1000 },
  ]);
  assert.equal(result.error, null);
  assert.equal(result.limitReached, false);
  assert.deepEqual(result.data, source);
});

test("never reads beyond the analytics query limit", async () => {
  const source = makeRows(4000);
  const requests = [];

  const result = await readAnalyticsEventPages({
    limit: 2500,
    readCount: stableCount(source),
    fetchPage: async (request) => {
      requests.push(request);
      return {
        data: pageAfter(source, request.cursor, request.limit),
        error: null,
      };
    },
  });

  assert.deepEqual(requests, [
    { cursor: null, limit: 1000 },
    { cursor: readCursor(source[999]), limit: 1000 },
    { cursor: readCursor(source[1999]), limit: 500 },
  ]);
  assert.equal(result.data?.length, 2500);
  assert.equal(result.limitReached, false);
  assert.deepEqual(result.data?.at(-1), source[2499]);
});

test("probes one extra row before reporting a truncated result", async () => {
  const source = makeRows(2501);
  const requests = [];

  const result = await readAnalyticsEventPages({
    limit: 2500,
    probeLimit: true,
    readCount: stableCount(source),
    fetchPage: async (request) => {
      requests.push(request);
      return {
        data: pageAfter(source, request.cursor, request.limit),
        error: null,
      };
    },
  });

  assert.deepEqual(requests, [
    { cursor: null, limit: 1000 },
    { cursor: readCursor(source[999]), limit: 1000 },
    { cursor: readCursor(source[1999]), limit: 500 },
    { cursor: readCursor(source[2499]), limit: 1 },
  ]);
  assert.equal(result.data?.length, 2500);
  assert.equal(result.limitReached, true);
});

test("does not mark an exact-limit result as truncated without an extra row", async () => {
  const source = makeRows(2500);

  const result = await readAnalyticsEventPages({
    limit: 2500,
    probeLimit: true,
    readCount: stableCount(source),
    fetchPage: async ({ cursor, limit }) => ({
      data: pageAfter(source, cursor, limit),
      error: null,
    }),
  });

  assert.equal(result.data?.length, 2500);
  assert.equal(result.limitReached, false);
});

test("keeps original rows unique across a page-boundary insertion and rejects the changed snapshot", async () => {
  const source = makeRows(5);
  const original = [...source];
  const fetchedIds = [];
  let pageCalls = 0;

  const result = await readAnalyticsEventPages({
    limit: 20,
    pageSize: 2,
    probeLimit: true,
    readCount: async () => ({ count: source.length, error: null }),
    fetchPage: async ({ cursor, limit }) => {
      const page = pageAfter(source, cursor, limit);
      fetchedIds.push(...page.map((row) => row.id));
      pageCalls += 1;
      if (pageCalls === 1) {
        source.unshift({
          id: "inserted-newest",
          created_at: "2026-08-15T00:00:00.000Z",
        });
      }
      return { data: page, error: null };
    },
  });

  assert.deepEqual(fetchedIds, original.map((row) => row.id));
  assert.equal(new Set(fetchedIds).size, original.length);
  assert.equal(result.data, null);
  assert.deepEqual(result.error, {
    code: "paged_rows_dataset_changed",
    message: "The row set changed during pagination; retry the read.",
    startCount: 5,
    endCount: 6,
  });
  assert.equal(result.limitReached, false);
});

test("stops paging and returns the Supabase error without partial rows", async () => {
  const source = makeRows(5000);
  const expectedError = { code: "query_failed" };

  const result = await readAnalyticsEventPages({
    limit: 5000,
    readCount: stableCount(source),
    fetchPage: async ({ cursor, limit }) =>
      cursor
        ? { data: null, error: expectedError }
        : { data: pageAfter(source, cursor, limit), error: null },
  });

  assert.equal(result.data, null);
  assert.equal(result.error, expectedError);
  assert.equal(result.limitReached, false);
});

test("builds the same PostgREST keyset filter used by the CLI query", () => {
  assert.equal(
    buildDescendingKeysetFilter({
      createdAt: "2026-08-14T12:34:56.789123Z",
      id: "00000000-0000-4000-8000-000000000123",
    }),
    "created_at.lt.2026-08-14T12:34:56.789123Z,and(created_at.eq.2026-08-14T12:34:56.789123Z,id.lt.00000000-0000-4000-8000-000000000123)",
  );
});

test("wires the cursor, deterministic orders, and page limit into the CLI query", () => {
  const calls = [];
  const query = {
    or(filters) {
      calls.push(["or", filters]);
      return query;
    },
    order(column, options) {
      calls.push(["order", column, options]);
      return query;
    },
    limit(count) {
      calls.push(["limit", count]);
      return query;
    },
  };
  const cursor = {
    createdAt: "2026-08-14T12:34:56.789123Z",
    id: "00000000-0000-4000-8000-000000000123",
  };

  assert.equal(prepareDescendingKeysetPage(query, cursor, 1000), query);
  assert.deepEqual(calls, [
    [
      "or",
      "created_at.lt.2026-08-14T12:34:56.789123Z,and(created_at.eq.2026-08-14T12:34:56.789123Z,id.lt.00000000-0000-4000-8000-000000000123)",
    ],
    ["order", "created_at", { ascending: false }],
    ["order", "id", { ascending: false }],
    ["limit", 1000],
  ]);
});

test("reuses the admin, anonymous-id, and snapshot filters for CLI identity counts", () => {
  const calls = [];
  const query = {
    eq(column, value) {
      calls.push(["eq", column, value]);
      return query;
    },
    not(column, operator, value) {
      calls.push(["not", column, operator, value]);
      return query;
    },
    lt(column, value) {
      calls.push(["lt", column, value]);
      return query;
    },
  };

  assert.equal(
    applyInternalIdentityFilters(query, {
      adminUserId: "admin-user",
      snapshotToIso: "2026-08-14T12:34:56.789123Z",
    }),
    query,
  );
  assert.deepEqual(calls, [
    ["eq", "user_id", "admin-user"],
    ["not", "anonymous_id", "is", null],
    ["lt", "created_at", "2026-08-14T12:34:56.789123Z"],
  ]);
});

test("rejects an internal identity inserted between identity and event reads", async () => {
  const internalRows = makeRows(2);
  const initialRead = await readAnalyticsEventPages({
    limit: 20,
    pageSize: 2,
    probeLimit: true,
    readCount: stableCount(internalRows),
    fetchPage: async ({ cursor, limit }) => ({
      data: pageAfter(internalRows, cursor, limit),
      error: null,
    }),
  });
  assert.equal(initialRead.error, null);

  const eventRows = makeRows(1);
  const eventRead = await readAnalyticsEventPages({
    limit: 20,
    pageSize: 2,
    readCount: stableCount(eventRows),
    fetchPage: async ({ cursor, limit }) => {
      if (!cursor) {
        internalRows.push({
          id: "historical-admin-row",
          created_at: "2026-08-13T12:00:00.000000Z",
        });
      }
      return { data: pageAfter(eventRows, cursor, limit), error: null };
    },
  });
  assert.equal(eventRead.error, null);

  const error = await verifyStableTotalCount({
    expectedTotalCount: initialRead.totalCount,
    readCount: stableCount(internalRows),
  });

  assert.deepEqual(error, {
    code: "paged_rows_dataset_changed",
    message:
      "The row set changed between related dataset reads; retry the read.",
    startCount: 2,
    endCount: 3,
  });
});

test("keeps the API final identity recount wired after events and before any partial response", () => {
  const source = fs.readFileSync(
    new URL("../../src/app/api/admin/analytics/route.ts", import.meta.url),
    "utf8",
  );
  const eventRead = markerIndex(
    source,
    "const analyticsRead = await readAnalyticsEvents({",
    "API event read",
  );
  const finalRecount = markerIndex(
    source,
    "const internalIdentityStabilityError = await verifyStableTotalCount({",
    "API final internal identity recount",
  );
  const recountGuard = markerIndex(
    source,
    "if (internalIdentityStabilityError) {",
    "API recount error guard",
  );
  const partialResponseWork = markerIndex(
    source,
    "const readableEvents = (",
    "API response aggregation",
  );

  assert.ok(eventRead < finalRecount);
  assert.ok(finalRecount < recountGuard);
  assert.ok(recountGuard < partialResponseWork);

  const recountSource = source.slice(finalRecount, recountGuard);
  assert.match(
    recountSource,
    /expectedTotalCount: linkedAdminRead\.totalCount/,
  );
  assert.match(recountSource, /readInternalIdentityCount\(\{/);

  const guardSource = source.slice(recountGuard, partialResponseWork);
  assert.match(guardSource, /return NextResponse\.json\(/);
  assert.match(guardSource, /"analytics_dataset_changed_retry"/);
  assert.match(
    guardSource,
    /status: isPagedRowsConsistencyError\(internalIdentityStabilityError\)[\s\S]*?\? 409/,
  );
});

test("keeps the CLI final identity recount wired before analytics output", () => {
  const source = fs.readFileSync(
    new URL("../../scripts/read-production-analytics.mjs", import.meta.url),
    "utf8",
  );
  const eventRead = markerIndex(
    source,
    "} = await readEvents(supabase, range);",
    "CLI event read",
  );
  const finalRecount = markerIndex(
    source,
    "const internalIdentityStabilityError = await verifyStableTotalCount({",
    "CLI final internal identity recount",
  );
  const recountGuard = markerIndex(
    source,
    "if (internalIdentityStabilityError) {",
    "CLI recount error guard",
  );
  const partialOutputWork = markerIndex(
    source,
    "const { internalEvents, productEvents } = partitionAnalyticsEventsByAudience(",
    "CLI aggregation",
  );
  const outputWrite = markerIndex(
    source,
    "if (args.output) {",
    "CLI output",
  );

  assert.ok(eventRead < finalRecount);
  assert.ok(finalRecount < recountGuard);
  assert.ok(recountGuard < partialOutputWork);
  assert.ok(partialOutputWork < outputWrite);

  const recountSource = source.slice(finalRecount, recountGuard);
  assert.match(recountSource, /expectedTotalCount: internalIdentityTotalCount/);
  assert.match(recountSource, /readInternalIdentityCount\(/);

  const guardSource = source.slice(recountGuard, partialOutputWork);
  assert.match(guardSource, /fail\(/);
  assert.match(guardSource, /internal identity consistency check failed/);
  const failImplementation = source.slice(
    markerIndex(source, "function fail(message) {", "CLI fail implementation"),
  );
  assert.match(failImplementation, /process\.exit\(1\)/);
});

test("keeps both API datasets on keyset paging with separate completeness flags", () => {
  const source = fs.readFileSync(
    new URL("../../src/app/api/admin/analytics/route.ts", import.meta.url),
    "utf8",
  );
  const internalReader = sectionBetween(
    source,
    "async function readInternalIdentityRows({",
    "function readInternalIdentityCount({",
    "API internal identity reader",
  );
  const eventReader = sectionBetween(
    source,
    "async function readAnalyticsEvents({",
    "function readAnonymousIdHeader(request: Request)",
    "API event reader",
  );
  const successResponse = sectionBetween(
    source,
    "    totalEvents: events.length,",
    "async function readInternalIdentityRows({",
    "API success response",
  );

  assert.match(internalReader, /return readPagedRows<InternalIdentityRow>\(\{/);
  assert.match(internalReader, /probeLimit: true/);
  assert.match(
    internalReader,
    /readCursor: \(row\) => \(\{\s*createdAt: row\.created_at,\s*id: row\.id,\s*\}\)/,
  );
  assert.match(
    internalReader,
    /const \{ data, error \} = await prepareDescendingKeysetPage\(\s*query,\s*cursor,\s*limit,\s*\);[\s\S]*?return \{ data: \(data \?\? \[\]\) as InternalIdentityRow\[\], error \};/,
  );
  assert.match(eventReader, /return readPagedRows<AnalyticsEventQueryRow>\(\{/);
  assert.match(eventReader, /probeLimit: true/);
  assert.match(
    eventReader,
    /readCursor: \(row\) => \(\{\s*createdAt: row\.created_at,\s*id: row\.id,\s*\}\)/,
  );
  assert.match(
    eventReader,
    /const \{ data, error \} = await prepareDescendingKeysetPage\(\s*query,\s*cursor,\s*limit,\s*\);[\s\S]*?return \{ data: \(data \?\? \[\]\) as AnalyticsEventQueryRow\[\], error \};/,
  );
  assert.match(
    successResponse,
    /eventLimitReached: analyticsRead\.limitReached/,
  );
  assert.match(
    successResponse,
    /internalIdentityLimitReached: linkedAdminRead\.limitReached/,
  );
});

test("keeps both CLI datasets on keyset paging and fetch.complete as their AND", () => {
  const source = fs.readFileSync(
    new URL("../../scripts/read-production-analytics.mjs", import.meta.url),
    "utf8",
  );
  const internalReader = sectionBetween(
    source,
    "async function readInternalAnonymousIds(client, adminUserId, generatedAt) {",
    "function readInternalIdentityCount(client, adminUserId, snapshotToIso) {",
    "CLI internal identity reader",
  );
  const eventReader = sectionBetween(
    source,
    "async function readEvents(client, range) {",
    "function toSafeEvent(event) {",
    "CLI event reader",
  );
  const fetchContract = sectionBetween(
    source,
    "  fetch: {",
    "  audienceCounts: {",
    "CLI fetch completeness",
  );

  assert.match(internalReader, /await readAnalyticsEventPages\(\{/);
  assert.match(internalReader, /probeLimit: true/);
  assert.match(
    internalReader,
    /return prepareDescendingKeysetPage\(query, cursor, limit\);/,
  );
  assert.match(eventReader, /readAnalyticsEventPages\(\{/);
  assert.match(eventReader, /probeLimit: true/);
  assert.match(
    eventReader,
    /return prepareDescendingKeysetPage\(query, cursor, limit\);/,
  );
  assert.match(
    fetchContract,
    /complete: !eventLimitReached && !internalIdentityLimitReached/,
  );
  assert.match(fetchContract, /eventRowsComplete: !eventLimitReached/);
  assert.match(
    fetchContract,
    /internalIdentityRowsComplete: !internalIdentityLimitReached/,
  );
});

test("preserves Postgres microsecond ordering inside the same millisecond", async () => {
  const source = [
    {
      id: "aaa-newer-id-sorts-first-only-by-time",
      created_at: "2026-08-14T12:00:00.000999Z",
    },
    {
      id: "zzz-older-id-would-fail-millisecond-comparison",
      created_at: "2026-08-14T12:00:00.000001Z",
    },
  ];

  const result = await readAnalyticsEventPages({
    limit: 10,
    pageSize: 1,
    readCount: stableCount(source),
    fetchPage: async ({ cursor, limit }) => ({
      data: pageAfter(source, cursor, limit),
      error: null,
    }),
  });

  assert.deepEqual(result, {
    data: source,
    error: null,
    limitReached: false,
    totalCount: 2,
  });
});

function makeRows(count) {
  const newest = Date.parse("2026-08-14T12:00:00.000Z");

  return Array.from({ length: count }, (_, index) => ({
    id: `row-${String(count - index).padStart(5, "0")}`,
    created_at: new Date(newest - index * 1000).toISOString(),
  }));
}

function stableCount(source) {
  return async () => ({ count: source.length, error: null });
}

function readCursor(row) {
  return { createdAt: row.created_at, id: row.id };
}

function pageAfter(source, cursor, limit) {
  const cursorIndex = cursor
    ? source.findIndex(
        (row) =>
          row.id === cursor.id && row.created_at === cursor.createdAt,
      )
    : -1;
  if (cursor && cursorIndex < 0) {
    throw new Error("fixture cursor was not found in the ordered source");
  }

  return source.slice(cursorIndex + 1, cursorIndex + 1 + limit);
}

function markerIndex(source, marker, label) {
  const index = source.indexOf(marker);
  assert.notEqual(index, -1, `${label} marker is missing`);
  return index;
}

function sectionBetween(source, startMarker, endMarker, label) {
  const start = markerIndex(source, startMarker, `${label} start`);
  const end = markerIndex(source, endMarker, `${label} end`);
  assert.ok(start < end, `${label} markers are out of order`);
  return source.slice(start, end);
}
