-- One anonymous counter per provider project and UTC month. Account deletion
-- must not release provider spending or make a dispatched request reusable.
create table penpal_internal.etta_provider_months (
  project text not null check (project collate "C" ~ '^[A-Za-z0-9_-]{1,100}$'),
  month_start date not null check (extract(day from month_start) = 1),
  used_micros numeric(30,0) not null default 0 check (used_micros >= 0),
  alerted_micros bigint[] not null default '{}',
  primary key (project, month_start)
);

create table penpal_internal.etta_provider_holds (
  id uuid primary key,
  project text not null,
  month_start date not null,
  reserved_at timestamptz not null,
  hold_micros bigint not null check (hold_micros between 1 and 1000000000000),
  outcome text check (outcome in ('reported','unconfirmed','rejected')),
  actual_micros bigint check (actual_micros >= 0),
  check (actual_micros is null or outcome is not null),
  foreign key (project, month_start) references penpal_internal.etta_provider_months (project, month_start)
);

alter table penpal_internal.etta_provider_months enable row level security;
alter table penpal_internal.etta_provider_holds enable row level security;
revoke all on penpal_internal.etta_provider_months, penpal_internal.etta_provider_holds
  from public, anon, authenticated, service_role;
grant select, insert, update(used_micros, alerted_micros) on penpal_internal.etta_provider_months to service_role;
grant select, insert, update(outcome, actual_micros) on penpal_internal.etta_provider_holds to service_role;

create function public.reserve_etta_provider_usage(
  p_owner_id uuid, p_id uuid, p_model text, p_task text, p_units integer, p_project text,
  p_limit_micros bigint, p_hold_micros bigint, p_alert_micros bigint[]
) returns jsonb language plpgsql security invoker set search_path = pg_catalog as $$
declare
  invalid constant jsonb := '{"status":"invalid","alerts":[]}';
  denied constant jsonb := '{"status":"provider-limited","alerts":[]}';
  threshold bigint;
  previous bigint := 0;
  period date;
  reserved timestamptz;
  account_status text;
  total numeric;
  fired bigint[];
  alerts bigint[];
begin
  if p_owner_id is null or p_id is null or p_model is null or p_task is null or
    p_units is null or p_units not between 1 and 2000000 or
    p_project is null or p_project collate "C" !~ '^[A-Za-z0-9_-]{1,100}$' or
    p_limit_micros is null or p_limit_micros not between 1 and 1000000000000 or
    p_hold_micros is null or p_hold_micros <= 0 or
    p_alert_micros is null or cardinality(p_alert_micros) not between 1 and 10 or array_ndims(p_alert_micros) <> 1
  then return invalid; end if;
  foreach threshold in array p_alert_micros loop
    if threshold is null or threshold <= previous or threshold >= p_limit_micros then return invalid; end if;
    previous := threshold;
  end loop;
  if p_hold_micros > p_limit_micros then return denied; end if;

  -- Lock the dispatch ID across projects, then the account (same lock as its
  -- quota RPC), then the project across owners. Take the UTC date after waiting.
  perform pg_advisory_xact_lock(hashtextextended(p_id::text, 7301));
  if exists (select 1 from penpal_internal.etta_provider_holds where id = p_id) then return invalid; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_owner_id::text, 5512));
  perform pg_advisory_xact_lock(hashtextextended(p_project, 7302));
  period := date_trunc('month', clock_timestamp() at time zone 'UTC')::date;
  select used_micros, alerted_micros into total, fired from penpal_internal.etta_provider_months
    where project = p_project and month_start = period for update;
  if not found then total := 0; fired := '{}'; end if;
  total := total + p_hold_micros;
  if total > p_limit_micros then return denied; end if;

  -- Reuse the account RPC's task/model constraints, owner quotas and cooldown.
  -- An invalid account or model must roll back the attempted cooldown as well.
  begin
    account_status := public.reserve_research_model_usage(p_owner_id, p_id, p_model, p_task, p_units);
  exception when foreign_key_violation or check_violation then
    return invalid;
  end;
  if account_status = 'limited' then return '{"status":"limited","alerts":[]}'::jsonb; end if;
  if account_status is distinct from 'reserved' then return invalid; end if;
  select created_at into strict reserved from public.research_model_reservations
    where owner_id = p_owner_id and id = p_id;
  if date_trunc('month', reserved at time zone 'UTC')::date <> period then
    raise exception 'Provider month changed while reserving' using errcode = '40001';
  end if;

  select coalesce(array_agg(t order by t), '{}') into alerts from unnest(p_alert_micros) t
    where t <= total and not (t = any(fired));
  insert into penpal_internal.etta_provider_months (project, month_start, used_micros, alerted_micros)
    values (p_project, period, total, fired || alerts)
    on conflict (project, month_start) do update
    set used_micros = excluded.used_micros, alerted_micros = excluded.alerted_micros;
  insert into penpal_internal.etta_provider_holds (id, project, month_start, reserved_at, hold_micros)
    values (p_id, p_project, period, reserved, p_hold_micros);
  return jsonb_build_object('status','reserved','alerts',alerts);
end;
$$;

create function public.settle_etta_provider_usage(
  p_owner_id uuid, p_id uuid, p_outcome text, p_units integer, p_project text, p_actual_micros bigint
) returns boolean language plpgsql security invoker set search_path = pg_catalog as $$
declare
  hold penpal_internal.etta_provider_holds%rowtype;
begin
  if p_owner_id is null or p_id is null or p_project is null or
    not coalesce(case p_outcome
      when 'reported' then p_units >= 0 and (p_actual_micros is null or p_actual_micros > 0
        or (p_units = 0 and p_actual_micros = 0))
      when 'rejected' then p_units = 0 and p_actual_micros = 0
      when 'unconfirmed' then p_units is null and p_actual_micros is null
      else false end, false)
  then return false; end if;

  perform pg_advisory_xact_lock(hashtextextended(p_id::text, 7301));
  perform pg_advisory_xact_lock(hashtextextended(p_owner_id::text, 5512));
  select h.* into hold from penpal_internal.etta_provider_holds h
    join public.research_model_reservations r on r.id = h.id and r.created_at = h.reserved_at
    where h.id = p_id and h.project = p_project and r.owner_id = p_owner_id;
  if not found then return false; end if;
  if hold.outcome is not null and (hold.outcome, hold.actual_micros)
    is distinct from (p_outcome, p_actual_micros) then return false; end if;
  if not public.settle_research_model_usage(p_owner_id, p_id, p_outcome, p_units) then return false; end if;
  if hold.outcome is not null then return true; end if;

  -- Stay in the original UTC month even if a late response arrives next month.
  -- Keep unpriced holds. Count overruns in full so later admissions see them.
  if p_actual_micros is not null then
    update penpal_internal.etta_provider_months
      set used_micros = used_micros - hold.hold_micros + p_actual_micros
      where project = p_project and month_start = hold.month_start;
    if not found then raise exception 'Missing provider reservation month'; end if;
  end if;
  update penpal_internal.etta_provider_holds set outcome = p_outcome, actual_micros = p_actual_micros
    where id = p_id;
  return true;
end;
$$;

revoke all on function public.reserve_etta_provider_usage(uuid,uuid,text,text,integer,text,bigint,bigint,bigint[]),
  public.settle_etta_provider_usage(uuid,uuid,text,integer,text,bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.reserve_etta_provider_usage(uuid,uuid,text,text,integer,text,bigint,bigint,bigint[]),
  public.settle_etta_provider_usage(uuid,uuid,text,integer,text,bigint) to service_role;
