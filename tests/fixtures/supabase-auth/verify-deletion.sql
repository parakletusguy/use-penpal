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
  -- Only the original account created these artifacts in the fixture.
  if exists (select from public.research_feedback)
    or exists (select from public.research_project_deletion_requests)
    or exists (select from public.research_sources)
    or exists (select from public.research_source_texts)
    or exists (select from public.research_evidence_passages)
    or exists (select from public.research_claim_assessments)
    or exists (select from public.research_methods_revisions)
    or exists (select from public.research_manuscript_imports)
    or exists (select from public.research_datasets)
    or exists (select from public.research_analysis_runs)
    or exists (select from public.research_projects where title in
      ('Household flood protection capstone', 'Household protection and recovery study'))
  then
    raise exception 'The fixture retained research or personal records after deletion';
  end if;
end
$$;
select 'Private deletion receipt, active records and surviving account verified' as result;
