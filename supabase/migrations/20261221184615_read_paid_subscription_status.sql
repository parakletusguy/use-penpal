-- An unfinished checkout has a binding but cannot replace the status of a paid period.
-- Replacing both functions retains their service-only execute grants.
-- The PLN_*.pp-* binding is reserved for the Paystack trial. Label each payment from
-- its original subscription so the label survives refunds and disabling checkout.
create or replace function public.read_research_billing(p_owner_id uuid)
returns jsonb language sql stable security invoker set search_path = pg_catalog as $$
  with payments as (
    select p.*, s.external_key collate "C" ~ '^PLN_[A-Za-z0-9]{1,60}\.pp-[a-f0-9]{32}$' as is_test
    from penpal_internal.research_billing_payments(p_owner_id,statement_timestamp()) p
    join public.research_billing_subscriptions s on s.id = p.subscription_id and s.owner_id = p_owner_id
  ), access as materialized (
    select penpal_internal.research_billing_access_until(p_owner_id,statement_timestamp()) as access_until
  ), selected as (
    select a.access_until, signal.kind, control.cancel_at
    from public.research_billing_subscriptions s cross join access a
    left join lateral (
      select e.kind, e.occurred_at from public.research_billing_events e
      where e.subscription_id = s.id and e.kind in ('paid','failed') and e.occurred_at <= statement_timestamp()
      order by e.occurred_at desc, (e.kind = 'paid') desc, e.position desc limit 1
    ) signal on true
    left join lateral (
      select e.cancel_at, e.occurred_at from public.research_billing_events e
      where e.subscription_id = s.id and e.kind in ('cancel','resume') and e.occurred_at <= statement_timestamp()
      order by e.occurred_at desc, e.cancel_at asc nulls last, e.position desc limit 1
    ) control on true
    left join payments p on p.subscription_id = s.id
      and p.period_start <= statement_timestamp() and p.refunded_minor < p.amount_minor
    where s.owner_id = p_owner_id
    -- Prefer the charge providing the account's actual access end, then the latest
    -- payment or control signal. Empty bindings still represent pending first payments.
    order by (a.access_until is not null and p.receipt_id is not null
        and least(p.period_end,control.cancel_at) = a.access_until) desc,
      greatest(signal.occurred_at,control.occurred_at) desc nulls last,
      s.created_at desc, s.id
    limit 1
  )
  select jsonb_build_object(
    'accessUntil', selected.access_until,
    'renewalFailed', coalesce(selected.kind = 'failed',false),
    'cancellationAt', selected.cancel_at,
    'payments', (select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.receipt_id, 'paidAt', p.paid_at, 'currency', p.currency, 'amountMinor', p.amount_minor,
      'refundedMinor', p.refunded_minor, 'periodStart', p.period_start, 'periodEnd', p.period_end,
      'isTest', p.is_test
    ) order by p.paid_at desc, p.receipt_id), '[]') from payments p)
  )
  from selected;
$$;

create or replace function public.read_research_billing_receipt(p_owner_id uuid, p_receipt_id uuid)
returns jsonb language sql stable security invoker set search_path = pg_catalog as $$
  select jsonb_build_object(
    'id', p.receipt_id, 'paidAt', p.paid_at, 'currency', p.currency, 'amountMinor', p.amount_minor,
    'refundedMinor', p.refunded_minor, 'periodStart', p.period_start, 'periodEnd', p.period_end,
    'isTest', s.external_key collate "C" ~ '^PLN_[A-Za-z0-9]{1,60}\.pp-[a-f0-9]{32}$'
  )
  from penpal_internal.research_billing_payments(p_owner_id,statement_timestamp()) p
  join public.research_billing_subscriptions s on s.id = p.subscription_id and s.owner_id = p_owner_id
  where p.receipt_id = p_receipt_id;
$$;
