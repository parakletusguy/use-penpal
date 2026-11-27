create table public.research_projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(trim(title)) between 3 and 140),
  pathway text not null check (pathway in ('undergraduate', 'masters', 'doctoral', 'paper')),
  mode text not null check (mode in ('proposal', 'completed')),
  consent_version text not null check (consent_version = 'research-discovery-v1'),
  consented_at timestamptz not null default now(),
  draft jsonb not null default '{"type":"doc","content":[{"type":"paragraph"}]}'::jsonb
    check (jsonb_typeof(draft) = 'object'),
  draft_version integer not null default 0 check (draft_version >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_id)
);

create index research_projects_owner_recent_idx on public.research_projects (owner_id, updated_at desc);

create table public.research_sources (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  owner_id uuid not null,
  provider_work_id text not null check (provider_work_id ~ '^W[1-9][0-9]{0,18}$'),
  source_key text not null check (source_key ~ '^[a-f0-9]{64}$'),
  record jsonb not null check (jsonb_typeof(record) = 'object'),
  verification text not null check (verification in ('verified', 'conflict', 'unresolved', 'unavailable')),
  reference jsonb,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  unique (project_id, provider_work_id),
  unique (project_id, source_key),
  foreign key (project_id, owner_id) references public.research_projects (id, owner_id) on delete cascade,
  check ((verification = 'verified' and reference is not null and verified_at is not null) or
         (verification <> 'verified' and reference is null and verified_at is null))
);

create index research_sources_project_owner_recent_idx
  on public.research_sources (project_id, owner_id, created_at desc);

revoke all on public.research_projects, public.research_sources from public, anon, authenticated, service_role;
grant select on public.research_projects, public.research_sources to authenticated;
grant select, insert, update on public.research_projects, public.research_sources to service_role;

alter table public.research_projects enable row level security;
alter table public.research_sources enable row level security;

create policy "Read own research projects" on public.research_projects
  for select to authenticated
  using ((select auth.uid()) = owner_id and coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false) = false);

create policy "Read own research sources" on public.research_sources
  for select to authenticated
  using ((select auth.uid()) = owner_id and coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false) = false);
