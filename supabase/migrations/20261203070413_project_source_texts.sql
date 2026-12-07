alter table public.research_sources
  add constraint research_sources_identity_key unique (id, project_id, owner_id);

create table public.research_source_texts (
  id uuid primary key,
  source_id uuid not null,
  project_id uuid not null,
  owner_id uuid not null,
  kind text not null check (kind in ('excerpt', 'full-text')),
  locator text not null check (char_length(btrim(locator)) between 1 and 200),
  body text not null check (char_length(btrim(body)) between 1 and 100000 and octet_length(body) <= 400000),
  origin text not null check (origin in ('pasted', 'text-file')),
  file_name text check (char_length(btrim(file_name)) between 1 and 255),
  origin_url text check (char_length(origin_url) <= 2000 and origin_url ~ '^https?://'),
  rights_basis text not null check (rights_basis in ('owner', 'licence', 'permission')),
  rights_note text check (char_length(btrim(rights_note)) between 1 and 400),
  attestation text not null check (attestation = 'source-text-v1'),
  created_at timestamptz not null default now(),
  foreign key (source_id, project_id, owner_id)
    references public.research_sources (id, project_id, owner_id) on delete cascade,
  check ((origin = 'text-file') = (file_name is not null)),
  check (rights_basis = 'owner' or rights_note is not null)
);

create index research_source_texts_lookup_idx
  on public.research_source_texts (source_id, project_id, owner_id, created_at desc, id);

revoke all on public.research_source_texts from public, anon, authenticated, service_role;
grant select on public.research_source_texts to authenticated;
grant select, insert, delete on public.research_source_texts to service_role;

alter table public.research_source_texts enable row level security;
create policy "Read own saved source text" on public.research_source_texts
  for select to authenticated
  using ((select auth.uid()) = owner_id
    and coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false) = false);
