-- =====================================================================
-- Migración 009 · Bóveda segura de Perfiles FB (esquema privado + AES-GCM)
-- Ejecutar UNA vez en Supabase → SQL Editor.
--
-- Seguridad:
--   1. Los datos viven en privado.perfiles_fb (esquema NO expuesto a la API REST).
--   2. No escribe nada en public.registro ni en GitHub.
--   3. Solo la Edge Function "perfiles-vault" (service_role) puede leer/escribir
--      usando estas funciones RPC, y todos los campos se guardan cifrados
--      con AES-256-GCM usando el secreto PERFILES_VAULT_KEY de Edge Functions.
-- =====================================================================

create schema if not exists privado;
revoke all on schema privado from public, anon, authenticated;

create table if not exists privado.perfiles_fb (
  id              bigint generated always as identity primary key,
  orden           integer not null default 0,
  payload_cifrado text    not null,
  iv              text    not null,
  creado_por      text,
  actualizado_por text,
  creado_en       timestamptz not null default now(),
  actualizado_en  timestamptz not null default now()
);

create index if not exists perfiles_fb_orden_idx on privado.perfiles_fb (orden, id);

revoke all on privado.perfiles_fb from public, anon, authenticated;
grant all on privado.perfiles_fb to service_role;
grant usage, select on all sequences in schema privado to service_role;

-- ---------------------------------------------------------------- RPCs exclusivas de service_role
create or replace function public.perfiles_vault_listar()
returns table (
  id              bigint,
  orden           integer,
  payload_cifrado text,
  iv              text,
  actualizado_por text,
  actualizado_en  timestamptz
)
language sql security definer set search_path = '' as $$
  select id, orden, payload_cifrado, iv, actualizado_por, actualizado_en
  from privado.perfiles_fb
  order by orden asc, id asc;
$$;

create or replace function public.perfiles_vault_guardar(
  p_id      bigint,
  p_orden   integer,
  p_payload text,
  p_iv      text,
  p_usuario text
)
returns table (
  id              bigint,
  orden           integer,
  payload_cifrado text,
  iv              text,
  actualizado_por text,
  actualizado_en  timestamptz
)
language plpgsql security definer set search_path = '' as $$
declare
  v_id bigint;
begin
  if p_id is null then
    insert into privado.perfiles_fb (orden, payload_cifrado, iv, creado_por, actualizado_por)
    values (
      coalesce(p_orden, (select coalesce(max(f.orden), 0) + 1 from privado.perfiles_fb f)),
      p_payload,
      p_iv,
      p_usuario,
      p_usuario
    )
    returning privado.perfiles_fb.id into v_id;
  else
    update privado.perfiles_fb f
    set orden           = coalesce(p_orden, f.orden),
        payload_cifrado = p_payload,
        iv              = p_iv,
        actualizado_por = p_usuario,
        actualizado_en  = now()
    where f.id = p_id
    returning f.id into v_id;

    if v_id is null then
      raise exception 'Perfil no encontrado (#%)', p_id;
    end if;
  end if;

  return query
  select f.id, f.orden, f.payload_cifrado, f.iv, f.actualizado_por, f.actualizado_en
  from privado.perfiles_fb f
  where f.id = v_id;
end;
$$;

create or replace function public.perfiles_vault_lote(
  p_items   jsonb,
  p_usuario text
)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_base integer;
  v_count integer := 0;
begin
  select coalesce(max(orden), 0) into v_base from privado.perfiles_fb;

  insert into privado.perfiles_fb (orden, payload_cifrado, iv, creado_por, actualizado_por)
  select
    v_base + (row_number() over ())::integer,
    item->>'payload_cifrado',
    item->>'iv',
    p_usuario,
    p_usuario
  from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) as item
  where coalesce(item->>'payload_cifrado', '') <> ''
    and coalesce(item->>'iv', '') <> '';

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function public.perfiles_vault_eliminar(p_id bigint)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_count integer := 0;
begin
  delete from privado.perfiles_fb where id = p_id;
  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$$;

create or replace function public.perfiles_vault_reordenar(p_ids bigint[], p_usuario text)
returns void
language sql security definer set search_path = '' as $$
  update privado.perfiles_fb f
  set orden = x.pos::integer,
      actualizado_por = coalesce(p_usuario, f.actualizado_por),
      actualizado_en = now()
  from unnest(p_ids) with ordinality as x(id, pos)
  where f.id = x.id;
$$;

revoke execute on function public.perfiles_vault_listar() from public, anon, authenticated;
revoke execute on function public.perfiles_vault_guardar(bigint, integer, text, text, text) from public, anon, authenticated;
revoke execute on function public.perfiles_vault_lote(jsonb, text) from public, anon, authenticated;
revoke execute on function public.perfiles_vault_eliminar(bigint) from public, anon, authenticated;
revoke execute on function public.perfiles_vault_reordenar(bigint[], text) from public, anon, authenticated;

grant execute on function public.perfiles_vault_listar() to service_role;
grant execute on function public.perfiles_vault_guardar(bigint, integer, text, text, text) to service_role;
grant execute on function public.perfiles_vault_lote(jsonb, text) to service_role;
grant execute on function public.perfiles_vault_eliminar(bigint) to service_role;
grant execute on function public.perfiles_vault_reordenar(bigint[], text) to service_role;
