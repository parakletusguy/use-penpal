alter table public.research_manuscript_imports
  drop constraint research_manuscript_imports_purpose_check,
  drop constraint research_manuscript_imports_state_check,
  add constraint research_manuscript_imports_purpose_check
    check (purpose in ('manuscript', 'programme-guide', 'journal-instructions', 'ethics-support')),
  add constraint research_manuscript_imports_state_check
    check (state in ('ready', 'partial', 'needs-text', 'failed', 'archived')),
  add constraint research_manuscript_imports_ethics_archive_check
    check ((purpose = 'ethics-support') = (state = 'archived')
      and (purpose <> 'ethics-support' or (sections = '[]'::jsonb and cardinality(notices) = 0)));

create function public.require_methods_ethics_attachment()
returns trigger language plpgsql security invoker set search_path = pg_catalog
as $$
declare
  attachment text := new.plan #>> '{ethics,attachmentId}';
begin
  if attachment is not null and not exists (
    select 1 from public.research_manuscript_imports file
    where file.project_id = new.project_id and file.owner_id = new.owner_id
      and file.purpose = 'ethics-support' and file.id::text = lower(attachment)
  ) then
    raise sqlstate 'PT422' using message = 'Choose a supporting file from this project’s ethics archive.';
  end if;
  return new;
end;
$$;

revoke all on function public.require_methods_ethics_attachment() from public, anon, authenticated;
grant execute on function public.require_methods_ethics_attachment() to service_role;
create trigger require_methods_ethics_attachment before insert on public.research_methods_revisions
  for each row execute function public.require_methods_ethics_attachment();
