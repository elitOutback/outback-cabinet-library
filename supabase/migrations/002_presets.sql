-- Preset registry. Run after 001_init.sql. Does not drop or delete anything.
-- Row Level Security is on and there are no policies, same as 001.
-- The edge function uses the service role, which bypasses RLS.

create table if not exists preset_packs (
  id bigint generated always as identity primary key,
  document_id text not null,
  workspace_id text not null,
  element_id text not null unique,
  tools_document_id text not null,
  tools_version_id text not null,
  std_version int not null,
  preset_count int not null default 0,
  current_microversion text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists presets (
  id uuid primary key default gen_random_uuid(),
  short_id text not null unique,
  name text not null,
  category text not null,
  folder_path text[],
  feature_type text not null unique,
  pack_id bigint references preset_packs(id),
  version_id text,
  element_microversion text,
  namespace text,
  manifest jsonb not null,
  code text not null,
  source_kind text not null default 'features-json',
  source jsonb not null,
  source_ref jsonb not null,
  group_notes jsonb not null default '[]',
  tools_version_id text not null,
  thumbnail_svg text,
  default_values jsonb not null default '{}',
  status text not null default 'ready',
  problems jsonb not null default '[]',
  saved_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists preset_events (
  id bigint generated always as identity primary key,
  preset_id uuid references presets(id),
  kind text not null,
  status text,
  message text,
  calls int,
  target jsonb,
  at timestamptz not null default now()
);

alter table preset_packs enable row level security;
alter table presets enable row level security;
alter table preset_events enable row level security;

revoke all on preset_packs from anon, authenticated;
revoke all on presets from anon, authenticated;
revoke all on preset_events from anon, authenticated;
