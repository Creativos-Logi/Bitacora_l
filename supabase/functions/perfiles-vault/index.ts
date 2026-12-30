// =====================================================================
// Edge Function "perfiles-vault": bóveda segura para Perfiles FB.
//
// Seguridad:
//   - Valida JWT real del usuario (auth.getUser) en cada petición; nunca
//     acepta usuarios anónimos ni peticiones sin sesión válida.
//   - Lee y escribe exclusivamente en privado.perfiles_fb vía RPCs
//     restringidas a service_role (sin triggers a public.registro).
//   - Cifra y descifra los 13 campos de cada perfil con AES-256-GCM
//     (IV aleatorio por registro) usando el secreto PERFILES_VAULT_KEY
//     guardado en Supabase → Edge Functions → Secrets (nada en GitHub).
//
// Acciones (POST JSON):
//   { accion: 'estado' }
//   { accion: 'listar' }
//   { accion: 'guardar', id?: number | null, orden?: number | null, perfil: {...} }
//   { accion: 'importar', filas: Array<Record<string, unknown>> }
//   { accion: 'eliminar', id: number }
//   { accion: 'reordenar', ids: number[] }
// =====================================================================
import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const CAMPOS = [
  'responsable',
  'nombre_perfil',
  'usuario',
  'contrasena',
  'clave_2fa',
  'llave_acceso',
  'hotmail',
  'contrasena_hotmail',
  'correo_recuperacion',
  'cookies',
  'dominio_recuperacion',
  'pancake',
  'cantidad_bms',
] as const;

type CampoPerfil = (typeof CAMPOS)[number];
type DatosPerfil = Record<CampoPerfil, string>;

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});

const responder = (cuerpo: unknown, status = 200) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const b64DeBytes = (bytes: Uint8Array): string => {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
};

const bytesDeB64 = (b64: string): Uint8Array => {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

async function obtenerLlave(): Promise<CryptoKey> {
  const raw = (Deno.env.get('PERFILES_VAULT_KEY') || '').trim();
  if (raw.length < 16) {
    throw new Error('Falta configurar el secreto PERFILES_VAULT_KEY en Supabase → Edge Functions → Secrets (mínimo 16 caracteres).');
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  return await crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

function limpiarPerfil(entrada: unknown): DatosPerfil {
  const obj = (entrada && typeof entrada === 'object' ? entrada : {}) as Record<string, unknown>;
  const salida = {} as DatosPerfil;
  for (const k of CAMPOS) {
    salida[k] = obj[k] == null ? '' : String(obj[k]).trim();
  }
  return salida;
}

const tieneContenido = (p: DatosPerfil): boolean => CAMPOS.some((k) => Boolean(p[k]));

async function cifrarPerfil(llave: CryptoKey, perfil: DatosPerfil): Promise<{ payload_cifrado: string; iv: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(perfil));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, llave, plain));
  return { payload_cifrado: b64DeBytes(cipher), iv: b64DeBytes(iv) };
}

async function descifrarPerfil(llave: CryptoKey, payloadB64: string, ivB64: string): Promise<DatosPerfil> {
  const iv = bytesDeB64(ivB64);
  const cipher = bytesDeB64(payloadB64);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, llave, cipher);
  return limpiarPerfil(JSON.parse(new TextDecoder().decode(plain)));
}

function mensajeDbError(msg: string): string {
  if (/perfiles_vault_/i.test(msg) || /Could not find the function/i.test(msg)) {
    return `Falta ejecutar la migración 009_perfiles_vault.sql en Supabase (${msg})`;
  }
  return msg;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
    if (!token) return responder({ error: 'No autorizado' }, 401);

    const { data: authData, error: authErr } = await db.auth.getUser(token);
    if (authErr || !authData?.user) return responder({ error: 'Inicia sesión de nuevo' }, 401);

    const emailUsuario = (authData.user.email || authData.user.id).toLowerCase();
    const adminsRaw = (Deno.env.get('PERFILES_ADMIN_EMAILS') || '').trim();
    if (adminsRaw) {
      const permitidos = new Set(adminsRaw.split(/[,;\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean));
      if (!permitidos.has(emailUsuario)) {
        return responder({ error: 'Acceso restringido: tu usuario no tiene permiso para ver esta bóveda.' }, 403);
      }
    }

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const accion = String(body.accion || '');

    if (accion === 'estado') {
      const raw = (Deno.env.get('PERFILES_VAULT_KEY') || '').trim();
      return responder({
        ok: true,
        llave_configurada: raw.length >= 16,
        usuario: emailUsuario,
      });
    }

    const llave = await obtenerLlave();

    if (accion === 'listar') {
      const { data, error } = await db.rpc('perfiles_vault_listar');
      if (error) throw new Error(mensajeDbError(error.message));

      const filasRaw = (Array.isArray(data) ? data : []) as Array<Record<string, unknown>>;
      const filas: Array<Record<string, unknown>> = [];
      let erroresCifrado = 0;

      for (const r of filasRaw) {
        try {
          const datos = await descifrarPerfil(llave, String(r.payload_cifrado || ''), String(r.iv || ''));
          filas.push({
            id: Number(r.id),
            orden: Number(r.orden || 0),
            ...datos,
            actualizado_por: r.actualizado_por || null,
            actualizado_en: r.actualizado_en || null,
          });
        } catch {
          erroresCifrado++;
        }
      }

      if (filasRaw.length > 0 && erroresCifrado === filasRaw.length) {
        throw new Error('No se pudieron descifrar los perfiles guardados: verifica que PERFILES_VAULT_KEY sea la correcta.');
      }

      return responder({ ok: true, filas, errores_cifrado: erroresCifrado });
    }

    if (accion === 'guardar') {
      const perfil = limpiarPerfil(body.perfil);
      if (!tieneContenido(perfil)) {
        return responder({ error: 'Completa al menos un campo para guardar el perfil.' }, 400);
      }
      const id = body.id != null && Number.isFinite(Number(body.id)) ? Number(body.id) : null;
      const orden = body.orden != null && Number.isFinite(Number(body.orden)) ? Number(body.orden) : null;
      const cif = await cifrarPerfil(llave, perfil);

      const { data, error } = await db.rpc('perfiles_vault_guardar', {
        p_id: id,
        p_orden: orden,
        p_payload: cif.payload_cifrado,
        p_iv: cif.iv,
        p_usuario: emailUsuario,
      });
      if (error) throw new Error(mensajeDbError(error.message));

      const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown>;
      return responder({
        ok: true,
        fila: {
          id: Number(row.id),
          orden: Number(row.orden || 0),
          ...perfil,
          actualizado_por: row.actualizado_por || emailUsuario,
          actualizado_en: row.actualizado_en || new Date().toISOString(),
        },
      });
    }

    if (accion === 'importar') {
      const lista = Array.isArray(body.filas) ? body.filas : [];
      const limpias = lista.map(limpiarPerfil).filter(tieneContenido);
      if (!limpias.length) {
        return responder({ error: 'No hay filas con datos para importar.' }, 400);
      }
      const cifradas = await Promise.all(limpias.map((p) => cifrarPerfil(llave, p)));
      let importadas = 0;
      for (let i = 0; i < cifradas.length; i += 200) {
        const lote = cifradas.slice(i, i + 200);
        const { data, error } = await db.rpc('perfiles_vault_lote', {
          p_items: lote,
          p_usuario: emailUsuario,
        });
        if (error) throw new Error(mensajeDbError(error.message));
        importadas += Number(data || lote.length);
      }
      return responder({ ok: true, importadas });
    }

    if (accion === 'eliminar') {
      const id = Number(body.id);
      if (!Number.isFinite(id) || id <= 0) return responder({ error: 'ID inválido' }, 400);
      const { data, error } = await db.rpc('perfiles_vault_eliminar', { p_id: id });
      if (error) throw new Error(mensajeDbError(error.message));
      if (!data) return responder({ error: 'Perfil no encontrado' }, 404);
      return responder({ ok: true });
    }

    if (accion === 'reordenar') {
      const ids = Array.isArray(body.ids) ? body.ids.map(Number).filter((n) => Number.isFinite(n) && n > 0) : [];
      if (!ids.length) return responder({ error: 'Lista de IDs vacía' }, 400);
      const { error } = await db.rpc('perfiles_vault_reordenar', { p_ids: ids, p_usuario: emailUsuario });
      if (error) throw new Error(mensajeDbError(error.message));
      return responder({ ok: true });
    }

    return responder({ error: 'Acción desconocida' }, 400);
  } catch (e) {
    return responder({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
