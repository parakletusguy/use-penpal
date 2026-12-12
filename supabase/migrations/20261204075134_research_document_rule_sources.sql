alter table public.research_manuscript_imports
  add column purpose text not null default 'manuscript'
    check (purpose in ('manuscript', 'programme-guide', 'journal-instructions')),
  drop constraint research_manuscript_imports_project_id_sha256_key,
  add unique (project_id, purpose, sha256);

grant select (purpose) on public.research_manuscript_imports to authenticated;
create index research_imports_project_archive_idx
  on public.research_manuscript_imports (project_id, purpose, created_at desc, id desc);

create function public.require_manuscript_import_purpose()
returns trigger language plpgsql security invoker set search_path = pg_catalog
as $$
begin
  if not exists (select 1 from public.research_manuscript_imports source
    where source.id = new.import_id and source.project_id = new.project_id
      and source.owner_id = new.owner_id and source.purpose = 'manuscript') then
    raise exception 'Only a manuscript file can be applied to the draft.' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function public.require_manuscript_import_purpose() from public, anon, authenticated;
grant execute on function public.require_manuscript_import_purpose() to service_role;
create trigger require_manuscript_import_purpose before insert on public.research_manuscript_import_applications
  for each row execute function public.require_manuscript_import_purpose();

create function public.record_cited_rule_review()
returns trigger language plpgsql security invoker set search_path = pg_catalog
as $$
declare
  rules jsonb := coalesce(new.profile->'citedRules', '[]'::jsonb);
begin
  if jsonb_typeof(rules) is distinct from 'array' then
    raise exception 'Invalid cited rules.' using errcode = '23514';
  end if;
  if exists (
    select 1 from jsonb_array_elements(rules) as rules(rule)
    where not exists (select 1 from public.research_manuscript_imports source
      where source.id::text = rule->>'sourceId' and source.project_id = new.project_id
        and source.owner_id = new.owner_id and source.purpose in ('programme-guide', 'journal-instructions'))
  ) then
    raise exception 'A cited rule source is unavailable in this project.' using errcode = '23503';
  end if;

  if 'citedRules' = any(new.changed_fields) then
    insert into public.research_profile_reviews as review (project_id, owner_id, area, changed_version, changed_fields)
      values (new.project_id, new.owner_id, 'citations', new.version, array['citedRules'])
    on conflict (project_id, area) do update
      set changed_version = excluded.changed_version,
        changed_fields = case when review.reviewed_version = review.changed_version then excluded.changed_fields
          else array(select distinct key from unnest(review.changed_fields || excluded.changed_fields) as fields(key) order by key) end;
  end if;
  return new;
end;
$$;

revoke all on function public.record_cited_rule_review() from public, anon, authenticated;
grant execute on function public.record_cited_rule_review() to service_role;
create trigger record_cited_rule_review after insert on public.research_profile_revisions
  for each row execute function public.record_cited_rule_review();
