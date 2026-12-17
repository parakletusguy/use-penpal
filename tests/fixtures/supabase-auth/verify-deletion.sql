-- Inspect the disposable database as its owner so RLS cannot hide residual data.
do $$
begin
  if exists (select from auth.users where email = 'researcher@penpal.example.test') then
    raise exception 'The original test account is still in Auth';
  end if;
  if not exists (
    select from public.research_projects p join auth.users u on u.id = p.owner_id
    where u.email = 'another-researcher@penpal.example.test' and p.title = 'Independent survivor project'
  ) then
    raise exception 'A separate researcher lost their project';
  end if;
  if (select count(*) from public.research_account_deletions) <> 1 or not exists (
    select from public.research_account_deletions where completed_at is not null
      and pending_owner_id is null and attempt_id is null and leased_until is null and last_failed_at is null
  ) then
    raise exception 'The completed deletion receipt is missing or still linked to the account';
  end if;
  -- Exactly one source, dataset and run belong to the surviving researcher.
  -- Check global counts as owner as well as the expected project and payload.
  if (select count(*) from public.research_sources) <> 1
    or (select count(*) from public.research_datasets) <> 1
    or (select count(*) from public.research_analysis_runs) <> 1
    or not exists (
      select from auth.users u
      join public.research_projects p on p.owner_id = u.id
      join public.research_sources s on s.project_id = p.id and s.owner_id = u.id
      join public.research_datasets d on d.project_id = p.id and d.owner_id = u.id
      join public.research_analysis_runs r on r.dataset_id = d.id and r.project_id = p.id and r.owner_id = u.id
      where u.email = 'another-researcher@penpal.example.test' and p.title = 'Independent survivor project'
        and s.verification = 'verified' and s.record->>'doi' = '10.1234/penpal-ci-citation'
        and r.status = 'completed' and (r.result #>> '{metrics,mean}')::numeric = 6
    )
  then
    raise exception 'Only the surviving project should retain its verified source, dataset and completed run';
  end if;
  -- Only the original account created the following artifacts.
  if exists (select from public.research_feedback)
    or exists (select from public.research_project_deletion_requests)
    or exists (select from public.research_source_texts)
    or exists (select from public.research_evidence_passages)
    or exists (select from public.research_claim_assessments)
    or exists (select from public.research_writing_suggestions)
    or exists (select from public.research_model_reservations)
    or exists (select from public.research_model_settlements)
    or exists (select from public.research_methods_revisions)
    or exists (select from public.research_manuscript_imports)
    or exists (select from public.research_projects where title in
      ('Household flood protection capstone', 'Household protection and recovery study'))
  then
    raise exception 'The fixture retained research or personal records after deletion';
  end if;
end
$$;
select 'Private deletion receipt, active records and surviving account verified' as result;
