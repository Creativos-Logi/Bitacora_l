-- =====================================================================
-- Migración 004 · limpieza tras corregir la lectura de Drive
-- Ejecutar UNA vez en Supabase → SQL Editor (después de desplegar la
-- nueva versión de la función drive-sync).
--
--  1. Borra las "tiendas" Trafficker_DDMMAAAA (eran la fila de totales del archivo).
--  2. Borra las métricas que vinieron de Drive (algunas sumaban líneas distintas,
--     p. ej. TIENDA EL CAMPITO 2 y 3 dentro de TIENDA EL CAMPITO).
--  3. Olvida los archivos ya leídos para que se vuelvan a leer completos.
-- No se tocan notas, presupuestos ni datos escritos a mano.
-- Después: Configuración → "Releer todo".
-- =====================================================================

delete from public.tiendas where nombre ~* '^trafficker[_ ]?\d{6,8}$';

delete from public.metricas_diarias where fuente = 'drive';

delete from public.archivos_drive;

-- Ordenar las tiendas como el archivo más reciente de Drive (1 = sí, 0 = orden manual)
insert into public.configuracion (clave, valor) values ('drive_orden', '1')
on conflict (clave) do nothing;
