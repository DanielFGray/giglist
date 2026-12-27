-- Prevent concurrent edits from forking a chart's revision chain.
create unique index if not exists idx_chart_revisions_parent_unique
  on app_public.chart_revisions (parent_id)
  where parent_id is not null;

-- Enforce valid URL-safe band slugs (no dots, which pages.ts treats as static assets)
-- and non-empty trimmed band names.
do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'bands_slug_check'
      and conrelid = 'app_public.bands'::regclass
  ) then
    alter table app_public.bands
      add constraint bands_slug_check
      check (length(slug) >= 1 and length(slug) <= 64 and slug ~ '^[a-z0-9][a-z0-9_-]*$');
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conname = 'bands_name_check'
      and conrelid = 'app_public.bands'::regclass
  ) then
    alter table app_public.bands
      add constraint bands_name_check
      check (length(btrim(name)) >= 1);
  end if;
end $$;
