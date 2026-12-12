alter table public.research_sources
  add column publication_status jsonb
    check (publication_status is null or jsonb_typeof(publication_status) = 'object');

create function public.record_research_source_publication_status(
  p_owner_id uuid, p_project_id uuid, p_source_id uuid, p_doi text, p_work_id text, p_status jsonb
)
returns jsonb
language sql
security invoker
set search_path = pg_catalog
as $$
  update public.research_sources source
  set publication_status = coalesce(source.publication_status, '{}'::jsonb)
    || case when p_status->'crossref'->>'checkedAt' > coalesce(source.publication_status->'crossref'->>'checkedAt', '')
      then jsonb_build_object('crossref', p_status->'crossref') else '{}'::jsonb end
    || case when p_status->'openAlex'->>'checkedAt' > coalesce(source.publication_status->'openAlex'->>'checkedAt', '')
      then jsonb_build_object('openAlex', p_status->'openAlex') else '{}'::jsonb end
  where source.id = p_source_id and source.owner_id = p_owner_id and source.project_id = p_project_id
    and (source.record->>'doi') is not distinct from p_doi
    and source.provider_work_id is not distinct from p_work_id
    and source.record->>'provider' is distinct from 'manual'
  returning publication_status;
$$;

revoke all on function public.record_research_source_publication_status(uuid, uuid, uuid, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.record_research_source_publication_status(uuid, uuid, uuid, text, text, jsonb)
  to service_role;
