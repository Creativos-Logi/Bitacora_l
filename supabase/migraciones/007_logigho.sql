-- =====================================================================
-- Migración 007 · LogiGho (JWT Cognito + Día en vivo)
-- Ejecutar UNA vez en Supabase → SQL Editor.
--
-- Mantiene los datos de HOY (LogiGho) completamente separados de
-- metricas_diarias (Drive / históricos / D-1).
-- Los secretos (JWT, refresh_token, usuario, contraseña) viven en
-- privado.ajustes y solo son accesibles por la Edge Function (service_role).
-- =====================================================================

-- ---------------------------------------------------------------- tabla de métricas de hoy (LogiGho)
create table if not exists public.logigho_hoy (
  id             bigint generated always as identity primary key,
  fecha          date not null,
  clave_linea    text not null,              -- teléfono (10 dígitos) o nombre de línea normalizado
  tienda_id      bigint references public.tiendas(id) on delete set null,
  linea          text not null,
  numero         text,
  grupo          text,
  coordinador    text,
  trafiker       text,
  producto       text,
  bpo            text,
  presupuesto    numeric(14,2),
  gasto          numeric(14,2) not null default 0,
  mensajes       integer not null default 0,
  cantadas       integer not null default 0,
  cargadas       integer not null default 0,
  entregas       integer not null default 0,
  devoluciones   integer not null default 0,
  pendientes     integer not null default 0,
  valor_ventas   numeric(14,2) not null default 0,
  cpr            numeric(14,2) generated always as
                   (case when mensajes > 0 then round(gasto / mensajes, 2) end) stored,
  actualizado_en timestamptz not null default now(),
  unique (fecha, clave_linea)
);
create index if not exists logigho_hoy_fecha on public.logigho_hoy (fecha);
create index if not exists logigho_hoy_tienda on public.logigho_hoy (tienda_id);

alter table public.logigho_hoy enable row level security;
drop policy if exists "usuarios" on public.logigho_hoy;
create policy "usuarios" on public.logigho_hoy for select to authenticated using (true);

grant select on public.logigho_hoy to authenticated;
grant all on public.logigho_hoy to service_role;
grant usage, select on all sequences in schema public to service_role;
revoke all on public.logigho_hoy from anon;

-- ---------------------------------------------------------------- claves no secretas en configuracion
insert into public.configuracion (clave, valor) values
  ('logigho_auto', '1'),
  ('logigho_estado', 'Pendiente de conexión'),
  ('logigho_ultimo_sync', '')
on conflict (clave) do nothing;

-- ---------------------------------------------------------------- acceso privado a credenciales LogiGho
-- Solo la Edge Function (service_role) puede leer o escribir credenciales en privado.ajustes.
create or replace function public.logigho_leer_ajustes() returns jsonb
language sql security definer set search_path = '' as $$
  select coalesce((select valor::jsonb from privado.ajustes where clave = 'logigho_config'), '{}'::jsonb);
$$;

create or replace function public.logigho_guardar_ajustes(datos jsonb) returns void
language sql security definer set search_path = '' as $$
  insert into privado.ajustes (clave, valor)
  values ('logigho_config', coalesce(datos, '{}'::jsonb)::text)
  on conflict (clave) do update set valor = excluded.valor;
$$;

revoke execute on function public.logigho_leer_ajustes() from public, anon, authenticated;
revoke execute on function public.logigho_guardar_ajustes(jsonb) from public, anon, authenticated;
grant execute on function public.logigho_leer_ajustes() to service_role;
grant execute on function public.logigho_guardar_ajustes(jsonb) to service_role;

-- ---------------------------------------------------------------- tarea programada (cada 30 min)
select cron.unschedule(jobid) from cron.job where jobname = 'bitacora-logigho';
select cron.schedule('bitacora-logigho', '*/30 * * * *', $cron$
  select net.http_post(
    url     := 'https://ptoivyolkqskwfasmlqm.supabase.co/functions/v1/logigho-sync',
    headers := jsonb_build_object(
                 'Content-Type', 'application/json',
                 'Authorization', 'Bearer ' || (select valor from privado.ajustes where clave = 'cron_token')),
    body    := '{"accion":"cron"}'::jsonb,
    timeout_milliseconds := 150000
  );
$cron$);
