-- A provider adapter may call the ledger only after verifying the provider event and binding its subscription to an account.
create table public.research_billing_subscriptions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  provider text not null check (provider ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  external_key text not null check (char_length(btrim(external_key)) between 1 and 160),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  amount_minor integer not null check (amount_minor > 0),
  created_at timestamptz not null default statement_timestamp(),
  unique (provider, external_key),
  unique (id, provider)
);
create index research_billing_subscriptions_owner_idx
  on public.research_billing_subscriptions (owner_id, created_at desc, id);

create table public.research_billing_events (
  id uuid primary key default gen_random_uuid(),
  position bigint generated always as identity unique,
  subscription_id uuid not null,
  provider text not null,
  event_key text not null check (char_length(btrim(event_key)) between 1 and 160),
  kind text not null check (kind in ('paid', 'failed', 'refund', 'cancel', 'resume')),
  occurred_at timestamptz not null check (isfinite(occurred_at)),
  payment_key text check (char_length(btrim(payment_key)) between 1 and 160),
  amount_minor integer check (amount_minor > 0),
  period_start timestamptz check (isfinite(period_start)),
  period_end timestamptz check (isfinite(period_end)),
  cancel_at timestamptz check (isfinite(cancel_at)),
  foreign key (subscription_id, provider)
    references public.research_billing_subscriptions (id, provider) on delete cascade,
  unique (provider, event_key),
  check ((kind in ('paid', 'refund')) = (payment_key is not null)),
  check ((kind in ('paid', 'refund')) = (amount_minor is not null)),
  check ((kind = 'paid') = (period_start is not null and period_end is not null)),
  check (kind = 'paid' or period_start is null and period_end is null),
  check (period_end > period_start),
  check ((kind = 'cancel') = (cancel_at is not null))
);
create index research_billing_events_subscription_idx
  on public.research_billing_events (subscription_id, kind, occurred_at, position);
create index research_billing_events_payment_idx
  on public.research_billing_events (subscription_id, payment_key, position) where payment_key is not null;
create index research_billing_events_provider_payment_idx
  on public.research_billing_events (provider, payment_key) where payment_key is not null;

alter table public.research_billing_subscriptions enable row level security;
alter table public.research_billing_events enable row level security;
revoke all on public.research_billing_subscriptions, public.research_billing_events
  from public, anon, authenticated, service_role;
grant select, insert on public.research_billing_subscriptions, public.research_billing_events to service_role;

create function public.record_research_billing_event(
  p_provider text, p_subscription_key text, p_event_key text, p_kind text, p_occurred_at timestamptz,
  p_payment_key text, p_currency text, p_amount_minor integer, p_period_start timestamptz,
  p_period_end timestamptz, p_cancel_at timestamptz
)
returns text language plpgsql security invoker set search_path = pg_catalog as $$
declare
  binding public.research_billing_subscriptions%rowtype;
  saved public.research_billing_events%rowtype;
begin
  select * into binding from public.research_billing_subscriptions
    where provider = p_provider and external_key = p_subscription_key;
  if not found then return 'unbound'; end if;
  -- Use the same lock as quota reservations so payment changes cannot race an allowance check.
  perform pg_advisory_xact_lock(hashtextextended(binding.owner_id::text, 5512));
  if p_event_key is null or char_length(btrim(p_event_key)) not between 1 and 160
    or p_occurred_at is null or not isfinite(p_occurred_at)
    or not coalesce(case
      when p_kind = 'paid' then p_payment_key is not null and p_currency = binding.currency
        and p_amount_minor = binding.amount_minor and isfinite(p_period_start) and isfinite(p_period_end)
        and p_period_start < p_period_end and p_cancel_at is null
      when p_kind = 'refund' then p_payment_key is not null and p_currency = binding.currency
        and p_amount_minor between 1 and binding.amount_minor
        and p_period_start is null and p_period_end is null and p_cancel_at is null
      when p_kind in ('failed','cancel','resume') then p_payment_key is null and p_currency is null
        and p_amount_minor is null and p_period_start is null and p_period_end is null
        and (case when p_kind = 'cancel' then isfinite(p_cancel_at) else p_cancel_at is null end)
      else false
    end, false)
    or p_payment_key is not null and char_length(btrim(p_payment_key)) not between 1 and 160
  then return 'invalid'; end if;

  if p_payment_key is not null then
    perform pg_advisory_xact_lock(hashtextextended(p_provider || ':' || p_payment_key, 2461));
    if exists (
      select 1 from public.research_billing_events e where e.provider = p_provider
        and e.payment_key = p_payment_key and e.subscription_id <> binding.id
    ) then return 'conflict'; end if;
  end if;

  if p_kind = 'paid' and exists (
    select 1 from public.research_billing_events e
    where e.subscription_id = binding.id and e.kind = 'paid' and e.payment_key = p_payment_key
      and (e.occurred_at, e.period_start, e.period_end) is distinct from (p_occurred_at, p_period_start, p_period_end)
  ) then return 'conflict'; end if;

  insert into public.research_billing_events
    (subscription_id, provider, event_key, kind, occurred_at, payment_key, amount_minor, period_start, period_end, cancel_at)
  values (binding.id, p_provider, p_event_key, p_kind, p_occurred_at, p_payment_key,
    p_amount_minor, p_period_start, p_period_end, p_cancel_at)
  on conflict (provider, event_key) do nothing;
  if found then return 'recorded'; end if;

  select * into saved from public.research_billing_events where provider = p_provider and event_key = p_event_key;
  if (saved.subscription_id, saved.kind, saved.occurred_at, saved.payment_key, saved.amount_minor,
       saved.period_start, saved.period_end, saved.cancel_at)
      is not distinct from (binding.id, p_kind, p_occurred_at, p_payment_key, p_amount_minor,
       p_period_start, p_period_end, p_cancel_at)
  then return 'duplicate'; end if;
  return 'conflict';
end;
$$;

create function penpal_internal.research_billing_payments(p_owner_id uuid, p_when timestamptz)
returns table (
  receipt_id uuid, subscription_id uuid, paid_at timestamptz, currency text,
  amount_minor integer, refunded_minor integer, period_start timestamptz, period_end timestamptz
)
language sql stable security invoker set search_path = pg_catalog as $$
  with charges as (
    select distinct on (s.id, e.payment_key) e.id, s.id as subscription_id, e.payment_key,
      e.occurred_at, s.currency, e.amount_minor, e.period_start, e.period_end
    from public.research_billing_subscriptions s join public.research_billing_events e on e.subscription_id = s.id
    where s.owner_id = p_owner_id and e.kind = 'paid' and e.occurred_at <= p_when
    order by s.id, e.payment_key, e.position
  )
  select c.id, c.subscription_id, c.occurred_at, c.currency, c.amount_minor,
    coalesce(refunds.total,0), c.period_start, c.period_end
  from charges c left join lateral (
    select max(e.amount_minor) as total from public.research_billing_events e
    where e.subscription_id = c.subscription_id and e.payment_key = c.payment_key
      and e.kind = 'refund' and e.occurred_at <= p_when
  ) refunds on true;
$$;

create function penpal_internal.research_billing_access_until(p_owner_id uuid, p_when timestamptz)
returns timestamptz language sql stable security invoker set search_path = pg_catalog as $$
  select max(least(p.period_end, control.cancel_at)) filter (where least(p.period_end, control.cancel_at) > p_when)
  from penpal_internal.research_billing_payments(p_owner_id,p_when) p
  left join lateral (
    select e.cancel_at from public.research_billing_events e where e.subscription_id = p.subscription_id
      and e.kind in ('cancel','resume') and e.occurred_at <= p_when
    order by e.occurred_at desc, e.cancel_at asc nulls last, e.position desc limit 1
  ) control on true
  where p.period_start <= p_when and p.refunded_minor < p.amount_minor;
$$;

create function public.read_research_billing(p_owner_id uuid)
returns jsonb language sql stable security invoker set search_path = pg_catalog as $$
  with latest as (
    select s.id from public.research_billing_subscriptions s where s.owner_id = p_owner_id
    order by s.created_at desc, s.id limit 1
  ), last_payment_signal as (
    select e.kind from latest s join public.research_billing_events e on e.subscription_id = s.id
    where e.kind in ('paid','failed') and e.occurred_at <= statement_timestamp()
    order by e.occurred_at desc, (e.kind = 'paid') desc, e.position desc limit 1
  ), last_control as (
    select e.cancel_at from latest s join public.research_billing_events e on e.subscription_id = s.id
    where e.kind in ('cancel','resume') and e.occurred_at <= statement_timestamp()
    order by e.occurred_at desc, e.cancel_at asc nulls last, e.position desc limit 1
  ), payments as (
    select * from penpal_internal.research_billing_payments(p_owner_id,statement_timestamp())
  )
  select jsonb_build_object(
    'accessUntil', penpal_internal.research_billing_access_until(p_owner_id,statement_timestamp()),
    'renewalFailed', coalesce((select kind = 'failed' from last_payment_signal),false),
    'cancellationAt', (select cancel_at from last_control),
    'payments', (select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.receipt_id, 'paidAt', p.paid_at, 'currency', p.currency, 'amountMinor', p.amount_minor,
      'refundedMinor', p.refunded_minor, 'periodStart', p.period_start, 'periodEnd', p.period_end
    ) order by p.paid_at desc, p.receipt_id), '[]') from payments p)
  )
  from latest;
$$;

create function public.read_research_billing_receipt(p_owner_id uuid, p_receipt_id uuid)
returns jsonb language sql stable security invoker set search_path = pg_catalog as $$
  select jsonb_build_object(
    'id', p.receipt_id, 'paidAt', p.paid_at, 'currency', p.currency, 'amountMinor', p.amount_minor,
    'refundedMinor', p.refunded_minor, 'periodStart', p.period_start, 'periodEnd', p.period_end
  )
  from penpal_internal.research_billing_payments(p_owner_id,statement_timestamp()) p
  where p.receipt_id = p_receipt_id;
$$;

revoke all on function public.record_research_billing_event(text,text,text,text,timestamptz,text,text,integer,timestamptz,timestamptz,timestamptz),
  penpal_internal.research_billing_payments(uuid,timestamptz), penpal_internal.research_billing_access_until(uuid,timestamptz),
  public.read_research_billing(uuid), public.read_research_billing_receipt(uuid,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.record_research_billing_event(text,text,text,text,timestamptz,text,text,integer,timestamptz,timestamptz,timestamptz),
  penpal_internal.research_billing_payments(uuid,timestamptz), penpal_internal.research_billing_access_until(uuid,timestamptz),
  public.read_research_billing(uuid), public.read_research_billing_receipt(uuid,uuid) to service_role;

create or replace function penpal_internal.research_model_usage(p_owner_id uuid, p_now timestamptz)
returns jsonb language sql stable security invoker set search_path = pg_catalog
as $$
  with bounds as (
    select (date_trunc('day', p_now at time zone 'UTC') at time zone 'UTC') as day_start,
      (date_trunc('month', p_now at time zone 'UTC') at time zone 'UTC') as month_start
  ), access as (
    select p.plan, e.expires_at, p.daily_units, p.monthly_units
    from (
      select 'researcher' as plan, penpal_internal.research_billing_access_until(p_owner_id,p_now) as expires_at
      union all
      select g.plan, g.expires_at from public.research_access_grants g where g.owner_id = p_owner_id
      union all
      select 'free', null
    ) e join public.research_usage_plans p on p.plan = e.plan
    where e.expires_at > p_now or e.plan = 'free'
    order by case e.plan when 'researcher' then 2 when 'cohort' then 1 else 0 end desc, e.expires_at desc nulls last
    limit 1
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

create or replace function public.read_research_privacy_snapshot(p_owner_id uuid, p_project_id uuid)
returns jsonb language plpgsql stable security invoker set search_path = pg_catalog as $$
declare
  snapshot jsonb := public.read_research_data_snapshot(p_owner_id, p_project_id);
begin
  if p_project_id is null and snapshot->>'status' = 'ready' then
    snapshot := jsonb_set(snapshot, '{data,account,privacy}', jsonb_build_object(
      'projectDeletionRequests', (select coalesce(jsonb_agg(r order by r.requested_at, r.id), '[]')
        from public.research_project_deletion_requests r where r.owner_id = p_owner_id),
      'feedback', (select coalesce(jsonb_agg(f order by f.created_at, f.id), '[]')
        from public.research_feedback f where f.owner_id = p_owner_id),
      'pilotParticipation', (select to_jsonb(e) - 'owner_id'
        from public.research_pilot_enrollments e where e.owner_id = p_owner_id),
      'billing', public.read_research_billing(p_owner_id)
    ));
    if octet_length((snapshot->'data')::text) > 32 * 1024 * 1024 then
      return jsonb_build_object('status', 'too-large');
    end if;
  end if;
  return snapshot;
end;
$$;
