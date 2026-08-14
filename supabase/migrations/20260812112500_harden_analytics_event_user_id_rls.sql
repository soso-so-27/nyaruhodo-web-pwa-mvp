-- Public analytics ingestion stays insert-only, but clients must not be able to
-- assign an event to a different authenticated account. Anonymous events keep
-- user_id NULL; authenticated sessions may either stay anonymous or use their
-- own auth.uid(). The service role continues to bypass RLS for admin readers and
-- account-deletion cleanup.

alter table public.product_analytics_events enable row level security;

drop policy if exists "anon can insert product analytics events"
  on public.product_analytics_events;
create policy "anon can insert product analytics events"
  on public.product_analytics_events
  for insert
  to anon
  with check (
    user_id is null
    and anonymous_id is not null
  );

drop policy if exists "authenticated can insert product analytics events"
  on public.product_analytics_events;
create policy "authenticated can insert product analytics events"
  on public.product_analytics_events
  for insert
  to authenticated
  with check (
    user_id is null
    or user_id = (select auth.uid())
  );

alter table public.app_events enable row level security;

drop policy if exists "anon can insert app events"
  on public.app_events;
create policy "anon can insert app events"
  on public.app_events
  for insert
  to anon
  with check (
    user_id is null
    and anonymous_id is not null
  );

drop policy if exists "authenticated can insert app events"
  on public.app_events;
create policy "authenticated can insert app events"
  on public.app_events
  for insert
  to authenticated
  with check (
    user_id is null
    or user_id = (select auth.uid())
  );

-- Keep the browser contract explicit even if a future default grant changes.
revoke all privileges
  on table public.product_analytics_events
  from anon, authenticated;
revoke all privileges
  on table public.app_events
  from anon, authenticated;

grant insert on public.product_analytics_events to anon, authenticated;
grant insert on public.app_events to anon, authenticated;
