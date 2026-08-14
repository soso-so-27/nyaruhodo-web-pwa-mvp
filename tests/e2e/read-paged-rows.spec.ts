import { expect, test } from "@playwright/test";

import {
  applyInternalIdentityFilters,
  buildDescendingKeysetFilter,
  prepareDescendingKeysetPage,
  readPagedRows,
  verifyStableTotalCount,
  type DescendingKeysetCursor,
} from "../../src/lib/analytics/readPagedRows";

type TestRow = {
  id: string;
  created_at: string;
};

test("reads keyset pages and probes exactly one row beyond the reporting limit", async () => {
  const source = makeRows(2001);
  const requests: Array<{
    cursor: DescendingKeysetCursor | null;
    limit: number;
  }> = [];

  const result = await readPagedRows({
    limit: 2000,
    pageSize: 1000,
    probeLimit: true,
    readCount: stableCount(source),
    readCursor,
    fetchPage: async (request) => {
      requests.push(request);
      return {
        data: pageAfter(source, request.cursor, request.limit),
        error: null,
      };
    },
  });

  expect(requests).toEqual([
    { cursor: null, limit: 1000 },
    { cursor: readCursor(source[999]), limit: 1000 },
    { cursor: readCursor(source[1999]), limit: 1 },
  ]);
  expect(result).toMatchObject({
    error: null,
    limitReached: true,
  });
  expect(result.rows).toEqual(source.slice(0, 2000));
});

test("treats exactly-limit rows as complete when the keyset probe is empty", async () => {
  const source = makeRows(2000);

  const result = await readPagedRows({
    limit: 2000,
    pageSize: 1000,
    probeLimit: true,
    readCount: stableCount(source),
    readCursor,
    fetchPage: async ({ cursor, limit }) => ({
      data: pageAfter(source, cursor, limit),
      error: null,
    }),
  });

  expect(result.rows).toEqual(source);
  expect(result.limitReached).toBe(false);
});

test("keeps the original rows unique across a page-boundary insertion and rejects the changed snapshot", async () => {
  const source = makeRows(5);
  const original = [...source];
  const fetchedIds: string[] = [];
  let pageCalls = 0;

  const result = await readPagedRows({
    limit: 20,
    pageSize: 2,
    probeLimit: true,
    readCount: async () => ({ count: source.length, error: null }),
    readCursor,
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

  expect(fetchedIds).toEqual(original.map((row) => row.id));
  expect(new Set(fetchedIds).size).toBe(original.length);
  expect(result).toEqual({
    rows: null,
    error: {
      code: "paged_rows_dataset_changed",
      message: "The row set changed during pagination; retry the read.",
      startCount: 5,
      endCount: 6,
    },
    limitReached: false,
    totalCount: null,
  });
});

test("does not return a partial dataset when a page query fails", async () => {
  const source = makeRows(2000);
  const failure = { code: "query_failed" };

  const result = await readPagedRows({
    limit: 2000,
    pageSize: 1000,
    readCount: stableCount(source),
    readCursor,
    fetchPage: async ({ cursor, limit }) =>
      cursor
        ? { data: null, error: failure }
        : { data: pageAfter(source, cursor, limit), error: null },
  });

  expect(result).toEqual({
    rows: null,
    error: failure,
    limitReached: false,
    totalCount: null,
  });
});

test("rejects a stable-count read when its pages miss a row", async () => {
  const source = makeRows(5);

  const result = await readPagedRows({
    limit: 20,
    pageSize: 3,
    readCount: stableCount(source),
    readCursor,
    fetchPage: async ({ cursor, limit }) => ({
      data: pageAfter(source, cursor, limit).filter(
        (row) => row.id !== source[3].id,
      ),
      error: null,
    }),
  });

  expect(result.rows).toBeNull();
  expect(result.error).toMatchObject({
    code: "paged_rows_count_mismatch",
    startCount: 5,
    endCount: 5,
  });
});

test("builds the PostgREST cursor filter for created_at desc, id desc", () => {
  expect(
    buildDescendingKeysetFilter({
      createdAt: "2026-08-14T12:34:56.789Z",
      id: "00000000-0000-4000-8000-000000000123",
    }),
  ).toBe(
    "created_at.lt.2026-08-14T12:34:56.789Z,and(created_at.eq.2026-08-14T12:34:56.789Z,id.lt.00000000-0000-4000-8000-000000000123)",
  );
});

test("wires the cursor, deterministic orders, and page limit into a query", () => {
  const calls: unknown[][] = [];
  const query = {
    or(filters: string) {
      calls.push(["or", filters]);
      return query;
    },
    order(column: string, options: { ascending: boolean }) {
      calls.push(["order", column, options]);
      return query;
    },
    limit(count: number) {
      calls.push(["limit", count]);
      return query;
    },
  };
  const cursor = {
    createdAt: "2026-08-14T12:34:56.789123Z",
    id: "00000000-0000-4000-8000-000000000123",
  };

  expect(prepareDescendingKeysetPage(query, cursor, 1000)).toBe(query);
  expect(calls).toEqual([
    ["or", buildDescendingKeysetFilter(cursor)],
    ["order", "created_at", { ascending: false }],
    ["order", "id", { ascending: false }],
    ["limit", 1000],
  ]);
});

test("reuses the admin, anonymous-id, and snapshot filters for internal identity counts", () => {
  const calls: unknown[][] = [];
  const query = {
    eq(column: string, value: string) {
      calls.push(["eq", column, value]);
      return query;
    },
    not(column: string, operator: string, value: null) {
      calls.push(["not", column, operator, value]);
      return query;
    },
    lt(column: string, value: string) {
      calls.push(["lt", column, value]);
      return query;
    },
  };

  expect(
    applyInternalIdentityFilters(query, {
      adminUserId: "admin-user",
      snapshotToIso: "2026-08-14T12:34:56.789123Z",
    }),
  ).toBe(query);
  expect(calls).toEqual([
    ["eq", "user_id", "admin-user"],
    ["not", "anonymous_id", "is", null],
    ["lt", "created_at", "2026-08-14T12:34:56.789123Z"],
  ]);
});

test("rejects an internal identity inserted between identity and event reads", async () => {
  const internalRows = makeRows(2);
  const initialRead = await readPagedRows({
    limit: 20,
    pageSize: 2,
    probeLimit: true,
    readCount: stableCount(internalRows),
    readCursor,
    fetchPage: async ({ cursor, limit }) => ({
      data: pageAfter(internalRows, cursor, limit),
      error: null,
    }),
  });
  if (initialRead.error || initialRead.totalCount === null) {
    throw initialRead.error ?? new Error("stable count was unavailable");
  }

  const eventRows = makeRows(1);
  const eventRead = await readPagedRows({
    limit: 20,
    pageSize: 2,
    readCount: stableCount(eventRows),
    readCursor,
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
  expect(eventRead.error).toBeNull();

  const error = await verifyStableTotalCount({
    expectedTotalCount: initialRead.totalCount,
    readCount: stableCount(internalRows),
  });

  expect(error).toEqual({
    code: "paged_rows_dataset_changed",
    message:
      "The row set changed between related dataset reads; retry the read.",
    startCount: 2,
    endCount: 3,
  });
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

  const result = await readPagedRows({
    limit: 10,
    pageSize: 1,
    readCount: stableCount(source),
    readCursor,
    fetchPage: async ({ cursor, limit }) => ({
      data: pageAfter(source, cursor, limit),
      error: null,
    }),
  });

  expect(result).toEqual({
    rows: source,
    error: null,
    limitReached: false,
    totalCount: 2,
  });
});

function makeRows(count: number): TestRow[] {
  const newest = Date.parse("2026-08-14T12:00:00.000Z");

  return Array.from({ length: count }, (_, index) => ({
    id: `row-${String(count - index).padStart(5, "0")}`,
    created_at: new Date(newest - index * 1000).toISOString(),
  }));
}

function stableCount(source: TestRow[]) {
  return async () => ({ count: source.length, error: null });
}

function readCursor(row: TestRow): DescendingKeysetCursor {
  return { createdAt: row.created_at, id: row.id };
}

function pageAfter(
  source: TestRow[],
  cursor: DescendingKeysetCursor | null,
  limit: number,
) {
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
