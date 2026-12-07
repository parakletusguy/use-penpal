create table public.research_project_deletion_requests (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null,
  project_created_at timestamptz not null,
  requested_at timestamptz not null default statement_timestamp(),
  completed_at timestamptz,
  last_failed_at timestamptz,
  unique (owner_id, project_id, project_created_at)
);
create index research_project_deletion_owner_idx
  on public.research_project_deletion_requests (owner_id, requested_at desc, id);

create table public.research_feedback (
  owner_id uuid not null references auth.users(id) on delete cascade,
  id uuid not null,
  message text not null check (char_length(btrim(message)) between 1 and 2000 and octet_length(message) <= 8000),
  created_at timestamptz not null default statement_timestamp(),
  primary key (owner_id, id)
);

alter table public.research_project_deletion_requests enable row level security;
alter table public.research_feedback enable row level security;
revoke all on public.research_project_deletion_requests, public.research_feedback
  from public, anon, authenticated, service_role;
grant select on public.research_project_deletion_requests to authenticated;
grant select, insert on public.research_project_deletion_requests, public.research_feedback to service_role;
grant update (completed_at, last_failed_at) on public.research_project_deletion_requests to service_role;
grant delete on public.research_projects to service_role;

create policy "Read own project deletion receipts" on public.research_project_deletion_requests
  for select to authenticated using (
    owner_id = (select auth.uid())
    and not coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false)
  );

create function public.request_research_project_deletion(p_owner_id uuid, p_project_id uuid, p_operation_id uuid)
returns uuid language plpgsql security invoker set search_path = pg_catalog as $$
declare
  created timestamptz;
  request_id uuid;
begin
  if p_operation_id is null then return null; end if;
  select id into request_id from public.research_project_deletion_requests
    where id = p_operation_id and owner_id = p_owner_id and project_id = p_project_id;
  if found then return request_id; end if;

  select created_at into created from public.research_projects
    where id = p_project_id and owner_id = p_owner_id for key share;
  if not found then return null; end if;
  insert into public.research_project_deletion_requests (id, owner_id, project_id, project_created_at)
    values (p_operation_id, p_owner_id, p_project_id, created)
    on conflict (owner_id, project_id, project_created_at) do nothing
    returning id into request_id;
  if request_id is not null then return request_id; end if;
  select id into request_id from public.research_project_deletion_requests
    where owner_id = p_owner_id and project_id = p_project_id and project_created_at = created;
  return request_id;
end;
$$;

create function public.process_research_project_deletion(p_owner_id uuid, p_request_id uuid)
returns text language plpgsql security invoker set search_path = pg_catalog as $$
declare
  job public.research_project_deletion_requests%rowtype;
begin
  select * into job from public.research_project_deletion_requests
    where id = p_request_id and owner_id = p_owner_id for update;
  if not found then return 'not-found'; end if;
  if job.completed_at is not null then return 'completed'; end if;

  begin
    delete from public.research_projects
      where id = job.project_id and owner_id = job.owner_id and created_at = job.project_created_at;
    update public.research_project_deletion_requests
      set completed_at = clock_timestamp(), last_failed_at = null where id = job.id;
    return 'completed';
  exception when integrity_constraint_violation then
    -- The nested transaction keeps the project and all dependants intact if a constraint blocks deletion.
    update public.research_project_deletion_requests set last_failed_at = clock_timestamp() where id = job.id;
    return 'failed';
  end;
end;
$$;

create function public.read_research_privacy_snapshot(p_owner_id uuid, p_project_id uuid)
returns jsonb language plpgsql stable security invoker set search_path = pg_catalog as $$
declare
  snapshot jsonb := public.read_research_data_snapshot(p_owner_id, p_project_id);
begin
  if p_project_id is null and snapshot->>'status' = 'ready' then
    snapshot := jsonb_set(snapshot, '{data,account,privacy}', jsonb_build_object(
      'projectDeletionRequests', (select coalesce(jsonb_agg(r order by r.requested_at, r.id), '[]')
        from public.research_project_deletion_requests r where r.owner_id = p_owner_id),
      'feedback', (select coalesce(jsonb_agg(f order by f.created_at, f.id), '[]')
        from public.research_feedback f where f.owner_id = p_owner_id)
    ));
    if octet_length((snapshot->'data')::text) > 32 * 1024 * 1024 then
      return jsonb_build_object('status', 'too-large');
    end if;
  end if;
  return snapshot;
end;
$$;

revoke all on function public.request_research_project_deletion(uuid, uuid, uuid),
  public.process_research_project_deletion(uuid, uuid), public.read_research_privacy_snapshot(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.request_research_project_deletion(uuid, uuid, uuid),
  public.process_research_project_deletion(uuid, uuid), public.read_research_privacy_snapshot(uuid, uuid) to service_role;
