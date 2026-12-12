alter table public.research_projects
  add column lifecycle text not null default 'active' check (lifecycle in ('active', 'archived', 'trashed')),
  add column management_version integer not null default 0 check (management_version >= 0),
  add column last_management_operation uuid,
  add column copied_from uuid;

create index research_projects_owner_lifecycle_recent_idx
  on public.research_projects (owner_id, lifecycle, updated_at desc, id);

create function public.manage_research_project(
  p_owner_id uuid, p_project_id uuid, p_version integer, p_operation_id uuid, p_action text, p_title text
)
returns jsonb language plpgsql security invoker set search_path = pg_catalog
as $$
declare
  project public.research_projects%rowtype;
  next_lifecycle text;
begin
  if p_version is null or p_version not between 0 and 2000000000 or p_operation_id is null or p_action is null
    or p_action not in ('rename','archive','trash','restore')
    or (p_action = 'rename' and (p_title is null or char_length(btrim(p_title)) not between 3 and 140)) then
    return jsonb_build_object('status','invalid');
  end if;
  select * into project from public.research_projects
    where id = p_project_id and owner_id = p_owner_id for no key update;
  if not found then return jsonb_build_object('status','not-found'); end if;
  if project.management_version = p_version + 1 and project.last_management_operation = p_operation_id then
    return jsonb_build_object('status','saved','id',project.id);
  end if;
  if project.management_version <> p_version then return jsonb_build_object('status','conflict'); end if;

  next_lifecycle := case
    when p_action = 'rename' and project.lifecycle <> 'trashed' then project.lifecycle
    when p_action = 'archive' and project.lifecycle = 'active' then 'archived'
    when p_action = 'trash' and project.lifecycle <> 'trashed' then 'trashed'
    when p_action = 'restore' and project.lifecycle <> 'active' then 'active'
  end;
  if next_lifecycle is null then return jsonb_build_object('status','conflict'); end if;

  update public.research_projects
    set lifecycle = next_lifecycle,
        title = case when p_action = 'rename' then btrim(p_title) else project.title end,
        updated_at = clock_timestamp(),
        management_version = project.management_version + 1,
        last_management_operation = p_operation_id
    where id = project.id and owner_id = p_owner_id;
  return jsonb_build_object('status','saved','id',project.id);
end;
$$;

revoke all on function public.manage_research_project(uuid,uuid,integer,uuid,text,text) from public, anon, authenticated;
grant execute on function public.manage_research_project(uuid,uuid,integer,uuid,text,text) to service_role;

create function penpal_internal.copy_project_citations(document jsonb, source_ids jsonb)
returns jsonb language sql immutable security invoker set search_path = pg_catalog
as $$
  select jsonb_set(document, '{content}', coalesce(jsonb_agg(
    case when block ? 'content' then
      jsonb_set(block, '{content}', coalesce((
        select jsonb_agg(case when node->>'type' = 'citation' then
          jsonb_set(node, '{attrs,sourceId}', source_ids->(node->'attrs'->>'sourceId'))
          else node end order by position)
        from jsonb_array_elements(block->'content') with ordinality as nodes(node, position)
      ), '[]'::jsonb))
    else block end order by position), '[]'::jsonb))
  from jsonb_array_elements(document->'content') with ordinality as blocks(block, position);
$$;

revoke all on function penpal_internal.copy_project_citations(jsonb,jsonb) from public, anon, authenticated;
grant execute on function penpal_internal.copy_project_citations(jsonb,jsonb) to service_role;

create function public.duplicate_research_project(
  p_owner_id uuid, p_project_id uuid, p_version integer, p_copy_id uuid, p_title text
)
returns jsonb language plpgsql security invoker set search_path = pg_catalog
as $$
declare
  project public.research_projects%rowtype;
  new_id uuid;
  source_ids jsonb;
  text_ids jsonb;
  import_ids jsonb;
  current_profile jsonb;
begin
  if p_copy_id is null or p_copy_id = p_project_id or p_version is null or p_version < 0
    or p_title is null or char_length(btrim(p_title)) not between 3 and 140 then
    return jsonb_build_object('status','invalid');
  end if;
  select * into project from public.research_projects
    where id = p_project_id and owner_id = p_owner_id for update;
  if not found then return jsonb_build_object('status','not-found'); end if;
  if exists (select 1 from public.research_projects where id = p_copy_id
      and owner_id = p_owner_id and copied_from = p_project_id) then
    return jsonb_build_object('status','saved','id',p_copy_id);
  end if;
  if project.lifecycle = 'trashed' or project.management_version <> p_version then
    return jsonb_build_object('status','conflict');
  end if;

  -- Keep known missing-citation markers distinct from every source in the original project.
  select coalesce(jsonb_object_agg(id, gen_random_uuid()), '{}'::jsonb) into source_ids
    from (
      select id::text from public.research_sources where project_id = p_project_id and owner_id = p_owner_id
      union
      select node->'attrs'->>'sourceId'
        from jsonb_array_elements(project.draft->'content') as blocks(block)
        cross join lateral jsonb_array_elements(coalesce(block->'content','[]'::jsonb)) as nodes(node)
        where node->>'type' = 'citation'
    ) as ids;

  insert into public.research_projects
    (id, owner_id, title, pathway, mode, consent_version, consented_at, draft, citation_style, copied_from)
    values (p_copy_id, p_owner_id, btrim(p_title), project.pathway, project.mode, project.consent_version,
      project.consented_at, penpal_internal.copy_project_citations(project.draft, source_ids), project.citation_style, project.id)
    on conflict (id) do nothing returning id into new_id;
  if new_id is null then return jsonb_build_object('status','conflict'); end if;

  insert into public.research_sources
    (id, project_id, owner_id, provider_work_id, source_key, record, verification, reference, verified_at, created_at, publication_status)
    select (source_ids->>id::text)::uuid, new_id, p_owner_id, provider_work_id, source_key,
      record, verification, reference, verified_at, created_at, publication_status
    from public.research_sources where project_id = p_project_id and owner_id = p_owner_id;

  select coalesce(jsonb_object_agg(id::text, gen_random_uuid()), '{}'::jsonb) into text_ids
    from public.research_source_texts where project_id = p_project_id and owner_id = p_owner_id;
  insert into public.research_source_texts
    (id, source_id, project_id, owner_id, kind, locator, body, origin, file_name, origin_url,
      rights_basis, rights_note, attestation, created_at)
    select (text_ids->>id::text)::uuid, (source_ids->>source_id::text)::uuid, new_id, p_owner_id, kind, locator,
      body, origin, file_name, origin_url, rights_basis, rights_note, attestation, created_at
    from public.research_source_texts where project_id = p_project_id and owner_id = p_owner_id and text_ids ? id::text;
  -- Source-text inserts index passages. Reuse embeddings only for the same passage text and position.
  update public.research_evidence_passages as copied
    set embedding = original.embedding, embedding_model = original.embedding_model
    from public.research_evidence_passages original
    where original.project_id = p_project_id and original.owner_id = p_owner_id and original.embedding is not null
      and copied.project_id = new_id and copied.owner_id = p_owner_id
      and copied.text_id = (text_ids->>original.text_id::text)::uuid and copied.passage_no = original.passage_no
      and copied.body = original.body and copied.start_character = original.start_character;

  insert into public.research_matrix_fields
    (project_id, owner_id, source_id, field, status, detail, text_id, passage_no)
    select new_id, p_owner_id, (source_ids->>matrix.source_id::text)::uuid, matrix.field, matrix.status, matrix.detail,
      passage.text_id, passage.passage_no
    from public.research_matrix_fields matrix
    left join public.research_evidence_passages original on original.text_id = matrix.text_id
      and original.passage_no = matrix.passage_no and original.project_id = p_project_id and original.owner_id = p_owner_id
    left join public.research_evidence_passages passage on passage.text_id = (text_ids->>original.text_id::text)::uuid
      and passage.passage_no = matrix.passage_no and passage.project_id = new_id and passage.owner_id = p_owner_id
      and passage.body = original.body and passage.start_character = original.start_character
    where matrix.project_id = p_project_id and matrix.owner_id = p_owner_id and source_ids ? matrix.source_id::text;

  select coalesce(jsonb_object_agg(id::text, gen_random_uuid()), '{}'::jsonb) into import_ids
    from public.research_manuscript_imports where project_id = p_project_id and owner_id = p_owner_id;
  insert into public.research_manuscript_imports
    (id, project_id, owner_id, file_name, format, size_bytes, sha256, original, state, sections, notices, created_at, purpose)
    select (import_ids->>id::text)::uuid, new_id, p_owner_id, file_name, format, size_bytes, sha256,
      original, state, sections, notices, created_at, purpose
    from public.research_manuscript_imports where project_id = p_project_id and owner_id = p_owner_id and import_ids ? id::text;

  select profile into current_profile from public.research_profile_revisions
    where project_id = p_project_id and owner_id = p_owner_id order by version desc limit 1;
  if found then
    if current_profile ? 'citedRules' then
      current_profile := jsonb_set(current_profile, '{citedRules}', (
        select coalesce(jsonb_agg(
          jsonb_set(rule, '{sourceId}', import_ids->(rule->>'sourceId')) order by position), '[]'::jsonb)
        from jsonb_array_elements(current_profile->'citedRules') with ordinality as rules(rule, position)
      ));
    end if;
    insert into public.research_profile_revisions (project_id, owner_id, version, profile, changed_fields)
      values (new_id, p_owner_id, 0, current_profile, '{}'::text[]);
  end if;
  return jsonb_build_object('status','saved','id',new_id);
end;
$$;

revoke all on function public.duplicate_research_project(uuid,uuid,integer,uuid,text) from public, anon, authenticated;
grant execute on function public.duplicate_research_project(uuid,uuid,integer,uuid,text) to service_role;
