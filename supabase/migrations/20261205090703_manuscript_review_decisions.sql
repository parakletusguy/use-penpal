create table public.research_review_decisions (
  project_id uuid not null,
  owner_id uuid not null,
  draft_version integer not null check (draft_version >= 0),
  finding_key text not null check (finding_key ~ '^[a-f0-9]{64}$'),
  state text not null check (state in ('open','acknowledged','resolved')),
  note text not null default '' check (char_length(note) <= 500),
  version integer not null check (version > 0),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (project_id, draft_version, finding_key),
  foreign key (project_id, owner_id) references public.research_projects (id, owner_id) on delete cascade
);

alter table public.research_review_decisions enable row level security;
revoke all on public.research_review_decisions from public, anon, authenticated, service_role;
grant select on public.research_review_decisions to authenticated;
grant select, insert, update (state,note,version,updated_at) on public.research_review_decisions to service_role;
create policy "Read own manuscript review decisions" on public.research_review_decisions for select to authenticated
  using (owner_id = (select auth.uid()) and not coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false)
    and exists (select 1 from public.research_projects p where p.id = research_review_decisions.project_id and p.lifecycle <> 'trashed'));

create function public.save_research_review_decision(p_owner_id uuid, p_project_id uuid, p_draft_version integer,
  p_finding_key text, p_version integer, p_state text, p_note text)
returns jsonb language plpgsql security invoker set search_path = pg_catalog
as $$
declare
  active_draft integer;
  previous public.research_review_decisions%rowtype;
begin
  if p_draft_version is null or p_draft_version < 0 or p_finding_key is null or p_finding_key !~ '^[a-f0-9]{64}$'
    or p_version is null or p_version not between 0 and 2000000000 or p_state is null or p_state not in ('open','acknowledged','resolved')
    or p_note is null or char_length(p_note) > 500 then return jsonb_build_object('status','invalid'); end if;
  select draft_version into active_draft from public.research_projects where id = p_project_id and owner_id = p_owner_id
    and lifecycle <> 'trashed' for no key update;
  if not found then return jsonb_build_object('status','not-found'); end if;
  if active_draft <> p_draft_version then return jsonb_build_object('status','conflict'); end if;

  select * into previous from public.research_review_decisions where project_id = p_project_id and owner_id = p_owner_id
    and draft_version = p_draft_version and finding_key = p_finding_key;
  if found then
    if previous.version = p_version + 1 and previous.state = p_state and previous.note = p_note then
      return jsonb_build_object('status','saved','decision',to_jsonb(previous) - 'owner_id' - 'project_id' - 'draft_version');
    end if;
    if previous.version <> p_version then return jsonb_build_object('status','conflict'); end if;
    update public.research_review_decisions set state = p_state, note = p_note, version = p_version + 1, updated_at = clock_timestamp()
      where project_id = p_project_id and draft_version = p_draft_version and finding_key = p_finding_key returning * into previous;
  else
    if p_version <> 0 then return jsonb_build_object('status','conflict'); end if;
    insert into public.research_review_decisions(project_id,owner_id,draft_version,finding_key,state,note,version)
      values (p_project_id,p_owner_id,p_draft_version,p_finding_key,p_state,p_note,1) returning * into previous;
  end if;
  return jsonb_build_object('status','saved','decision',to_jsonb(previous) - 'owner_id' - 'project_id' - 'draft_version');
end;
$$;

revoke all on function public.save_research_review_decision(uuid,uuid,integer,text,integer,text,text) from public, anon, authenticated;
grant execute on function public.save_research_review_decision(uuid,uuid,integer,text,integer,text,text) to service_role;
