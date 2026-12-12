create schema if not exists penpal_internal;
revoke all on schema penpal_internal from public, anon, authenticated;
grant usage on schema penpal_internal to service_role;

alter table public.research_source_texts
  add constraint research_source_texts_identity_key unique (id, source_id, project_id, owner_id);

create table public.research_evidence_passages (
  text_id uuid not null,
  source_id uuid not null,
  project_id uuid not null,
  owner_id uuid not null,
  passage_no integer not null check (passage_no > 0),
  start_character integer not null check (start_character > 0),
  body text not null check (char_length(body) between 1 and 900),
  terms tsvector generated always as (
    setweight(to_tsvector('pg_catalog.english', body), 'A') ||
    setweight(to_tsvector('pg_catalog.simple', body), 'B')
  ) stored,
  primary key (text_id, passage_no),
  foreign key (text_id, source_id, project_id, owner_id)
    references public.research_source_texts (id, source_id, project_id, owner_id) on delete cascade
);

create index research_evidence_passages_terms_idx on public.research_evidence_passages using gin (terms);
create index research_evidence_passages_owner_project_idx on public.research_evidence_passages (owner_id, project_id);

revoke all on public.research_evidence_passages from public, anon, authenticated, service_role;
grant select on public.research_evidence_passages to authenticated;
grant select, insert on public.research_evidence_passages to service_role;
alter table public.research_evidence_passages enable row level security;
create policy "Read own evidence passages" on public.research_evidence_passages
  for select to authenticated
  using ((select auth.uid()) = owner_id
    and coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false) = false);

create function penpal_internal.index_source_text(attachment public.research_source_texts)
returns void
language plpgsql
security invoker
set search_path = pg_catalog
as $$
declare
  position_in_text integer := 1;
  passage_no integer := 0;
  total_length integer := char_length(attachment.body);
  passage text;
  tail text;
  following_boundary text;
begin
  while position_in_text <= total_length loop
    passage := substr(attachment.body, position_in_text, 900);
    if position_in_text + 899 < total_length then
      tail := substring(passage from '[[:space:]][^[:space:]]*$');
      if char_length(tail) between 2 and 180 then
        passage := left(passage, char_length(passage) - char_length(tail) + 1);
      end if;
    end if;
    if passage ~ '[^[:space:]]' then
      passage_no := passage_no + 1;
      insert into public.research_evidence_passages (
        text_id, source_id, project_id, owner_id, passage_no, start_character, body
      ) values (
        attachment.id, attachment.source_id, attachment.project_id, attachment.owner_id,
        passage_no, position_in_text, passage
      );
    end if;
    if position_in_text + char_length(passage) > total_length then exit; end if;
    -- Keep overlapping words available where a sentence crosses a passage boundary.
    position_in_text := position_in_text + char_length(passage) - 100;
    following_boundary := substring(substr(attachment.body, position_in_text, 60) from '^[^[:space:]]+[[:space:]]+');
    position_in_text := position_in_text + coalesce(char_length(following_boundary), 0);
  end loop;
end;
$$;

create function penpal_internal.index_new_source_text()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog
as $$
begin
  perform penpal_internal.index_source_text(new);
  return new;
end;
$$;

revoke all on function penpal_internal.index_source_text(public.research_source_texts) from public, anon, authenticated;
revoke all on function penpal_internal.index_new_source_text() from public, anon, authenticated;
grant execute on function penpal_internal.index_source_text(public.research_source_texts) to service_role;
grant execute on function penpal_internal.index_new_source_text() to service_role;

create trigger research_source_text_index_insert
after insert on public.research_source_texts
for each row execute function penpal_internal.index_new_source_text();

do $$
begin
  perform penpal_internal.index_source_text(attachment) from public.research_source_texts attachment;
end;
$$;

create function public.find_research_evidence(p_project_id uuid, p_query text)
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
  order by ts_rank_cd(passage.terms, search.query, 32) desc, passage.text_id, passage.passage_no
  limit 20;
$$;

revoke all on function public.find_research_evidence(uuid, text) from public, anon;
grant execute on function public.find_research_evidence(uuid, text) to authenticated;
