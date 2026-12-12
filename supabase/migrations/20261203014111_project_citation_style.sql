alter table public.research_projects
  add column citation_style text not null default 'apa'
    check (citation_style in ('apa', 'harvard1'));
