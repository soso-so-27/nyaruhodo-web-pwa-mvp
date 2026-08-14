export type DescendingKeysetCursor = {
  createdAt: string;
  id: string;
};

export type PagedRowsConsistencyError = {
  code:
    | "paged_rows_count_unavailable"
    | "paged_rows_dataset_changed"
    | "paged_rows_count_mismatch"
    | "paged_rows_invalid_order";
  message: string;
  startCount: number | null;
  endCount: number | null;
};

export type PagedRowsResult<Row, QueryError> =
  | {
      rows: Row[];
      error: null;
      limitReached: boolean;
      totalCount: number;
    }
  | {
      rows: null;
      error: QueryError | PagedRowsConsistencyError;
      limitReached: false;
      totalCount: null;
    };

export function buildDescendingKeysetFilter(
  cursor: DescendingKeysetCursor,
) {
  return [
    `created_at.lt.${cursor.createdAt}`,
    `and(created_at.eq.${cursor.createdAt},id.lt.${cursor.id})`,
  ].join(",");
}

type DescendingKeysetPageQuery<Query> = {
  or: (filters: string) => Query;
  order: (column: string, options: { ascending: boolean }) => Query;
  limit: (count: number) => Query;
};

export function prepareDescendingKeysetPage<Query>(
  query: Query,
  cursor: DescendingKeysetCursor | null,
  limit: number,
) {
  const fluentQuery = query as Query & DescendingKeysetPageQuery<Query>;
  const filtered = cursor
    ? fluentQuery.or(buildDescendingKeysetFilter(cursor))
    : query;
  const orderedByCreatedAt = (
    filtered as Query & DescendingKeysetPageQuery<Query>
  ).order("created_at", { ascending: false });
  const orderedById = (
    orderedByCreatedAt as Query & DescendingKeysetPageQuery<Query>
  ).order("id", { ascending: false });

  return (orderedById as Query & DescendingKeysetPageQuery<Query>).limit(limit);
}

type InternalIdentityFilterQuery<Query> = {
  eq: (column: string, value: string) => Query;
  not: (column: string, operator: string, value: null) => Query;
  lt: (column: string, value: string) => Query;
};

export function applyInternalIdentityFilters<Query>(
  query: Query,
  {
    adminUserId,
    snapshotToIso,
  }: {
    adminUserId: string;
    snapshotToIso: string;
  },
) {
  const byAdmin = (
    query as Query & InternalIdentityFilterQuery<Query>
  ).eq("user_id", adminUserId);
  const withAnonymousId = (
    byAdmin as Query & InternalIdentityFilterQuery<Query>
  ).not("anonymous_id", "is", null);

  return (
    withAnonymousId as Query & InternalIdentityFilterQuery<Query>
  ).lt("created_at", snapshotToIso);
}

export function isPagedRowsConsistencyError(
  value: unknown,
): value is PagedRowsConsistencyError {
  if (!value || typeof value !== "object" || !("code" in value)) {
    return false;
  }

  return String(value.code).startsWith("paged_rows_");
}

export async function verifyStableTotalCount<QueryError>({
  expectedTotalCount,
  readCount,
}: {
  expectedTotalCount: number;
  readCount: () => PromiseLike<{
    count: number | null;
    error: QueryError | null;
  }>;
}): Promise<QueryError | PagedRowsConsistencyError | null> {
  const countRead = await readCount();
  if (countRead.error) {
    return countRead.error;
  }
  if (!isValidCount(countRead.count)) {
    return consistencyError(
      "paged_rows_count_unavailable",
      "The exact row count was unavailable during the final consistency check.",
      expectedTotalCount,
      countRead.count,
    );
  }
  if (countRead.count !== expectedTotalCount) {
    return consistencyError(
      "paged_rows_dataset_changed",
      "The row set changed between related dataset reads; retry the read.",
      expectedTotalCount,
      countRead.count,
    );
  }

  return null;
}

export async function readPagedRows<Row, QueryError = unknown>({
  limit,
  pageSize,
  probeLimit = false,
  readCount,
  readCursor,
  fetchPage,
}: {
  limit: number;
  pageSize: number;
  probeLimit?: boolean;
  readCount: () => PromiseLike<{
    count: number | null;
    error: QueryError | null;
  }>;
  readCursor: (row: Row) => DescendingKeysetCursor;
  fetchPage: (request: {
    cursor: DescendingKeysetCursor | null;
    limit: number;
  }) => PromiseLike<{ data: Row[] | null; error: QueryError | null }>;
}): Promise<PagedRowsResult<Row, QueryError>> {
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new RangeError("readPagedRows limit must be a positive integer");
  }
  if (!Number.isInteger(pageSize) || pageSize <= 0) {
    throw new RangeError("readPagedRows pageSize must be a positive integer");
  }

  const startCountRead = await readCount();
  if (startCountRead.error) {
    return emptyError(startCountRead.error);
  }
  if (!isValidCount(startCountRead.count)) {
    return emptyError(
      consistencyError(
        "paged_rows_count_unavailable",
        "The exact row count was unavailable before pagination.",
        startCountRead.count,
        null,
      ),
    );
  }

  const startCount = startCountRead.count;
  const rows: Row[] = [];
  let cursor: DescendingKeysetCursor | null = null;

  while (rows.length < limit) {
    const requestedPageSize = Math.min(pageSize, limit - rows.length);
    const { data, error } = await fetchPage({
      cursor,
      limit: requestedPageSize,
    });

    if (error) {
      return emptyError(error);
    }

    const page = data ?? [];
    if (page.length > requestedPageSize) {
      return emptyError(
        consistencyError(
          "paged_rows_count_mismatch",
          "A page returned more rows than requested.",
          startCount,
          null,
        ),
      );
    }

    const pageOrderError = validateDescendingPage(page, cursor, readCursor);
    if (pageOrderError) {
      return emptyError(
        consistencyError(
          "paged_rows_invalid_order",
          pageOrderError,
          startCount,
          null,
        ),
      );
    }

    rows.push(...page);
    if (page.length === 0 || page.length < requestedPageSize) {
      break;
    }

    cursor = readCursor(page[page.length - 1]);
  }

  let limitReached = false;
  if (probeLimit && rows.length === limit) {
    const probeCursor = readCursor(rows[rows.length - 1]);
    const { data, error } = await fetchPage({
      cursor: probeCursor,
      limit: 1,
    });

    if (error) {
      return emptyError(error);
    }

    const probe = data ?? [];
    if (probe.length > 1) {
      return emptyError(
        consistencyError(
          "paged_rows_count_mismatch",
          "The limit probe returned more than one row.",
          startCount,
          null,
        ),
      );
    }

    const probeOrderError = validateDescendingPage(
      probe,
      probeCursor,
      readCursor,
    );
    if (probeOrderError) {
      return emptyError(
        consistencyError(
          "paged_rows_invalid_order",
          probeOrderError,
          startCount,
          null,
        ),
      );
    }

    limitReached = probe.length === 1;
  }

  const endCountRead = await readCount();
  if (endCountRead.error) {
    return emptyError(endCountRead.error);
  }
  if (!isValidCount(endCountRead.count)) {
    return emptyError(
      consistencyError(
        "paged_rows_count_unavailable",
        "The exact row count was unavailable after pagination.",
        startCount,
        endCountRead.count,
      ),
    );
  }

  const endCount = endCountRead.count;
  if (startCount !== endCount) {
    return emptyError(
      consistencyError(
        "paged_rows_dataset_changed",
        "The row set changed during pagination; retry the read.",
        startCount,
        endCount,
      ),
    );
  }

  const expectedRows = Math.min(startCount, limit);
  const expectedLimitReached = startCount > limit;
  if (
    rows.length !== expectedRows ||
    (probeLimit && limitReached !== expectedLimitReached)
  ) {
    return emptyError(
      consistencyError(
        "paged_rows_count_mismatch",
        "The paged rows did not match the exact row count.",
        startCount,
        endCount,
      ),
    );
  }

  return { rows, error: null, limitReached, totalCount: startCount };
}

function emptyError<QueryError>(error: QueryError) {
  return { rows: null, error, limitReached: false, totalCount: null } as const;
}

function isValidCount(value: number | null): value is number {
  return Number.isInteger(value) && (value ?? -1) >= 0;
}

function consistencyError(
  code: PagedRowsConsistencyError["code"],
  message: string,
  startCount: number | null,
  endCount: number | null,
): PagedRowsConsistencyError {
  return { code, message, startCount, endCount };
}

function validateDescendingPage<Row>(
  page: Row[],
  previousCursor: DescendingKeysetCursor | null,
  readCursor: (row: Row) => DescendingKeysetCursor,
) {
  let newerCursor = previousCursor;

  for (const row of page) {
    const rowCursor = readCursor(row);
    if (!isValidCursor(rowCursor)) {
      return "A row did not contain a usable created_at/id cursor.";
    }
    if (newerCursor && !isStrictlyOlder(rowCursor, newerCursor)) {
      return "Rows were not strictly ordered by created_at desc, id desc.";
    }
    newerCursor = rowCursor;
  }

  return null;
}

function isValidCursor(cursor: DescendingKeysetCursor) {
  return (
    typeof cursor.id === "string" &&
    cursor.id.length > 0 &&
    typeof cursor.createdAt === "string" &&
    timestampToEpochMicros(cursor.createdAt) !== null
  );
}

function isStrictlyOlder(
  candidate: DescendingKeysetCursor,
  reference: DescendingKeysetCursor,
) {
  const candidateTime = timestampToEpochMicros(candidate.createdAt);
  const referenceTime = timestampToEpochMicros(reference.createdAt);

  if (candidateTime === null || referenceTime === null) {
    return false;
  }

  return (
    candidateTime < referenceTime ||
    (candidateTime === referenceTime && candidate.id < reference.id)
  );
}

function timestampToEpochMicros(value: string) {
  const match = value.match(
    /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?)$/,
  );
  if (!match) {
    return null;
  }

  const dateTime = match[1].replace(" ", "T");
  const fractionMicros = (match[2] ?? "").padEnd(6, "0");
  const rawTimezone = match[3];
  const timezone = /^[+-]\d{2}$/.test(rawTimezone)
    ? `${rawTimezone}:00`
    : rawTimezone;
  const secondsMs = Date.parse(`${dateTime}${timezone}`);
  if (!Number.isFinite(secondsMs)) {
    return null;
  }

  return BigInt(secondsMs) * BigInt(1000) + BigInt(fractionMicros || "0");
}
