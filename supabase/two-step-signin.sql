-- Pairpace: email code at every sign-in (two-step sign-in).
-- Run in Supabase -> SQL Editor AFTER deploying the login-code Edge Function.
-- Safe to run more than once.
--
-- How it works: every sign-in creates a new session. Until the user enters the
-- 6-digit code we email them, that session can't read or change any data.
-- This is enforced by the database, not just the app.

-- 1. Codes waiting to be entered, and sessions that have entered one ---------
create table if not exists public.login_codes (
  session_id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  code_hash text not null,
  expires_at timestamptz not null,
  attempts int not null default 0,
  sent_at timestamptz not null default now()
);

create table if not exists public.verified_sessions (
  session_id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  verified_at timestamptz not null default now()
);

alter table public.login_codes enable row level security;
alter table public.verified_sessions enable row level security;
revoke all on public.login_codes from anon, authenticated;
revoke all on public.verified_sessions from anon, authenticated;

-- 2. Helpers ------------------------------------------------------------------
create or replace function public.current_session_id()
returns uuid
language sql
stable
as $$
  select nullif(auth.jwt() ->> 'session_id', '')::uuid;
$$;

create or replace function public.session_verified()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.verified_sessions
    where session_id = public.current_session_id() and user_id = auth.uid()
  );
$$;
grant execute on function public.session_verified() to authenticated;

-- 3. Check a code (5 tries, 10 minutes) ---------------------------------------
create or replace function public.verify_login_code(p_code text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  sid uuid := public.current_session_id();
  r public.login_codes;
begin
  if sid is null or auth.uid() is null then
    raise exception 'Please sign in first';
  end if;
  if public.session_verified() then
    return true;
  end if;

  select * into r from public.login_codes
  where session_id = sid and user_id = auth.uid()
  for update;

  if not found then
    raise exception 'No code has been sent yet. Tap "Send a new code".';
  end if;
  if r.expires_at < now() then
    raise exception 'That code has expired. Tap "Send a new code".';
  end if;
  if r.attempts >= 5 then
    raise exception 'Too many wrong tries. Tap "Send a new code".';
  end if;

  if r.code_hash <> encode(sha256(convert_to(regexp_replace(coalesce(p_code, ''), '\s', '', 'g') || sid::text, 'UTF8')), 'hex') then
    update public.login_codes set attempts = attempts + 1 where session_id = sid;
    return false;
  end if;

  delete from public.login_codes where session_id = sid;
  insert into public.verified_sessions (session_id, user_id) values (sid, auth.uid())
  on conflict (session_id) do nothing;
  return true;
end;
$$;
grant execute on function public.verify_login_code(text) to authenticated;

-- 4. Block all data until the session is verified -------------------------------
-- Restrictive policies are ANDed with the existing ones.
do $$
declare t text;
begin
  foreach t in array array['profiles', 'pairs', 'pair_members', 'sessions', 'cheers', 'splits'] loop
    execute format('drop policy if exists "require verified sign-in" on public.%I', t);
    execute format(
      'create policy "require verified sign-in" on public.%I as restrictive for all to authenticated
       using (public.session_verified()) with check (public.session_verified())', t);
  end loop;
end $$;

-- 5. Same check inside start-a-pair and join-a-pair --------------------------
create or replace function public.create_pair(
  p_race_name text,
  p_race_date date,
  p_category text,
  p_target_seconds int
)
returns public.pairs
language plpgsql security definer set search_path = public
as $$
declare
  me uuid := auth.uid();
  new_pair public.pairs;
  new_code text;
  tries int := 0;
begin
  if me is null then
    raise exception 'Please sign in first';
  end if;
  if not public.session_verified() then
    raise exception 'Please enter the sign-in code we emailed you first';
  end if;
  if exists (select 1 from public.pair_members where user_id = me) then
    raise exception 'You are already in a pair';
  end if;

  loop
    new_code := 'PAIR-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 5));
    begin
      insert into public.pairs (code, race_name, race_date, category, target_seconds, created_by)
      values (
        new_code,
        left(coalesce(p_race_name, ''), 80),
        p_race_date,
        coalesce(p_category, 'mixed'),
        coalesce(p_target_seconds, 5280),
        me
      )
      returning * into new_pair;
      exit;
    exception when unique_violation then
      tries := tries + 1;
      if tries > 5 then
        raise;
      end if;
    end;
  end loop;

  insert into public.pair_members (pair_id, user_id) values (new_pair.id, me);

  insert into public.splits (pair_id, station, creator_pct)
  select new_pair.id, s, 50
  from unnest(array['ski', 'push', 'pull', 'bbj', 'row', 'carry', 'lunge', 'wb']) as s;

  return new_pair;
end;
$$;

create or replace function public.join_pair(p_code text)
returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  me uuid := auth.uid();
  target public.pairs;
  member_count int;
begin
  if me is null then
    raise exception 'Please sign in first';
  end if;
  if not public.session_verified() then
    raise exception 'Please enter the sign-in code we emailed you first';
  end if;
  if exists (select 1 from public.pair_members where user_id = me) then
    raise exception 'You are already in a pair';
  end if;

  select * into target
  from public.pairs
  where code = upper(trim(p_code))
  for update;

  if target.id is null then
    raise exception 'No pair found with that code';
  end if;

  select count(*) into member_count from public.pair_members where pair_id = target.id;
  if member_count >= 2 then
    raise exception 'That pair already has two people';
  end if;

  insert into public.pair_members (pair_id, user_id) values (target.id, me);
  return target.id;
end;
$$;
