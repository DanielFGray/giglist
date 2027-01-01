/*
 * Draft charts (docs/adr/0007, 0014). A song with a score and no lyrics chart
 * gets a lyrics chart written from the score. `draft` says nobody has vouched
 * for it: 'generated' is rewritten from a newer score, 'unchecked' (lyrics a
 * person pasted or an agent added) is not, and null is a person's chart.
 */

alter table app_public.charts add column if not exists draft text;
alter table app_public.charts drop constraint if exists charts_draft_check;
alter table app_public.charts add constraint charts_draft_check
  check (draft is null or (draft in ('generated', 'unchecked') and kind = 'lyrics'));
comment on column app_public.charts.draft is
  E'Null for a chart a person wrote, edited or approved. ''generated'': written from a score and untouched. ''unchecked'': lyrics that a person pasted or an agent added, which nobody checked.';

grant insert (draft), update (draft) on app_public.charts to :DATABASE_VISITOR;

/*
 * A song's author is whoever inserts it: created_by has the default
 * app_public.current_user_id(), and naming the column was allowed by release 1's
 * insert grant, so any member could attribute a song to another user. Revoking
 * the column alone makes the default always apply; the policy stays band-scoped.
 */
revoke insert (created_by) on app_public.songs from :DATABASE_VISITOR;

/*
 * Stores the chart text read from a score. It does nothing unless the score
 * revision is the song's newest, so a late caller cannot restore an older
 * file's chords. An untouched draft gets a new revision, which marks follow.
 * A song with no lyrics chart gets a draft. Any other chart is left alone.
 */
create or replace function app_public.write_draft_chart(
  score_revision_id uuid,
  source text,
  written_key app_public.musical_key
) returns void as $$
#variable_conflict use_column
declare
  v_song_id uuid;
  v_chart_id uuid;
  v_parent app_public.chart_revisions;
begin
  select c.song_id into v_song_id
  from app_public.chart_revisions r join app_public.charts c on c.id = r.chart_id
  where r.id = write_draft_chart.score_revision_id;
  -- Two uploads to one song take turns, so the second sees the first's chart.
  perform pg_advisory_xact_lock(hashtextextended(v_song_id::text, 0));
  if write_draft_chart.score_revision_id is distinct from (
    select r.id
    from app_public.chart_revisions r join app_public.charts c on c.id = r.chart_id
    where c.song_id = v_song_id and c.kind = 'score'
    order by r.created_at desc, r.id
    limit 1
  ) then
    return;
  end if;

  -- The row lock makes a save or approval in progress finish first; its chart is then no longer 'generated'.
  select c.id into v_chart_id
  from app_public.charts c
  where c.song_id = v_song_id and c.draft = 'generated'
  order by c.created_at
  limit 1
  for update;

  if v_chart_id is null then
    if exists (select 1 from app_public.charts c where c.song_id = v_song_id and c.kind = 'lyrics') then
      return;
    end if;
    insert into app_public.charts (song_id, kind, name, written_key, draft)
    values (v_song_id, 'lyrics', 'Chords', write_draft_chart.written_key, 'generated')
    returning id into v_chart_id;
  else
    select r.* into v_parent
    from app_public.chart_revisions r
    where r.chart_id = v_chart_id
    order by r.created_at desc
    limit 1;
    if v_parent.source = write_draft_chart.source then
      return;
    end if;
    update app_public.charts c set written_key = write_draft_chart.written_key where c.id = v_chart_id;
  end if;

  insert into app_public.chart_revisions (chart_id, parent_id, source)
  values (v_chart_id, v_parent.id, write_draft_chart.source);
end;
$$ language plpgsql volatile;

grant execute on function app_public.write_draft_chart(uuid, text, app_public.musical_key) to :DATABASE_VISITOR;

/*
 * Songs that already have a score and no lyrics chart get a draft from the
 * worker. The schema is absent only in a new database, which has no songs.
 */
do $$
begin
  if to_regnamespace('graphile_worker') is not null then
    perform graphile_worker.add_job('charts__draft_from_scores', job_key := 'charts__draft_from_scores');
  end if;
end;
$$;

/*
 * Which bars of a score each line of a lyrics revision goes with
 * (docs/adr/0014). `lines` is [{start, end, bars: [[from, to]], guess}]: start
 * and end are a range of the revision's anchor text, bars are inclusive
 * positions in playing order, and guess is true until a person taps the line.
 */
create table if not exists app_public.chart_alignments (
  revision_id uuid primary key references app_public.chart_revisions on delete cascade,
  score_revision_id uuid not null references app_public.chart_revisions on delete cascade,
  lines jsonb not null check (jsonb_typeof(lines) = 'array')
);
create index if not exists idx_chart_alignments_score on app_public.chart_alignments (score_revision_id);
alter table app_public.chart_alignments enable row level security;
comment on table app_public.chart_alignments is
  E'Which bars of a score each line of a lyrics chart revision goes with.';

-- Row security on chart_revisions and charts applies inside the subquery, so both
-- ends must be the member's, on one song.
drop policy if exists select_revision_visible on app_public.chart_alignments;
create policy select_revision_visible on app_public.chart_alignments
  for select using (exists (select 1 from app_public.chart_revisions r where r.id = revision_id));
drop policy if exists insert_same_song on app_public.chart_alignments;
create policy insert_same_song on app_public.chart_alignments
  for insert with check (exists (
    select 1
    from app_public.chart_revisions l join app_public.charts lc on lc.id = l.chart_id,
         app_public.chart_revisions s join app_public.charts sc on sc.id = s.chart_id
    where l.id = revision_id and s.id = score_revision_id
      and lc.kind = 'lyrics' and sc.kind = 'score' and lc.song_id = sc.song_id
  ));
drop policy if exists update_same_song on app_public.chart_alignments;
create policy update_same_song on app_public.chart_alignments
  for update using (exists (select 1 from app_public.chart_revisions r where r.id = revision_id))
  with check (exists (
    select 1
    from app_public.chart_revisions l join app_public.charts lc on lc.id = l.chart_id,
         app_public.chart_revisions s join app_public.charts sc on sc.id = s.chart_id
    where l.id = revision_id and s.id = score_revision_id
      and lc.kind = 'lyrics' and sc.kind = 'score' and lc.song_id = sc.song_id
  ));

grant select on app_public.chart_alignments to :DATABASE_VISITOR;
grant insert (revision_id, score_revision_id, lines), update (score_revision_id, lines)
  on app_public.chart_alignments to :DATABASE_VISITOR;

/*
 * A band's slug is its page's path, /b/<slug>: 1 to 64 characters, starting
 * with a letter or digit, then letters, digits, _ and -. A dot there reads as
 * a file name (src/server/pages.ts), so a full page load answers 404. An API
 * caller could store any slug, so rewrite the ones outside the rule before the
 * constraint. slug is citext, so the pattern matches either case.
 * src/api/bands.ts BandSlug is the same rule.
 */
update app_public.bands
set slug = left(regexp_replace(regexp_replace(slug::text, '[^a-zA-Z0-9_-]+', '-', 'g'), '^[_-]+', ''), 64)
where not (length(slug) between 1 and 64 and slug ~ '^[a-z0-9][a-z0-9_-]*$');
update app_public.bands set slug = 'band-' || left(id::text, 8) where slug = '';
alter table app_public.bands drop constraint if exists bands_slug_check;
alter table app_public.bands add constraint bands_slug_check
  check (length(slug) between 1 and 64 and slug ~ '^[a-z0-9][a-z0-9_-]*$');

-- A band name is not empty after trimming. src/api/bands.ts BandName is the same rule.
alter table app_public.bands drop constraint if exists bands_name_check;
alter table app_public.bands add constraint bands_name_check check (length(btrim(name)) >= 1);

-- Prevent concurrent edits from forking a chart's revision chain.
create unique index if not exists idx_chart_revisions_parent_unique
  on app_public.chart_revisions (parent_id)
  where parent_id is not null;
