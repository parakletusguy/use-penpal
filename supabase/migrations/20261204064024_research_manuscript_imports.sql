create table public.research_manuscript_imports (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  owner_id uuid not null,
  file_name text not null check (char_length(btrim(file_name)) between 1 and 180),
  format text not null check (format in ('docx', 'pdf', 'txt')),
  size_bytes integer not null check (size_bytes between 1 and 3145728),
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  original bytea not null check (octet_length(original) = size_bytes),
  state text not null check (state in ('ready', 'partial', 'needs-text', 'failed')),
  sections jsonb not null check (jsonb_typeof(sections) = 'array'),
  notices text[] not null default '{}'::text[],
  created_at timestamptz not null default now(),
  unique (project_id, sha256),
  unique (id, project_id, owner_id),
  foreign key (project_id, owner_id) references public.research_projects (id, owner_id) on delete cascade,
  check ((state in ('ready', 'partial')) = (jsonb_array_length(sections) > 0))
);

create table public.research_manuscript_import_applications (
  project_id uuid not null,
  owner_id uuid not null,
  version integer not null,
  import_id uuid not null,
  mapping jsonb not null check (jsonb_typeof(mapping) = 'array'),
  primary key (project_id, version),
  foreign key (project_id, version) references public.research_project_revisions (project_id, version) on delete cascade,
  foreign key (import_id, project_id, owner_id)
    references public.research_manuscript_imports (id, project_id, owner_id) on delete cascade
);
create index manuscript_import_applications_source_idx on public.research_manuscript_import_applications (import_id);

alter table public.research_manuscript_imports enable row level security;
alter table public.research_manuscript_import_applications enable row level security;
revoke all on public.research_manuscript_imports, public.research_manuscript_import_applications
  from public, anon, authenticated, service_role;
grant select (id, project_id, owner_id, file_name, format, size_bytes, sha256, state, sections, notices, created_at)
  on public.research_manuscript_imports to authenticated;
grant select on public.research_manuscript_import_applications to authenticated;
grant select, insert on public.research_manuscript_imports, public.research_manuscript_import_applications to service_role;

create policy "Read own manuscript imports" on public.research_manuscript_imports for select to authenticated
  using ((select auth.uid()) = owner_id and coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false) = false);
create policy "Read own manuscript import applications" on public.research_manuscript_import_applications for select to authenticated
  using ((select auth.uid()) = owner_id and coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false) = false);

create function public.apply_research_manuscript_import(
  p_owner_id uuid, p_project_id uuid, p_import_id uuid, p_base_version integer,
  p_operation_id uuid, p_document jsonb, p_mapping jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog
as $$
declare
  saved jsonb;
  applied public.research_manuscript_import_applications%rowtype;
begin
  if jsonb_typeof(p_mapping) is distinct from 'array' or jsonb_array_length(p_mapping) = 0 then
    return jsonb_build_object('status','invalid');
  end if;
  perform 1 from public.research_manuscript_imports where id = p_import_id and project_id = p_project_id
    and owner_id = p_owner_id and state in ('ready', 'partial');
  if not found then return jsonb_build_object('status','not-found'); end if;

  saved := public.commit_research_project_revision(
    p_owner_id, p_project_id, p_base_version, p_operation_id, 'manual', p_document, null, null);
  if saved->>'status' <> 'saved' then return saved; end if;

  insert into public.research_manuscript_import_applications (project_id, owner_id, version, import_id, mapping)
    values (p_project_id, p_owner_id, (saved->>'version')::integer, p_import_id, p_mapping)
    on conflict (project_id, version) do nothing;
  select * into applied from public.research_manuscript_import_applications
    where project_id = p_project_id and owner_id = p_owner_id and version = (saved->>'version')::integer;
  if applied.import_id is distinct from p_import_id or applied.mapping is distinct from p_mapping then
    return jsonb_build_object('status','invalid');
  end if;
  return saved;
end;
$$;

revoke all on function public.apply_research_manuscript_import(uuid,uuid,uuid,integer,uuid,jsonb,jsonb)
  from public, anon, authenticated;
grant execute on function public.apply_research_manuscript_import(uuid,uuid,uuid,integer,uuid,jsonb,jsonb) to service_role;
