-- =====================================================================
-- Migración 006 · Importantes guardados en la base, privados por usuario
-- Ejecutar UNA vez en Supabase → SQL Editor.
--
-- Cada usuario solo puede ver, crear, editar y borrar SUS pendientes: lo
-- impone la base de datos (RLS), no solo la página. No se registran en la
-- tabla "registro" porque esa la ven todos los usuarios.
-- =====================================================================

create table if not exists public.importantes (
  id          bigint generated always as identity primary key,
  usuario_id  uuid not null default auth.uid() references auth.users(id) on delete cascade,
  texto       text not null,
  prioridad   text not null default 'media' check (prioridad in ('alta', 'media', 'baja')),
  hecho       boolean not null default false,
  tienda_id   bigint references public.tiendas(id) on delete set null,   -- opcional
  creado_en   timestamptz not null default now(),
  hecho_en    timestamptz
);
create index if not exists importantes_usuario on public.importantes (usuario_id);

alter table public.importantes enable row level security;
drop policy if exists "propios" on public.importantes;
create policy "propios" on public.importantes for all to authenticated
  using (usuario_id = auth.uid()) with check (usuario_id = auth.uid());

grant select, insert, update, delete on public.importantes to authenticated;
grant usage, select on all sequences in schema public to authenticated;
grant all on public.importantes to service_role;
revoke all on public.importantes from anon;
