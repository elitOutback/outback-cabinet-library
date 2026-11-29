-- Outback Cabinet Library. Run this in the Supabase SQL editor after
-- Bubba creates the project. The Onshape tokens live here, encrypted by
-- the edge function. Row Level Security is on and there are no policies,
-- so the anon key cannot read these tables. The edge function uses the
-- service role, which bypasses RLS.

create extension if not exists pgcrypto;

create table if not exists app_sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  onshape_user_id text,
  email text,
  name text,
  server text not null,
  access_token_enc text not null,
  refresh_token_enc text,
  access_expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists oauth_states (
  state text primary key,
  return_to text not null,
  server text not null default 'https://cad.onshape.com',
  created_at timestamptz not null default now()
);

create table if not exists library_cache (
  cache_key text primary key,
  microversion text,
  payload jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists thumbnail_cache (
  cache_key text primary key,
  microversion text,
  content_type text,
  content_base64 text,
  updated_at timestamptz not null default now()
);

create table if not exists heartbeat (
  id integer primary key,
  pinged_at timestamptz not null default now()
);

create table if not exists save_allowlist (
  id bigint generated always as identity primary key,
  email text,
  onshape_user_id text,
  note text,
  created_at timestamptz not null default now(),
  constraint save_allowlist_identity check (email is not null or onshape_user_id is not null)
);

create unique index if not exists save_allowlist_email_key on save_allowlist (lower(email));
create unique index if not exists save_allowlist_user_key on save_allowlist (onshape_user_id);

alter table app_sessions enable row level security;
alter table oauth_states enable row level security;
alter table library_cache enable row level security;
alter table thumbnail_cache enable row level security;
alter table heartbeat enable row level security;
alter table save_allowlist enable row level security;

revoke all on app_sessions from anon, authenticated;
revoke all on oauth_states from anon, authenticated;
revoke all on library_cache from anon, authenticated;
revoke all on thumbnail_cache from anon, authenticated;
revoke all on heartbeat from anon, authenticated;
revoke all on save_allowlist from anon, authenticated;

insert into heartbeat (id, pinged_at) values (1, now())
on conflict (id) do nothing;
