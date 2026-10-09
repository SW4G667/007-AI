-- 007 Platform V6 foundation for a dedicated Supabase project.
-- Non-destructive: creates new public tables/policies only. It does not delete legacy runtime data.

create extension if not exists pgcrypto;

create or replace function public.set_updated_at()
returns trigger language plpgsql security invoker set search_path = public as $$
begin new.updated_at = now(); return new; end $$;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '',
  avatar_url text,
  preferences jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 100),
  description text not null default '',
  icon text not null default '✦',
  accent text not null default '#7c5cff',
  autonomy text not null default 'balanced' check (autonomy in ('assisted','balanced','autonomous')),
  owner_id uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.workspace_members (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('OWNER','ADMIN','MEMBER','VIEWER')),
  invited_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (workspace_id,user_id)
);

create table if not exists public.agent_profiles (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  role_key text not null,
  role_label text not null,
  provider text not null default 'local',
  model text not null,
  avatar_url text,
  instructions text not null default '',
  tools jsonb not null default '[]'::jsonb,
  autonomy text not null default 'balanced' check (autonomy in ('assisted','balanced','autonomous')),
  memory_scope text not null default 'workspace' check (memory_scope in ('user','workspace','project','task')),
  enabled boolean not null default true,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(workspace_id,role_key)
);

create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete cascade,
  title text not null default 'Nova conversa',
  visibility text not null default 'PRIVATE' check (visibility in ('PRIVATE','SHARED_WITH_TEAM')),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  author_user_id uuid references auth.users(id) on delete set null,
  role text not null check (role in ('user','assistant','system','tool')),
  content text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  conversation_id uuid references public.conversations(id) on delete set null,
  created_by uuid not null references auth.users(id) on delete cascade,
  assigned_agent_id uuid references public.agent_profiles(id) on delete set null,
  title text not null,
  request text not null,
  status text not null default 'queued' check (status in ('queued','planning','executing','waiting_user','verifying','completed','failed','canceled','paused')),
  phase text not null default 'queued',
  progress integer not null default 0 check (progress between 0 and 100),
  result text,
  error_code text,
  error_message text,
  correlation_id text not null,
  cancel_requested boolean not null default false,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists public.job_steps (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs(id) on delete cascade,
  position integer not null,
  kind text not null,
  label text not null,
  detail text not null default '',
  status text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(job_id,position)
);

create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete cascade,
  name text not null,
  kind text not null,
  prompt text not null,
  status text not null default 'draft',
  repo_full_name text,
  preview_url text,
  deployment_url text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.files (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  project_id uuid references public.projects(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete cascade,
  path text not null,
  storage_key text,
  mime_type text,
  size_bytes bigint not null default 0 check (size_bytes >= 0),
  version integer not null default 1 check (version > 0),
  checksum text,
  generated_by_agent_id uuid references public.agent_profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(workspace_id,project_id,path,version)
);

create table if not exists public.leads (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  company text not null default '',
  contact text not null default '',
  source text not null default '',
  source_url text,
  evidence text not null default '',
  status text not null default 'Novo' check (status in ('Novo','Pesquisado','Qualificado','Contato preparado','Contato realizado','Respondeu','Negociação','Cliente','Perdido')),
  last_interaction_at timestamptz,
  next_action_at timestamptz,
  responsible_user_id uuid references auth.users(id) on delete set null,
  tags text[] not null default '{}',
  notes text not null default '',
  score integer not null default 50 check (score between 0 and 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.automations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete cascade,
  name text not null,
  command text not null,
  schedule jsonb not null,
  enabled boolean not null default true,
  next_run_at timestamptz,
  last_run_at timestamptz,
  last_status text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.integrations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  provider text not null,
  status text not null default 'disconnected',
  account_label text not null default '',
  secret_ref text, -- reference to server-side vault only; never store raw tokens here
  config jsonb not null default '{}'::jsonb,
  connected_by uuid references auth.users(id) on delete set null,
  last_checked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(workspace_id,provider)
);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  workspace_id uuid references public.workspaces(id) on delete cascade,
  kind text not null,
  title text not null,
  body text not null default '',
  resource_type text,
  resource_id text,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_label text not null default 'system',
  action text not null,
  resource_type text,
  resource_id text,
  result text not null,
  correlation_id text not null,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_members_user on public.workspace_members(user_id,workspace_id);
create index if not exists idx_conversations_workspace_updated on public.conversations(workspace_id,updated_at desc);
create index if not exists idx_messages_conversation_created on public.messages(conversation_id,created_at);
create index if not exists idx_jobs_workspace_status_created on public.jobs(workspace_id,status,created_at desc);
create index if not exists idx_jobs_correlation on public.jobs(correlation_id);
create index if not exists idx_projects_workspace_updated on public.projects(workspace_id,updated_at desc);
create index if not exists idx_files_project_path on public.files(project_id,path);
create index if not exists idx_leads_workspace_status_updated on public.leads(workspace_id,status,updated_at desc);
create index if not exists idx_notifications_user_unread on public.notifications(user_id,created_at desc) where read_at is null;
create index if not exists idx_audit_workspace_created on public.audit_logs(workspace_id,created_at desc);

-- Membership helpers are security-definer to avoid recursive RLS checks.
create or replace function public.is_workspace_member(wid uuid, uid uuid default auth.uid())
returns boolean language sql stable security definer set search_path=public as $$
  select exists(select 1 from public.workspace_members m where m.workspace_id=wid and m.user_id=uid)
$$;
create or replace function public.workspace_role(wid uuid, uid uuid default auth.uid())
returns text language sql stable security definer set search_path=public as $$
  select m.role from public.workspace_members m where m.workspace_id=wid and m.user_id=uid limit 1
$$;
create or replace function public.is_workspace_admin(wid uuid, uid uuid default auth.uid())
returns boolean language sql stable security definer set search_path=public as $$
  select coalesce(public.workspace_role(wid,uid) in ('OWNER','ADMIN'),false)
$$;

revoke all on function public.is_workspace_member(uuid,uuid) from public;
revoke all on function public.workspace_role(uuid,uuid) from public;
revoke all on function public.is_workspace_admin(uuid,uuid) from public;
grant execute on function public.is_workspace_member(uuid,uuid) to authenticated;
grant execute on function public.workspace_role(uuid,uuid) to authenticated;
grant execute on function public.is_workspace_admin(uuid,uuid) to authenticated;

-- Create profile automatically on signup.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  insert into public.profiles(id,display_name) values(new.id,coalesce(new.raw_user_meta_data->>'name','')) on conflict(id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- Owner membership follows workspace creation.
create or replace function public.handle_workspace_owner()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  insert into public.workspace_members(workspace_id,user_id,role,invited_by) values(new.id,new.owner_id,'OWNER',new.owner_id) on conflict do nothing;
  return new;
end $$;
drop trigger if exists on_workspace_created on public.workspaces;
create trigger on_workspace_created after insert on public.workspaces for each row execute function public.handle_workspace_owner();

-- updated_at triggers
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['profiles','workspaces','agent_profiles','conversations','jobs','job_steps','projects','files','leads','automations','integrations'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS set_updated_at ON public.%I',t);
    EXECUTE format('CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_updated_at()',t);
  END LOOP;
END $$;

-- RLS on every user/workspace table.
alter table public.profiles enable row level security;
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.agent_profiles enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.jobs enable row level security;
alter table public.job_steps enable row level security;
alter table public.projects enable row level security;
alter table public.files enable row level security;
alter table public.leads enable row level security;
alter table public.automations enable row level security;
alter table public.integrations enable row level security;
alter table public.notifications enable row level security;
alter table public.audit_logs enable row level security;

-- Profiles: owner controls own profile; workspace members can see basic profiles of members in the same workspace.
create policy profiles_select_self_or_teammate on public.profiles for select to authenticated using (
  id=auth.uid() or exists(
    select 1 from public.workspace_members me join public.workspace_members them on them.workspace_id=me.workspace_id
    where me.user_id=auth.uid() and them.user_id=profiles.id
  )
);
create policy profiles_insert_self on public.profiles for insert to authenticated with check (id=auth.uid());
create policy profiles_update_self on public.profiles for update to authenticated using (id=auth.uid()) with check (id=auth.uid());

create policy workspaces_select_member on public.workspaces for select to authenticated using (public.is_workspace_member(id));
create policy workspaces_insert_owner on public.workspaces for insert to authenticated with check (owner_id=auth.uid());
create policy workspaces_update_admin on public.workspaces for update to authenticated using (public.is_workspace_admin(id)) with check (public.is_workspace_admin(id));

create policy members_select_member on public.workspace_members for select to authenticated using (public.is_workspace_member(workspace_id));
create policy members_insert_admin on public.workspace_members for insert to authenticated with check (public.is_workspace_admin(workspace_id) and role <> 'OWNER');
create policy members_update_admin on public.workspace_members for update to authenticated using (public.is_workspace_admin(workspace_id) and role <> 'OWNER') with check (public.is_workspace_admin(workspace_id) and role <> 'OWNER');
create policy members_delete_admin on public.workspace_members for delete to authenticated using (public.is_workspace_admin(workspace_id) and role <> 'OWNER');

create policy agents_member_select on public.agent_profiles for select to authenticated using (public.is_workspace_member(workspace_id));
create policy agents_admin_write on public.agent_profiles for all to authenticated using (public.is_workspace_admin(workspace_id)) with check (public.is_workspace_admin(workspace_id) and created_by=auth.uid());

-- Private chat is strictly creator-only. Admin/owner does NOT gain implicit access to another user's private conversation.
create policy conversations_select_visibility on public.conversations for select to authenticated using (
  created_by=auth.uid() or (visibility='SHARED_WITH_TEAM' and public.is_workspace_member(workspace_id))
);
create policy conversations_insert_creator on public.conversations for insert to authenticated with check (created_by=auth.uid() and public.is_workspace_member(workspace_id));
create policy conversations_update_creator on public.conversations for update to authenticated using (created_by=auth.uid()) with check (created_by=auth.uid() and public.is_workspace_member(workspace_id));
create policy conversations_delete_creator on public.conversations for delete to authenticated using (created_by=auth.uid());

create policy messages_select_conversation on public.messages for select to authenticated using (
  exists(select 1 from public.conversations c where c.id=messages.conversation_id and (c.created_by=auth.uid() or (c.visibility='SHARED_WITH_TEAM' and public.is_workspace_member(c.workspace_id))))
);
create policy messages_insert_conversation on public.messages for insert to authenticated with check (
  exists(select 1 from public.conversations c where c.id=messages.conversation_id and (c.created_by=auth.uid() or (c.visibility='SHARED_WITH_TEAM' and public.is_workspace_member(c.workspace_id))))
  and (author_user_id is null or author_user_id=auth.uid())
);

-- Jobs are visible to creator, or team when linked to a shared conversation; workspace admins can manage operational jobs but not read private chat content.
create policy jobs_select_scope on public.jobs for select to authenticated using (
  created_by=auth.uid() or public.is_workspace_admin(workspace_id) or exists(select 1 from public.conversations c where c.id=jobs.conversation_id and c.visibility='SHARED_WITH_TEAM' and public.is_workspace_member(c.workspace_id))
);
create policy jobs_insert_member on public.jobs for insert to authenticated with check (created_by=auth.uid() and public.is_workspace_member(workspace_id));
create policy jobs_update_owner_admin on public.jobs for update to authenticated using (created_by=auth.uid() or public.is_workspace_admin(workspace_id)) with check (public.is_workspace_member(workspace_id));
create policy job_steps_select_job on public.job_steps for select to authenticated using (exists(select 1 from public.jobs j where j.id=job_steps.job_id));

-- Shared workspace resources.
create policy projects_select_member on public.projects for select to authenticated using (public.is_workspace_member(workspace_id));
create policy projects_write_member on public.projects for all to authenticated using (created_by=auth.uid() or public.is_workspace_admin(workspace_id)) with check (public.is_workspace_member(workspace_id) and created_by=auth.uid());
create policy files_select_member on public.files for select to authenticated using (public.is_workspace_member(workspace_id));
create policy files_write_member on public.files for all to authenticated using (created_by=auth.uid() or public.is_workspace_admin(workspace_id)) with check (public.is_workspace_member(workspace_id) and created_by=auth.uid());
create policy leads_select_member on public.leads for select to authenticated using (public.is_workspace_member(workspace_id));
create policy leads_write_member on public.leads for all to authenticated using (public.workspace_role(workspace_id) in ('OWNER','ADMIN','MEMBER')) with check (public.workspace_role(workspace_id) in ('OWNER','ADMIN','MEMBER'));
create policy automations_select_member on public.automations for select to authenticated using (public.is_workspace_member(workspace_id));
create policy automations_write_member on public.automations for all to authenticated using (created_by=auth.uid() or public.is_workspace_admin(workspace_id)) with check (public.workspace_role(workspace_id) in ('OWNER','ADMIN','MEMBER') and created_by=auth.uid());

-- Integration metadata is restricted; VIEWER cannot modify. Raw secrets must live server-side and are never selected from this table.
create policy integrations_select_admin on public.integrations for select to authenticated using (public.is_workspace_admin(workspace_id));
create policy integrations_write_admin on public.integrations for all to authenticated using (public.is_workspace_admin(workspace_id)) with check (public.is_workspace_admin(workspace_id));

create policy notifications_self on public.notifications for select to authenticated using (user_id=auth.uid());
create policy notifications_self_update on public.notifications for update to authenticated using (user_id=auth.uid()) with check (user_id=auth.uid());
create policy audit_admin_select on public.audit_logs for select to authenticated using (public.is_workspace_admin(workspace_id));

-- Realtime tables can be added to supabase_realtime publication after project activation.
-- Do that only on the dedicated 007 project, after validating plan/realtime limits.
