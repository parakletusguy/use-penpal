-- Allow editors to create manuscripts from directly uploaded .docx files
-- alongside the verified Google Drive batch.
alter table public.import_batches
  drop constraint import_batches_source_provider_check;

alter table public.import_batches
  add constraint import_batches_source_provider_check
    check (source_provider in ('google_drive', 'upload'));
