create table public.research_datasets (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  owner_id uuid not null,
  file_name text not null check (char_length(btrim(file_name)) between 1 and 180),
  format text not null check (format in ('csv', 'xlsx')),
  sheet_name text check (char_length(btrim(sheet_name)) between 1 and 180),
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  size_bytes integer not null check (size_bytes between 1 and 3145728),
  original bytea not null check (octet_length(original) = size_bytes),
  content jsonb not null check (jsonb_typeof(content) = 'object' and octet_length(content::text) <= 8388608),
  row_count integer not null check (row_count between 1 and 10000),
  column_count integer not null check (column_count between 1 and 80 and row_count * column_count <= 200000),
  parser_version integer not null check (parser_version > 0),
  created_at timestamptz not null default now(),
  check ((format = 'xlsx') = (sheet_name is not null)),
  unique nulls not distinct (project_id, sha256, sheet_name),
  unique (id, project_id, owner_id),
  foreign key (project_id, owner_id) references public.research_projects (id, owner_id) on delete cascade
);
create index research_datasets_project_created_idx on public.research_datasets (project_id, created_at desc, id desc);

create table public.research_dataset_revisions (
  dataset_id uuid not null,
  project_id uuid not null,
  owner_id uuid not null,
  version integer not null check (version > 0),
  operation_id uuid not null,
  settings jsonb not null check (jsonb_typeof(settings) = 'array' and octet_length(settings::text) <= 256000),
  restored_from integer check (restored_from >= 0 and restored_from < version),
  created_at timestamptz not null default now(),
  primary key (dataset_id, version),
  unique (dataset_id, operation_id),
  foreign key (dataset_id, project_id, owner_id) references public.research_datasets (id, project_id, owner_id) on delete cascade
);

alter table public.research_datasets enable row level security;
alter table public.research_dataset_revisions enable row level security;
revoke all on public.research_datasets, public.research_dataset_revisions from public, anon, authenticated, service_role;
grant select (id,project_id,owner_id,file_name,format,sheet_name,sha256,size_bytes,content,row_count,column_count,parser_version,created_at)
  on public.research_datasets to authenticated;
grant select on public.research_dataset_revisions to authenticated;
grant select, insert on public.research_datasets, public.research_dataset_revisions to service_role;

create policy "Read own datasets" on public.research_datasets for select to authenticated
  using (owner_id = (select auth.uid()) and not coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false)
    and exists (select 1 from public.research_projects p where p.id = research_datasets.project_id and p.lifecycle <> 'trashed'));
create policy "Read own dataset revisions" on public.research_dataset_revisions for select to authenticated
  using (owner_id = (select auth.uid()) and not coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false)
    and exists (select 1 from public.research_datasets d where d.id = research_dataset_revisions.dataset_id));

create function public.save_research_dataset_revision(p_owner_id uuid, p_project_id uuid, p_dataset_id uuid,
  p_version integer, p_operation_id uuid, p_settings jsonb, p_restored_from integer)
returns jsonb language plpgsql security invoker set search_path = pg_catalog
as $$
declare
  saved public.research_dataset_revisions%rowtype;
  expected_columns integer;
  current_version integer;
begin
  if p_version is null or p_version not between 0 and 2000000000 or p_operation_id is null
    or jsonb_typeof(p_settings) is distinct from 'array' or octet_length(p_settings::text) > 256000
    or (p_restored_from is not null and p_restored_from not between 0 and p_version) then
    return jsonb_build_object('status','invalid');
  end if;
  perform 1 from public.research_projects where id = p_project_id and owner_id = p_owner_id
    and lifecycle <> 'trashed' for no key update;
  if not found then return jsonb_build_object('status','not-found'); end if;
  select column_count into expected_columns from public.research_datasets where id = p_dataset_id
    and project_id = p_project_id and owner_id = p_owner_id;
  if not found then return jsonb_build_object('status','not-found'); end if;
  if jsonb_array_length(p_settings) <> expected_columns then return jsonb_build_object('status','invalid'); end if;

  select * into saved from public.research_dataset_revisions where dataset_id = p_dataset_id and operation_id = p_operation_id;
  if found then
    if saved.version <> p_version + 1 or saved.settings is distinct from p_settings
      or saved.restored_from is distinct from p_restored_from then return jsonb_build_object('status','invalid'); end if;
    return jsonb_build_object('status','saved','version',saved.version);
  end if;
  select coalesce(max(version),0) into current_version from public.research_dataset_revisions where dataset_id = p_dataset_id;
  if current_version <> p_version then return jsonb_build_object('status','conflict'); end if;
  if p_restored_from > 0 and not exists (
    select 1 from public.research_dataset_revisions where dataset_id = p_dataset_id
      and version = p_restored_from and settings = p_settings
  ) then return jsonb_build_object('status','invalid'); end if;

  insert into public.research_dataset_revisions (dataset_id, project_id, owner_id, version, operation_id, settings, restored_from)
    values (p_dataset_id,p_project_id,p_owner_id,p_version + 1,p_operation_id,p_settings,p_restored_from)
    returning * into saved;
  return jsonb_build_object('status','saved','version',saved.version);
end;
$$;

revoke all on function public.save_research_dataset_revision(uuid,uuid,uuid,integer,uuid,jsonb,integer) from public, anon, authenticated;
grant execute on function public.save_research_dataset_revision(uuid,uuid,uuid,integer,uuid,jsonb,integer) to service_role;
