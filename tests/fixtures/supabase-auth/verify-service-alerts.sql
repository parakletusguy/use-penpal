-- Only the disposable CI database uses these synthetic rates and thresholds.
do $$
declare
  fn text := 'public.record_research_service_signal(uuid,text,boolean,numeric,boolean,numeric,integer)';
begin
  if has_function_privilege('anon', fn, 'EXECUTE') or has_function_privilege('authenticated', fn, 'EXECUTE')
    or not has_function_privilege('service_role', fn, 'EXECUTE')
    or exists (select from pg_class where oid in ('penpal_internal.etta_monitor_keys'::regclass,
      'penpal_internal.etta_monitor_windows'::regclass) and not relrowsecurity)
  then raise exception 'Service monitor permissions failed'; end if;

  -- Reconcile the paid holds after the researcher has been deleted in this disposable fixture.
  if (select count(*) from penpal_internal.etta_provider_holds where project='ci-model') <> 6
    or (select count(*) from penpal_internal.etta_provider_holds where project='ci-model'
        and outcome='reported' and actual_micros is null) <> 4
    or (select count(*) from penpal_internal.etta_provider_holds where project='ci-model'
        and outcome='reported' and actual_micros=30) <> 2
    or (select sum(used_micros) from penpal_internal.etta_provider_months where project='ci-model')
        is distinct from (select sum(coalesce(actual_micros,hold_micros))
          from penpal_internal.etta_provider_holds where project='ci-model')
    or exists (select from penpal_internal.etta_provider_months where project='ci-model'
        and alerted_micros <> array[1]::bigint[])
  then raise exception 'Monthly provider budget differs from dispatched fixture traffic'; end if;

  -- Two blocked requests failed before dispatch. Two malformed claims, the original
  -- valid check and its replacement reported totals without a breakdown.
  -- Both successful writing requests supplied a breakdown. Replays and local limits are excluded.
  if (select sum(amount) from penpal_internal.etta_monitor_windows where service='model' and metric='errors') is distinct from 4
    or (select sum(amount) from penpal_internal.etta_monitor_windows where metric='estimated_usd') is distinct from 0.00006
    or (select sum(amount) from penpal_internal.etta_monitor_windows where metric='unpriced') is distinct from 4
    or not exists (select from penpal_internal.etta_monitor_windows where service='openalex' and metric='errors')
    or exists (select from penpal_internal.etta_monitor_windows where not triggered or service='analysis')
    or (select sum(amount) from penpal_internal.etta_monitor_windows where service='scanner') is distinct from 1
  then raise exception 'Service monitor counters differ from fixture traffic'; end if;
end;
$$;
select 'Service alerts verified across model validation, search fallback, cost coverage and concurrent replay' as result;
