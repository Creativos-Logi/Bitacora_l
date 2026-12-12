-- =====================================================================
-- Migración 005 · orden y estado de cada línea POR DÍA (según el archivo de Drive)
-- Ejecutar UNA vez en Supabase → SQL Editor, ANTES de desplegar la nueva
-- versión de la función drive-sync. Después: Configuración → "Releer todo".
-- =====================================================================

-- Fila que ocupaba la línea en el archivo de ese día y su estado (ACTIVA / DESACTIVA)
alter table public.metricas_diarias add column if not exists posicion      integer;
alter table public.metricas_diarias add column if not exists estado_linea  text;

-- La función de Drive (service_role) reordena las tiendas con esta función
grant execute on function public.reordenar_tiendas(bigint[]) to service_role;
