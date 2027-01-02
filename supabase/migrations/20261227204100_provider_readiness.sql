-- Read the service prerequisites before an optional provider call. Never write a
-- reservation or invoke the billing routines just to find out if they are usable.
create function public.read_research_provider_readiness()
returns jsonb language sql stable security invoker set search_path = pg_catalog as $$
  -- Resolving a qualified name can itself require schema access. Guard the
  -- entire lookup before asking PostgreSQL to resolve private objects.
  select case when has_schema_privilege('service_role',to_regnamespace('public'),'USAGE')
    and has_schema_privilege('service_role',to_regnamespace('penpal_internal'),'USAGE')
    and exists (select from pg_roles where rolname='service_role' and rolbypassrls)
  then (
  with required(feature, signature, returns_type) as (
    values
      ('etta', 'public.reserve_etta_provider_usage(uuid,uuid,text,text,integer,text,bigint,bigint,bigint[])', 'jsonb'),
      ('etta', 'public.settle_etta_provider_usage(uuid,uuid,text,integer,text,bigint)', 'boolean'),
      ('etta', 'public.reserve_research_model_usage(uuid,uuid,text,text,integer)', 'text'),
      ('etta', 'public.settle_research_model_usage(uuid,uuid,text,integer)', 'boolean'),
      ('etta', 'public.reserve_research_evidence_search(uuid)', 'boolean'),
      ('etta', 'penpal_internal.research_model_usage(uuid,timestamptz)', 'jsonb'),
      ('checkout', 'public.bind_research_test_checkout(uuid,text,text,integer,uuid)', 'boolean'),
      ('checkout', 'public.read_research_billing(uuid)', 'jsonb'),
      ('checkout', 'public.read_research_billing_receipt(uuid,uuid)', 'jsonb'),
      ('checkout', 'public.record_research_billing_event(text,text,text,text,timestamptz,text,text,integer,timestamptz,timestamptz,timestamptz)', 'text'),
      -- Account limits and test checkout both read paid access.
      ('shared', 'penpal_internal.research_billing_access_until(uuid,timestamptz)', 'timestamptz'),
      ('shared', 'penpal_internal.research_billing_payments(uuid,timestamptz)', 'record')
  ), routines as (
    select r.feature, bool_and(coalesce(p.prokind='f' and not p.prosecdef
      and p.prorettype = r.returns_type::regtype and p.proretset = (r.returns_type='record')
      and has_function_privilege('service_role',p.oid,'EXECUTE')
      and not has_function_privilege('anon',p.oid,'EXECUTE')
      and not has_function_privilege('authenticated',p.oid,'EXECUTE'), false)) as ready
    from required r left join pg_proc p on p.oid=to_regprocedure(r.signature)
    group by r.feature
  ), stores(feature, relation, writes, updates) as (
    values
      ('etta','penpal_internal.etta_provider_months',true,array['used_micros','alerted_micros']),
      ('etta','penpal_internal.etta_provider_holds',true,array['outcome','actual_micros']),
      ('etta','public.research_evidence_model_usage',true,array['attempts','last_started_at']),
      ('etta','public.research_model_reservations',true,'{}'),
      ('etta','public.research_model_settlements',true,'{}'),
      ('etta','public.research_access_grants',false,'{}'),
      ('etta','public.research_usage_plans',false,'{}'),
      ('checkout','public.research_pilot_enrollments',false,'{}'),
      ('checkout','public.research_billing_subscriptions',true,'{}'),
      ('checkout','public.research_billing_events',true,'{}'),
      ('etta','public.research_billing_subscriptions',false,'{}'),
      ('etta','public.research_billing_events',false,'{}')
  ), relations as (
    -- An UPDATE grant on a single column does not appear in table grants.
    select s.feature, bool_and(coalesce(c.relkind='r' and c.relrowsecurity
      and has_table_privilege('service_role',c.oid,'SELECT')
      and (not s.writes or has_table_privilege('service_role',c.oid,'INSERT'))
      and not exists (
        select from unnest(s.updates) required_column(col)
        left join pg_attribute a on a.attrelid=c.oid and a.attname=col and a.attnum>0 and not a.attisdropped
        where has_column_privilege('service_role',c.oid,a.attnum,'UPDATE') is not true
      )
      and not exists (
        select from (values ('anon'), ('authenticated')) roles(browser)
        where has_any_column_privilege(browser::name,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
          or has_table_privilege(browser::name,c.oid,'DELETE,TRUNCATE,TRIGGER')
      ),false)) as ready
    from stores s left join pg_class c on c.oid=to_regclass(s.relation)
    group by s.feature
  ), prerequisites as (
    select (select ready from routines where feature='shared') as ready,
      case when exists (select from pg_attribute where attrelid=to_regclass('public.research_billing_events')
        and attname='position' and attidentity<>'' and not attisdropped) then
        to_regclass(pg_get_serial_sequence('public.research_billing_events','position')) end as seq
  )
  select jsonb_object_agg(r.feature, coalesce(p.ready and r.ready and t.ready and
    (r.feature <> 'checkout' or (p.seq is not null
      and not has_sequence_privilege('anon',p.seq,'SELECT,USAGE,UPDATE')
      and not has_sequence_privilege('authenticated',p.seq,'SELECT,USAGE,UPDATE'))),false))
  from routines r join relations t using (feature) cross join prerequisites p
  ) else jsonb_build_object('etta',false,'checkout',false) end;
$$;
revoke all on function public.read_research_provider_readiness() from public, anon, authenticated, service_role;
grant execute on function public.read_research_provider_readiness() to service_role;
