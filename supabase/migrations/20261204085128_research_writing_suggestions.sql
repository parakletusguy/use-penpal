create table public.research_writing_suggestions (
  id uuid primary key,
  project_id uuid not null,
  owner_id uuid not null,
  draft_version integer not null check (draft_version >= 0),
  profile_version integer not null check (profile_version >= 0),
  span jsonb not null check (jsonb_typeof(span) = 'object'),
  mode text not null check (mode in ('clarity','tone','paraphrase')),
  original text not null check (char_length(original) between 8 and 900),
  proposal text not null check (char_length(proposal) between 1 and 1200),
  explanation text not null check (char_length(explanation) between 1 and 350),
  section text not null check (char_length(section) between 1 and 120),
  sources jsonb not null check (jsonb_typeof(sources) = 'array'),
  abstract_source_id uuid,
  evidence jsonb check (jsonb_typeof(evidence) = 'object'),
  model text not null,
  skill_version text not null,
  status text not null default 'staged' check (status in ('staged','applied','rejected')),
  applied_version integer check (applied_version > draft_version),
  applied_text text check (char_length(applied_text) between 1 and 1200),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  unique (project_id, applied_version),
  foreign key (project_id, owner_id) references public.research_projects (id, owner_id) on delete cascade,
  foreign key (project_id, applied_version) references public.research_project_revisions (project_id, version) on delete cascade,
  check ((status = 'applied') = (applied_version is not null and applied_text is not null)),
  check ((applied_version is null) = (applied_text is null)),
  check ((status = 'staged') = (decided_at is null))
);
create index research_writing_suggestions_project_recent_idx
  on public.research_writing_suggestions (project_id, owner_id, created_at desc, id);

alter table public.research_writing_suggestions enable row level security;
revoke all on public.research_writing_suggestions from public, anon, authenticated, service_role;
grant select on public.research_writing_suggestions to authenticated;
grant select, insert on public.research_writing_suggestions to service_role;
grant update (status, applied_version, applied_text, decided_at) on public.research_writing_suggestions to service_role;
create policy "Read own writing suggestions" on public.research_writing_suggestions
  for select to authenticated using (
    owner_id = (select auth.uid()) and not coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false)
    and exists (select 1 from public.research_projects project
      where project.id = research_writing_suggestions.project_id and project.lifecycle <> 'trashed')
  );

create function public.decide_research_writing_suggestion(
  p_owner_id uuid, p_project_id uuid, p_id uuid, p_replacement text, p_document jsonb
)
returns jsonb language plpgsql security invoker set search_path = pg_catalog
as $$
declare
  project public.research_projects%rowtype;
  suggestion public.research_writing_suggestions%rowtype;
  saved jsonb;
  profile_version integer;
begin
  select * into project from public.research_projects where id = p_project_id and owner_id = p_owner_id
    and lifecycle <> 'trashed' for update;
  if not found then return jsonb_build_object('status','not-found'); end if;
  select * into suggestion from public.research_writing_suggestions
    where id = p_id and project_id = p_project_id and owner_id = p_owner_id for update;
  if not found then return jsonb_build_object('status','not-found'); end if;

  if p_replacement is null and p_document is null then
    if suggestion.status = 'applied' then return jsonb_build_object('status','conflict'); end if;
    if suggestion.status = 'staged' then
      update public.research_writing_suggestions set status = 'rejected', decided_at = clock_timestamp()
        where id = p_id and project_id = p_project_id and owner_id = p_owner_id;
    end if;
    return jsonb_build_object('status','rejected');
  end if;
  if p_replacement is null or char_length(btrim(p_replacement)) not between 1 and 1200
    or jsonb_typeof(p_document) is distinct from 'object' then
    return jsonb_build_object('status','invalid');
  end if;
  if suggestion.status = 'applied' and suggestion.applied_text = p_replacement then
    return jsonb_build_object('status','saved','version',suggestion.applied_version);
  end if;
  select coalesce(max(version),0) into profile_version from public.research_profile_revisions
    where project_id = p_project_id and owner_id = p_owner_id;
  if suggestion.status <> 'staged' or project.draft_version <> suggestion.draft_version
    or suggestion.profile_version <> profile_version then return jsonb_build_object('status','conflict'); end if;

  saved := public.commit_research_project_revision(p_owner_id, p_project_id, suggestion.draft_version,
    p_id, 'manual', p_document, null, null);
  if saved->>'status' <> 'saved' then return saved; end if;
  update public.research_writing_suggestions set status = 'applied', applied_version = (saved->>'version')::integer,
    applied_text = p_replacement, decided_at = clock_timestamp()
    where id = p_id and project_id = p_project_id and owner_id = p_owner_id;
  return saved;
end;
$$;

revoke all on function public.decide_research_writing_suggestion(uuid,uuid,uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.decide_research_writing_suggestion(uuid,uuid,uuid,text,jsonb) to service_role;
