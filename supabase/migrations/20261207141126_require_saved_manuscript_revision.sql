create function public.require_saved_manuscript_revision()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog
as $$
begin
  -- The normal save records the revision in the same transaction as the draft update.
  if exists (
    select 1 from public.research_project_revisions revision
    where revision.project_id = new.id and revision.owner_id = new.owner_id
      and revision.version = new.draft_version and revision.document = new.draft
      and revision.citation_style = new.citation_style
  ) then
    return null;
  end if;

  -- Keep legacy paragraph-only projects writable until they use the revised editor.
  if old.draft->'content' @> '[{"type":"sectionHeading"}]'::jsonb
    or old.draft->'content' @> '[{"type":"manuscriptTable"}]'::jsonb
    or exists (
      select 1 from public.research_project_revisions revision
      where revision.project_id = old.id and revision.owner_id = old.owner_id
    ) then
    raise exception 'This manuscript must be saved with its revision.' using errcode = '23514';
  end if;
  return null;
end;
$$;

revoke all on function public.require_saved_manuscript_revision() from public, anon, authenticated;

create constraint trigger require_saved_manuscript_revision
  after update of draft, draft_version, citation_style on public.research_projects
  deferrable initially deferred
  for each row
  when (old.draft is distinct from new.draft or old.draft_version is distinct from new.draft_version
    or old.citation_style is distinct from new.citation_style)
  execute function public.require_saved_manuscript_revision();
