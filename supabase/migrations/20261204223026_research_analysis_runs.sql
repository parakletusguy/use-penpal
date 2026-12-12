create table public.research_analysis_runs (
  id uuid primary key,
  dataset_id uuid not null,
  project_id uuid not null,
  owner_id uuid not null,
  dataset_revision integer not null check (dataset_revision >= 0),
  parameters jsonb not null check (jsonb_typeof(parameters) = 'object' and octet_length(parameters::text) <= 24000),
  status text not null default 'running' check (status in ('running','completed','blocked','failed')),
  manifest jsonb check (jsonb_typeof(manifest) = 'object' and octet_length(manifest::text) <= 48000),
  result jsonb check (jsonb_typeof(result) = 'object' and octet_length(result::text) <= 8388608),
  error_code text check (error_code in ('worker-unavailable','expired')),
  created_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz,
  foreign key (dataset_id, project_id, owner_id) references public.research_datasets (id, project_id, owner_id) on delete cascade,
  check ((status = 'running') = (finished_at is null)),
  check ((status = 'failed') = (error_code is not null)),
  check ((status in ('completed','blocked') and manifest is not null and result->>'status' is not distinct from status)
    or (status in ('running','failed') and manifest is null and result is null))
);
create index research_analysis_runs_dataset_idx on public.research_analysis_runs (dataset_id, created_at desc, id desc);
create unique index research_analysis_runs_active_idx on public.research_analysis_runs (owner_id) where status = 'running';

alter table public.research_analysis_runs enable row level security;
revoke all on public.research_analysis_runs from public, anon, authenticated, service_role;
grant select on public.research_analysis_runs to authenticated;
grant select, insert, update (status,manifest,result,error_code,finished_at) on public.research_analysis_runs to service_role;
create policy "Read own analysis runs" on public.research_analysis_runs for select to authenticated
  using (owner_id = (select auth.uid()) and not coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false)
    and exists (select 1 from public.research_datasets d where d.id = research_analysis_runs.dataset_id));

create function public.begin_research_analysis(p_owner_id uuid, p_project_id uuid, p_dataset_id uuid,
  p_id uuid, p_revision integer, p_parameters jsonb)
returns text language plpgsql security invoker set search_path = pg_catalog
as $$
declare
  previous public.research_analysis_runs%rowtype;
begin
  if p_id is null or p_revision is null or p_revision < 0 or jsonb_typeof(p_parameters) is distinct from 'object'
    or octet_length(p_parameters::text) > 24000 then return 'invalid'; end if;
  if not exists (
    select 1 from public.research_datasets d join public.research_projects p on p.id = d.project_id
      where d.id = p_dataset_id and d.project_id = p_project_id and d.owner_id = p_owner_id and p.lifecycle <> 'trashed'
  ) or (p_revision > 0 and not exists (
    select 1 from public.research_dataset_revisions where dataset_id = p_dataset_id and version = p_revision
  )) then return 'not-found'; end if;

  perform pg_advisory_xact_lock(hashtextextended(p_owner_id::text, 37824));
  update public.research_analysis_runs set status = 'failed', error_code = 'expired', finished_at = clock_timestamp()
    where owner_id = p_owner_id and status = 'running' and created_at <= clock_timestamp() - interval '90 seconds';
  select * into previous from public.research_analysis_runs where id = p_id;
  if found then
    if previous.owner_id <> p_owner_id or previous.project_id <> p_project_id or previous.dataset_id <> p_dataset_id
      or previous.dataset_revision <> p_revision or previous.parameters is distinct from p_parameters then return 'conflict'; end if;
    return 'existing';
  end if;
  if exists (select 1 from public.research_analysis_runs where owner_id = p_owner_id and status = 'running') then return 'busy'; end if;
  insert into public.research_analysis_runs (id,dataset_id,project_id,owner_id,dataset_revision,parameters)
    values (p_id,p_dataset_id,p_project_id,p_owner_id,p_revision,p_parameters);
  return 'started';
exception when unique_violation then return 'conflict';
end;
$$;

create function public.finish_research_analysis(p_owner_id uuid, p_project_id uuid, p_dataset_id uuid,
  p_id uuid, p_status text, p_manifest jsonb, p_result jsonb)
returns boolean language plpgsql security invoker set search_path = pg_catalog
as $$
begin
  if p_status is null or p_status not in ('completed','blocked','failed') then return false; end if;
  update public.research_analysis_runs r set status = p_status, manifest = p_manifest, result = p_result,
    error_code = case when p_status = 'failed' then 'worker-unavailable' end, finished_at = clock_timestamp()
    where r.id = p_id and r.owner_id = p_owner_id and r.project_id = p_project_id and r.dataset_id = p_dataset_id
      and r.status = 'running' and r.created_at > clock_timestamp() - interval '90 seconds'
      and exists (select 1 from public.research_projects p where p.id = r.project_id and p.lifecycle <> 'trashed');
  return found;
end;
$$;

revoke all on function public.begin_research_analysis(uuid,uuid,uuid,uuid,integer,jsonb) from public, anon, authenticated;
grant execute on function public.begin_research_analysis(uuid,uuid,uuid,uuid,integer,jsonb) to service_role;
revoke all on function public.finish_research_analysis(uuid,uuid,uuid,uuid,text,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.finish_research_analysis(uuid,uuid,uuid,uuid,text,jsonb,jsonb) to service_role;
