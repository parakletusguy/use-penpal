-- Before an optional provider call, check the applicable service contract.
-- Read only catalog metadata. Do not reserve funds or touch a customer record.
create function public.read_research_provider_readiness()
returns jsonb language sql stable security invoker set search_path = pg_catalog as $$
  with required(feature, signature, returns_type) as (
    values
      ('etta', 'public.reserve_etta_provider_usage(uuid,uuid,text,text,integer,text,bigint,bigint,bigint[])', 'jsonb'),
      ('etta', 'public.settle_etta_provider_usage(uuid,uuid,text,integer,text,bigint)', 'boolean'),
      ('checkout', 'public.bind_research_test_checkout(uuid,text,text,integer,uuid)', 'boolean'),
      ('checkout', 'public.read_research_billing(uuid)', 'jsonb'),
      ('checkout', 'public.read_research_billing_receipt(uuid,uuid)', 'jsonb'),
      ('checkout', 'public.record_research_billing_event(text,text,text,text,timestamptz,text,text,integer,timestamptz,timestamptz,timestamptz)', 'text')
  ), routines as (
    select r.feature, bool_and(coalesce(p.oid is not null and not p.prosecdef
      and p.prorettype = r.returns_type::regtype
      and has_function_privilege('service_role',p.oid,'EXECUTE')
      and not has_function_privilege('anon',p.oid,'EXECUTE')
      and not has_function_privilege('authenticated',p.oid,'EXECUTE'),false)) as ready
    from required r left join pg_proc p on p.oid=to_regprocedure(r.signature)
    group by r.feature
  ), stores(feature, relation) as (
    values ('etta','penpal_internal.etta_provider_months'), ('etta','penpal_internal.etta_provider_holds'),
      ('checkout','public.research_billing_subscriptions'), ('checkout','public.research_billing_events')
  ), relations as (
    select s.feature, bool_and(coalesce(c.relrowsecurity
      and has_table_privilege('service_role',c.oid,'SELECT')
      and has_table_privilege('service_role',c.oid,'INSERT')
      and not has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE')
      and not has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE'),false)) as ready
    from stores s left join pg_class c on c.oid=to_regclass(s.relation)
    group by s.feature
  ), ledger as (
    select case when to_regclass('public.research_billing_events') is not null then
      to_regclass(pg_get_serial_sequence('public.research_billing_events','position')) end as seq
  )
  select jsonb_object_agg(r.feature, coalesce(r.ready and t.ready and
    (r.feature <> 'checkout' or (seq is not null
      and not has_sequence_privilege('anon',seq,'SELECT,USAGE,UPDATE')
      and not has_sequence_privilege('authenticated',seq,'SELECT,USAGE,UPDATE'))),false))
  from routines r join relations t using (feature) cross join ledger;
$$;
revoke all on function public.read_research_provider_readiness() from public, anon, authenticated, service_role;
grant execute on function public.read_research_provider_readiness() to service_role;
