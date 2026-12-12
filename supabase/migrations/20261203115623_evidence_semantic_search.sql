create extension if not exists vector with schema extensions;
grant usage on schema extensions to authenticated, service_role;

alter table public.research_evidence_passages
  add column embedding extensions.vector(1536),
  add column embedding_model text,
  add constraint research_evidence_passages_embedding_check
    check ((embedding is null and embedding_model is null) or
      (embedding is not null and embedding_model is not null and extensions.vector_norm(embedding) > 0));
grant update (embedding, embedding_model) on public.research_evidence_passages to service_role;

create function public.record_research_evidence_embeddings(
  p_owner_id uuid, p_project_id uuid, p_model text, p_passages jsonb
)
returns void
language sql
security invoker
set search_path = pg_catalog
as $$
  update public.research_evidence_passages evidence
  set embedding = batch.embedding::extensions.vector, embedding_model = p_model
  from jsonb_to_recordset(p_passages) as batch(text_id uuid, passage_no integer, embedding text)
  where evidence.owner_id = p_owner_id and evidence.project_id = p_project_id
    and evidence.text_id = batch.text_id and evidence.passage_no = batch.passage_no
    and evidence.embedding_model is distinct from p_model;
$$;

create function public.find_research_evidence_by_meaning(
  p_project_id uuid, p_model text, p_embedding extensions.vector
)
returns table (
  source_id uuid, title text, text_id uuid, passage_no integer, locator text, kind text, body text
)
language sql
stable
security invoker
set search_path = pg_catalog
as $$
  select passage.source_id, source.record->>'title', passage.text_id, passage.passage_no,
    attachment.locator, attachment.kind, passage.body
  from public.research_evidence_passages passage
  join public.research_source_texts attachment on attachment.id = passage.text_id
  join public.research_sources source on source.id = passage.source_id
  where passage.owner_id = (select auth.uid()) and passage.project_id = p_project_id
    and passage.embedding_model = p_model and passage.embedding is not null
    and (passage.embedding operator(extensions.<=>) p_embedding) <= 0.65
  order by passage.embedding operator(extensions.<=>) p_embedding, passage.text_id, passage.passage_no
  limit 20;
$$;

create table public.research_evidence_model_usage (
  owner_id uuid not null references auth.users(id) on delete cascade,
  usage_day date not null,
  attempts integer not null check (attempts > 0),
  last_started_at timestamptz not null,
  primary key (owner_id, usage_day)
);
revoke all on public.research_evidence_model_usage from public, anon, authenticated, service_role;
grant select, insert, update on public.research_evidence_model_usage to service_role;
alter table public.research_evidence_model_usage enable row level security;

create function public.reserve_research_evidence_search(p_owner_id uuid)
returns boolean
language sql
security invoker
set search_path = pg_catalog
as $$
  with reservation as (
    insert into public.research_evidence_model_usage as usage (owner_id, usage_day, attempts, last_started_at)
    values (p_owner_id, (now() at time zone 'UTC')::date, 1, now())
    on conflict (owner_id, usage_day) do update
      set attempts = usage.attempts + 1, last_started_at = now()
      where usage.attempts < 60 and usage.last_started_at <= now() - interval '10 seconds'
    returning attempts
  )
  select exists(select 1 from reservation);
$$;

revoke all on function public.reserve_research_evidence_search(uuid) from public, anon, authenticated;
grant execute on function public.reserve_research_evidence_search(uuid) to service_role;
revoke all on function public.record_research_evidence_embeddings(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.record_research_evidence_embeddings(uuid, uuid, text, jsonb) to service_role;
revoke all on function public.find_research_evidence_by_meaning(uuid, text, extensions.vector) from public, anon;
grant execute on function public.find_research_evidence_by_meaning(uuid, text, extensions.vector) to authenticated;
