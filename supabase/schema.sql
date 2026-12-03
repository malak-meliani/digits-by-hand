-- =====================================================================
--  Handwritten digits collection — Supabase schema
--  Paste this whole file in Supabase > SQL Editor > New query > Run.
--  It is safe to run it again (it only creates what is missing).
--
--  BEFORE RUNNING: change the admin passphrase at the bottom of the file
--  (search for CHANGE-ME). Use a long sentence, e.g. 5+ random words.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Table: one row = one drawn digit
-- ---------------------------------------------------------------------
create table if not exists public.samples (
  id            uuid primary key default gen_random_uuid(),
  created_at    timestamptz not null default now(),

  -- which collection round this belongs to (e.g. 'round1' = first dataset,
  -- 'test2' = second independent test set collected after retraining)
  campaign      text not null default 'round1'
                check (campaign ~ '^[a-z0-9_-]{1,32}$'),

  -- anonymous random id kept in the contributor's browser (no personal data)
  writer_id     uuid not null,
  -- 1st, 2nd, 3rd ... set of 0-9 written by this writer ("multiple styles")
  set_index     smallint not null default 1 check (set_index between 1 and 100),

  -- the label: the digit the person was asked to write
  digit         smallint not null check (digit between 0 and 9),

  handedness    text not null check (handedness in ('right', 'left', 'ambidextrous')),
  age_range     text check (age_range in ('under18', '18-24', '25-34', '35-44', '45-54', '55plus')),
  country       text check (country ~ '^[A-Z]{2}$'),
  input_device  text check (input_device in ('mouse', 'touch', 'pen', 'unknown')),
  ui_lang       text check (char_length(ui_lang) <= 16),

  -- 280x280 PNG, black ink on white background (like a scanned paper box)
  image_png     text not null
                check (image_png like 'data:image/png;base64,%' and char_length(image_png) < 200000),
  -- raw pen strokes: [[[x, y, t_ms], ...], ...] with x, y in [0, 1]
  strokes       jsonb check (octet_length(strokes::text) < 200000),
  draw_ms       integer check (draw_ms between 0 and 3600000),

  -- quality control done by the team in admin.html
  status        text not null default 'pending'
                check (status in ('pending', 'approved', 'rejected')),
  reviewed_at   timestamptz
);

create index if not exists samples_campaign_created_idx on public.samples (campaign, created_at, id);
create index if not exists samples_writer_idx on public.samples (writer_id);

-- ---------------------------------------------------------------------
-- 2) Security: anonymous visitors can ONLY insert new drawings.
--    They cannot read, change or delete anything.
-- ---------------------------------------------------------------------
alter table public.samples enable row level security;

revoke all on table public.samples from anon, authenticated;
grant insert (campaign, writer_id, set_index, digit, handedness, age_range, country,
              input_device, ui_lang, image_png, strokes, draw_ms)
  on table public.samples to anon, authenticated;

drop policy if exists "anonymous contributors can insert" on public.samples;
create policy "anonymous contributors can insert"
  on public.samples for insert
  to anon, authenticated
  with check (status = 'pending' and reviewed_at is null);

-- ---------------------------------------------------------------------
-- 3) Admin passphrase (stored as a SHA-256 hash in a private schema that
--    the public API cannot see)
-- ---------------------------------------------------------------------
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table if not exists private.settings (
  key   text primary key,
  value text not null
);

create or replace function private.check_admin(p_pass text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_pass is null
     or p_pass like 'CHANGE-ME%'  -- the placeholder from this public file never works
     or encode(sha256(convert_to(p_pass, 'UTF8')), 'hex')
        is distinct from (select s.value from private.settings s where s.key = 'admin_hash') then
    perform pg_sleep(1);  -- slows down guessing
    raise exception 'Invalid admin passphrase' using errcode = '28P01';
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- 4) Public counter shown on the home page (numbers only, no data)
-- ---------------------------------------------------------------------
create or replace function public.public_stats()
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select json_build_object(
    'samples',   count(*),
    'writers',   count(distinct s.writer_id),
    'countries', count(distinct s.country)
  )
  from public.samples s
  where s.status <> 'rejected';
$$;

-- ---------------------------------------------------------------------
-- 5) Admin functions (need the passphrase): list samples, set status
-- ---------------------------------------------------------------------
create or replace function public.admin_list_samples(
  p_pass      text,
  p_campaign  text        default null,
  p_after     timestamptz default null,
  p_after_id  uuid        default null,
  p_limit     integer     default 500,
  p_strokes   boolean     default false
)
returns table (
  id uuid, created_at timestamptz, campaign text, writer_id uuid, set_index smallint,
  digit smallint, handedness text, age_range text, country text, input_device text,
  ui_lang text, image_png text, strokes jsonb, draw_ms integer, status text, reviewed_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.check_admin(p_pass);
  return query
    select s.id, s.created_at, s.campaign, s.writer_id, s.set_index,
           s.digit, s.handedness, s.age_range, s.country, s.input_device,
           s.ui_lang, s.image_png,
           case when p_strokes then s.strokes else null end,
           s.draw_ms, s.status, s.reviewed_at
    from public.samples s
    where (p_campaign is null or s.campaign = p_campaign)
      and (p_after is null or (s.created_at, s.id) > (p_after, coalesce(p_after_id, '00000000-0000-0000-0000-000000000000'::uuid)))
    order by s.created_at, s.id
    limit least(greatest(coalesce(p_limit, 500), 1), 1000);
end;
$$;

create or replace function public.admin_set_status(
  p_pass   text,
  p_ids    uuid[],
  p_status text
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  perform private.check_admin(p_pass);
  if p_status not in ('pending', 'approved', 'rejected') then
    raise exception 'Invalid status %', p_status;
  end if;
  update public.samples s
     set status = p_status,
         reviewed_at = case when p_status = 'pending' then null else now() end
   where s.id = any (p_ids);
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function private.check_admin(text) from public, anon, authenticated;
revoke all on function public.public_stats() from public;
revoke all on function public.admin_list_samples(text, text, timestamptz, uuid, integer, boolean) from public;
revoke all on function public.admin_set_status(text, uuid[], text) from public;
grant execute on function public.public_stats() to anon, authenticated;
grant execute on function public.admin_list_samples(text, text, timestamptz, uuid, integer, boolean) to anon, authenticated;
grant execute on function public.admin_set_status(text, uuid[], text) to anon, authenticated;

-- ---------------------------------------------------------------------
-- 6) >>> SET YOUR ADMIN PASSPHRASE HERE <<<
--    Replace CHANGE-ME... with your own long passphrase, then run.
--    To change it later, edit and run only this statement again.
-- ---------------------------------------------------------------------
insert into private.settings (key, value)
values ('admin_hash', encode(sha256(convert_to('CHANGE-ME-to-a-long-secret-passphrase', 'UTF8')), 'hex'))
on conflict (key) do update set value = excluded.value;
