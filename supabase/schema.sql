-- Pairpace database setup
-- Run this once in Supabase: SQL Editor -> New query -> paste everything -> Run.
-- It is safe to run again: it only creates what is missing and refreshes the rules.

-- ---------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------

-- One row per person, created automatically when they sign up.
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '' check (char_length(display_name) <= 40),
  created_at timestamptz not null default now()
);

-- A pair = two people training for the same race.
create table if not exists public.pairs (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  race_name text not null default '' check (char_length(race_name) <= 80),
  race_date date,
  category text not null default 'mixed' check (category in ('mixed', 'men', 'women')),
  target_seconds int not null default 5280 check (target_seconds between 2400 and 14400),
  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

-- Who is in which pair. Each person can be in one pair at a time.
create table if not exists public.pair_members (
  pair_id uuid not null references public.pairs(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (pair_id, user_id)
);
create unique index if not exists pair_members_one_pair_per_user on public.pair_members(user_id);

-- Training sessions each person logs.
create table if not exists public.sessions (
  id uuid primary key default gen_random_uuid(),
  pair_id uuid not null references public.pairs(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null default current_date,
  kind text not null default 'run' check (kind in ('run', 'stations', 'strength', 'simulation', 'other')),
  title text not null default '' check (char_length(title) <= 80),
  minutes int check (minutes between 1 and 600),
  distance_km numeric(5, 2) check (distance_km >= 0 and distance_km <= 200),
  notes text not null default '' check (char_length(notes) <= 500),
  created_at timestamptz not null default now()
);
create index if not exists sessions_pair_day on public.sessions(pair_id, day desc);

-- High-fives on a partner's session.
create table if not exists public.cheers (
  id uuid primary key default gen_random_uuid(),
  pair_id uuid not null references public.pairs(id) on delete cascade,
  session_id uuid not null references public.sessions(id) on delete cascade,
  from_user uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (session_id, from_user)
);

-- Who does how much at each station. creator_pct = share of the person who created the pair.
create table if not exists public.splits (
  pair_id uuid not null references public.pairs(id) on delete cascade,
  station text not null check (station in ('ski', 'push', 'pull', 'bbj', 'row', 'carry', 'lunge', 'wb')),
  creator_pct int not null default 50 check (creator_pct between 0 and 100),
  updated_at timestamptz not null default now(),
  primary key (pair_id, station)
);

-- ---------------------------------------------------------------
-- Helper checks used by the security rules
-- ---------------------------------------------------------------

create or replace function public.is_pair_member(p uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.pair_members where pair_id = p and user_id = auth.uid()
  );
$$;

create or replace function public.shares_pair_with(u uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1
    from public.pair_members a
    join public.pair_members b on a.pair_id = b.pair_id
    where a.user_id = auth.uid() and b.user_id = u
  );
$$;

-- ---------------------------------------------------------------
-- Create a profile automatically on sign-up
-- ---------------------------------------------------------------

create or replace function public.handle_new_user()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, left(coalesce(new.raw_user_meta_data ->> 'display_name', ''), 40))
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------
-- Actions the app calls: start a pair, join a pair
-- ---------------------------------------------------------------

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

-- ---------------------------------------------------------------
-- Row Level Security: people only see their own pair's data
-- ---------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.pairs enable row level security;
alter table public.pair_members enable row level security;
alter table public.sessions enable row level security;
alter table public.cheers enable row level security;
alter table public.splits enable row level security;

drop policy if exists "profiles read" on public.profiles;
create policy "profiles read" on public.profiles for select to authenticated
  using (id = auth.uid() or public.shares_pair_with(id));
drop policy if exists "profiles insert own" on public.profiles;
create policy "profiles insert own" on public.profiles for insert to authenticated
  with check (id = auth.uid());
drop policy if exists "profiles update own" on public.profiles;
create policy "profiles update own" on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists "pairs read" on public.pairs;
create policy "pairs read" on public.pairs for select to authenticated
  using (public.is_pair_member(id));
drop policy if exists "pairs update" on public.pairs;
create policy "pairs update" on public.pairs for update to authenticated
  using (public.is_pair_member(id)) with check (public.is_pair_member(id));

drop policy if exists "members read" on public.pair_members;
create policy "members read" on public.pair_members for select to authenticated
  using (public.is_pair_member(pair_id));
drop policy if exists "members leave" on public.pair_members;
create policy "members leave" on public.pair_members for delete to authenticated
  using (user_id = auth.uid());

drop policy if exists "sessions read" on public.sessions;
create policy "sessions read" on public.sessions for select to authenticated
  using (public.is_pair_member(pair_id));
drop policy if exists "sessions insert own" on public.sessions;
create policy "sessions insert own" on public.sessions for insert to authenticated
  with check (user_id = auth.uid() and public.is_pair_member(pair_id));
drop policy if exists "sessions update own" on public.sessions;
create policy "sessions update own" on public.sessions for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and public.is_pair_member(pair_id));
drop policy if exists "sessions delete own" on public.sessions;
create policy "sessions delete own" on public.sessions for delete to authenticated
  using (user_id = auth.uid());

drop policy if exists "cheers read" on public.cheers;
create policy "cheers read" on public.cheers for select to authenticated
  using (public.is_pair_member(pair_id));
drop policy if exists "cheers insert own" on public.cheers;
create policy "cheers insert own" on public.cheers for insert to authenticated
  with check (
    from_user = auth.uid()
    and public.is_pair_member(pair_id)
    and exists (select 1 from public.sessions s where s.id = session_id and s.pair_id = cheers.pair_id)
  );
drop policy if exists "cheers delete own" on public.cheers;
create policy "cheers delete own" on public.cheers for delete to authenticated
  using (from_user = auth.uid());

drop policy if exists "splits read" on public.splits;
create policy "splits read" on public.splits for select to authenticated
  using (public.is_pair_member(pair_id));
drop policy if exists "splits insert" on public.splits;
create policy "splits insert" on public.splits for insert to authenticated
  with check (public.is_pair_member(pair_id));
drop policy if exists "splits update" on public.splits;
create policy "splits update" on public.splits for update to authenticated
  using (public.is_pair_member(pair_id)) with check (public.is_pair_member(pair_id));

-- ---------------------------------------------------------------
-- Access for signed-in users only (nothing for logged-out visitors)
-- ---------------------------------------------------------------

grant usage on schema public to authenticated;

grant select, insert, update on public.profiles to authenticated;
grant select on public.pairs to authenticated;
grant update (race_name, race_date, category, target_seconds) on public.pairs to authenticated;
grant select, delete on public.pair_members to authenticated;
grant select, insert, update, delete on public.sessions to authenticated;
grant select, insert, delete on public.cheers to authenticated;
grant select, insert, update on public.splits to authenticated;

revoke execute on function public.create_pair(text, date, text, int) from public, anon;
revoke execute on function public.join_pair(text) from public, anon;
revoke execute on function public.is_pair_member(uuid) from public, anon;
revoke execute on function public.shares_pair_with(uuid) from public, anon;

grant execute on function public.create_pair(text, date, text, int) to authenticated;
grant execute on function public.join_pair(text) to authenticated;
grant execute on function public.is_pair_member(uuid) to authenticated;
grant execute on function public.shares_pair_with(uuid) to authenticated;

-- ---------------------------------------------------------------
-- Live updates: the app refreshes when your partner logs a session
-- ---------------------------------------------------------------

do $$
begin
  begin
    alter publication supabase_realtime add table public.sessions;
  exception when duplicate_object or undefined_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.cheers;
  exception when duplicate_object or undefined_object then null;
  end;
end;
$$;
