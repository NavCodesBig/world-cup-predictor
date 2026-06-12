-- ════════════════════════════════════════════════════════════════
--  WC Predictor '26 — Supabase schema
--  Run this whole file once in: Supabase Dashboard → SQL Editor
-- ════════════════════════════════════════════════════════════════
create extension if not exists pgcrypto;

-- ---------- profiles (one per signed-up user) ----------
create table public.profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  username   text not null check (char_length(username) between 2 and 24),
  created_at timestamptz not null default now()
);

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, username)
  values (new.id, coalesce(nullif(trim(new.raw_user_meta_data->>'username'), ''), split_part(new.email, '@', 1)));
  return new;
end $$;

create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

-- ---------- brackets ----------
create table public.brackets (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles(id) on delete cascade,
  bracket_no int  not null,
  name       text not null,
  picks      jsonb not null default '{"order":{},"thirds":[],"win":{}}'::jsonb,
  favorite   boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, bracket_no)
);

-- ---------- leagues (the "Groups" your friends join) ----------
create table public.leagues (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(name) between 2 and 40),
  owner_id    uuid not null references public.profiles(id) on delete cascade,
  is_private  boolean not null default false,
  invite_code text not null unique
              default upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6)),
  created_at  timestamptz not null default now()
);

create table public.league_members (
  league_id uuid not null references public.leagues(id) on delete cascade,
  user_id   uuid not null references public.profiles(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (league_id, user_id)
);

-- owner automatically becomes a member
create or replace function public.handle_new_league()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.league_members (league_id, user_id) values (new.id, new.owner_id);
  return new;
end $$;

create trigger on_league_created
after insert on public.leagues
for each row execute function public.handle_new_league();

-- ---------- matches (schedule + live scores; written from the dashboard) ----------
create table public.matches (
  match_no   int primary key,
  stage      text not null check (stage in ('group','r32','r16','qf','sf','third','final')),
  grp        text,                -- group letter for group-stage games
  label      text,                -- e.g. 'Winner E vs 3rd A/B/C/D/F'
  home       text,                -- team code e.g. 'mx' (null until known)
  away       text,
  kickoff    timestamptz not null,
  home_score int,
  away_score int,
  home_pens  int,
  away_pens  int,
  status     text not null default 'scheduled' check (status in ('scheduled','live','finished')),
  minute     text                 -- display text while live, e.g. "67'" or "HT"
);

-- ---------- helpers / RPC ----------
create or replace function public.is_league_member(lid uuid)
returns boolean language sql security definer stable set search_path = public as $$
  select exists (select 1 from league_members where league_id = lid and user_id = auth.uid());
$$;

-- join any league (public or private) with its invite code
create or replace function public.join_league(code text)
returns uuid language plpgsql security definer set search_path = public as $$
declare lid uuid;
begin
  select id into lid from leagues where invite_code = upper(trim(code));
  if lid is null then raise exception 'No group found for that code'; end if;
  insert into league_members (league_id, user_id) values (lid, auth.uid())
  on conflict do nothing;
  return lid;
end $$;

grant execute on function public.join_league(text) to authenticated;
grant execute on function public.is_league_member(uuid) to authenticated;

-- ---------- row level security ----------
alter table public.profiles       enable row level security;
alter table public.brackets       enable row level security;
alter table public.leagues        enable row level security;
alter table public.league_members enable row level security;
alter table public.matches        enable row level security;

create policy "profiles readable"  on public.profiles for select to authenticated using (true);
create policy "update own profile" on public.profiles for update to authenticated using (id = auth.uid());

-- brackets are readable by everyone signed in (needed for leaderboards), writable only by owner
create policy "brackets readable"   on public.brackets for select to authenticated using (true);
create policy "insert own bracket"  on public.brackets for insert to authenticated with check (user_id = auth.uid());
create policy "update own bracket"  on public.brackets for update to authenticated using (user_id = auth.uid());
create policy "delete own bracket"  on public.brackets for delete to authenticated using (user_id = auth.uid());

-- leagues: private ones only visible to members/owner
create policy "leagues visible" on public.leagues for select to authenticated
  using (not is_private or owner_id = auth.uid() or public.is_league_member(id));
create policy "create league"  on public.leagues for insert to authenticated with check (owner_id = auth.uid());
create policy "owner edits"    on public.leagues for update to authenticated using (owner_id = auth.uid());
create policy "owner deletes"  on public.leagues for delete to authenticated using (owner_id = auth.uid());

create policy "members visible" on public.league_members for select to authenticated
  using (
    user_id = auth.uid()
    or public.is_league_member(league_id)
    or exists (select 1 from leagues l where l.id = league_id and l.owner_id = auth.uid())
  );
create policy "join public league" on public.league_members for insert to authenticated
  with check (
    user_id = auth.uid()
    and exists (select 1 from leagues l where l.id = league_id and not l.is_private)
  );
create policy "leave league" on public.league_members for delete to authenticated using (user_id = auth.uid());

-- matches: readable by everyone signed in; scores are updated from the
-- Supabase dashboard (service role), never from the app
create policy "matches readable" on public.matches for select to authenticated using (true);

-- ---------- realtime (instant score updates in the app) ----------
alter publication supabase_realtime add table public.matches;

-- ════════════════════════════════════════════════════════════════
--  SEED DATA — generated below by tools/gen-seed.mjs
-- ════════════════════════════════════════════════════════════════

insert into public.matches (match_no, stage, grp, label, home, away, kickoff) values
(1,'group','A',null,'mx','za','2026-06-11T19:00:00Z'),
(2,'group','A',null,'kr','cz','2026-06-12T02:00:00Z'),
(3,'group','B',null,'ca','ba','2026-06-12T19:00:00Z'),
(4,'group','D',null,'us','py','2026-06-13T01:00:00Z'),
(5,'group','B',null,'qa','ch','2026-06-13T19:00:00Z'),
(6,'group','C',null,'br','ma','2026-06-13T22:00:00Z'),
(7,'group','C',null,'ht','gb-sct','2026-06-14T01:00:00Z'),
(8,'group','D',null,'au','tr','2026-06-14T01:00:00Z'),
(9,'group','E',null,'de','cw','2026-06-14T17:00:00Z'),
(10,'group','F',null,'nl','jp','2026-06-14T20:00:00Z'),
(11,'group','E',null,'ci','ec','2026-06-14T23:00:00Z'),
(12,'group','F',null,'se','tn','2026-06-15T02:00:00Z'),
(13,'group','H',null,'es','cv','2026-06-15T16:00:00Z'),
(14,'group','G',null,'be','eg','2026-06-15T19:00:00Z'),
(15,'group','H',null,'sa','uy','2026-06-15T22:00:00Z'),
(16,'group','G',null,'ir','nz','2026-06-16T01:00:00Z'),
(17,'group','I',null,'fr','sn','2026-06-16T19:00:00Z'),
(18,'group','I',null,'iq','no','2026-06-16T22:00:00Z'),
(19,'group','J',null,'ar','dz','2026-06-17T01:00:00Z'),
(20,'group','J',null,'at','jo','2026-06-17T04:00:00Z'),
(21,'group','K',null,'pt','cd','2026-06-17T17:00:00Z'),
(22,'group','L',null,'gb-eng','hr','2026-06-17T20:00:00Z'),
(23,'group','L',null,'gh','pa','2026-06-17T23:00:00Z'),
(24,'group','K',null,'uz','co','2026-06-18T02:00:00Z'),
(25,'group','A',null,'cz','za','2026-06-18T16:00:00Z'),
(26,'group','B',null,'ch','ba','2026-06-18T19:00:00Z'),
(27,'group','B',null,'ca','qa','2026-06-18T22:00:00Z'),
(28,'group','A',null,'mx','kr','2026-06-19T01:00:00Z'),
(29,'group','C',null,'gb-sct','ma','2026-06-19T22:00:00Z'),
(30,'group','D',null,'us','au','2026-06-19T19:00:00Z'),
(31,'group','C',null,'br','ht','2026-06-20T00:30:00Z'),
(32,'group','D',null,'tr','py','2026-06-20T04:00:00Z'),
(33,'group','F',null,'nl','se','2026-06-20T17:00:00Z'),
(34,'group','E',null,'de','ci','2026-06-20T20:00:00Z'),
(35,'group','E',null,'ec','cw','2026-06-21T00:00:00Z'),
(36,'group','F',null,'tn','jp','2026-06-21T04:00:00Z'),
(37,'group','H',null,'es','sa','2026-06-21T16:00:00Z'),
(38,'group','G',null,'be','ir','2026-06-21T19:00:00Z'),
(39,'group','H',null,'uy','cv','2026-06-21T22:00:00Z'),
(40,'group','G',null,'nz','eg','2026-06-22T01:00:00Z'),
(41,'group','J',null,'ar','at','2026-06-22T17:00:00Z'),
(42,'group','I',null,'fr','iq','2026-06-22T21:00:00Z'),
(43,'group','I',null,'no','sn','2026-06-23T00:00:00Z'),
(44,'group','J',null,'jo','dz','2026-06-23T03:00:00Z'),
(45,'group','K',null,'pt','uz','2026-06-23T17:00:00Z'),
(46,'group','L',null,'gb-eng','gh','2026-06-23T20:00:00Z'),
(47,'group','L',null,'pa','hr','2026-06-23T23:00:00Z'),
(48,'group','K',null,'co','cd','2026-06-24T02:00:00Z'),
(49,'group','B',null,'ch','ca','2026-06-24T19:00:00Z'),
(50,'group','B',null,'ba','qa','2026-06-24T19:00:00Z'),
(51,'group','C',null,'gb-sct','br','2026-06-24T22:00:00Z'),
(52,'group','C',null,'ma','ht','2026-06-24T22:00:00Z'),
(53,'group','A',null,'cz','mx','2026-06-25T01:00:00Z'),
(54,'group','A',null,'za','kr','2026-06-25T01:00:00Z'),
(55,'group','E',null,'ec','de','2026-06-25T20:00:00Z'),
(56,'group','E',null,'cw','ci','2026-06-25T20:00:00Z'),
(57,'group','F',null,'jp','se','2026-06-25T23:00:00Z'),
(58,'group','F',null,'tn','nl','2026-06-25T23:00:00Z'),
(59,'group','D',null,'tr','us','2026-06-26T02:00:00Z'),
(60,'group','D',null,'py','au','2026-06-26T02:00:00Z'),
(61,'group','I',null,'no','fr','2026-06-26T19:00:00Z'),
(62,'group','I',null,'sn','iq','2026-06-26T19:00:00Z'),
(63,'group','H',null,'cv','sa','2026-06-27T00:00:00Z'),
(64,'group','H',null,'uy','es','2026-06-27T00:00:00Z'),
(65,'group','G',null,'eg','ir','2026-06-27T03:00:00Z'),
(66,'group','G',null,'nz','be','2026-06-27T03:00:00Z'),
(67,'group','L',null,'pa','gb-eng','2026-06-27T21:00:00Z'),
(68,'group','L',null,'hr','gh','2026-06-27T21:00:00Z'),
(69,'group','K',null,'co','pt','2026-06-27T23:30:00Z'),
(70,'group','K',null,'cd','uz','2026-06-27T23:30:00Z'),
(71,'group','J',null,'dz','at','2026-06-28T02:00:00Z'),
(72,'group','J',null,'jo','ar','2026-06-28T02:00:00Z'),
(73,'r32',null,'Runner-up Group A vs Runner-up Group B',null,null,'2026-06-28T20:00:00Z'),
(74,'r32',null,'Winner Group E vs 3rd Place A/B/C/D/F',null,null,'2026-06-28T20:00:00Z'),
(75,'r32',null,'Winner Group F vs Runner-up Group C',null,null,'2026-06-28T20:00:00Z'),
(76,'r32',null,'Winner Group C vs Runner-up Group F',null,null,'2026-06-29T20:00:00Z'),
(77,'r32',null,'Winner Group I vs 3rd Place C/D/F/G/H',null,null,'2026-06-29T20:00:00Z'),
(78,'r32',null,'Runner-up Group E vs Runner-up Group I',null,null,'2026-06-29T20:00:00Z'),
(79,'r32',null,'Winner Group A vs 3rd Place C/E/F/H/I',null,null,'2026-06-30T20:00:00Z'),
(80,'r32',null,'Winner Group L vs 3rd Place E/H/I/J/K',null,null,'2026-06-30T20:00:00Z'),
(81,'r32',null,'Winner Group D vs 3rd Place B/E/F/I/J',null,null,'2026-06-30T20:00:00Z'),
(82,'r32',null,'Winner Group G vs 3rd Place A/E/H/I/J',null,null,'2026-07-01T20:00:00Z'),
(83,'r32',null,'Runner-up Group K vs Runner-up Group L',null,null,'2026-07-01T20:00:00Z'),
(84,'r32',null,'Winner Group H vs Runner-up Group J',null,null,'2026-07-01T20:00:00Z'),
(85,'r32',null,'Winner Group B vs 3rd Place E/F/G/I/J',null,null,'2026-07-02T20:00:00Z'),
(86,'r32',null,'Winner Group J vs Runner-up Group H',null,null,'2026-07-02T20:00:00Z'),
(87,'r32',null,'Winner Group K vs 3rd Place D/E/I/J/L',null,null,'2026-07-03T20:00:00Z'),
(88,'r32',null,'Runner-up Group D vs Runner-up Group G',null,null,'2026-07-03T20:00:00Z'),
(89,'r16',null,'Winner 74 vs Winner 77',null,null,'2026-07-04T20:00:00Z'),
(90,'r16',null,'Winner 73 vs Winner 75',null,null,'2026-07-04T20:00:00Z'),
(91,'r16',null,'Winner 76 vs Winner 78',null,null,'2026-07-05T20:00:00Z'),
(92,'r16',null,'Winner 79 vs Winner 80',null,null,'2026-07-05T20:00:00Z'),
(93,'r16',null,'Winner 83 vs Winner 84',null,null,'2026-07-06T20:00:00Z'),
(94,'r16',null,'Winner 81 vs Winner 82',null,null,'2026-07-06T20:00:00Z'),
(95,'r16',null,'Winner 86 vs Winner 88',null,null,'2026-07-07T20:00:00Z'),
(96,'r16',null,'Winner 85 vs Winner 87',null,null,'2026-07-07T20:00:00Z'),
(97,'qf',null,'Winner 89 vs Winner 90',null,null,'2026-07-09T20:00:00Z'),
(98,'qf',null,'Winner 93 vs Winner 94',null,null,'2026-07-09T20:00:00Z'),
(99,'qf',null,'Winner 91 vs Winner 92',null,null,'2026-07-10T20:00:00Z'),
(100,'qf',null,'Winner 95 vs Winner 96',null,null,'2026-07-11T20:00:00Z'),
(101,'sf',null,'Winner 97 vs Winner 98',null,null,'2026-07-14T20:00:00Z'),
(102,'sf',null,'Winner 99 vs Winner 100',null,null,'2026-07-15T20:00:00Z'),
(103,'third',null,'Loser SF1 vs Loser SF2',null,null,'2026-07-18T20:00:00Z'),
(104,'final',null,'Winner 101 vs Winner 102',null,null,'2026-07-19T20:00:00Z');
