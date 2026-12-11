-- =====================================================================
-- Bitácora · esquema completo para Supabase
-- Cómo usarlo: Supabase → SQL Editor → New query → pegar TODO → Run.
-- Se puede volver a ejecutar sin perder datos (todo es "if not exists").
-- =====================================================================

-- ---------------------------------------------------------------- tablas

-- Tiendas: "orden" define la posición fija en la bitácora.
create table if not exists public.tiendas (
  id         bigint generated always as identity primary key,
  nombre     text    not null,
  codigo     text,
  orden      integer not null default 0,
  activa     boolean not null default true,
  alias      text,                         -- otros nombres en los archivos de Drive (separados por coma)
  creada_en  timestamptz not null default now()
);
create unique index if not exists tiendas_nombre_unico on public.tiendas (lower(nombre));

-- Métricas: UNA fila por tienda y por día AL QUE PERTENECEN los datos.
-- (El 11/12 se cargan los datos del 10/12 -> fecha = 2026-12-10)
create table if not exists public.metricas_diarias (
  id             bigint generated always as identity primary key,
  tienda_id      bigint  not null references public.tiendas(id) on delete cascade,
  fecha          date    not null,
  gasto          numeric(14,2) not null default 0,
  mensajes       integer not null default 0,
  ventas         integer,
  monto_ventas   numeric(14,2),
  cpr            numeric(14,2) generated always as
                   (case when mensajes > 0 then round(gasto / mensajes, 2) end) stored,
  fuente         text    not null default 'manual',     -- manual | drive | importado
  actualizado_en timestamptz not null default now(),
  unique (tienda_id, fecha)
);
create index if not exists metricas_fecha on public.metricas_diarias (fecha);

-- Notas de cambios: atadas a UNA tienda y UN día.
create table if not exists public.notas_cambios (
  id          bigint generated always as identity primary key,
  tienda_id   bigint not null references public.tiendas(id) on delete cascade,
  fecha       date   not null,
  tipo        text   not null default 'modificacion',
  descripcion text   not null,
  creado_en   timestamptz not null default now()
);
create index if not exists notas_tienda_fecha on public.notas_cambios (tienda_id, fecha);
create index if not exists notas_fecha on public.notas_cambios (fecha);

-- Presupuesto mensual por tienda.
create table if not exists public.presupuestos (
  id        bigint generated always as identity primary key,
  tienda_id bigint not null references public.tiendas(id) on delete cascade,
  mes       text   not null check (mes ~ '^\d{4}-\d{2}$'),
  monto     numeric(14,2) not null default 0,
  unique (tienda_id, mes)
);

-- Registro: copia de TODO lo que se crea, cambia o borra (lo llenan los triggers).
create table if not exists public.registro (
  id          bigint generated always as identity primary key,
  fecha_hora  timestamptz not null default now(),
  entidad     text not null,
  accion      text not null,
  tienda_id   bigint,
  fecha_datos date,
  usuario     text,
  datos       text
);
create index if not exists registro_fecha_hora on public.registro (fecha_hora desc);
create index if not exists registro_tienda on public.registro (tienda_id, fecha_datos);
create index if not exists registro_entidad on public.registro (entidad);

-- Configuración (umbrales de CPR, carpeta de Drive, columnas…). Nada secreto aquí.
create table if not exists public.configuracion (
  clave text primary key,
  valor text
);
insert into public.configuracion (clave, valor) values
  ('cpr_bueno', '700'), ('cpr_alerta', '1000'),
  ('drive_desfase', '1'), ('drive_auto', '1'), ('zona_horaria', 'America/Bogota')
on conflict (clave) do nothing;

-- Archivos de Drive ya leídos (solo se vuelven a leer si cambian).
create table if not exists public.archivos_drive (
  id           text primary key,
  nombre       text not null,
  modificado   text not null,
  estado       text not null,               -- ok | error | ignorado
  filas        integer not null default 0,
  detalle      text,
  procesado_en timestamptz not null default now()
);

-- ---------------------------------------------------------------- funciones y triggers

create or replace function public.tocar_actualizado() returns trigger
language plpgsql as $$
begin
  new.actualizado_en := now();
  return new;
end $$;

drop trigger if exists metricas_actualizado on public.metricas_diarias;
create trigger metricas_actualizado before update on public.metricas_diarias
  for each row execute function public.tocar_actualizado();

-- Escribe en "registro" cada alta, cambio o baja.
create or replace function public.registrar_cambio() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  fila jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  entidad text := tg_argv[0];
begin
  insert into public.registro (entidad, accion, tienda_id, fecha_datos, usuario, datos)
  values (
    entidad,
    case tg_op when 'INSERT' then 'crear' when 'UPDATE' then 'actualizar' else 'eliminar' end,
    case when entidad = 'tienda' then (fila->>'id')::bigint else (fila->>'tienda_id')::bigint end,
    case when entidad in ('metrica', 'nota') then (fila->>'fecha')::date end,
    coalesce(auth.jwt()->>'email', 'sistema'),
    fila::text
  );
  return null;
end $$;

do $$
declare
  t text[];
begin
  foreach t slice 1 in array array[
    ['tiendas', 'tienda'], ['metricas_diarias', 'metrica'], ['notas_cambios', 'nota'],
    ['presupuestos', 'presupuesto'], ['configuracion', 'config']
  ] loop
    execute format('drop trigger if exists registrar on public.%I', t[1]);
    execute format('create trigger registrar after insert or update or delete on public.%I
                    for each row execute function public.registrar_cambio(%L)', t[1], t[2]);
  end loop;
end $$;

-- Reordenar tiendas de una sola vez.
create or replace function public.reordenar_tiendas(ids bigint[]) returns void
language sql as $$
  update public.tiendas t set orden = x.pos
  from unnest(ids) with ordinality as x(id, pos)
  where t.id = x.id;
$$;

-- ---------------------------------------------------------------- seguridad (RLS)
-- Sin sesión iniciada NO se puede leer ni escribir nada, aunque se conozca la clave pública.

alter table public.tiendas          enable row level security;
alter table public.metricas_diarias enable row level security;
alter table public.notas_cambios    enable row level security;
alter table public.presupuestos     enable row level security;
alter table public.configuracion    enable row level security;
alter table public.registro         enable row level security;
alter table public.archivos_drive   enable row level security;

do $$
declare
  t text;
begin
  -- Lectura y escritura para usuarios con sesión iniciada
  foreach t in array array['tiendas', 'metricas_diarias', 'notas_cambios', 'presupuestos', 'configuracion'] loop
    execute format('drop policy if exists "usuarios" on public.%I', t);
    execute format('create policy "usuarios" on public.%I for all to authenticated using (true) with check (true)', t);
  end loop;
  -- Solo lectura: el registro y los archivos de Drive los escribe el sistema
  foreach t in array array['registro', 'archivos_drive'] loop
    execute format('drop policy if exists "usuarios" on public.%I', t);
    execute format('create policy "usuarios" on public.%I for select to authenticated using (true)', t);
  end loop;
end $$;

-- Nada para usuarios anónimos
revoke all on all tables in schema public from anon;
revoke execute on function public.reordenar_tiendas(bigint[]) from anon, public;
grant execute on function public.reordenar_tiendas(bigint[]) to authenticated;

-- ---------------------------------------------------------------- lectura automática de Drive

-- Token interno para que la tarea programada pueda llamar a la función.
-- Vive en un esquema que NO está expuesto a la API.
create schema if not exists privado;
revoke all on schema privado from public, anon, authenticated;
create table if not exists privado.ajustes (clave text primary key, valor text not null);
insert into privado.ajustes (clave, valor) values ('cron_token', gen_random_uuid()::text)
on conflict (clave) do nothing;

create or replace function public.token_cron_valido(t text) returns boolean
language sql security definer set search_path = '' as $$
  select exists (select 1 from privado.ajustes where clave = 'cron_token' and valor = t);
$$;
revoke execute on function public.token_cron_valido(text) from public, anon, authenticated;
grant execute on function public.token_cron_valido(text) to service_role;

-- Tarea programada: cada hora (minuto 5) llama a la función drive-sync.
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.unschedule(jobid) from cron.job where jobname = 'bitacora-drive';
select cron.schedule('bitacora-drive', '5 * * * *', $cron$
  select net.http_post(
    url     := 'https://ptoivyolkqskwfasmlqm.supabase.co/functions/v1/drive-sync',
    headers := jsonb_build_object(
                 'Content-Type', 'application/json',
                 'Authorization', 'Bearer ' || (select valor from privado.ajustes where clave = 'cron_token')),
    body    := '{"accion":"cron"}'::jsonb,
    timeout_milliseconds := 150000
  );
$cron$);

-- ---------------------------------------------------------------- formato Trafficker (migración 002)
alter table public.tiendas add column if not exists grupo        text;   -- columna "tienda" (BTK MAN, GIGANTE WOMAN…)
alter table public.tiendas add column if not exists coordinador  text;
alter table public.tiendas add column if not exists trafiker     text;
alter table public.tiendas add column if not exists producto     text;
alter table public.tiendas add column if not exists bpo          text;
alter table public.tiendas add column if not exists estado_linea text;   -- ACTIVA / INACTIVA
create unique index if not exists tiendas_codigo_unico on public.tiendas (codigo) where codigo is not null;

-- Presupuesto del día y resultados de venta (si el archivo los trae)
alter table public.metricas_diarias add column if not exists presupuesto  numeric(14,2);
alter table public.metricas_diarias add column if not exists cantadas     integer;
alter table public.metricas_diarias add column if not exists cargadas     integer;
alter table public.metricas_diarias add column if not exists entregas     integer;
alter table public.metricas_diarias add column if not exists devoluciones integer;
alter table public.metricas_diarias add column if not exists pendientes   integer;

-- Crear automáticamente las líneas nuevas que aparezcan en los archivos
insert into public.configuracion (clave, valor) values ('drive_crear_tiendas', '1')
on conflict (clave) do nothing;

-- ---------------------------------------------------------------- permisos explícitos (migración 003)
grant usage on schema public to authenticated, service_role;

-- Usuarios con sesión iniciada (la página)
grant select, insert, update, delete on
  public.tiendas, public.metricas_diarias, public.notas_cambios,
  public.presupuestos, public.configuracion
to authenticated;
grant select on public.registro, public.archivos_drive to authenticated;
grant usage, select on all sequences in schema public to authenticated;
grant execute on function public.reordenar_tiendas(bigint[]) to authenticated;

-- La función de Drive (usa la service_role)
grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;
grant execute on function public.token_cron_valido(text) to service_role;

-- Los usuarios anónimos siguen sin acceso a nada
revoke all on all tables in schema public from anon;
