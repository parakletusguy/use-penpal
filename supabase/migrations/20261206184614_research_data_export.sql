-- Account downloads include archived and trashed projects until they are permanently removed.
-- The application authenticates the caller before supplying p_owner_id. Only its server role can run this.
create function public.read_research_data_snapshot(p_owner_id uuid, p_project_id uuid)
returns jsonb language plpgsql stable security invoker set search_path = pg_catalog as $$
declare
  original_bytes bigint;
  snapshot jsonb;
begin
  if p_owner_id is null or (p_project_id is not null and not exists (
    select 1 from public.research_projects where owner_id = p_owner_id and id = p_project_id
  )) then
    return jsonb_build_object('status', 'not-found');
  end if;

  select coalesce(sum(size_bytes), 0) into original_bytes from (
    select size_bytes from public.research_manuscript_imports
    where owner_id = p_owner_id and (p_project_id is null or project_id = p_project_id)
    union all
    select size_bytes from public.research_datasets
    where owner_id = p_owner_id and (p_project_id is null or project_id = p_project_id)
  ) originals;

  -- Limit the amount read and encoded by an interactive archive. Do not return a partial export.
  if original_bytes > 32 * 1024 * 1024 then
    return jsonb_build_object('status', 'too-large');
  end if;

  select jsonb_build_object(
    'schemaVersion', 1,
    'exportedAt', statement_timestamp(),
    'scope', case when p_project_id is null then 'account' else 'project' end,
    'account', case when p_project_id is null then jsonb_build_object(
      'id', p_owner_id,
      'access', (select to_jsonb(g) from public.research_access_grants g where g.owner_id = p_owner_id),
      'discoveryUsage', (select to_jsonb(u) from public.research_discovery_usage u where u.owner_id = p_owner_id),
      'modelRequestHistory', (select coalesce(jsonb_agg(to_jsonb(u) order by u.usage_day), '[]')
        from public.research_evidence_model_usage u where u.owner_id = p_owner_id),
      'tokenReservations', (select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at, r.id), '[]')
        from public.research_model_reservations r where r.owner_id = p_owner_id),
      'tokenSettlements', (select coalesce(jsonb_agg(to_jsonb(m) order by m.settled_at, m.reservation_id), '[]')
        from public.research_model_settlements m where m.owner_id = p_owner_id)
    ) end,
    'projects', coalesce(jsonb_agg(jsonb_build_object(
      'project', to_jsonb(p),
      'sources', (select coalesce(jsonb_agg(s order by s.created_at, s.id), '[]')
        from public.research_sources s where (s.project_id, s.owner_id) = (p.id, p.owner_id)),
      'sourceTexts', (select coalesce(jsonb_agg(t order by t.created_at, t.id), '[]')
        from public.research_source_texts t where (t.project_id, t.owner_id) = (p.id, p.owner_id)),
      'evidencePassages', (select coalesce(jsonb_agg(e order by e.text_id, e.passage_no), '[]')
        from (select text_id, source_id, passage_no, start_character, body, embedding_model
          from public.research_evidence_passages where (project_id, owner_id) = (p.id, p.owner_id)) e),
      'searches', (select coalesce(jsonb_agg(d order by d.created_at, d.id), '[]')
        from public.research_discovery_jobs d where (d.project_id, d.owner_id) = (p.id, p.owner_id)),
      'matrix', (select coalesce(jsonb_agg(m), '[]')
        from public.research_matrix_fields m where (m.project_id, m.owner_id) = (p.id, p.owner_id)),
      'claimAssessments', (select coalesce(jsonb_agg(c), '[]')
        from public.research_claim_assessments c where (c.project_id, c.owner_id) = (p.id, p.owner_id)),
      'citationLinkChecks', (select coalesce(jsonb_agg(l), '[]')
        from public.research_source_link_checks l where (l.project_id, l.owner_id) = (p.id, p.owner_id)),
      'draftRevisions', (select coalesce(jsonb_agg(r order by r.version), '[]')
        from public.research_project_revisions r where (r.project_id, r.owner_id) = (p.id, p.owner_id)),
      'manuscriptImports', (select coalesce(jsonb_agg(i order by i.created_at, i.id), '[]')
        from (select id, file_name, format, size_bytes, sha256, state, sections, notices, purpose, created_at
          from public.research_manuscript_imports where (project_id, owner_id) = (p.id, p.owner_id)) i),
      'importApplications', (select coalesce(jsonb_agg(a order by a.version), '[]')
        from public.research_manuscript_import_applications a where (a.project_id, a.owner_id) = (p.id, p.owner_id)),
      'profileRevisions', (select coalesce(jsonb_agg(r order by r.version), '[]')
        from public.research_profile_revisions r where (r.project_id, r.owner_id) = (p.id, p.owner_id)),
      'profileReviews', (select coalesce(jsonb_agg(r), '[]')
        from public.research_profile_reviews r where (r.project_id, r.owner_id) = (p.id, p.owner_id)),
      'notes', (select coalesce(jsonb_agg(n order by n.updated_at, n.id), '[]')
        from public.research_project_notes n where (n.project_id, n.owner_id) = (p.id, p.owner_id)),
      'writingSuggestions', (select coalesce(jsonb_agg(s), '[]')
        from public.research_writing_suggestions s where (s.project_id, s.owner_id) = (p.id, p.owner_id)),
      'methodsRevisions', (select coalesce(jsonb_agg(r order by r.version), '[]')
        from public.research_methods_revisions r where (r.project_id, r.owner_id) = (p.id, p.owner_id)),
      'datasets', (select coalesce(jsonb_agg(d order by d.created_at, d.id), '[]')
        from (select id, file_name, format, sheet_name, sha256, size_bytes, content, row_count, column_count,
            parser_version, created_at
          from public.research_datasets where (project_id, owner_id) = (p.id, p.owner_id)) d),
      'datasetRevisions', (select coalesce(jsonb_agg(r order by r.dataset_id, r.version), '[]')
        from public.research_dataset_revisions r where (r.project_id, r.owner_id) = (p.id, p.owner_id)),
      'analysisRuns', (select coalesce(jsonb_agg(a), '[]')
        from public.research_analysis_runs a where (a.project_id, a.owner_id) = (p.id, p.owner_id)),
      'reviewDecisions', (select coalesce(jsonb_agg(r), '[]')
        from public.research_review_decisions r where (r.project_id, r.owner_id) = (p.id, p.owner_id))
    ) order by p.id), '[]')
  ) into snapshot from public.research_projects p
  where p.owner_id = p_owner_id and (p_project_id is null or p.id = p_project_id);

  if octet_length(snapshot::text) > 32 * 1024 * 1024 then
    return jsonb_build_object('status', 'too-large');
  end if;

  return jsonb_build_object(
    'status', 'ready',
    'data', snapshot,
    'files', (select coalesce(jsonb_agg(jsonb_build_object(
      'id', id, 'projectId', project_id, 'name', file_name, 'format', format,
      'kind', kind, 'sha256', sha256, 'base64', encode(original, 'base64')
    ) order by project_id, kind, id), '[]') from (
      select id, project_id, file_name, format, sha256, original, 'manuscripts' as kind
      from public.research_manuscript_imports
      where owner_id = p_owner_id and (p_project_id is null or project_id = p_project_id)
      union all
      select id, project_id, file_name, format, sha256, original, 'datasets' as kind
      from public.research_datasets
      where owner_id = p_owner_id and (p_project_id is null or project_id = p_project_id)
    ) originals)
  );
end;
$$;

revoke all on function public.read_research_data_snapshot(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.read_research_data_snapshot(uuid, uuid) to service_role;
