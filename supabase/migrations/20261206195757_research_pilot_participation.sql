create table public.research_pilot_enrollments (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  cohort text not null check (cohort in ('trca-january', 'trca-february')),
  opens_at timestamptz not null,
  closes_at timestamptz not null,
  consent_version text check (consent_version = 'trca-pilot-v1'),
  consented_at timestamptz,
  withdrawn_at timestamptz,
  rating smallint check (rating between 1 and 5),
  rated_at timestamptz,
  check (opens_at < closes_at),
  check ((consented_at is null) = (consent_version is null)),
  check (consented_at is null or consented_at >= opens_at and consented_at < closes_at),
  check (withdrawn_at is null or consented_at is not null and withdrawn_at >= consented_at),
  check ((rating is null) = (rated_at is null)),
  check (rated_at is null or consented_at is not null and withdrawn_at is null
    and rated_at >= consented_at and rated_at < closes_at)
);
create index research_pilot_cohort_idx on public.research_pilot_enrollments (cohort, owner_id);

alter table public.research_pilot_enrollments enable row level security;
revoke all on public.research_pilot_enrollments from public, anon, authenticated, service_role;
grant select, insert on public.research_pilot_enrollments to service_role;
grant update (consent_version, consented_at, withdrawn_at, rating, rated_at)
  on public.research_pilot_enrollments to service_role;

create function penpal_internal.pilot_literature_completed(p_owner_id uuid, p_after timestamptz, p_through timestamptz)
returns boolean language sql stable security invoker set search_path = pg_catalog as $$
  select exists (
    select 1 from public.research_discovery_jobs j
    where j.owner_id = p_owner_id and j.updated_at between p_after and p_through
      and j.status = 'succeeded' and jsonb_array_length(j.results) > 0
  );
$$;

create function public.read_research_pilot(p_owner_id uuid)
returns jsonb language sql stable security invoker set search_path = pg_catalog as $$
  select jsonb_build_object(
    'cohort', e.cohort, 'opensAt', e.opens_at, 'closesAt', e.closes_at,
    'status', case
      when e.withdrawn_at is not null then 'withdrawn'
      when statement_timestamp() >= e.closes_at then 'closed'
      when e.consented_at is not null then 'participating'
      when statement_timestamp() < e.opens_at then 'upcoming'
      else 'invited'
    end,
    'consentedAt', e.consented_at, 'rating', e.rating,
    'canRate', e.consented_at is not null and e.withdrawn_at is null and statement_timestamp() < e.closes_at
      and penpal_internal.pilot_literature_completed(e.owner_id, e.consented_at, statement_timestamp())
  )
  from public.research_pilot_enrollments e where e.owner_id = p_owner_id;
$$;

create function public.update_research_pilot(p_owner_id uuid, p_action text, p_consent_version text, p_rating integer)
returns text language plpgsql security invoker set search_path = pg_catalog as $$
declare
  enrollment public.research_pilot_enrollments%rowtype;
  changed_at timestamptz;
begin
  select * into enrollment from public.research_pilot_enrollments where owner_id = p_owner_id for update;
  if not found then return 'not-invited'; end if;
  changed_at := clock_timestamp();

  if p_action = 'withdraw' then
    if enrollment.withdrawn_at is not null then return 'saved'; end if;
    if enrollment.consented_at is null then return 'unavailable'; end if;
    update public.research_pilot_enrollments set withdrawn_at = changed_at, rating = null, rated_at = null
      where owner_id = p_owner_id;
    return 'saved';
  end if;

  if changed_at < enrollment.opens_at or changed_at >= enrollment.closes_at or enrollment.withdrawn_at is not null then
    return 'unavailable';
  end if;

  if p_action = 'join' and p_consent_version = 'trca-pilot-v1' then
    if enrollment.consented_at is null then
      update public.research_pilot_enrollments set consent_version = p_consent_version, consented_at = changed_at
        where owner_id = p_owner_id;
    end if;
    return 'saved';
  end if;

  if p_action = 'rate' and p_rating between 1 and 5 and enrollment.consented_at is not null
    and penpal_internal.pilot_literature_completed(p_owner_id, enrollment.consented_at, changed_at) then
    update public.research_pilot_enrollments set rating = p_rating, rated_at = changed_at where owner_id = p_owner_id;
    return 'saved';
  end if;
  return 'unavailable';
end;
$$;

-- Calculate cohort totals from completed actions. Do not create a second store of research activity.
create function public.summarize_research_pilot(p_cohort text, p_as_of timestamptz default null)
returns jsonb language sql stable security invoker set search_path = pg_catalog as $$
  with cutoff as (
    select least(coalesce(p_as_of, statement_timestamp()), statement_timestamp()) as as_of
  ), participants as (
    select e.*, least(e.closes_at, c.as_of) as observed_through
    from public.research_pilot_enrollments e cross join cutoff c
    where (p_cohort is null or e.cohort = p_cohort) and e.withdrawn_at is null
      and e.consented_at <= least(e.closes_at, c.as_of)
  ), projects as (
    select p.id, p.owner_id, p.created_at, e.consented_at, e.observed_through
    from public.research_projects p join participants e on e.owner_id = p.owner_id
  ), actions as (
    select p.owner_id, p.id as project_id, 'created' as kind, p.created_at as occurred_at
    from projects p where p.created_at between p.consented_at and p.observed_through
    union all
    select p.owner_id, p.id, 'source', s.created_at
    from projects p join public.research_sources s on (s.project_id, s.owner_id) = (p.id, p.owner_id)
    where s.created_at between p.consented_at and p.observed_through
    union all
    select p.owner_id, p.id, 'literature', j.updated_at
    from projects p join public.research_discovery_jobs j on (j.project_id, j.owner_id) = (p.id, p.owner_id)
    where j.updated_at between p.consented_at and p.observed_through
      and j.status = 'succeeded' and jsonb_array_length(j.results) > 0
    union all
    select p.owner_id, p.id, 'evidence', t.created_at
    from projects p join public.research_source_texts t on (t.project_id, t.owner_id) = (p.id, p.owner_id)
    where t.created_at between p.consented_at and p.observed_through
    union all
    select p.owner_id, p.id, 'draft', r.created_at
    from projects p join public.research_project_revisions r on (r.project_id, r.owner_id) = (p.id, p.owner_id)
    where r.created_at between p.consented_at and p.observed_through and r.origin <> 'initial'
  ), first_actions as (
    select owner_id, project_id,
      min(occurred_at) filter (where kind = 'created') as project_at,
      min(occurred_at) filter (where kind = 'source') as source_at,
      min(occurred_at) filter (where kind = 'literature') as literature_at,
      min(occurred_at) filter (where kind = 'evidence') as evidence_at
    from actions group by owner_id, project_id
  ), activation as (
    select e.owner_id, e.observed_through, e.consented_at + interval '168 hours' as week_end, e.rating, e.rated_at,
      min(greatest(f.project_at, f.source_at, f.literature_at))
        filter (where f.project_at is not null and f.source_at is not null and f.literature_at is not null
          and greatest(f.project_at, f.source_at, f.literature_at) <= e.consented_at + interval '168 hours') as activated_at
    from participants e left join first_actions f on f.owner_id = e.owner_id
    group by e.owner_id, e.observed_through, e.consented_at, e.rating, e.rated_at
  ), observations as (
    select a.*,
      a.activated_at + interval '336 hours' <= a.observed_through as return_mature,
      exists (
        select 1 from actions act where act.owner_id = a.owner_id and act.kind <> 'created'
          and act.occurred_at between a.activated_at + interval '24 hours' and a.activated_at + interval '336 hours'
      ) as returned
    from activation a
  ), model_cost_units as (
    select coalesce(sum(s.actual_units), 0) as reported_tokens
    from participants p
    join public.research_model_reservations r on r.owner_id = p.owner_id
      and r.created_at between p.consented_at and p.observed_through
    join public.research_model_settlements s on (s.owner_id, s.reservation_id) = (r.owner_id, r.id)
      and s.outcome = 'reported' and s.settled_at <= p.observed_through
  )
  select jsonb_build_object(
    'cohort', coalesce(p_cohort, 'all'),
    'asOf', (select as_of from cutoff),
    'consented', count(*),
    'sevenDayActivation', jsonb_build_object(
      'eligible', count(*) filter (where week_end <= observed_through),
      'activated', count(*) filter (where week_end <= observed_through and activated_at is not null)
    ),
    'evidenceUse', (select jsonb_build_object(
      'literatureProjects', count(*) filter (where literature_at is not null),
      'withSavedEvidence', count(*) filter (where literature_at is not null and evidence_at is not null)
    ) from first_actions),
    'fourteenDayReturn', jsonb_build_object(
      'eligible', count(*) filter (where return_mature),
      'returned', count(*) filter (where return_mature and returned)
    ),
    'satisfaction', jsonb_build_object(
      'responses', count(*) filter (where rated_at <= observed_through),
      'ratedFourOrFive', count(*) filter (where rated_at <= observed_through and rating >= 4)
    ),
    'successfulLiteratureTasks', (select count(*) from actions where kind = 'literature'),
    'reportedModelTokens', (select reported_tokens from model_cost_units)
  )
  from observations;
$$;

create or replace function public.read_research_privacy_snapshot(p_owner_id uuid, p_project_id uuid)
returns jsonb language plpgsql stable security invoker set search_path = pg_catalog as $$
declare
  snapshot jsonb := public.read_research_data_snapshot(p_owner_id, p_project_id);
begin
  if p_project_id is null and snapshot->>'status' = 'ready' then
    snapshot := jsonb_set(snapshot, '{data,account,privacy}', jsonb_build_object(
      'projectDeletionRequests', (select coalesce(jsonb_agg(r order by r.requested_at, r.id), '[]')
        from public.research_project_deletion_requests r where r.owner_id = p_owner_id),
      'feedback', (select coalesce(jsonb_agg(f order by f.created_at, f.id), '[]')
        from public.research_feedback f where f.owner_id = p_owner_id),
      'pilotParticipation', (select to_jsonb(e) - 'owner_id'
        from public.research_pilot_enrollments e where e.owner_id = p_owner_id)
    ));
    if octet_length((snapshot->'data')::text) > 32 * 1024 * 1024 then
      return jsonb_build_object('status', 'too-large');
    end if;
  end if;
  return snapshot;
end;
$$;

revoke all on function penpal_internal.pilot_literature_completed(uuid, timestamptz, timestamptz),
  public.read_research_pilot(uuid), public.update_research_pilot(uuid, text, text, integer),
  public.summarize_research_pilot(text, timestamptz) from public, anon, authenticated, service_role;
grant execute on function penpal_internal.pilot_literature_completed(uuid, timestamptz, timestamptz),
  public.read_research_pilot(uuid), public.update_research_pilot(uuid, text, text, integer),
  public.summarize_research_pilot(text, timestamptz) to service_role;
