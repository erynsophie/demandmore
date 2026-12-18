-- Update 2: step goals, running plans and goal history.
-- Paste into Supabase > SQL Editor > New query > Run. Safe to run more than once.

-- Step goal and when the current goal was set
alter table public.profiles add column if not exists steps_target int check (steps_target > 0);
alter table public.profiles add column if not exists goal_set_on  date;

-- Clients still can't change their own targets or check-in settings (now including the step goal).
create or replace function public.guard_profile_update() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return new; end if;
  if new.role is distinct from old.role and not public.is_admin() then
    raise exception 'Only an admin can change roles';
  end if;
  if not public.is_staff() then
    new.email := old.email;  new.role := old.role;  new.rag := old.rag;
    new.coach_id := old.coach_id;  new.goal := old.goal;
    new.kcal_target := old.kcal_target;  new.protein_target := old.protein_target;  new.steps_target := old.steps_target;
    new.start_date := old.start_date;  new.last_coach_contact := old.last_coach_contact;
    new.active := old.active;  new.paused_until := old.paused_until;
  end if;
  return new;
end $$;

-- ---------- Past goals ----------
create table if not exists public.goal_history (
  id           bigint generated always as identity primary key,
  member_id    uuid not null references public.profiles(id) on delete cascade,
  goal_type    text,
  goal_details jsonb not null default '{}',
  target_date  date,
  target_event text not null default '',
  outcome      text not null check (outcome in ('achieved','partly','not_achieved','changed')),
  note         text not null default '',
  started_on   date,
  ended_on     date not null default current_date,
  created_by   uuid default auth.uid(),
  created_at   timestamptz not null default now()
);
create index if not exists goal_history_member_idx on public.goal_history (member_id, ended_on);
alter table public.goal_history enable row level security;
drop policy if exists "goal history read" on public.goal_history;
create policy "goal history read"   on public.goal_history for select to authenticated using (member_id = auth.uid() or public.is_staff());
drop policy if exists "goal history insert" on public.goal_history;
create policy "goal history insert" on public.goal_history for insert to authenticated with check (member_id = auth.uid() or public.is_staff());

-- ---------- Running plans ----------
create table if not exists public.run_sessions (
  id          bigint generated always as identity primary key,
  member_id   uuid not null references public.profiles(id) on delete cascade,
  run_date    date not null,
  kind        text not null check (kind in ('easy','long','tempo','intervals','recovery','race','cross')),
  distance_km numeric(5,1) check (distance_km >= 0),
  detail      text not null default '',
  done        boolean not null default false,
  actual_km   numeric(5,1) check (actual_km >= 0),
  actual_time text not null default '',
  feel        smallint check (feel between 1 and 3),
  client_note text not null default '',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists run_sessions_member_idx on public.run_sessions (member_id, run_date);
alter table public.run_sessions enable row level security;
drop policy if exists "runs read" on public.run_sessions;
create policy "runs read"   on public.run_sessions for select to authenticated using (member_id = auth.uid() or public.is_staff());
drop policy if exists "runs coach insert" on public.run_sessions;
create policy "runs coach insert" on public.run_sessions for insert to authenticated with check (public.is_staff());
drop policy if exists "runs update" on public.run_sessions;
create policy "runs update" on public.run_sessions for update to authenticated using (member_id = auth.uid() or public.is_staff()) with check (member_id = auth.uid() or public.is_staff());
drop policy if exists "runs coach delete" on public.run_sessions;
create policy "runs coach delete" on public.run_sessions for delete to authenticated using (public.is_staff());

-- Clients can log a run (done, distance, time, feel, note) but can't change the plan itself.
create or replace function public.guard_run_update() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.updated_at := now();
  if auth.uid() is not null and not public.is_staff() then
    new.member_id := old.member_id;  new.run_date := old.run_date;  new.kind := old.kind;
    new.distance_km := old.distance_km;  new.detail := old.detail;
  end if;
  return new;
end $$;
drop trigger if exists guard_run on public.run_sessions;
create trigger guard_run before update on public.run_sessions for each row execute function public.guard_run_update();

-- ---------- Permissions ----------
revoke all on public.goal_history, public.run_sessions from anon;
grant select, insert                 on public.goal_history to authenticated;
grant select, insert, update, delete on public.run_sessions to authenticated;
grant all on public.goal_history, public.run_sessions to service_role;
grant usage, select on all sequences in schema public to authenticated, service_role;
