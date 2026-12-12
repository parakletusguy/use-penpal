alter table public.research_discovery_jobs
  add column provider_coverage jsonb,
  add constraint research_discovery_jobs_provider_coverage_check check (
    provider_coverage is null or coalesce(
      status in ('succeeded', 'failed')
      and jsonb_typeof(provider_coverage) = 'object'
      and provider_coverage->>'openalex' in ('searched', 'unavailable')
      and provider_coverage->>'crossref' in ('searched', 'unavailable', 'not-selected', 'abstract-filter')
      and (status = 'succeeded') = (
        provider_coverage->>'openalex' = 'searched' or provider_coverage->>'crossref' = 'searched'
      ), false
    )
  );
