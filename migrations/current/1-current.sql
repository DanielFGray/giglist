-- Prevent concurrent edits from forking a chart's revision chain.
create unique index if not exists idx_chart_revisions_parent_unique
  on app_public.chart_revisions (parent_id)
  where parent_id is not null;
