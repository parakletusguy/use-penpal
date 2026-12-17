-- Runs only on a new copy of the disposable Auth fixture, after verify-deletion.sql.
begin;
do $$
declare
  survivor uuid;
  expected bytea := convert_to(E'Measurement,Notes\n4,red\n6,green\n8,blue\n', 'UTF8');
begin
  select id into strict survivor from auth.users where email = 'another-researcher@penpal.example.test';
  if not exists (
    select from public.research_datasets
    where owner_id = survivor and original = expected and sha256 = encode(sha256(expected), 'hex')
  ) then
    raise exception 'Restored CSV bytes or checksum differ from the uploaded file';
  end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', survivor)::text, true);
end
$$;

set local role authenticated;
do $$
begin
  if has_column_privilege('public.research_datasets', 'original', 'SELECT')
    or has_any_column_privilege('public.research_account_deletions', 'SELECT')
  then
    raise exception 'Restore exposed raw uploads or private deletion receipts to authenticated clients';
  end if;
  if not exists (
    select from public.research_projects p
    join public.research_project_revisions v on v.project_id = p.id and v.version = p.draft_version
    join public.research_sources s on s.project_id = p.id
    join public.research_datasets d on d.project_id = p.id
    join public.research_analysis_runs r on r.dataset_id = d.id
    where p.owner_id = auth.uid() and p.title = 'Independent survivor project'
      and v.document = p.draft and v.citation_style = p.citation_style
      and jsonb_path_exists(v.document,
        '$.content[*].content[*] ? (@.type == "citation" && @.attrs.sourceId == $source)',
        jsonb_build_object('source', s.id))
      and s.verification = 'verified' and s.record->>'doi' = '10.1234/penpal-ci-citation'
      and d.row_count = 3 and r.status = 'completed' and (r.result #>> '{metrics,mean}')::numeric = 6
  ) then
    raise exception 'Restored owner could not reopen the saved revision, citation and analysis';
  end if;

  perform set_config('request.jwt.claims', jsonb_build_object('sub', gen_random_uuid())::text, true);
  if exists (select id from public.research_projects)
    or exists (select project_id from public.research_project_revisions)
    or exists (select id from public.research_sources)
    or exists (select id from public.research_datasets)
    or exists (select id from public.research_analysis_runs)
  then
    raise exception 'Unrelated identity can read another researcher''s restored data';
  end if;
end
$$;
rollback;
select 'Restored citation, revision, CSV checksum, analysis and access controls verified' as result;
