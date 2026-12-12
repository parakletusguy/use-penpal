alter table public.research_sources
  drop constraint research_sources_without_openalex_check,
  add constraint research_sources_provider_identity_check
    check (
      (provider_work_id is not null and record->>'provider' is distinct from 'crossref'
        and record->>'provider' is distinct from 'manual')
      or (
        provider_work_id is null and record->>'workId' is null and (
          (coalesce(record->>'provider' = 'crossref', false)
            and coalesce(record->>'doi' ~ '^10\.[0-9]{4,9}/[^[:space:]]+$', false)
            and verification <> 'verified')
          or
          (coalesce(record->>'provider' = 'manual', false)
            and coalesce(record->>'manualType' in ('article-journal', 'book', 'report', 'document'), false)
            and coalesce(char_length(btrim(record->>'title')) between 1 and 600, false)
            and record->>'doi' is null
            and record->>'abstract' is null
            and verification = 'unresolved')
        )
      )
    );
