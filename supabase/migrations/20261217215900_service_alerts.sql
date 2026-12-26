-- Anonymous operational counters, separate from the per-account reservation ledger.
-- Keys are generated solely for this RPC. Never use a project, owner, reservation or trace ID.
create table penpal_internal.etta_monitor_keys (
  event_key uuid primary key,
  seen_day date not null
);
create index etta_monitor_keys_day_idx on penpal_internal.etta_monitor_keys (seen_day);
create table penpal_internal.etta_monitor_windows (
  starts_at timestamptz not null,
  metric text not null check (metric in ('errors', 'estimated_usd', 'unpriced')),
  service text not null check (service in ('model','openalex','crossref','analysis','scanner')),
  amount numeric not null check (amount >= 0 and amount < 'Infinity'::numeric),
  triggered boolean not null default false,
  primary key (starts_at, metric, service)
);
alter table penpal_internal.etta_monitor_keys enable row level security;
alter table penpal_internal.etta_monitor_windows enable row level security;
revoke all on penpal_internal.etta_monitor_keys, penpal_internal.etta_monitor_windows
  from public, anon, authenticated, service_role;
-- FOR UPDATE during batched cleanup requires one column with UPDATE privilege.
grant select, insert, update(seen_day), delete on penpal_internal.etta_monitor_keys to service_role;
grant select, insert, update, delete on penpal_internal.etta_monitor_windows to service_role;

create function public.record_research_service_signal(
  p_event_key uuid, p_service text, p_failed boolean, p_estimated_usd numeric,
  p_unpriced boolean, p_daily_usd numeric, p_error_count integer
) returns jsonb language plpgsql security invoker set search_path = pg_catalog as $$
declare
  observed timestamptz := transaction_timestamp();
  today date := (observed at time zone 'UTC')::date;
  midnight timestamptz := today::timestamp at time zone 'UTC';
  quarter_hour timestamptz := date_bin(interval '15 minutes', observed, midnight);
  signal record;
  alerts jsonb := '[]'::jsonb;
begin
  if p_event_key is null or p_service is null or p_service not in ('model','openalex','crossref','analysis','scanner')
    or p_failed is null or p_unpriced is null
    or (p_daily_usd is null and p_error_count is null)
    or p_error_count <= 0 or p_daily_usd <= 0 or p_daily_usd >= 'Infinity'::numeric
    or p_estimated_usd < 0 or p_estimated_usd >= 'Infinity'::numeric
    or (p_estimated_usd is not null and p_unpriced)
    or (p_service <> 'model' and (p_estimated_usd is not null or p_unpriced))
    then raise exception 'Invalid service observation' using errcode='22023'; end if;

  insert into penpal_internal.etta_monitor_keys(event_key, seen_day) values (p_event_key, today)
    on conflict do nothing;
  if not found then return alerts; end if;

  -- Fixed order avoids lock inversion when a failed response also reports billable tokens.
  for signal in
    select * from (values
      (quarter_hour, 'errors', case when p_failed then 1::numeric end, p_error_count::numeric),
      (midnight, 'estimated_usd', p_estimated_usd, p_daily_usd),
      (midnight, 'unpriced', case when p_unpriced and p_daily_usd is not null then 1::numeric end, 1::numeric)
    ) as entry(bucket, metric, increment_by, threshold)
    where increment_by > 0 and threshold is not null order by metric
  loop
    insert into penpal_internal.etta_monitor_windows as w (starts_at, metric, service, amount)
      values (signal.bucket, signal.metric, p_service, signal.increment_by)
      on conflict (starts_at, metric, service) do update set amount=w.amount+excluded.amount;
    update penpal_internal.etta_monitor_windows
      set triggered=true where starts_at=signal.bucket and metric=signal.metric and service=p_service
        and amount>=signal.threshold and not triggered;
    if found then
      alerts := alerts || jsonb_build_array(jsonb_build_object('metric',signal.metric,'startsAt',signal.bucket));
    end if;
  end loop;

  -- Bound cleanup work. Only monitoring state from before the previous UTC day can expire.
  delete from penpal_internal.etta_monitor_keys where event_key in
    (select event_key from penpal_internal.etta_monitor_keys where seen_day < today-1
      order by seen_day, event_key limit 100 for update skip locked);
  delete from penpal_internal.etta_monitor_windows where (starts_at,metric,service) in
    (select starts_at,metric,service from penpal_internal.etta_monitor_windows
      where starts_at < midnight-interval '24 hours' order by starts_at,metric,service limit 100 for update skip locked);
  return alerts;
end;
$$;
revoke all on function public.record_research_service_signal(uuid,text,boolean,numeric,boolean,numeric,integer)
  from public, anon, authenticated, service_role;
grant execute on function public.record_research_service_signal(uuid,text,boolean,numeric,boolean,numeric,integer)
  to service_role;
