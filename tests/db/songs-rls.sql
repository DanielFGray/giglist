/*
 * RLS check for app_public.songs, run as the authenticator by tests/db/run.sh
 * after charts-seed.sql (which seeds ana, ben, cy, the band and one song).
 * Users: ana and ben are in the band; cy is not.
 * Every assertion raises on failure; psql stops at the first one.
 */
\set ON_ERROR_STOP 1

create function pg_temp.as_user(session_id uuid) returns void language sql as $$
  select set_config('role', current_setting('test.visitor'), true),
         set_config('my.session_id', session_id::text, true);
$$;

create function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin
  if not ok then raise exception 'FAIL: %', what; end if;
  raise notice 'pass: %', what;
end $$;

-- A song a member creates is the member's: the column default, not a form field, names its author.
begin;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b2');
with made as (
  insert into app_public.songs (band_id, title)
  values ('00000000-0000-0000-0000-0000000000d1', 'Ben Song')
  returning created_by
)
select pg_temp.check(
  (select created_by from made) = '00000000-0000-0000-0000-0000000000b1',
  'a new song is attributed to its creator'
);
rollback;

-- The visitor may not name created_by: any member could otherwise attribute a
-- song to another user.
begin;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b2');
do $$
begin
  insert into app_public.songs (band_id, title, created_by) values
    ('00000000-0000-0000-0000-0000000000d1', 'Forged', '00000000-0000-0000-0000-0000000000a1');
  raise exception 'FAIL: a member attributed a song to another user';
exception when insufficient_privilege then
  perform pg_temp.check(true, 'a song''s author cannot be named on insert');
end $$;
rollback;

-- An outsider writes no songs, and does not learn the band exists.
begin;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c2');
do $$
begin
  insert into app_public.songs (band_id, title) values
    ('00000000-0000-0000-0000-0000000000d1', 'Outsider Song');
  raise exception 'FAIL: an outsider created a song';
exception when insufficient_privilege then
  perform pg_temp.check(true, 'an outsider cannot create a song');
end $$;
rollback;
