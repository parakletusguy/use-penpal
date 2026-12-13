-- Hosted Supabase can install this function for its automatic RLS hook.
-- Restrict the function's grants while keeping the database event trigger enabled.
do $$
begin
  if exists (
    select 1
    from pg_catalog.pg_proc as fn
    join pg_catalog.pg_namespace as ns on ns.oid = fn.pronamespace
    where ns.nspname = 'public'
      and fn.proname = 'rls_auto_enable'
      and fn.pronargs = 0
      and fn.prorettype = 'pg_catalog.event_trigger'::regtype
  ) then
    revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
  end if;
end
$$;
