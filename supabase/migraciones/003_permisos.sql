-- =====================================================================
-- Migración 003 · permisos explícitos
-- Los proyectos nuevos de Supabase no dan permisos automáticos sobre las
-- tablas creadas por SQL. La seguridad la siguen dando las reglas RLS:
-- estos GRANT solo permiten que los usuarios CON SESIÓN pasen a esas reglas.
-- Ejecutar en Supabase → SQL Editor.
-- =====================================================================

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
