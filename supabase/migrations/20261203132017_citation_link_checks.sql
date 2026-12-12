create table public.research_source_link_checks (
  source_id uuid primary key,
  project_id uuid not null,
  owner_id uuid not null,
  doi text not null check (char_length(doi) <= 400 and doi ~ '^10\.[0-9]{4,9}/[^[:space:]]+$'),
  status text not null check (status in ('available', 'missing')),
  checked_at timestamptz not null default now(),
  foreign key (source_id, project_id, owner_id)
    references public.research_sources (id, project_id, owner_id) on delete cascade
);
create index research_source_link_checks_project_idx on public.research_source_link_checks (project_id, owner_id);
revoke all on public.research_source_link_checks from public, anon, authenticated, service_role;
grant select on public.research_source_link_checks to authenticated;
grant select, insert, update on public.research_source_link_checks to service_role;
alter table public.research_source_link_checks enable row level security;
create policy "Read own citation link checks" on public.research_source_link_checks for select to authenticated
  using ((select auth.uid()) = owner_id and coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false) = false);

create function public.record_research_source_link_checks(p_project_id uuid, p_owner_id uuid, p_checks jsonb)
returns void
language sql
security invoker
set search_path = pg_catalog
as $$
  insert into public.research_source_link_checks as previous (source_id, project_id, owner_id, doi, status, checked_at)
  select source.id, source.project_id, source.owner_id, batch.doi, batch.status, batch.checked_at
  from jsonb_to_recordset(p_checks) as batch(source_id uuid, doi text, status text, checked_at timestamptz)
  join public.research_sources source on source.id = batch.source_id and source.project_id = p_project_id
    and source.owner_id = p_owner_id and source.record->>'doi' = batch.doi
  on conflict (source_id) do update set doi = excluded.doi, status = excluded.status, checked_at = excluded.checked_at
    where excluded.checked_at >= previous.checked_at;
$$;
revoke all on function public.record_research_source_link_checks(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.record_research_source_link_checks(uuid, uuid, jsonb) to service_role;
