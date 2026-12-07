alter table public.research_sources
  alter column provider_work_id drop not null,
  add constraint research_sources_without_openalex_check
    check ((provider_work_id is not null and record->>'provider' is distinct from 'crossref') or (
      provider_work_id is null
      and coalesce(record->>'provider' = 'crossref', false)
      and record->>'workId' is null
      and coalesce(record->>'doi' ~ '^10\.[0-9]{4,9}/[^[:space:]]+$', false)
      and verification <> 'verified'
    ));
