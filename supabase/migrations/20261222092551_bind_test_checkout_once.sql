-- An initialized checkout may already have settled before its signed payment arrives.
-- Serialize the final binding with account ledger changes, even across deployments.
create function public.bind_research_test_checkout(
  p_owner_id uuid, p_provider text, p_external_key text, p_amount_minor integer, p_previous_id uuid
)
returns boolean language plpgsql security invoker set search_path = pg_catalog as $$
declare
  latest uuid;
begin
  if p_owner_id is null or p_provider is null or p_provider collate "C" !~ '^b1-[a-f0-9]{36}$'
    or p_external_key is null or p_external_key collate "C" !~ '^PLN_[A-Za-z0-9]{1,60}\.pp-[a-f0-9]{32}$'
    or p_amount_minor is null or p_amount_minor <= 0 then return false; end if;

  perform pg_advisory_xact_lock(hashtextextended(p_owner_id::text, 5512));
  if exists (select 1 from public.research_pilot_enrollments where owner_id = p_owner_id)
    or penpal_internal.research_billing_access_until(p_owner_id,clock_timestamp()) is not null
  then return false; end if;

  select id into latest from public.research_billing_subscriptions
    where owner_id = p_owner_id and provider = p_provider
    order by created_at desc, id limit 1;
  -- The server checked the provider's current status for this exact prior subscription.
  -- A new or unconfirmed checkout must never be treated as a finished subscription.
  if latest is distinct from p_previous_id or (latest is not null and not exists (
    select 1 from public.research_billing_events where subscription_id = latest and kind = 'paid'
  )) then return false; end if;

  insert into public.research_billing_subscriptions(owner_id,provider,external_key,currency,amount_minor,created_at)
    values (p_owner_id,p_provider,p_external_key,'NGN',p_amount_minor,clock_timestamp())
    on conflict (provider,external_key) do nothing;
  return found;
end;
$$;
revoke all on function public.bind_research_test_checkout(uuid,text,text,integer,uuid)
  from public, anon, authenticated;
grant execute on function public.bind_research_test_checkout(uuid,text,text,integer,uuid) to service_role;
