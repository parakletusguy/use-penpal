create table public.research_usage_plans (
  plan text primary key check (plan in ('free', 'researcher', 'cohort')),
  daily_units integer not null check (daily_units > 0),
  monthly_units integer not null check (monthly_units >= daily_units)
);

insert into public.research_usage_plans values
  ('free', 300000, 2000000), ('researcher', 1200000, 12000000), ('cohort', 600000, 5000000);

create table public.research_access_grants (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  plan text not null references public.research_usage_plans(plan) check (plan in ('researcher', 'cohort')),
  expires_at timestamptz not null
);

create table public.research_model_reservations (
  id uuid not null,
  owner_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null,
  model text not null,
  task text not null,
  estimated_units integer not null check (estimated_units between 1 and 2000000),
  primary key (owner_id, id),
  check ((model = 'text-embedding-3-small' and task = 'evidence-search') or
    (model = 'gpt-6.1-terra' and task in ('claim-check', 'matrix-extraction', 'synthesis', 'writing-suggestion')))
);
create index research_model_reservations_period_idx on public.research_model_reservations (owner_id, created_at);

create table public.research_model_settlements (
  owner_id uuid not null,
  reservation_id uuid not null,
  settled_at timestamptz not null default statement_timestamp(),
  outcome text not null check (outcome in ('reported', 'rejected', 'unconfirmed')),
  actual_units integer,
  primary key (owner_id, reservation_id),
  foreign key (owner_id, reservation_id) references public.research_model_reservations (owner_id, id) on delete cascade,
  check ((outcome = 'reported' and actual_units is not null and actual_units >= 0)
    or (outcome = 'rejected' and actual_units is not null and actual_units = 0)
    or (outcome = 'unconfirmed' and actual_units is null))
);

alter table public.research_usage_plans enable row level security;
alter table public.research_access_grants enable row level security;
alter table public.research_model_reservations enable row level security;
alter table public.research_model_settlements enable row level security;
revoke all on public.research_usage_plans, public.research_access_grants, public.research_model_reservations,
  public.research_model_settlements from public, anon, authenticated, service_role;
grant select on public.research_usage_plans, public.research_access_grants to service_role;
grant select, insert on public.research_model_reservations, public.research_model_settlements to service_role;

create function penpal_internal.research_model_usage(p_owner_id uuid, p_now timestamptz)
returns jsonb language sql stable security invoker set search_path = pg_catalog
as $$
  with bounds as (
    select (date_trunc('day', p_now at time zone 'UTC') at time zone 'UTC') as day_start,
      (date_trunc('month', p_now at time zone 'UTC') at time zone 'UTC') as month_start
  ), access as (
    select p.plan, g.expires_at, p.daily_units, p.monthly_units
    from public.research_usage_plans p
    left join public.research_access_grants g on g.owner_id = p_owner_id and g.expires_at > p_now
    where p.plan = coalesce(g.plan, 'free')
  ), usage as (
    select r.created_at, b.day_start,
      coalesce(s.actual_units, 0) as reported,
      case when s.reservation_id is null and r.created_at >= p_now - interval '15 minutes' then r.estimated_units else 0 end as reserved,
      case when s.outcome = 'unconfirmed' or (s.reservation_id is null and r.created_at < p_now - interval '15 minutes')
        then r.estimated_units else 0 end as unconfirmed
    from bounds b
    join public.research_model_reservations r on r.owner_id = p_owner_id and r.created_at >= b.month_start and r.created_at <= p_now
    left join public.research_model_settlements s on s.owner_id = r.owner_id and s.reservation_id = r.id
  ), totals as (
    select coalesce(sum(reported) filter (where created_at >= day_start), 0) as daily_reported,
      coalesce(sum(reserved) filter (where created_at >= day_start), 0) as daily_reserved,
      coalesce(sum(unconfirmed) filter (where created_at >= day_start), 0) as daily_unconfirmed,
      coalesce(sum(reported), 0) as monthly_reported, coalesce(sum(reserved), 0) as monthly_reserved,
      coalesce(sum(unconfirmed), 0) as monthly_unconfirmed
    from usage
  )
  select jsonb_build_object('plan', a.plan, 'expiresAt', a.expires_at,
    'day', jsonb_build_object('limit', a.daily_units, 'reported', t.daily_reported, 'reserved', t.daily_reserved,
      'unconfirmed', t.daily_unconfirmed, 'resetsAt', (b.day_start at time zone 'UTC' + interval '1 day') at time zone 'UTC'),
    'month', jsonb_build_object('limit', a.monthly_units, 'reported', t.monthly_reported, 'reserved', t.monthly_reserved,
      'unconfirmed', t.monthly_unconfirmed, 'resetsAt', (b.month_start at time zone 'UTC' + interval '1 month') at time zone 'UTC'),
    'discoveryAttempts', coalesce(d.attempts, 0), 'evidenceAttempts', coalesce(e.attempts, 0))
  from access a cross join bounds b cross join totals t
  left join public.research_discovery_usage d on d.owner_id = p_owner_id and d.usage_day = (p_now at time zone 'UTC')::date
  left join public.research_evidence_model_usage e on e.owner_id = p_owner_id and e.usage_day = (p_now at time zone 'UTC')::date;
$$;

create function public.read_research_account_usage(p_owner_id uuid)
returns jsonb language sql stable security invoker set search_path = pg_catalog
as $$ select penpal_internal.research_model_usage(p_owner_id, statement_timestamp()); $$;

create function public.reserve_research_model_usage(p_owner_id uuid, p_id uuid, p_model text, p_task text, p_units integer)
returns text language plpgsql security invoker set search_path = pg_catalog
as $$
declare
  usage jsonb;
  now_utc timestamptz;
  budget jsonb;
  current_total bigint;
begin
  if p_owner_id is null or p_id is null or p_units is null or p_units not between 1 and 2000000 then return 'invalid'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_owner_id::text, 5512));
  if exists (select 1 from public.research_model_reservations where owner_id = p_owner_id and id = p_id) then return 'duplicate'; end if;
  now_utc := clock_timestamp();
  usage := penpal_internal.research_model_usage(p_owner_id, now_utc);
  if usage is null then return 'invalid'; end if;
  for budget in select usage->'day' union all select usage->'month' loop
    current_total := (budget->>'reported')::bigint + (budget->>'reserved')::bigint + (budget->>'unconfirmed')::bigint;
    if current_total + p_units > (budget->>'limit')::bigint then return 'limited'; end if;
  end loop;
  if not public.reserve_research_evidence_search(p_owner_id) then return 'limited'; end if;
  insert into public.research_model_reservations values (p_id, p_owner_id, now_utc, p_model, p_task, p_units);
  return 'reserved';
end;
$$;

create function public.settle_research_model_usage(p_owner_id uuid, p_id uuid, p_outcome text, p_units integer)
returns boolean language plpgsql security invoker set search_path = pg_catalog
as $$
begin
  if p_owner_id is null or p_id is null then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_owner_id::text, 5512));
  if not exists (select 1 from public.research_model_reservations where owner_id = p_owner_id and id = p_id) then return false; end if;
  insert into public.research_model_settlements (owner_id, reservation_id, outcome, actual_units)
    values (p_owner_id, p_id, p_outcome, p_units) on conflict do nothing;
  return exists (select 1 from public.research_model_settlements where owner_id = p_owner_id and reservation_id = p_id
    and outcome = p_outcome and actual_units is not distinct from p_units);
end;
$$;

revoke all on function penpal_internal.research_model_usage(uuid, timestamptz),
  public.read_research_account_usage(uuid), public.reserve_research_model_usage(uuid, uuid, text, text, integer),
  public.settle_research_model_usage(uuid, uuid, text, integer) from public, anon, authenticated, service_role;
grant execute on function penpal_internal.research_model_usage(uuid, timestamptz),
  public.read_research_account_usage(uuid), public.reserve_research_model_usage(uuid, uuid, text, text, integer),
  public.settle_research_model_usage(uuid, uuid, text, integer) to service_role;
