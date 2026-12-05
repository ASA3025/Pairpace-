-- Pairpace payments: 7-day free trial per pair, then £4.99/month per pair via Stripe.
-- Run this once in Supabase -> SQL Editor, AFTER schema.sql.
-- Safe to run more than once.

-- 1. New columns -----------------------------------------------------------
alter table public.pairs add column if not exists trial_ends_at timestamptz not null default (now() + interval '7 days');
alter table public.pairs add column if not exists paid_until timestamptz;
alter table public.pairs add column if not exists stripe_customer_id text;
alter table public.pairs add column if not exists stripe_subscription_id text;
alter table public.profiles add column if not exists trial_used boolean not null default false;

-- Anyone who already started a pair has used their trial.
update public.profiles set trial_used = true
where id in (select created_by from public.pairs) and not trial_used;

-- 2. One free trial per person ----------------------------------------------
-- Starting a second pair (after leaving one) doesn't give a new free week.
create or replace function public.pairs_set_trial()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (select 1 from public.profiles where id = new.created_by and trial_used) then
    new.trial_ends_at := now();
  else
    new.trial_ends_at := now() + interval '7 days';
    update public.profiles set trial_used = true where id = new.created_by;
  end if;
  new.paid_until := null;
  new.stripe_customer_id := null;
  new.stripe_subscription_id := null;
  return new;
end;
$$;

drop trigger if exists pairs_set_trial on public.pairs;
create trigger pairs_set_trial before insert on public.pairs
  for each row execute function public.pairs_set_trial();

-- 3. Is a pair allowed to log? (trial running, or paid, with 2 days' grace) --
create or replace function public.pair_active(p uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.pairs
    where id = p
      and (trial_ends_at > now() or paid_until + interval '2 days' > now())
  );
$$;
grant execute on function public.pair_active(uuid) to authenticated;

-- 4. Only active pairs can add or edit training. Reading history always works.
drop policy if exists "sessions insert own" on public.sessions;
create policy "sessions insert own" on public.sessions for insert to authenticated
  with check (user_id = auth.uid() and public.is_pair_member(pair_id) and public.pair_active(pair_id));

drop policy if exists "sessions update own" on public.sessions;
create policy "sessions update own" on public.sessions for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and public.is_pair_member(pair_id) and public.pair_active(pair_id));

drop policy if exists "splits insert" on public.splits;
create policy "splits insert" on public.splits for insert to authenticated
  with check (public.is_pair_member(pair_id) and public.pair_active(pair_id));

drop policy if exists "splits update" on public.splits;
create policy "splits update" on public.splits for update to authenticated
  using (public.is_pair_member(pair_id))
  with check (public.is_pair_member(pair_id) and public.pair_active(pair_id));

-- 5. Users can't give themselves a free trial or a paid plan -----------------
-- (pairs: users can already only update race_name, race_date, category, target_seconds.)
revoke insert, update on public.profiles from authenticated;
grant insert (id, display_name) on public.profiles to authenticated;
grant update (display_name) on public.profiles to authenticated;
