create table public.research_discovery_jobs (
  id uuid primary key,
  project_id uuid not null,
  owner_id uuid not null,
  input jsonb not null check (jsonb_typeof(input) = 'object'),
  status text not null default 'queued' check (status in ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  attempt smallint not null default 1 check (attempt between 1 and 3),
  results jsonb check (jsonb_typeof(results) = 'array'),
  error_code text check (error_code in ('discovery_provider_unavailable', 'discovery_attempt_expired')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (project_id, owner_id) references public.research_projects (id, owner_id) on delete cascade,
  check ((status = 'succeeded') = (results is not null)),
  check ((status = 'failed') = (error_code is not null))
);

create index research_discovery_jobs_owner_project_recent_idx
  on public.research_discovery_jobs (owner_id, project_id, created_at desc, id desc);

revoke all on public.research_discovery_jobs from public, anon, authenticated, service_role;
grant select on public.research_discovery_jobs to authenticated;
grant select, insert, update on public.research_discovery_jobs to service_role;

alter table public.research_discovery_jobs enable row level security;

create policy "Read own discovery jobs" on public.research_discovery_jobs
  for select to authenticated
  using ((select auth.uid()) = owner_id and coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false) = false);
