-- Pairpace: training plans, streaks, notifications, referrals, account deletion support.
-- Run in Supabase -> SQL Editor after schema.sql and payments.sql. Safe to run more than once.

-- 1. Pairs: plan, weekly goal, who pays, referrals ------------------------------
alter table public.pairs add column if not exists plan text check (plan in ('8wk', '12wk'));
alter table public.pairs add column if not exists plan_start date;
alter table public.pairs add column if not exists weekly_goal int not null default 3 check (weekly_goal between 1 and 7);
alter table public.pairs add column if not exists paid_by uuid references auth.users (id) on delete set null;
alter table public.pairs add column if not exists ref_code text
  default ('R' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6)));
alter table public.pairs add column if not exists referred_by uuid references public.pairs (id) on delete set null;
alter table public.pairs add column if not exists referral_rewarded boolean not null default false;
update public.pairs set ref_code = 'R' || upper(substr(md5(random()::text || id::text), 1, 6)) where ref_code is null;
create unique index if not exists pairs_ref_code on public.pairs (ref_code);

grant update (race_name, race_date, category, target_seconds, plan, plan_start, weekly_goal) on public.pairs to authenticated;

-- 2. Sessions can tick off a plan session ---------------------------------------
alter table public.sessions add column if not exists plan_key text check (char_length(plan_key) <= 40);

-- 3. Notification choices ---------------------------------------------------------
alter table public.profiles add column if not exists notify_push boolean not null default true;
alter table public.profiles add column if not exists notify_weekly boolean not null default true;
grant update (display_name, notify_push, notify_weekly) on public.profiles to authenticated;

-- 4. Phone/browser push subscriptions ---------------------------------------------
create table if not exists public.push_subscriptions (
  endpoint text primary key check (char_length(endpoint) <= 1000),
  user_id uuid not null references auth.users (id) on delete cascade,
  p256dh text not null check (char_length(p256dh) <= 200),
  auth text not null check (char_length(auth) <= 100),
  created_at timestamptz not null default now()
);
alter table public.push_subscriptions enable row level security;
drop policy if exists "push own read" on public.push_subscriptions;
create policy "push own read" on public.push_subscriptions for select to authenticated using (user_id = auth.uid());
drop policy if exists "push own insert" on public.push_subscriptions;
create policy "push own insert" on public.push_subscriptions for insert to authenticated with check (user_id = auth.uid());
drop policy if exists "push own delete" on public.push_subscriptions;
create policy "push own delete" on public.push_subscriptions for delete to authenticated using (user_id = auth.uid());
grant select, insert, delete on public.push_subscriptions to authenticated;

-- Server-only keys (push signing key). Nobody but the server can read this.
create table if not exists public.app_keys (name text primary key, value text not null);
alter table public.app_keys enable row level security;
revoke all on public.app_keys from anon, authenticated;

-- If two-step sign-in is installed, push subscriptions need a verified sign-in too.
do $$
begin
  if to_regprocedure('public.session_verified()') is not null then
    execute 'drop policy if exists "require verified sign-in" on public.push_subscriptions';
    execute 'create policy "require verified sign-in" on public.push_subscriptions as restrictive for all to authenticated
             using (public.session_verified()) with check (public.session_verified())';
  end if;
end $$;

-- 5. Referrals: a new pair records which pair invited them ------------------------
create or replace function public.set_referrer(p_ref text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  mine public.pairs;
  ref_pair uuid;
  ok boolean := true;
begin
  if me is null then return false; end if;
  if to_regprocedure('public.session_verified()') is not null then
    execute 'select public.session_verified()' into ok;
    if not ok then return false; end if;
  end if;

  select p.* into mine
  from public.pairs p join public.pair_members m on m.pair_id = p.id
  where m.user_id = me;
  if mine.id is null or mine.created_by <> me or mine.referred_by is not null
     or mine.created_at < now() - interval '2 days' then
    return false;
  end if;

  select id into ref_pair from public.pairs where ref_code = upper(trim(p_ref));
  if ref_pair is null or ref_pair = mine.id then return false; end if;
  -- No referring yourself from an old pair.
  if exists (select 1 from public.pairs where id = ref_pair and created_by = me) then return false; end if;
  if exists (select 1 from public.pair_members where pair_id = ref_pair and user_id = me) then return false; end if;

  update public.pairs set referred_by = ref_pair where id = mine.id;
  return true;
end;
$$;
revoke execute on function public.set_referrer(text) from public, anon;
grant execute on function public.set_referrer(text) to authenticated;
