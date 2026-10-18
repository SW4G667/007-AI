-- Registro operacional do Manager. Nenhuma credencial ou código de bot é salvo aqui.
-- Os IDs dos proprietários são IDs Discord, não auth.users UUID; somente o
-- processo servidor do Manager acessa estas tabelas com service_role.
create table public.zenyx_runtime_hosts (
  host_id text primary key,
  provider text not null,
  runtime text not null check (runtime in ('python', 'javascript')),
  tenant_owner_id text check (tenant_owner_id is null or tenant_owner_id ~ '^[0-9]{16,22}$'),
  state text not null default 'unknown',
  memory_limit_mb integer check (memory_limit_mb is null or memory_limit_mb > 0),
  disk_limit_mb integer check (disk_limit_mb is null or disk_limit_mb > 0),
  cpu_limit_percent integer check (cpu_limit_percent is null or cpu_limit_percent > 0),
  last_heartbeat_at timestamptz,
  updated_at timestamptz not null default now()
);

create table public.zenyx_runtime_bots (
  app_id text primary key,
  owner_discord_id text not null check (owner_discord_id ~ '^[0-9]{16,22}$'),
  host_id text references public.zenyx_runtime_hosts(host_id) on delete restrict,
  runtime text not null check (runtime in ('python', 'javascript')),
  desired_state text not null default 'stopped' check (desired_state in ('running', 'stopped')),
  observed_state text not null default 'unknown',
  generation bigint not null default 0,
  lease_epoch bigint not null default 0,
  lease_expires_at timestamptz,
  last_heartbeat_at timestamptz,
  last_error_code text,
  updated_at timestamptz not null default now()
);

create table public.zenyx_runtime_operations (
  operation_id text primary key,
  app_id text not null references public.zenyx_runtime_bots(app_id) on delete cascade,
  owner_discord_id text not null check (owner_discord_id ~ '^[0-9]{16,22}$'),
  action text not null check (action in ('create', 'start', 'stop', 'restart', 'deploy', 'reconcile')),
  state text not null check (state in ('pending', 'succeeded', 'failed', 'uncertain')),
  error_code text,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

create table public.zenyx_runtime_events (
  id bigint generated always as identity primary key,
  app_id text not null references public.zenyx_runtime_bots(app_id) on delete cascade,
  owner_discord_id text not null check (owner_discord_id ~ '^[0-9]{16,22}$'),
  event_code text not null,
  state text not null,
  detail jsonb not null default '{}'::jsonb check (jsonb_typeof(detail) = 'object' and octet_length(detail::text) <= 2048),
  created_at timestamptz not null default now()
);

create index zenyx_runtime_bots_owner_idx on public.zenyx_runtime_bots(owner_discord_id);
create index zenyx_runtime_bots_host_idx on public.zenyx_runtime_bots(host_id);
create index zenyx_runtime_events_app_time_idx on public.zenyx_runtime_events(app_id, created_at desc);

alter table public.zenyx_runtime_hosts enable row level security;
alter table public.zenyx_runtime_bots enable row level security;
alter table public.zenyx_runtime_operations enable row level security;
alter table public.zenyx_runtime_events enable row level security;

revoke all on public.zenyx_runtime_hosts, public.zenyx_runtime_bots,
  public.zenyx_runtime_operations, public.zenyx_runtime_events from public, anon, authenticated;
revoke all on sequence public.zenyx_runtime_events_id_seq from public, anon, authenticated;

grant select, insert, update on public.zenyx_runtime_hosts, public.zenyx_runtime_bots,
  public.zenyx_runtime_operations to service_role;
grant select, insert on public.zenyx_runtime_events to service_role;
grant usage, select on sequence public.zenyx_runtime_events_id_seq to service_role;
