-- =====================================================================
-- Migración 008 · Pancake (Gasto de hoy por número para Día en vivo)
-- Ejecutar UNA vez en Supabase → SQL Editor.
--
-- Los User Access Tokens de Pancake se guardan en privado.ajustes
-- (solo accesibles por la Edge Function vía service_role).
-- =====================================================================

-- ---------------------------------------------------------------- claves no secretas en configuracion
insert into public.configuracion (clave, valor) values
  ('pancake_auto', '1'),
  ('pancake_estado', 'Pendiente de conexión'),
  ('pancake_ultimo_sync', ''),
  ('pancake_tasa_usd', '4100')
on conflict (clave) do nothing;

-- ---------------------------------------------------------------- acceso privado a tokens de Pancake
create or replace function public.pancake_leer_ajustes() returns jsonb
language sql security definer set search_path = '' as $$
  select coalesce((select valor::jsonb from privado.ajustes where clave = 'pancake_config'), '{}'::jsonb);
$$;

create or replace function public.pancake_guardar_ajustes(datos jsonb) returns void
language sql security definer set search_path = '' as $$
  insert into privado.ajustes (clave, valor)
  values ('pancake_config', coalesce(datos, '{}'::jsonb)::text)
  on conflict (clave) do update set valor = excluded.valor;
$$;

revoke execute on function public.pancake_leer_ajustes() from public, anon, authenticated;
revoke execute on function public.pancake_guardar_ajustes(jsonb) from public, anon, authenticated;
grant execute on function public.pancake_leer_ajustes() to service_role;
grant execute on function public.pancake_guardar_ajustes(jsonb) to service_role;

-- ---------------------------------------------------------------- tarea programada (cada 30 min, minuto 2 y 32)
select cron.unschedule(jobid) from cron.job where jobname = 'bitacora-pancake';
select cron.schedule('bitacora-pancake', '2,32 * * * *', $cron$
  select net.http_post(
    url     := 'https://ptoivyolkqskwfasmlqm.supabase.co/functions/v1/pancake-sync',
    headers := jsonb_build_object(
                 'Content-Type', 'application/json',
                 'Authorization', 'Bearer ' || (select valor from privado.ajustes where clave = 'cron_token')),
    body    := '{"accion":"cron"}'::jsonb,
    timeout_milliseconds := 150000
  );
$cron$);
