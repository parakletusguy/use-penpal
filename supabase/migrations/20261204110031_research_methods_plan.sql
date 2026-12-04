create table public.research_methods_revisions (
  project_id uuid not null,
  owner_id uuid not null,
  version integer not null check (version > 0),
  profile_version integer not null check (profile_version >= 0),
  operation_id uuid not null,
  plan jsonb not null check (jsonb_typeof(plan) = 'object' and octet_length(plan::text) <= 250000),
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (project_id, version),
  unique (project_id, operation_id),
  foreign key (project_id, owner_id) references public.research_projects(id, owner_id) on delete cascade
);

alter table public.research_methods_revisions enable row level security;
revoke all on public.research_methods_revisions from public, anon, authenticated, service_role;
grant select on public.research_methods_revisions to authenticated;
grant select, insert on public.research_methods_revisions to service_role;
create policy "Read own project methods revisions" on public.research_methods_revisions to authenticated
  using (owner_id = (select auth.uid()) and not coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false)
    and exists (select 1 from public.research_projects project
      where project.id = research_methods_revisions.project_id and project.lifecycle <> 'trashed'));

create function public.save_research_methods_plan(
  p_owner_id uuid, p_project_id uuid, p_version integer, p_profile_version integer,
  p_operation_id uuid, p_plan jsonb, p_confirm boolean
)
returns jsonb language plpgsql security invoker set search_path = pg_catalog
as $$
declare
  saved public.research_methods_revisions%rowtype;
  current_version integer;
  current_profile integer;
begin
  if p_operation_id is null or p_confirm is null or p_version is null or p_version not between 0 and 2000000000
    or p_profile_version is null or p_profile_version < 0
    or jsonb_typeof(p_plan) is distinct from 'object' or octet_length(p_plan::text) > 250000 then
    return jsonb_build_object('status','invalid');
  end if;
  -- Serialize profile and methods writes on the project row.
  perform 1 from public.research_projects
    where id = p_project_id and owner_id = p_owner_id and lifecycle <> 'trashed' for no key update;
  if not found then return jsonb_build_object('status','not-found'); end if;

  select * into saved from public.research_methods_revisions
    where project_id = p_project_id and owner_id = p_owner_id and operation_id = p_operation_id;
  if found then
    if saved.plan is distinct from p_plan or saved.version <> p_version + 1
      or saved.profile_version <> p_profile_version or (saved.confirmed_at is not null) <> p_confirm then
      return jsonb_build_object('status','invalid');
    end if;
    return jsonb_build_object('status','saved','revision',to_jsonb(saved) - 'owner_id' - 'project_id' - 'operation_id');
  end if;

  select coalesce(max(version),0) into current_version from public.research_methods_revisions
    where project_id = p_project_id and owner_id = p_owner_id;
  select coalesce(max(version),0) into current_profile from public.research_profile_revisions
    where project_id = p_project_id and owner_id = p_owner_id;
  if current_version <> p_version then return jsonb_build_object('status','conflict'); end if;
  if current_profile <> p_profile_version then return jsonb_build_object('status','profile-conflict'); end if;
  insert into public.research_methods_revisions (project_id,owner_id,version,profile_version,operation_id,plan,confirmed_at)
    values (p_project_id,p_owner_id,p_version + 1,p_profile_version,p_operation_id,p_plan,
      case when p_confirm then clock_timestamp() end) returning * into saved;
  return jsonb_build_object('status','saved','revision',to_jsonb(saved) - 'owner_id' - 'project_id' - 'operation_id');
end;
$$;

revoke all on function public.save_research_methods_plan(uuid,uuid,integer,integer,uuid,jsonb,boolean) from public, anon, authenticated;
grant execute on function public.save_research_methods_plan(uuid,uuid,integer,integer,uuid,jsonb,boolean) to service_role;
