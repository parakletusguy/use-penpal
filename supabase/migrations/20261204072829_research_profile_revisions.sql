create table public.research_profile_revisions (
  project_id uuid not null,
  owner_id uuid not null,
  version integer not null check (version >= 0),
  profile jsonb not null check (jsonb_typeof(profile) = 'object'),
  changed_fields text[] not null,
  operation_id uuid,
  created_at timestamptz not null default now(),
  primary key (project_id, version),
  unique (project_id, operation_id),
  foreign key (project_id, owner_id) references public.research_projects (id, owner_id) on delete cascade,
  check ((version = 0) = (operation_id is null)),
  check ((version = 0) = (cardinality(changed_fields) = 0))
);

create table public.research_profile_reviews (
  project_id uuid not null,
  owner_id uuid not null,
  area text not null check (area in ('manuscript', 'citations', 'analysis')),
  changed_version integer not null check (changed_version > 0),
  changed_fields text[] not null check (cardinality(changed_fields) > 0),
  reviewed_version integer check (reviewed_version between 1 and changed_version),
  reviewed_at timestamptz,
  primary key (project_id, area),
  foreign key (project_id, owner_id) references public.research_projects (id, owner_id) on delete cascade,
  foreign key (project_id, changed_version) references public.research_profile_revisions (project_id, version) on delete cascade,
  check ((reviewed_version is null) = (reviewed_at is null))
);

alter table public.research_profile_revisions enable row level security;
alter table public.research_profile_reviews enable row level security;
revoke all on public.research_profile_revisions, public.research_profile_reviews from public, anon, authenticated, service_role;
grant select on public.research_profile_revisions, public.research_profile_reviews to authenticated;
grant select, insert on public.research_profile_revisions, public.research_profile_reviews to service_role;
grant update (changed_version, changed_fields, reviewed_version, reviewed_at) on public.research_profile_reviews to service_role;
create policy "Read own research profile revisions" on public.research_profile_revisions for select to authenticated
  using ((select auth.uid()) = owner_id and coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false) = false);
create policy "Read own research profile reviews" on public.research_profile_reviews for select to authenticated
  using ((select auth.uid()) = owner_id and coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false) = false);

create function public.commit_research_profile(
  p_owner_id uuid, p_project_id uuid, p_version integer, p_operation_id uuid, p_profile jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog
as $$
declare
  project public.research_projects%rowtype;
  current_profile public.research_profile_revisions%rowtype;
  replay public.research_profile_revisions%rowtype;
  previous jsonb;
  current_version integer;
  next_version integer;
  changed text[];
begin
  if p_operation_id is null or p_version is null or p_version < 0
    or jsonb_typeof(p_profile) is distinct from 'object'
    or octet_length(p_profile::text) > 180000
    or not (p_profile ?& array['topic','problem','questions','objectives','hypotheses','methods','population','variables','terms','documentRules','dataStage']) then
    return jsonb_build_object('status','invalid');
  end if;

  select * into project from public.research_projects
    where id = p_project_id and owner_id = p_owner_id for no key update;
  if not found then return jsonb_build_object('status','not-found'); end if;

  select * into replay from public.research_profile_revisions
    where project_id = p_project_id and owner_id = p_owner_id and operation_id = p_operation_id;
  if found then
    if replay.version - 1 <> p_version or replay.profile is distinct from p_profile then
      return jsonb_build_object('status','invalid');
    end if;
    return jsonb_build_object('status','saved','version',replay.version);
  end if;

  select * into current_profile from public.research_profile_revisions
    where project_id = p_project_id and owner_id = p_owner_id order by version desc limit 1;
  current_version := coalesce(current_profile.version, 0);
  if current_version <> p_version then return jsonb_build_object('status','conflict'); end if;
  previous := coalesce(current_profile.profile, jsonb_build_object(
    'topic', project.title, 'problem', '', 'questions', '[]'::jsonb, 'objectives', '[]'::jsonb,
    'hypotheses', '[]'::jsonb, 'methods', '', 'population', '', 'variables', '[]'::jsonb, 'terms', '[]'::jsonb,
    'documentRules', '', 'dataStage', 'unknown'));

  select coalesce(array_agg(key order by key), '{}'::text[]) into changed
    from jsonb_each(p_profile) entry(key, value) where value is distinct from (previous->key);
  if cardinality(changed) = 0 then return jsonb_build_object('status','saved','version',current_version); end if;
  next_version := current_version + 1;

  if current_profile.version is null then
    insert into public.research_profile_revisions (project_id, owner_id, version, profile, changed_fields, created_at)
      values (p_project_id, p_owner_id, 0, previous, '{}'::text[], project.created_at);
  end if;
  insert into public.research_profile_revisions (project_id, owner_id, version, profile, changed_fields, operation_id)
    values (p_project_id, p_owner_id, next_version, p_profile, changed, p_operation_id);

  insert into public.research_profile_reviews as review (project_id, owner_id, area, changed_version, changed_fields)
    select p_project_id, p_owner_id, scope.area, next_version,
      array(select key from unnest(changed) as fields(key) where key = any(scope.dependencies) order by key)
    from (values
      ('manuscript', changed),
      ('citations', array['topic','problem','questions','objectives','methods','population','terms','documentRules']),
      ('analysis', array['questions','objectives','hypotheses','methods','population','variables','dataStage'])
    ) as scope(area, dependencies)
    where changed && scope.dependencies
  on conflict (project_id, area) do update
    set changed_version = excluded.changed_version,
      changed_fields = case when review.reviewed_version = review.changed_version then excluded.changed_fields
        else array(select distinct key from unnest(review.changed_fields || excluded.changed_fields) as fields(key) order by key) end;
  return jsonb_build_object('status','saved','version',next_version);
end;
$$;

revoke all on function public.commit_research_profile(uuid,uuid,integer,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.commit_research_profile(uuid,uuid,integer,uuid,jsonb) to service_role;
