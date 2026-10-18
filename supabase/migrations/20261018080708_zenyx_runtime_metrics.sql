-- Medições do contêiner. Não representam limites rígidos por bot.
alter table public.zenyx_runtime_hosts
  add column memory_used_mb integer check (memory_used_mb is null or memory_used_mb >= 0),
  add column disk_used_mb integer check (disk_used_mb is null or disk_used_mb >= 0),
  add column cpu_used_percent numeric(8, 3) check (cpu_used_percent is null or cpu_used_percent >= 0);

alter table public.zenyx_runtime_bots
  add column memory_used_mb numeric(10, 2) check (memory_used_mb is null or memory_used_mb >= 0);
