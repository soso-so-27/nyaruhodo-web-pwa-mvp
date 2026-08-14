export const SUPABASE_REST_PAGE_SIZE = 1000;

export function buildDescendingKeysetFilter(cursor) {
  return [
    `created_at.lt.${cursor.createdAt}`,
    `and(created_at.eq.${cursor.createdAt},id.lt.${cursor.id})`,
  ].join(",");
}

export function prepareDescendingKeysetPage(query, cursor, limit) {
  const filtered = cursor
    ? query.or(buildDescendingKeysetFilter(cursor))
    : query;

  return filtered
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit);
}

export function applyInternalIdentityFilters(
  query,
  { adminUserId, snapshotToIso },
) {
  return query
    .eq("user_id", adminUserId)
    .not("anonymous_id", "is", null)
    .lt("created_at", snapshotToIso);
}

export async function verifyStableTotalCount({
  expectedTotalCount,
  readCount,
}) {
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

export async function readAnalyticsEventPages({
  limit,
  pageSize = SUPABASE_REST_PAGE_SIZE,
  probeLimit = false,
  readCount,
  fetchPage,
}) {
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new RangeError("readAnalyticsEventPages limit must be a positive integer");
  }
  if (!Number.isInteger(pageSize) || pageSize <= 0) {
    throw new RangeError(
      "readAnalyticsEventPages pageSize must be a positive integer",
    );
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
  const rows = [];
  let cursor = null;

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

    const pageOrderError = validateDescendingPage(page, cursor);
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

    const probeOrderError = validateDescendingPage(probe, probeCursor);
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

  return { data: rows, error: null, limitReached, totalCount: startCount };
}

function emptyError(error) {
  return { data: null, error, limitReached: false, totalCount: null };
}

function isValidCount(value) {
  return Number.isInteger(value) && value >= 0;
}

function consistencyError(code, message, startCount, endCount) {
  return { code, message, startCount, endCount };
}

function readCursor(row) {
  return { createdAt: row.created_at, id: row.id };
}

function validateDescendingPage(page, previousCursor) {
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

function isValidCursor(cursor) {
  return (
    typeof cursor.id === "string" &&
    cursor.id.length > 0 &&
    typeof cursor.createdAt === "string" &&
    timestampToEpochMicros(cursor.createdAt) !== null
  );
}

function isStrictlyOlder(candidate, reference) {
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

function timestampToEpochMicros(value) {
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

  return BigInt(secondsMs) * 1000n + BigInt(fractionMicros || "0");
}
