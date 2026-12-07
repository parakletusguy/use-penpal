create schema if not exists extensions;
create extension if not exists pg_trgm with schema extensions;
grant usage on schema extensions to service_role;

create function public.save_research_source(
  p_owner_id uuid,
  p_project_id uuid,
  p_source_key text,
  p_record jsonb,
  p_verification text,
  p_reference jsonb,
  p_reviewed_ids uuid[]
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, extensions, public
as $$
declare
  saved public.research_sources%rowtype;
  candidates jsonb;
  incoming_title text := regexp_replace(lower(normalize(p_record->>'title', NFKD)), U&'[\0300-\036f]', '', 'g');
  incoming_author text := lower(regexp_replace(normalize(p_record->'authors'->>0, NFKD), U&'[\0300-\036f]', '', 'g'));
  incoming_year text := p_record->>'year';
  incoming_work_id text := p_record->>'workId';
begin
  if not exists (
    select 1 from public.research_projects where id = p_project_id and owner_id = p_owner_id
  ) then
    return null;
  end if;

  -- Verify candidates and save within one transaction, including simultaneous adds.
  perform pg_advisory_xact_lock(hashtextextended('penpal-source:' || p_project_id::text, 0));
  select * into saved
    from public.research_sources
    where project_id = p_project_id and owner_id = p_owner_id
      and (source_key = p_source_key
        or (p_record->>'doi' is null and provider_work_id = incoming_work_id))
    order by (source_key = p_source_key) desc limit 1;
  if found then
    return jsonb_build_object('source', to_jsonb(saved));
  end if;

  if char_length(incoming_title) >= 8 and incoming_author <> '' and incoming_year is not null then
    select jsonb_agg(jsonb_build_object(
        'id', source.id, 'title', source.record->>'title', 'authors', source.record->'authors',
        'year', source.record->'year', 'publication', source.record->>'publication',
        'doi', source.record->>'doi'
      ) order by source.score desc, source.id)
    into candidates
    from (
      select existing.id, existing.record, similarity(incoming_title, normalized.title) as score
      from public.research_sources existing
      cross join lateral (
        select regexp_replace(lower(normalize(existing.record->>'title', NFKD)), U&'[\0300-\036f]', '', 'g') as title,
          lower(regexp_replace(normalize(existing.record->'authors'->>0, NFKD), U&'[\0300-\036f]', '', 'g')) as author
      ) normalized
      where existing.project_id = p_project_id and existing.owner_id = p_owner_id
        and existing.record->>'year' = incoming_year
        and not (existing.id = any(coalesce(p_reviewed_ids, '{}'::uuid[])))
        and regexp_replace(split_part(normalized.author, ',', 1), '^.*[[:space:]]', '')
          = regexp_replace(split_part(incoming_author, ',', 1), '^.*[[:space:]]', '')
        and similarity(incoming_title, normalized.title) >= 0.72
      order by score desc, existing.id limit 5
    ) source;
    if candidates is not null then
      return jsonb_build_object('candidates', candidates);
    end if;
  end if;

  insert into public.research_sources (
    project_id, owner_id, source_key, provider_work_id, record, verification, reference, verified_at
  ) values (
    p_project_id, p_owner_id, p_source_key, incoming_work_id, p_record, p_verification, p_reference,
    case when p_verification = 'verified' then now() end
  ) returning * into saved;
  return jsonb_build_object('source', to_jsonb(saved));
end;
$$;

revoke all on function public.save_research_source(uuid, uuid, text, jsonb, text, jsonb, uuid[])
  from public, anon, authenticated;
grant execute on function public.save_research_source(uuid, uuid, text, jsonb, text, jsonb, uuid[])
  to service_role;
