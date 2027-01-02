#!/bin/sh
# Only inside the disposable database container. Keep the verified restore intact.
set -eu
createdb -U postgres -T penpal_restore penpal_budget_race
sql() {
  psql -X -q -v ON_ERROR_STOP=1 -U postgres -d penpal_budget_race "$@"
}

sql <<'SQL'
create table public.ci_budget_attempts as
  select n, gen_random_uuid() as owner_id, gen_random_uuid() as request_id, null::jsonb as receipt
  from generate_series(1,2) as n;
insert into auth.users (id, email)
  select owner_id, 'budget-' || n || '@penpal.example.test' from public.ci_budget_attempts;
SQL

reserve() {
  sql -v attempt="$1" <<'SQL'
begin;
set local statement_timeout = '15s';
set local application_name = 'penpal-budget-race';
select owner_id, request_id from public.ci_budget_attempts where n = :attempt \gset
set local role service_role;
select public.reserve_etta_provider_usage(:'owner_id', :'request_id', 'gpt-6.1-terra',
  'claim-check', 100, 'CI-race', 100, 70, array[50]::bigint[]) as reply \gset
reset role;
update public.ci_budget_attempts set receipt = :'reply'::jsonb where n = :attempt
  returning receipt->>'status' = 'reserved' as won \gset
\if :won
-- Observe the other connection waiting on this transaction before releasing the hold.
do $$
begin
  for i in 1..500 loop
    perform pg_stat_clear_snapshot();
    if exists (select from pg_stat_activity where datname = current_database()
      and application_name = 'penpal-budget-race' and pg_backend_pid() = any(pg_blocking_pids(pid)))
    then return; end if;
    perform pg_sleep(0.02);
  end loop;
  raise exception 'The two budget transactions did not contend';
end
$$;
\endif
commit;
SQL
}

reserve 1 &
first=$!
reserve 2 &
second=$!
wait "$first"
wait "$second"

sql <<'SQL'
do $$
declare
  winner public.ci_budget_attempts%rowtype;
  other public.ci_budget_attempts%rowtype;
  denied constant jsonb := '{"status":"provider-limited","alerts":[]}';
begin
  select * into strict winner from public.ci_budget_attempts where receipt = '{"status":"reserved","alerts":[50]}';
  select * into strict other from public.ci_budget_attempts where receipt = denied;
  if not exists (select from public.research_model_reservations where owner_id = winner.owner_id and id = winner.request_id)
    or exists (select from public.research_model_reservations where owner_id = other.owner_id)
  then raise exception 'Incorrect account reservation after the race'; end if;

  for stage in 1..2 loop
    if (select count(*) from penpal_internal.etta_provider_holds where project = 'CI-race') <> 1
      or not exists (
        select from penpal_internal.etta_provider_holds h
        join penpal_internal.etta_provider_months m using (project, month_start)
        where h.project = 'CI-race' and h.id = winner.request_id and h.hold_micros = 70
          and h.outcome is null and m.used_micros = 70 and m.alerted_micros = array[50]::bigint[]
      )
    then raise exception 'Wrong provider hold or alert at stage %', stage; end if;
    exit when stage = 2;

    delete from auth.users where id = winner.owner_id;
    if not found or exists (select from public.research_model_reservations where owner_id = winner.owner_id)
    then raise exception 'The deleted owner retained a model reservation'; end if;
    set local role service_role;
    if public.reserve_etta_provider_usage(other.owner_id, gen_random_uuid(), 'gpt-6.1-terra',
      'claim-check', 100, 'CI-race', 100, 70, array[50]::bigint[]) is distinct from denied
    then raise exception 'Owner deletion reopened the provider budget'; end if;
    reset role;
  end loop;
end
$$;
select 'Two owners contended, one hold and one alert survived owner deletion' as result;
SQL
