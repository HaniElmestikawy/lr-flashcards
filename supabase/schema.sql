-- Language Reactor Flashcards — Supabase Schema
-- Run this once in your Supabase project: SQL Editor -> New query -> Paste -> Run

create extension if not exists pgcrypto;

create table if not exists public.cards (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  word text not null,
  lemma text not null default '',
  translation text not null default '',
  de_sentence text not null default '',
  en_sentence text not null default '',
  pos text not null default '',
  notes text not null default '',
  deck text not null default 'German',
  -- SM-2 spaced repetition state
  due_at timestamptz not null default now(),
  interval_days integer not null default 0,
  ease_factor double precision not null default 2.5,
  reps integer not null default 0,
  lapses integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists cards_user_due_idx
  on public.cards (user_id, due_at);

create index if not exists cards_user_created_idx
  on public.cards (user_id, created_at desc);

-- Keep updated_at current automatically
create or replace function public.set_cards_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_cards_updated_at on public.cards;
create trigger trg_cards_updated_at
  before update on public.cards
  for each row execute function public.set_cards_updated_at();

-- Row Level Security: each user can only access their own cards
alter table public.cards enable row level security;

drop policy if exists "cards_select_own" on public.cards;
drop policy if exists "cards_select_public" on public.cards;
-- Public read-only so cards can be viewed & practiced without logging in.
-- Insert / update / delete remain locked to your authenticated user below.
create policy "cards_select_public"
  on public.cards for select
  using (true);

drop policy if exists "cards_insert_own" on public.cards;
create policy "cards_insert_own"
  on public.cards for insert
  with check (auth.uid() = user_id);

drop policy if exists "cards_update_own" on public.cards;
create policy "cards_update_own"
  on public.cards for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "cards_delete_own" on public.cards;
create policy "cards_delete_own"
  on public.cards for delete
  using (auth.uid() = user_id);

-- Review log table for per-user daily/weekly stats
create table if not exists public.reviews (
  id uuid primary key default gen_random_uuid(),
  card_id uuid references public.cards(id) on delete cascade,
  user_id uuid references auth.users(id) on delete cascade default auth.uid(),
  user_email text not null default '',
  grade integer not null check (grade between 1 and 4),
  reviewed_at timestamptz not null default now()
);

create index if not exists reviews_reviewed_at_idx
  on public.reviews (reviewed_at desc);

create index if not exists reviews_user_email_idx
  on public.reviews (user_email, reviewed_at desc);

alter table public.reviews enable row level security;

drop policy if exists "reviews_select_public" on public.reviews;
drop policy if exists "reviews_select_own" on public.reviews;
-- Private per-user review stats: each user only sees their own reviews
create policy "reviews_select_own"
  on public.reviews for select
  using (auth.uid() = user_id);

drop policy if exists "reviews_insert_editors" on public.reviews;
create policy "reviews_insert_editors"
  on public.reviews for insert
  with check (
    lower(auth.jwt() ->> 'email') in ('hani@cards.local', 'assunta@cards.local')
  );
