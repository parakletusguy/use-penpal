-- Create the optional starting profile and its project in the same transaction.
create function public.create_research_project_with_profile(
  p_owner_id uuid, p_project_id uuid, p_title text, p_pathway text, p_mode text, p_style text,
  p_consent_version text, p_draft jsonb, p_profile jsonb
) returns void language plpgsql security invoker set search_path = pg_catalog as $$
begin
  insert into public.research_projects
    (id, owner_id, title, pathway, mode, citation_style, consent_version, draft)
    values (p_project_id, p_owner_id, p_title, p_pathway, p_mode, p_style, p_consent_version, p_draft);

  insert into public.research_profile_revisions
    (project_id, owner_id, version, profile, changed_fields)
    values (p_project_id, p_owner_id, 0, p_profile, '{}'::text[]);
end
$$;

revoke all on function public.create_research_project_with_profile(uuid,uuid,text,text,text,text,text,jsonb,jsonb)
  from public, anon, authenticated;
grant execute on function public.create_research_project_with_profile(uuid,uuid,text,text,text,text,text,jsonb,jsonb)
  to service_role;
