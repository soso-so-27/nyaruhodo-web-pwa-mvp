import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const migrationPath = path.resolve(
  process.cwd(),
  "supabase/migrations/20260812112500_harden_analytics_event_user_id_rls.sql",
);
const sql = normalizeSql(fs.readFileSync(migrationPath, "utf8"));

const policies = [
  {
    name: "anon can insert product analytics events",
    table: "product_analytics_events",
    check:
      "with check ( user_id is null and anonymous_id is not null )",
  },
  {
    name: "authenticated can insert product analytics events",
    table: "product_analytics_events",
    check:
      "with check ( user_id is null or user_id = (select auth.uid()) )",
  },
  {
    name: "anon can insert app events",
    table: "app_events",
    check:
      "with check ( user_id is null and anonymous_id is not null )",
  },
  {
    name: "authenticated can insert app events",
    table: "app_events",
    check:
      "with check ( user_id is null or user_id = (select auth.uid()) )",
  },
];

test("replaces every permissive analytics insert policy", () => {
  assert.doesNotMatch(sql, /with check\s*\(\s*true\s*\)/);

  for (const table of ["product_analytics_events", "app_events"]) {
    assert.ok(
      sql.includes(`alter table public.${table} enable row level security;`),
      `RLS must be enabled for ${table}`,
    );
  }

  for (const policy of policies) {
    assert.ok(
      sql.includes(
        `drop policy if exists "${policy.name}" on public.${policy.table};`,
      ),
      `missing DROP POLICY for ${policy.name}`,
    );

    const statement = readCreatePolicyStatement(policy.name);
    assert.ok(
      statement.includes(`on public.${policy.table} for insert`),
      `policy ${policy.name} must remain INSERT-only`,
    );
    const expectedRole = policy.name.startsWith("anon can")
      ? "to anon"
      : "to authenticated";
    assert.ok(
      statement.includes(expectedRole),
      `policy ${policy.name} has the wrong role`,
    );
    assert.ok(
      statement.includes(policy.check),
      `policy ${policy.name} has the wrong WITH CHECK predicate`,
    );
  }
});

test("keeps browser analytics strictly insert-only", () => {
  for (const table of ["product_analytics_events", "app_events"]) {
    assert.ok(
      sql.includes(
        `revoke all privileges on table public.${table} from anon, authenticated;`,
      ),
      `missing browser privilege reset for ${table}`,
    );
    assert.ok(
      sql.includes(`grant insert on public.${table} to anon, authenticated;`),
      `missing INSERT grant for ${table}`,
    );
    assert.ok(
      !sql.includes(`grant select (id) on public.${table}`),
      `browser must not receive SELECT(id) for ${table}`,
    );
  }

  assert.doesNotMatch(sql, /create policy .* for select/);
  assert.doesNotMatch(sql, /grant update/);
  assert.doesNotMatch(sql, /grant delete/);
});

function readCreatePolicyStatement(name) {
  const marker = `create policy "${name}"`;
  const start = sql.indexOf(marker);
  assert.notEqual(start, -1, `missing CREATE POLICY for ${name}`);
  const end = sql.indexOf(";", start);
  assert.notEqual(end, -1, `unterminated CREATE POLICY for ${name}`);
  return sql.slice(start, end + 1);
}

function normalizeSql(value) {
  return value
    .replace(/--.*$/gm, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}
