-- =====================================================================
-- Migración 002 · formato de archivos "Trafficker_DDMMAAAA.xlsx"
-- Ejecutar UNA vez en Supabase → SQL Editor (después de schema.sql).
-- =====================================================================

-- Datos de cada línea/tienda que vienen en el archivo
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
