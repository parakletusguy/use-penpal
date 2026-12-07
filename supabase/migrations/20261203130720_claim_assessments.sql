create table public.research_claim_assessments (
  id uuid primary key,
  owner_id uuid not null,
  project_id uuid not null,
  source_id uuid not null,
  draft_version integer not null check (draft_version >= 0),
  paragraph_no integer not null check (paragraph_no between 0 and 299),
  span_start integer not null check (span_start >= 0),
  span_end integer not null check (span_end > span_start and span_end <= 200000),
  claim text not null check (char_length(btrim(claim)) between 8 and 600),
  text_id uuid,
  passage_no integer,
  evidence_access text not null check (evidence_access in ('metadata-only', 'abstract', 'excerpt', 'full-text')),
  status text not null check (status in ('supported', 'partial', 'unsupported', 'not-assessed')),
  rationale text not null check (char_length(btrim(rationale)) between 1 and 500),
  excerpt text check (char_length(excerpt) between 1 and 420),
  model text,
  assessment_version text not null check (assessment_version = 'claim-support-v1'),
  reviewer_status text check (reviewer_status in ('supported', 'partial', 'unsupported', 'not-assessed')),
  reviewer_note text check (char_length(btrim(reviewer_note)) between 1 and 500),
  reviewed_at timestamptz,
  review_version integer not null default 0 check (review_version >= 0),
  created_at timestamptz not null default now(),
  foreign key (source_id, project_id, owner_id)
    references public.research_sources (id, project_id, owner_id) on delete cascade,
  foreign key (text_id, passage_no, source_id, project_id, owner_id)
    references public.research_evidence_passages (text_id, passage_no, source_id, project_id, owner_id) on delete cascade,
  check ((text_id is null) = (passage_no is null)),
  check ((evidence_access in ('excerpt', 'full-text')) = (text_id is not null)),
  check ((status = 'not-assessed') = (evidence_access = 'metadata-only')),
  check ((status = 'not-assessed') = (model is null)),
  check (status not in ('supported', 'partial') or excerpt is not null),
  check ((reviewer_status is null and reviewer_note is null and reviewed_at is null and review_version = 0)
    or (reviewer_status is not null and reviewer_note is not null and reviewed_at is not null and review_version > 0)),
  check (evidence_access <> 'metadata-only' or reviewer_status is null or reviewer_status in ('unsupported', 'not-assessed'))
);

create index research_claim_assessments_project_idx
  on public.research_claim_assessments (project_id, owner_id, created_at desc, id);
create index research_claim_assessments_source_idx on public.research_claim_assessments (source_id, project_id, owner_id);
create index research_claim_assessments_passage_idx
  on public.research_claim_assessments (text_id, passage_no) where text_id is not null;

revoke all on public.research_claim_assessments from public, anon, authenticated, service_role;
grant select on public.research_claim_assessments to authenticated;
grant select, insert on public.research_claim_assessments to service_role;
grant update (reviewer_status, reviewer_note, reviewed_at, review_version) on public.research_claim_assessments to service_role;
alter table public.research_claim_assessments enable row level security;
create policy "Read own claim assessments" on public.research_claim_assessments for select to authenticated
  using ((select auth.uid()) = owner_id and coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false) = false);
