-- Keep the private receipt usable after the Auth user and active research data have been removed.
create table public.research_account_deletions (
  receipt_hash text primary key check (receipt_hash ~ '^[0-9a-f]{64}$'),
  pending_owner_id uuid unique,
  requested_at timestamptz not null default statement_timestamp(),
  completed_at timestamptz,
  last_failed_at timestamptz,
  attempt_id uuid,
  leased_until timestamptz,
  check ((completed_at is null) = (pending_owner_id is not null)),
  check ((attempt_id is null) = (leased_until is null)),
  check (completed_at is null or (attempt_id is null and last_failed_at is null))
);

alter table public.research_account_deletions enable row level security;
revoke all on public.research_account_deletions from public, anon, authenticated, service_role;
grant select, insert on public.research_account_deletions to service_role;
grant update (pending_owner_id, completed_at, last_failed_at, attempt_id, leased_until)
  on public.research_account_deletions to service_role;

create function public.claim_research_account_deletion(p_receipt_hash text, p_attempt_id uuid)
returns uuid language sql security invoker set search_path = pg_catalog as $$
  update public.research_account_deletions
  set attempt_id = p_attempt_id, leased_until = clock_timestamp() + interval '2 minutes'
  where receipt_hash = p_receipt_hash and pending_owner_id is not null and p_attempt_id is not null
    and (leased_until is null or leased_until <= clock_timestamp())
  returning pending_owner_id;
$$;

create function public.finish_research_account_deletion(p_receipt_hash text, p_attempt_id uuid, p_completed boolean)
returns boolean language sql security invoker set search_path = pg_catalog as $$
  with finished as (
    update public.research_account_deletions
    set pending_owner_id = case when p_completed then null else pending_owner_id end,
      completed_at = case when p_completed then clock_timestamp() end,
      last_failed_at = case when not p_completed then clock_timestamp() end,
      attempt_id = null, leased_until = null
    where receipt_hash = p_receipt_hash and attempt_id = p_attempt_id and p_completed is not null
    returning 1
  )
  select exists (select from finished);
$$;

revoke all on function public.claim_research_account_deletion(text, uuid),
  public.finish_research_account_deletion(text, uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function public.claim_research_account_deletion(text, uuid),
  public.finish_research_account_deletion(text, uuid, boolean) to service_role;
