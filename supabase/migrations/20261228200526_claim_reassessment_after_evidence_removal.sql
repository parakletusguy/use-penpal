-- An attachment removal cascades through its passages and their claim checks.
-- Retain only a reference to the immutable manuscript occurrence, never a copy
-- of the claim, private notes, attachment identifiers, quoted evidence or model output.
create table public.research_claim_reassessments (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  project_id uuid not null,
  source_id uuid not null,
  draft_version integer not null check (draft_version >= 0),
  paragraph_no integer not null check (paragraph_no between 0 and 299),
  span_start integer not null check (span_start >= 0),
  span_end integer not null check (span_end > span_start and span_end <= 200000),
  requires_reviewer boolean not null,
  removed_at timestamptz not null default clock_timestamp(),
  foreign key (source_id, project_id, owner_id)
    references public.research_sources (id, project_id, owner_id) on delete cascade
);

create index research_claim_reassessments_project_source_idx
  on public.research_claim_reassessments (project_id, owner_id, source_id, removed_at, id);

alter table public.research_claim_reassessments enable row level security;
revoke all on public.research_claim_reassessments from public, anon, authenticated, service_role;
grant select on public.research_claim_reassessments to authenticated;
grant select on public.research_claim_reassessments to service_role;
create policy "Read own claim reassessments" on public.research_claim_reassessments for select to authenticated
  using ((select auth.uid()) = owner_id and coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false) = false);

-- The server records only marker IDs it observed before dispatch. Previously
-- stored and already in-flight checks cannot implicitly cover later removals.
alter table public.research_claim_assessments
  add column reassesses uuid[] not null default '{}'::uuid[],
  add constraint research_claim_assessments_reassesses_check check (
    case when cardinality(reassesses) = 0 then true
         when array_ndims(reassesses) = 1 and array_lower(reassesses, 1) = 1
           then array_position(reassesses, null::uuid) is null
         else false end
  );

-- Existing table INSERT is service-only. Its UPDATE grant covers only the
-- reviewer columns, so a later correction cannot change the original binding.
revoke insert (reassesses), update (reassesses) on public.research_claim_assessments
  from public, anon, authenticated;
revoke update (reassesses) on public.research_claim_assessments from service_role;

create function penpal_internal.remember_removed_claim_check()
-- An Auth account cascade runs as the restricted Auth administrator. Only this
-- private trigger may record a removal. It never grants access to its caller.
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin
  if tg_relid <> 'public.research_claim_assessments'::regclass
      or tg_op <> 'DELETE' or tg_when <> 'AFTER' or tg_level <> 'ROW' then
    raise exception 'Unexpected reassessment trigger context';
  end if;
  -- A whole source, project or account deletion also cascades through this
  -- table. In that case the parent is gone and no marker should be recreated.
  insert into public.research_claim_reassessments
    (owner_id, project_id, source_id, draft_version, paragraph_no, span_start, span_end, requires_reviewer)
    select old.owner_id, old.project_id, old.source_id, old.draft_version, old.paragraph_no,
      old.span_start, old.span_end, old.reviewer_status is not null
    from public.research_sources s
    where s.id = old.source_id and s.project_id = old.project_id and s.owner_id = old.owner_id;
  return old;
end;
$$;

revoke all on function penpal_internal.remember_removed_claim_check() from public, anon, authenticated, service_role;
create trigger research_claim_reassess_after_delete
  after delete on public.research_claim_assessments
  for each row when (old.text_id is not null)
  execute function penpal_internal.remember_removed_claim_check();

-- The application uses this RPC so a missing migration cannot silently fall
-- back to a deletion that loses the reassessment requirement.
create function public.delete_research_source_text(
  p_owner_id uuid, p_project_id uuid, p_source_id uuid, p_text_id uuid
) returns boolean language plpgsql security invoker set search_path = pg_catalog as $$
begin
  if p_text_id is null then return false; end if;
  perform 1 from public.research_projects p
    join public.research_sources s on (s.project_id, s.owner_id) = (p.id, p.owner_id)
    where p.id = p_project_id and p.owner_id = p_owner_id and p.lifecycle <> 'trashed' and s.id = p_source_id
    for share of p, s;
  if not found then return false; end if;

  delete from public.research_source_texts
    where owner_id = p_owner_id and project_id = p_project_id and source_id = p_source_id and id = p_text_id;
  -- A repeated request has the same outcome. Never disclose another owner's
  -- attachment by distinguishing it from one absent from this source.
  return true;
end;
$$;

revoke all on function public.delete_research_source_text(uuid, uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.delete_research_source_text(uuid, uuid, uuid, uuid) to service_role;

-- Include the marker metadata in the same snapshot as the assessment bindings,
-- for both account and single-project exports, including projects in Trash.
create or replace function public.read_research_privacy_snapshot(p_owner_id uuid, p_project_id uuid)
returns jsonb language plpgsql stable security invoker set search_path = pg_catalog as $$
declare
  snapshot jsonb := public.read_research_data_snapshot(p_owner_id, p_project_id);
  projects jsonb;
begin
  if snapshot->>'status' is distinct from 'ready' then return snapshot; end if;
  if p_project_id is null then
    snapshot := jsonb_set(snapshot, '{data,account,privacy}', jsonb_build_object(
      'projectDeletionRequests', (select coalesce(jsonb_agg(r order by r.requested_at, r.id), '[]')
        from public.research_project_deletion_requests r where r.owner_id = p_owner_id),
      'feedback', (select coalesce(jsonb_agg(f order by f.created_at, f.id), '[]')
        from public.research_feedback f where f.owner_id = p_owner_id),
      'pilotParticipation', (select to_jsonb(e) - 'owner_id'
        from public.research_pilot_enrollments e where e.owner_id = p_owner_id),
      'billing', public.read_research_billing(p_owner_id)
    ));
  end if;

  select coalesce(jsonb_agg(jsonb_set(p.entry, '{claimReassessments}', (
      select coalesce(jsonb_agg(r order by r.removed_at, r.id), '[]')
      from public.research_claim_reassessments r
      where r.owner_id = p_owner_id and r.project_id = (p.entry #>> '{project,id}')::uuid
    )) order by p.ordinal), '[]')
    into projects
    from jsonb_array_elements(snapshot #> '{data,projects}') with ordinality as p(entry, ordinal);
  snapshot := jsonb_set(snapshot, '{data,projects}', projects);
  if octet_length((snapshot->'data')::text) > 32 * 1024 * 1024 then
    return jsonb_build_object('status', 'too-large');
  end if;
  return snapshot;
end;
$$;

revoke all on function public.read_research_privacy_snapshot(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.read_research_privacy_snapshot(uuid, uuid) to service_role;
