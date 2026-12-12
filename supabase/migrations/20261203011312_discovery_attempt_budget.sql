create table public.research_discovery_usage (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  usage_day date not null,
  attempts integer not null check (attempts > 0)
);

alter table public.research_discovery_usage enable row level security;
revoke all on public.research_discovery_usage from public, anon, authenticated, service_role;
grant select, insert, update on public.research_discovery_usage to service_role;

alter table public.research_discovery_jobs
  drop constraint research_discovery_jobs_error_code_check,
  add constraint research_discovery_jobs_error_code_check
    check (error_code in ('discovery_provider_unavailable', 'discovery_attempt_expired', 'discovery_quota_exhausted'));

create function public.reserve_discovery_attempt(p_owner_id uuid, p_limit integer)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  with reservation as (
    insert into public.research_discovery_usage as usage (owner_id, usage_day, attempts)
    select p_owner_id, (statement_timestamp() at time zone 'UTC')::date, 1
    where p_limit > 0
    on conflict (owner_id) do update
      set usage_day = excluded.usage_day,
          attempts = case when usage.usage_day < excluded.usage_day then 1 else usage.attempts + 1 end
      where usage.usage_day < excluded.usage_day
        or (usage.usage_day = excluded.usage_day and usage.attempts < p_limit)
    returning owner_id
  )
  select exists (select 1 from reservation);
$$;

create function public.claim_discovery_job_attempt(p_job_id uuid, p_owner_id uuid, p_attempt integer, p_limit integer)
returns setof public.research_discovery_jobs
language plpgsql
security invoker
set search_path = ''
as $$
declare
  claimed public.research_discovery_jobs;
begin
  update public.research_discovery_jobs
    set status = 'running', updated_at = statement_timestamp()
    where id = p_job_id and owner_id = p_owner_id and attempt = p_attempt
      and status = 'queued' and expires_at > clock_timestamp()
    returning * into claimed;
  if not found then
    return;
  end if;

  if not public.reserve_discovery_attempt(p_owner_id, p_limit) then
    update public.research_discovery_jobs
      set status = 'failed', error_code = 'discovery_quota_exhausted', updated_at = clock_timestamp()
      where id = p_job_id
      returning * into claimed;
  end if;

  return next claimed;
end;
$$;

revoke execute on function public.reserve_discovery_attempt(uuid, integer)
  from public, anon, authenticated, service_role;
revoke execute on function public.claim_discovery_job_attempt(uuid, uuid, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.reserve_discovery_attempt(uuid, integer) to service_role;
grant execute on function public.claim_discovery_job_attempt(uuid, uuid, integer, integer) to service_role;
