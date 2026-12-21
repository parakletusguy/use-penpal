-- Table grants do not govern the separate sequence behind the ledger's identity column.
do $$
declare
  billing_sequence text := pg_catalog.pg_get_serial_sequence('public.research_billing_events', 'position');
begin
  if billing_sequence is null then
    raise exception 'Missing identity sequence for research_billing_events.position';
  end if;

  -- pg_get_serial_sequence returns a schema-qualified, quoted identifier, even after a rename.
  execute pg_catalog.format('revoke all on sequence %s from public, anon, authenticated', billing_sequence);

  -- Do not change unrelated roles if a browser role inherits access through another grant.
  if pg_catalog.has_sequence_privilege('anon', billing_sequence, 'SELECT, USAGE, UPDATE')
    or pg_catalog.has_sequence_privilege('authenticated', billing_sequence, 'SELECT, USAGE, UPDATE')
  then
    raise exception 'Browser roles retain access to the billing sequence';
  end if;
end
$$;
