create table public.research_project_revisions (
  project_id uuid not null,
  owner_id uuid not null,
  version integer not null check (version >= 0),
  document jsonb not null check (jsonb_typeof(document) = 'object'),
  citation_style text not null check (citation_style in ('apa', 'harvard1')),
  origin text not null check (origin in ('initial', 'manual', 'autosave', 'restored')),
  restored_from integer check (restored_from >= 0 and restored_from < version),
  operation_id uuid,
  created_at timestamptz not null,
  primary key (project_id, version),
  unique (project_id, operation_id),
  foreign key (project_id, owner_id) references public.research_projects (id, owner_id) on delete cascade,
  check ((origin = 'restored') = (restored_from is not null)),
  check ((origin = 'initial') = (operation_id is null))
);

alter table public.research_project_revisions enable row level security;
revoke all on public.research_project_revisions from public, anon, authenticated, service_role;
grant select on public.research_project_revisions to authenticated;
grant select, insert on public.research_project_revisions to service_role;
create policy "Read own draft revisions" on public.research_project_revisions for select to authenticated
  using ((select auth.uid()) = owner_id and coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false) = false);

create function public.commit_research_project_revision(
  p_owner_id uuid, p_project_id uuid, p_version integer, p_operation_id uuid,
  p_origin text, p_document jsonb, p_citation_style text, p_restore_version integer
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog
as $$
declare
  project public.research_projects%rowtype;
  replay public.research_project_revisions%rowtype;
  target public.research_project_revisions%rowtype;
  next_document jsonb;
  next_style text;
  next_version integer;
  saved_at timestamptz;
begin
  if p_operation_id is null or p_version is null or p_version < 0
    or p_origin is null or p_origin not in ('manual','autosave','restored')
    or (p_origin = 'restored') <> (p_restore_version is not null)
    or (p_citation_style is not null and p_citation_style not in ('apa','harvard1'))
    or (p_origin <> 'restored' and jsonb_typeof(p_document) is distinct from 'object') then
    return jsonb_build_object('status','invalid');
  end if;

  select * into project from public.research_projects
    where id = p_project_id and owner_id = p_owner_id for update;
  if not found then return jsonb_build_object('status','not-found'); end if;

  select * into replay from public.research_project_revisions
    where project_id = p_project_id and owner_id = p_owner_id and operation_id = p_operation_id;
  if found then
    if replay.version - 1 <> p_version or replay.origin <> p_origin
      or replay.restored_from is distinct from p_restore_version
      or (p_origin <> 'restored' and (replay.document is distinct from p_document
        or (p_citation_style is not null and replay.citation_style <> p_citation_style))) then
      return jsonb_build_object('status','invalid');
    end if;
    return jsonb_build_object('status','saved','version',replay.version);
  end if;

  if project.draft_version <> p_version then return jsonb_build_object('status','conflict'); end if;
  if p_origin = 'restored' then
    select * into target from public.research_project_revisions
      where project_id = p_project_id and owner_id = p_owner_id and version = p_restore_version and version < p_version;
    if not found then return jsonb_build_object('status','missing-revision'); end if;
    next_document := target.document;
    next_style := target.citation_style;
  else
    next_document := p_document;
    next_style := coalesce(p_citation_style, project.citation_style);
    if exists (
      with requested as (
        select node->'attrs'->>'sourceId' as source_id, count(*) as uses
        from jsonb_array_elements(next_document->'content') as blocks(block)
        cross join lateral jsonb_array_elements(coalesce(block->'content', '[]'::jsonb)) as nodes(node)
        where node->>'type' = 'citation'
        group by 1
      ), previous as (
        select node->'attrs'->>'sourceId' as source_id, count(*) as uses
        from jsonb_array_elements(project.draft->'content') as blocks(block)
        cross join lateral jsonb_array_elements(coalesce(block->'content', '[]'::jsonb)) as nodes(node)
        where node->>'type' = 'citation'
        group by 1
      )
      select 1 from requested
      left join previous using (source_id)
      where requested.uses > coalesce(previous.uses, 0)
        and not exists (select 1 from public.research_sources source
          where source.project_id = p_project_id and source.owner_id = p_owner_id
            and source.id::text = requested.source_id
            and (source.verification = 'verified'
              or (source.verification = 'unresolved' and source.record->>'provider' = 'manual')))
    ) then return jsonb_build_object('status','invalid-source'); end if;
  end if;

  insert into public.research_project_revisions
    (project_id, owner_id, version, document, citation_style, origin, created_at)
    values (project.id, project.owner_id, project.draft_version, project.draft, project.citation_style, 'initial', project.updated_at)
    on conflict (project_id, version) do nothing;

  next_version := project.draft_version + 1;
  saved_at := clock_timestamp();
  update public.research_projects set draft = next_document, citation_style = next_style,
      draft_version = next_version, updated_at = saved_at
    where id = p_project_id and owner_id = p_owner_id;
  insert into public.research_project_revisions
    (project_id, owner_id, version, document, citation_style, origin, restored_from, operation_id, created_at)
    values (project.id, project.owner_id, next_version, next_document, next_style, p_origin, p_restore_version, p_operation_id, saved_at);
  return jsonb_build_object('status','saved','version',next_version);
end;
$$;

revoke all on function public.commit_research_project_revision(uuid,uuid,integer,uuid,text,jsonb,text,integer)
  from public, anon, authenticated;
grant execute on function public.commit_research_project_revision(uuid,uuid,integer,uuid,text,jsonb,text,integer)
  to service_role;
