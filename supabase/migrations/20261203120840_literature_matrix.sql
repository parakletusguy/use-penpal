alter table public.research_evidence_passages
  add constraint research_evidence_passages_identity_key unique (text_id, passage_no, source_id, project_id, owner_id);

create table public.research_matrix_fields (
  project_id uuid not null,
  owner_id uuid not null,
  source_id uuid not null,
  field text not null check (field in ('aims', 'context', 'methods', 'sample', 'findings', 'limitations', 'relevance')),
  status text not null check (status in ('not-reviewed', 'not-reported', 'recorded')),
  detail text,
  text_id uuid,
  passage_no integer,
  version integer not null default 1 check (version > 0),
  primary key (project_id, source_id, field),
  foreign key (source_id, project_id, owner_id)
    references public.research_sources (id, project_id, owner_id) on delete cascade,
  foreign key (text_id, passage_no, source_id, project_id, owner_id)
    references public.research_evidence_passages (text_id, passage_no, source_id, project_id, owner_id)
    on delete set null (text_id, passage_no),
  check ((text_id is null) = (passage_no is null)),
  check (case when status = 'recorded'
    then detail is not null and char_length(btrim(detail)) between 1 and 1200
    else detail is null and text_id is null end)
);

create index research_matrix_fields_passage_idx
  on public.research_matrix_fields (text_id, passage_no) where text_id is not null;

revoke all on public.research_matrix_fields from public, anon, authenticated, service_role;
grant select on public.research_matrix_fields to authenticated;
grant select, insert, update on public.research_matrix_fields to service_role;
alter table public.research_matrix_fields enable row level security;
create policy "Read own literature matrix" on public.research_matrix_fields
  for select to authenticated
  using ((select auth.uid()) = owner_id
    and coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false) = false);

drop function public.find_research_evidence(uuid, text);
create function public.find_research_evidence(p_project_id uuid, p_query text, p_source_id uuid default null)
returns table (
  source_id uuid, title text, text_id uuid, passage_no integer, locator text, kind text, body text
)
language sql
stable
security invoker
set search_path = pg_catalog
as $$
  with search as (
    select plainto_tsquery('pg_catalog.english', p_query) || plainto_tsquery('pg_catalog.simple', p_query) as query
    where char_length(btrim(p_query)) between 2 and 220
  )
  select passage.source_id, source.record->>'title', passage.text_id, passage.passage_no,
    attachment.locator, attachment.kind, passage.body
  from search
  join public.research_evidence_passages passage on passage.terms @@ search.query
  join public.research_source_texts attachment on attachment.id = passage.text_id
  join public.research_sources source on source.id = passage.source_id
  where passage.project_id = p_project_id and passage.owner_id = (select auth.uid())
    and (p_source_id is null or passage.source_id = p_source_id)
  order by ts_rank_cd(passage.terms, search.query, 32) desc, passage.text_id, passage.passage_no
  limit 20;
$$;
revoke all on function public.find_research_evidence(uuid, text, uuid) from public, anon;
grant execute on function public.find_research_evidence(uuid, text, uuid) to authenticated;
