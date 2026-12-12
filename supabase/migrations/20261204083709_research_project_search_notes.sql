create table public.research_project_notes (
  id uuid primary key,
  project_id uuid not null,
  owner_id uuid not null,
  title text not null check (char_length(btrim(title)) between 1 and 140),
  body text not null check (char_length(btrim(body)) between 1 and 4000),
  section_id text check (section_id ~ '^[a-z][a-z0-9-]{0,71}$'),
  source_id uuid,
  version integer not null default 0 check (version >= 0),
  updated_at timestamptz not null default now(),
  foreign key (project_id, owner_id) references public.research_projects (id, owner_id) on delete cascade,
  foreign key (source_id, project_id, owner_id) references public.research_sources (id, project_id, owner_id)
    on delete set null (source_id)
);

create index research_project_notes_recent_idx
  on public.research_project_notes (project_id, owner_id, updated_at desc, id);
create index research_project_notes_source_idx
  on public.research_project_notes (source_id, project_id, owner_id) where source_id is not null;

alter table public.research_project_notes enable row level security;
revoke all on public.research_project_notes from public, anon, authenticated, service_role;
grant select on public.research_project_notes to authenticated;
grant select, insert, update on public.research_project_notes to service_role;
create policy "Read own available project notes" on public.research_project_notes
  for select to authenticated using (
    owner_id = (select auth.uid()) and not coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false)
    and exists (select 1 from public.research_projects project
      where project.id = research_project_notes.project_id and project.owner_id = (select auth.uid())
        and project.lifecycle <> 'trashed')
  );

create function public.save_research_project_note(
  p_owner_id uuid, p_project_id uuid, p_note_id uuid, p_version integer,
  p_title text, p_body text, p_section_id text, p_source_id uuid
)
returns jsonb language plpgsql security invoker set search_path = pg_catalog
as $$
declare
  note public.research_project_notes%rowtype;
begin
  if p_note_id is null or p_title is null or p_body is null
    or char_length(btrim(p_title)) not between 1 and 140 or char_length(btrim(p_body)) not between 1 and 4000
    or (p_version is not null and p_version not between 0 and 2000000000) then
    return jsonb_build_object('status','invalid');
  end if;
  perform 1 from public.research_projects
    where id = p_project_id and owner_id = p_owner_id and lifecycle <> 'trashed' for no key update;
  if not found then return jsonb_build_object('status','not-found'); end if;

  select * into note from public.research_project_notes
    where id = p_note_id and project_id = p_project_id and owner_id = p_owner_id;
  if found and note.version = coalesce(p_version + 1, 0)
    and note.title = btrim(p_title) and note.body = btrim(p_body)
    and note.section_id is not distinct from p_section_id and note.source_id is not distinct from p_source_id then
    return jsonb_build_object('status','saved','note',to_jsonb(note) - 'owner_id' - 'project_id');
  end if;

  if p_version is null then
    insert into public.research_project_notes (id, project_id, owner_id, title, body, section_id, source_id)
      values (p_note_id, p_project_id, p_owner_id, btrim(p_title), btrim(p_body), p_section_id, p_source_id)
      on conflict (id) do nothing returning * into note;
  else
    update public.research_project_notes
      set title = btrim(p_title), body = btrim(p_body), section_id = p_section_id, source_id = p_source_id,
        version = p_version + 1, updated_at = clock_timestamp()
      where id = p_note_id and project_id = p_project_id and owner_id = p_owner_id and version = p_version
      returning * into note;
  end if;
  if not found then return jsonb_build_object('status','conflict'); end if;
  return jsonb_build_object('status','saved','note',to_jsonb(note) - 'owner_id' - 'project_id');
end;
$$;

revoke all on function public.save_research_project_note(uuid,uuid,uuid,integer,text,text,text,uuid) from public, anon, authenticated;
grant execute on function public.save_research_project_note(uuid,uuid,uuid,integer,text,text,text,uuid) to service_role;

create function public.find_research_project_records(p_project_id uuid, p_query text, p_kind text)
returns table (kind text, id uuid, title text, match_text text)
language sql stable security invoker set search_path = pg_catalog
as $$
  with scoped as (
    select project.id, project.owner_id, lower(btrim(p_query)) as query
    from public.research_projects project
    where project.id = p_project_id and project.owner_id = (select auth.uid())
      and project.lifecycle <> 'trashed' and char_length(btrim(p_query)) between 2 and 120
  ), source_records as (
    select source.id, source.record->>'title' as title, scope.query,
      concat_ws(' · ', nullif(array_to_string(array(
        select jsonb_array_elements_text(case when jsonb_typeof(source.record->'authors') = 'array'
          then source.record->'authors' else '[]'::jsonb end)
      ), ', '), ''), source.record->>'publication', source.record->>'year', source.record->>'doi') as metadata,
      source.record->>'abstract' as abstract, source.created_at
    from scoped scope join public.research_sources source
      on source.project_id = scope.id and source.owner_id = scope.owner_id
    where p_kind in ('all','sources')
  )
  (select 'sources', source.id, source.title,
    case when strpos(lower(source.title), source.query) > 0 or strpos(lower(source.metadata), source.query) > 0
      then source.metadata else source.abstract end
    from source_records source
    where strpos(lower(source.title), source.query) > 0 or strpos(lower(source.metadata), source.query) > 0
      or strpos(lower(source.abstract), source.query) > 0
    order by (strpos(lower(source.title), source.query) > 0) desc, source.created_at desc, source.id limit 21)
  union all
  (select 'notes', note.id, note.title, note.body
    from scoped scope join public.research_project_notes note
      on note.project_id = scope.id and note.owner_id = scope.owner_id
    where p_kind in ('all','notes') and (strpos(lower(note.title), scope.query) > 0 or strpos(lower(note.body), scope.query) > 0)
    order by (strpos(lower(note.title), scope.query) > 0) desc, note.updated_at desc, note.id limit 21);
$$;

revoke all on function public.find_research_project_records(uuid,text,text) from public, anon;
grant execute on function public.find_research_project_records(uuid,text,text) to authenticated;

-- Keep creation of a copy and its notes in the same transaction.
alter function public.duplicate_research_project(uuid,uuid,integer,uuid,text) set schema penpal_internal;

create function public.duplicate_research_project(
  p_owner_id uuid, p_project_id uuid, p_version integer, p_copy_id uuid, p_title text
)
returns jsonb language plpgsql security invoker set search_path = pg_catalog
as $$
declare
  saved jsonb;
  already_copied boolean;
begin
  perform 1 from public.research_projects where id = p_project_id and owner_id = p_owner_id for update;
  if not found then return jsonb_build_object('status','not-found'); end if;
  select exists (select 1 from public.research_projects where id = p_copy_id and owner_id = p_owner_id
    and copied_from = p_project_id) into already_copied;
  saved := penpal_internal.duplicate_research_project(p_owner_id, p_project_id, p_version, p_copy_id, p_title);
  if saved->>'status' = 'saved' and not already_copied then
    insert into public.research_project_notes (id, project_id, owner_id, title, body, section_id, source_id, updated_at)
      select gen_random_uuid(), p_copy_id, p_owner_id, note.title, note.body, note.section_id, copied.id, note.updated_at
      from public.research_project_notes note
      left join public.research_sources original on original.id = note.source_id
        and original.project_id = p_project_id and original.owner_id = p_owner_id
      left join public.research_sources copied on copied.source_key = original.source_key
        and copied.project_id = p_copy_id and copied.owner_id = p_owner_id
      where note.project_id = p_project_id and note.owner_id = p_owner_id;
  end if;
  return saved;
end;
$$;

revoke all on function public.duplicate_research_project(uuid,uuid,integer,uuid,text) from public, anon, authenticated;
grant execute on function public.duplicate_research_project(uuid,uuid,integer,uuid,text) to service_role;
