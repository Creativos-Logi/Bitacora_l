// =====================================================================
// Edge Function "logigho-sync": conecta con LogiGho usando JWT (IdToken)
// de AWS Cognito (con renovación automática) y carga los datos de HOY
// en public.logigho_hoy sin tocar metricas_diarias (Drive / históricos).
//
// Acciones (body JSON):
//   { accion: 'estado' }
//   { accion: 'conectar', token?, refresh_token?, username?, password?, headersecurity?, sincronizar? }
//   { accion: 'sync' }
//   { accion: 'cron' }
// =====================================================================
import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const LOGIGHO_BASE = 'https://7elgyten88.execute-api.us-east-1.amazonaws.com/Produccion';
const DEFAULT_HEADER_SECURITY = '53Bw898tB4U2CkgQb3x2d9NWRf8d92';
const COGNITO_ENDPOINT = 'https://cognito-idp.us-east-1.amazonaws.com/';
const COGNITO_CLIENT_ID = 'mbl64q8rv1tm75fuktqrg9ia7';
const AUTH_BLOCK_MS = 6 * 3600 * 1000;

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});

const responder = (cuerpo: unknown, status = 200) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

// ---------------------------------------------------------------- utilidades
const norm = (s: unknown) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/\s+/g, ' ').trim();
const clave = (s: unknown) => norm(s).replace(/[^a-z0-9]+/g, ' ').trim();
const digitos = (s: unknown) => String(s ?? '').replace(/\.0+$/, '').replace(/\D/g, '').slice(-10);

function hoyBogota(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());
}

function decodificarJwt(token: string): Record<string, unknown> | null {
  try {
    const partes = String(token || '').trim().split('.');
    if (partes.length !== 3) return null;
    const b64 = partes[1].replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((partes[1].length + 3) % 4);
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

function minutosRestantesJwt(token: string): number | null {
  const payload = decodificarJwt(token);
  const exp = Number(payload?.exp || 0);
  if (!exp) return null;
  return Math.round((exp - Math.floor(Date.now() / 1000)) / 60);
}

function tokenExpirado(token: string, margenMin = 60): boolean {
  const min = minutosRestantesJwt(token);
  return min === null || min < margenMin;
}

const esFalloAuth = (msg: string) =>
  /NotAuthorizedException|Password attempts exceeded|Incorrect username or password|User does not exist|AccessDeniedException/i.test(msg);

interface AjustesLogiGho {
  token?: string;
  refresh_token?: string;
  username?: string;
  password?: string;
  headersecurity?: string;
  auth_blocked?: boolean;
  auth_error?: string | null;
  auth_blocked_at?: string | null;
  last_sync?: string | null;
  last_status?: string | null;
  last_version_key?: string | null;
  last_sync_date?: string | null;
}

function bloqueoActivo(cfg: AjustesLogiGho): boolean {
  if (!cfg.auth_blocked || !cfg.auth_blocked_at) return false;
  const ts = Date.parse(cfg.auth_blocked_at);
  return Number.isFinite(ts) && (Date.now() - ts) < AUTH_BLOCK_MS;
}

async function leerAjustes(): Promise<AjustesLogiGho> {
  const { data, error } = await db.rpc('logigho_leer_ajustes');
  if (error) throw new Error(`Falta ejecutar migración 007_logigho.sql (${error.message})`);
  return (data && typeof data === 'object' ? data : {}) as AjustesLogiGho;
}

async function guardarAjustes(patch: Partial<AjustesLogiGho>): Promise<AjustesLogiGho> {
  const actual = await leerAjustes();
  const siguiente: AjustesLogiGho = { ...actual, ...patch };
  const { error } = await db.rpc('logigho_guardar_ajustes', { datos: siguiente });
  if (error) throw new Error(`No pude guardar ajustes de LogiGho: ${error.message}`);

  const estadoTxt = siguiente.last_status || (siguiente.token ? 'Conectado' : 'Pendiente de conexión');
  await db.from('configuracion').upsert([
    { clave: 'logigho_estado', valor: estadoTxt },
    { clave: 'logigho_ultimo_sync', valor: siguiente.last_sync || '' },
  ]);
  return siguiente;
}

// ---------------------------------------------------------------- AWS Cognito
async function llamarCognito(authFlow: string, authParameters: Record<string, string>) {
  const resp = await fetch(COGNITO_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-amz-json-1.1',
      'X-Amz-Target': 'AWSCognitoIdentityProviderService.InitiateAuth',
    },
    body: JSON.stringify({
      AuthFlow: authFlow,
      ClientId: COGNITO_CLIENT_ID,
      AuthParameters: authParameters,
    }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.AuthenticationResult?.IdToken) {
    const msg = data.message || data.__type || `Error Cognito (${resp.status})`;
    throw new Error(msg);
  }
  return {
    token: String(data.AuthenticationResult.IdToken),
    refresh_token: data.AuthenticationResult.RefreshToken ? String(data.AuthenticationResult.RefreshToken) : undefined,
  };
}

async function renovarToken(forzar = false, permitirBloqueo = false): Promise<AjustesLogiGho> {
  let cfg = await leerAjustes();
  if (!forzar && cfg.token && !tokenExpirado(cfg.token, 60)) return cfg;
  if (!permitirBloqueo && bloqueoActivo(cfg)) {
    throw new Error(cfg.auth_error || 'LogiGho pausado por error de autenticación. Reconecta en Configuración.');
  }

  // 1. Intentar REFRESH_TOKEN_AUTH si hay refresh_token
  if (cfg.refresh_token) {
    try {
      const res = await llamarCognito('REFRESH_TOKEN_AUTH', { REFRESH_TOKEN: cfg.refresh_token });
      cfg = await guardarAjustes({
        token: res.token,
        refresh_token: res.refresh_token || cfg.refresh_token,
        auth_blocked: false,
        auth_error: null,
        auth_blocked_at: null,
        last_status: 'Token renovado automáticamente',
      });
      return cfg;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!cfg.username || !cfg.password) {
        if (esFalloAuth(msg)) {
          await guardarAjustes({ auth_blocked: true, auth_error: msg, auth_blocked_at: new Date().toISOString(), last_status: `Error: ${msg}` });
        }
      }
    }
  }

  // 2. Intentar USER_PASSWORD_AUTH si hay usuario y contraseña
  const user = String(cfg.username || '').trim();
  const pass = String(cfg.password || '').trim();
  if (user && pass) {
    try {
      const res = await llamarCognito('USER_PASSWORD_AUTH', { USERNAME: user, PASSWORD: pass });
      cfg = await guardarAjustes({
        token: res.token,
        refresh_token: res.refresh_token || cfg.refresh_token,
        auth_blocked: false,
        auth_error: null,
        auth_blocked_at: null,
        last_status: 'Conectado (Cognito)',
      });
      return cfg;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (esFalloAuth(msg)) {
        await guardarAjustes({ auth_blocked: true, auth_error: msg, auth_blocked_at: new Date().toISOString(), last_status: `Error: ${msg}` });
      }
      throw new Error(msg);
    }
  }

  // 3. Fallback: si solo pegaron JWT y todavía no vence del todo (> 0 min), usarlo
  if (!forzar && cfg.token && !tokenExpirado(cfg.token, 1)) return cfg;
  throw new Error('Token de LogiGho expirado o sin configurar. Pega un JWT nuevo o ingresa usuario/contraseña en Configuración.');
}

// ---------------------------------------------------------------- API LogiGho
async function gunzipBase64(b64: string): Promise<string> {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new TextDecoder().decode(await new Response(stream).arrayBuffer());
}

function headersLogiGho(cfg: AjustesLogiGho) {
  return {
    Accept: 'application/json, text/plain, */*',
    'Content-Type': 'application/json',
    headersecurity: cfg.headersecurity || DEFAULT_HEADER_SECURITY,
    Origin: 'https://logigho.com',
    Referer: 'https://logigho.com/',
    Token: cfg.token || '',
    token: cfg.token || '',
  };
}

async function pedirLogigho<T>(cfg: AjustesLogiGho, path: string, init: RequestInit): Promise<T> {
  const resp = await fetch(`${LOGIGHO_BASE}${path}`, {
    ...init,
    headers: { ...headersLogiGho(cfg), ...(init.headers || {}) },
  });
  const texto = await resp.text();
  if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${texto.slice(0, 200)}`);
  return JSON.parse(texto) as T;
}

async function conReintentoAuth<T>(cfgInicial: AjustesLogiGho, fn: (cfg: AjustesLogiGho) => Promise<T>): Promise<{ res: T; cfg: AjustesLogiGho }> {
  try {
    return { res: await fn(cfgInicial), cfg: cfgInicial };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/401|403|Token|expired/i.test(msg)) {
      const cfgNueva = await renovarToken(true, true);
      return { res: await fn(cfgNueva), cfg: cfgNueva };
    }
    throw e;
  }
}

async function listarReportes(cfg: AjustesLogiGho) {
  const data = await pedirLogigho<{ Resultado?: string }>(cfg, '/metodoGenerico?coleccion=ReportesAnalytics&page=1', { method: 'GET' });
  if (!data.Resultado) throw new Error('Respuesta de LogiGho sin campo Resultado');
  return JSON.parse(await gunzipBase64(data.Resultado)) as Array<Record<string, unknown>>;
}

async function descargarReporteHtml(cfg: AjustesLogiGho, bucket: string, key: string) {
  const data = await pedirLogigho<{ resultado?: string; Resultado?: string }>(cfg, '/getObject', {
    method: 'POST',
    body: JSON.stringify({ bucketName: bucket, objectName: key, boolCompress: 'false', boolBase64: 'false' }),
  });
  const b64 = data.resultado || data.Resultado;
  if (!b64 || typeof b64 !== 'string') throw new Error('Respuesta getObject sin datos comprimidos');
  return await gunzipBase64(b64);
}

function extraerDataHtml(html: string): { campos: string[]; filas: unknown[][] } {
  const m = html.match(/<script[^>]*id=["']DATA["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!m?.[1]) throw new Error('No se encontró <script id="DATA"> en el informe de LogiGho');
  const data = JSON.parse(m[1]);
  if (!Array.isArray(data.campos) || !Array.isArray(data.filas)) throw new Error('Estructura DATA inválida en informe');
  return data;
}

function versionActiva(reporte: Record<string, unknown> | undefined) {
  if (!reporte) return null;
  const versiones = (reporte.Versiones as Array<Record<string, unknown>>) || [];
  return versiones.find((v) => v.VersionId === reporte.VersionActiva) || versiones[versiones.length - 1] || null;
}

// ---------------------------------------------------------------- sincronización de HOY
async function sincronizarHoy(permitirBloqueo = false, forzar = false) {
  let cfg = await renovarToken(false, permitirBloqueo);
  const { res: reportes, cfg: cfg1 } = await conReintentoAuth(cfg, listarReportes);
  cfg = cfg1;

  const repHora = reportes.find((r) => r.Nombre === 'Seguimiento Efectividad Hora');
  const repTraf = reportes.find((r) => r.Nombre === 'Seguimiento Trafficker' || r.ReporteId === 'd80418f9-6fd7-4e90-943f-25b34c13b714');
  const vHora = versionActiva(repHora);
  const vTraf = versionActiva(repTraf);

  if (!vHora?.S3Bucket && !vTraf?.S3Bucket) {
    throw new Error('No se encontraron los reportes Seguimiento Efectividad Hora / Trafficker en LogiGho');
  }

  const hoy = hoyBogota();
  const claveVer = (v: Record<string, unknown> | null) =>
    v ? `${v.VersionId || ''}@${v.FechaSubida || ''}@${v.S3Key || ''}` : '-';
  const versionKey = `${claveVer(vHora)}|${claveVer(vTraf)}`;

  if (!forzar && cfg.last_version_key === versionKey && cfg.last_sync_date === hoy) {
    const [{ count }, { count: pendientesHist }] = await Promise.all([
      db.from('logigho_hoy').select('id', { count: 'exact', head: true }).eq('fecha', hoy),
      db.from('metricas_diarias').select('id', { count: 'exact', head: true }).lt('fecha', hoy).is('cantadas', null),
    ]);
    if (!pendientesHist) {
      return { ok: true, omitido: true, fecha: hoy, lineas: count || 0, historico_actualizadas: 0, actualizado_en: cfg.last_sync || new Date().toISOString() };
    }
  }

  let dataHora: { campos: string[]; filas: unknown[][] } | null = null;
  let dataTraf: { campos: string[]; filas: unknown[][] } | null = null;

  if (vHora?.S3Bucket && vHora?.S3Key) {
    const { res: html, cfg: c2 } = await conReintentoAuth(cfg, (c) => descargarReporteHtml(c, String(vHora.S3Bucket), String(vHora.S3Key)));
    cfg = c2;
    dataHora = extraerDataHtml(html);
  }
  if (vTraf?.S3Bucket && vTraf?.S3Key) {
    const { res: html, cfg: c3 } = await conReintentoAuth(cfg, (c) => descargarReporteHtml(c, String(vTraf.S3Bucket), String(vTraf.S3Key)));
    cfg = c3;
    dataTraf = extraerDataHtml(html);
  }

  const combinado = new Map<string, Record<string, unknown>>();
  const histTraf = new Map<string, Record<string, unknown>>();
  const histHora = new Map<string, number>();

  const asegurar = (key: string, base: Record<string, unknown>) => {
    const actual = combinado.get(key) || {
      fecha: hoy,
      clave_linea: key,
      linea: base.linea || key,
      numero: base.numero || null,
      grupo: base.grupo || null,
      coordinador: base.coordinador || null,
      trafiker: base.trafiker || null,
      producto: base.producto || null,
      bpo: base.bpo || null,
      cantadas: 0,
      cargadas: 0,
      entregas: 0,
      devoluciones: 0,
      pendientes: 0,
      valor_ventas: 0,
    };
    for (const k of ['linea', 'numero', 'grupo', 'coordinador', 'trafiker', 'producto', 'bpo']) {
      if (!actual[k] && base[k]) actual[k] = base[k];
    }
    combinado.set(key, actual);
    return actual;
  };

  if (dataTraf) {
    const ix = Object.fromEntries(dataTraf.campos.map((c, i) => [c, i]));
    for (const r of dataTraf.filas) {
      const f = String(r[ix.fecha] || '').slice(0, 10);
      if (!f) continue;
      const numero = digitos(r[ix.numero]);
      const linea = String(r[ix.linea] || r[ix.tienda] || '').trim();
      const key = numero || clave(linea);
      if (!key) continue;

      if (f === hoy) {
        const m = asegurar(key, {
          linea: linea || numero,
          numero: numero || null,
          grupo: r[ix.tienda] || null,
          coordinador: r[ix.coordinador] || null,
          trafiker: r[ix.trafiker] || null,
          producto: r[ix.producto] || null,
          bpo: r[ix.bpo] || null,
        });
        m.cargadas = Number(m.cargadas || 0) + (Number(r[ix.cargadas]) || 0);
        m.cantadas = Number(m.cantadas || 0) + (Number(r[ix.cantadas]) || 0);
        m.entregas = Number(m.entregas || 0) + (Number(r[ix.entregas]) || 0);
        m.devoluciones = Number(m.devoluciones || 0) + (Number(r[ix.devoluciones]) || 0);
        m.pendientes = Number(m.pendientes || 0) + (Number(r[ix.pendientes]) || 0);
        m.valor_ventas = Number(m.valor_ventas || 0) + (Number(r[ix.valor_ventas]) || 0);
      } else if (f < hoy) {
        const hk = `${f}|${key}`;
        const h = histTraf.get(hk) || {
          fecha: f, numero: numero || null, linea: linea || numero,
          cantadas: 0, cargadas: 0, entregas: 0, devoluciones: 0, pendientes: 0, valor_ventas: 0,
        };
        h.cargadas = Number(h.cargadas) + (Number(r[ix.cargadas]) || 0);
        h.cantadas = Number(h.cantadas) + (Number(r[ix.cantadas]) || 0);
        h.entregas = Number(h.entregas) + (Number(r[ix.entregas]) || 0);
        h.devoluciones = Number(h.devoluciones) + (Number(r[ix.devoluciones]) || 0);
        h.pendientes = Number(h.pendientes) + (Number(r[ix.pendientes]) || 0);
        h.valor_ventas = Number(h.valor_ventas) + (Number(r[ix.valor_ventas]) || 0);
        histTraf.set(hk, h);
      }
    }
  }

  if (dataHora) {
    const ix = Object.fromEntries(dataHora.campos.map((c, i) => [c, i]));
    const porLineaHora = new Map<string, { cantadas: number; base: Record<string, unknown> }>();
    for (const r of dataHora.filas) {
      const f = String(r[ix.fecha] || '').slice(0, 10);
      if (!f) continue;
      const numero = digitos(r[ix.numero]);
      const linea = String(r[ix.linea] || r[ix.tienda] || '').trim();
      const key = numero || clave(linea);
      if (!key) continue;

      if (f === hoy) {
        const cur = porLineaHora.get(key) || {
          cantadas: 0,
          base: {
            linea: linea || numero,
            numero: numero || null,
            grupo: r[ix.tienda] || null,
            coordinador: r[ix.coordinador] || null,
            trafiker: r[ix.trafiker] || null,
            producto: r[ix.producto] || null,
            bpo: r[ix.bpo] || null,
          },
        };
        cur.cantadas += Number(r[ix.cantadas]) || 0;
        porLineaHora.set(key, cur);
      } else if (f < hoy) {
        const hk = `${f}|${key}`;
        histHora.set(hk, (histHora.get(hk) || 0) + (Number(r[ix.cantadas]) || 0));
      }
    }
    for (const [key, h] of porLineaHora.entries()) {
      const m = asegurar(key, h.base);
      if (h.cantadas > 0) m.cantadas = h.cantadas;
    }
  }

  // Emparejar con tiendas existentes en Bitácora (sin crear nuevas)
  const { data: tiendas } = await db.from('tiendas').select('id, nombre, codigo, alias');
  const porNumero = new Map<string, number>();
  const porNombre = new Map<string, number>();
  for (const t of tiendas || []) {
    if (t.codigo) {
      const d = digitos(t.codigo);
      if (d) porNumero.set(d, t.id);
    }
    porNombre.set(clave(t.nombre), t.id);
    for (const a of String(t.alias || '').split(',')) {
      const ca = clave(a);
      if (ca) porNombre.set(ca, t.id);
    }
  }

  // Preservar gasto, mensajes y presupuesto de Pancake en logigho_hoy
  const { data: existentesHoy } = await db.from('logigho_hoy').select('clave_linea, gasto, mensajes, presupuesto').eq('fecha', hoy);
  const previoHoy = new Map((existentesHoy || []).map((x) => [x.clave_linea, x]));

  const ahoraIso = new Date().toISOString();
  const filas = [...combinado.values()].map((m) => {
    const num = m.numero ? String(m.numero) : '';
    const tiendaId = (num && porNumero.get(num)) || porNombre.get(clave(m.linea)) || null;
    const prev = previoHoy.get(String(m.clave_linea));
    return {
      ...m,
      tienda_id: tiendaId,
      gasto: prev ? Number(prev.gasto || 0) : 0,
      mensajes: prev ? Number(prev.mensajes || 0) : 0,
      presupuesto: prev?.presupuesto ?? null,
      cantadas: Math.round(Number(m.cantadas || 0)),
      cargadas: Math.round(Number(m.cargadas || 0)),
      entregas: Math.round(Number(m.entregas || 0)),
      devoluciones: Math.round(Number(m.devoluciones || 0)),
      pendientes: Math.round(Number(m.pendientes || 0)),
      valor_ventas: Math.round(Number(m.valor_ventas || 0) * 100) / 100,
      actualizado_en: ahoraIso,
    };
  });

  // Limpiar días anteriores en logigho_hoy y actualizar los de hoy
  await db.from('logigho_hoy').delete().neq('fecha', hoy);
  if (filas.length) {
    const { error } = await db.from('logigho_hoy').upsert(filas, { onConflict: 'fecha,clave_linea' });
    if (error) throw new Error(error.message);
  }

  // Enriquecer días pasados en metricas_diarias SOLO con ventas de LogiGho (sin tocar gasto/mensajes de Drive)
  const porTiendaFecha = new Map<string, { tienda_id: number; fecha: string; cantadas: number; cargadas: number; entregas: number; devoluciones: number; pendientes: number; valor_ventas: number }>();
  const todasClavesHist = new Set<string>([...histTraf.keys(), ...histHora.keys()]);
  for (const hk of todasClavesHist) {
    const sep = hk.indexOf('|');
    const fecha = hk.slice(0, sep);
    const key = hk.slice(sep + 1);
    const h = histTraf.get(hk);
    const num = h?.numero ? String(h.numero) : (/^\d{10}$/.test(key) ? key : '');
    const lineaTxt = h?.linea ? String(h.linea) : key;
    const tiendaId = (num && porNumero.get(num)) || porNombre.get(clave(lineaTxt)) || null;
    if (!tiendaId) continue;
    const k = `${tiendaId}|${fecha}`;
    const cur = porTiendaFecha.get(k) || {
      tienda_id: tiendaId, fecha,
      cantadas: 0, cargadas: 0, entregas: 0, devoluciones: 0, pendientes: 0, valor_ventas: 0,
    };
    const cantHora = histHora.get(hk) || 0;
    cur.cantadas += Math.max(Number(h?.cantadas || 0), cantHora);
    cur.cargadas += Number(h?.cargadas || 0);
    cur.entregas += Number(h?.entregas || 0);
    cur.devoluciones += Number(h?.devoluciones || 0);
    cur.pendientes += Number(h?.pendientes || 0);
    cur.valor_ventas += Number(h?.valor_ventas || 0);
    porTiendaFecha.set(k, cur);
  }

  let histActualizadas = 0;
  const fechasHist = [...new Set([...porTiendaFecha.values()].map((x) => x.fecha))].sort();
  if (fechasHist.length) {
    const existentes: Array<Record<string, unknown>> = [];
    for (let desde = 0; ; desde += 1000) {
      const { data: lote, error: errSel } = await db
        .from('metricas_diarias')
        .select('id, tienda_id, fecha, ventas, monto_ventas, cantadas, cargadas, entregas, devoluciones, pendientes')
        .gte('fecha', fechasHist[0])
        .lte('fecha', fechasHist[fechasHist.length - 1])
        .order('fecha', { ascending: false })
        .order('id')
        .range(desde, desde + 999);
      if (errSel) throw new Error(errSel.message);
      if (!lote?.length) break;
      existentes.push(...lote);
      if (lote.length < 1000) break;
    }

    const cambios: Array<Promise<unknown>> = [];
    for (const row of existentes) {
      // Cualquier día pasado que ya tenga ventas de LogiGho guardadas se ignora para siempre
      if (!forzar && row.cantadas != null) continue;
      const l = porTiendaFecha.get(`${row.tienda_id}|${row.fecha}`);
      if (!l) continue;
      const cantadas = Math.round(l.cantadas);
      const cargadas = Math.round(l.cargadas);
      const entregas = Math.round(l.entregas);
      const devoluciones = Math.round(l.devoluciones);
      const pendientes = Math.round(l.pendientes);
      const ventas = cargadas > 0 ? cargadas : cantadas;
      const monto_ventas = l.valor_ventas > 0 ? Math.round(l.valor_ventas * 100) / 100 : row.monto_ventas;

      const cambio = row.cantadas !== cantadas || row.cargadas !== cargadas || row.ventas !== ventas ||
        row.entregas !== entregas || row.devoluciones !== devoluciones || row.pendientes !== pendientes ||
        Number(row.monto_ventas || 0) !== Number(monto_ventas || 0);
      if (!cambio) continue;

      histActualizadas++;
      cambios.push(
        db.from('metricas_diarias').update({
          cantadas, cargadas, ventas, monto_ventas, entregas, devoluciones, pendientes,
        }).eq('id', row.id),
      );
    }
    for (let i = 0; i < cambios.length; i += 20) {
      await Promise.all(cambios.slice(i, i + 20));
    }
  }

  await guardarAjustes({
    last_sync: ahoraIso,
    last_status: `OK · ${filas.length} hoy · ${histActualizadas} días ant.`,
    last_version_key: versionKey,
    last_sync_date: hoy,
  });
  return { ok: true, fecha: hoy, lineas: filas.length, historico_actualizadas: histActualizadas, actualizado_en: ahoraIso };
}

async function obtenerEstado() {
  const cfg = await leerAjustes();
  const payload = cfg.token ? decodificarJwt(cfg.token) : null;
  const minRestantes = cfg.token ? minutosRestantesJwt(cfg.token) : null;
  return {
    conectado: Boolean(cfg.token || (cfg.username && cfg.password) || cfg.refresh_token),
    token_configurado: Boolean(cfg.token && cfg.token.length > 40),
    refresh_configurado: Boolean(cfg.refresh_token),
    usuario_configurado: Boolean(cfg.username),
    username: cfg.username || (payload?.email as string) || (payload?.['cognito:username'] as string) || '',
    minutos_restantes: minRestantes,
    expira_en: payload?.exp ? new Date(Number(payload.exp) * 1000).toISOString() : null,
    auth_blocked: bloqueoActivo(cfg),
    auth_error: cfg.auth_error || null,
    last_sync: cfg.last_sync || null,
    last_status: cfg.last_status || 'Pendiente de conexión',
  };
}

// ---------------------------------------------------------------- entrada
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const body = await req.json().catch(() => ({}));
    const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    if (!token) return responder({ error: 'No autorizado' }, 401);

    if (body.accion === 'cron') {
      const { data: valido } = await db.rpc('token_cron_valido', { t: token });
      if (!valido) return responder({ error: 'No autorizado' }, 401);
      const { data: auto } = await db.from('configuracion').select('valor').eq('clave', 'logigho_auto').maybeSingle();
      if (auto?.valor === '0') return responder({ omitido: 'sincronización automática de LogiGho apagada' });
      return responder(await sincronizarHoy(false));
    }

    const { data: usuario, error } = await db.auth.getUser(token);
    if (error || !usuario?.user) return responder({ error: 'Inicia sesión de nuevo' }, 401);

    if (body.accion === 'estado') return responder(await obtenerEstado());

    if (body.accion === 'conectar') {
      const patch: Partial<AjustesLogiGho> = { auth_blocked: false, auth_error: null, auth_blocked_at: null };
      if (typeof body.token === 'string' && body.token.trim()) patch.token = body.token.trim().replace(/^Bearer\s+/i, '');
      if (typeof body.refresh_token === 'string' && body.refresh_token.trim()) patch.refresh_token = body.refresh_token.trim();
      if (typeof body.username === 'string') patch.username = body.username.trim();
      if (typeof body.password === 'string' && body.password.trim()) patch.password = body.password.trim();
      if (typeof body.headersecurity === 'string' && body.headersecurity.trim()) patch.headersecurity = body.headersecurity.trim();

      if (patch.token && !decodificarJwt(patch.token)) {
        return responder({ error: 'El token pegado no tiene formato JWT válido (header.payload.signature)' }, 400);
      }

      await guardarAjustes({ ...patch, last_status: 'Credenciales guardadas' });

      // Si hay usuario+contraseña o refresh_token, validar/renovar de una vez contra Cognito
      const cfgActual = await leerAjustes();
      if ((cfgActual.username && cfgActual.password) || cfgActual.refresh_token) {
        await renovarToken(!cfgActual.token || Boolean(patch.password), true);
      }

      const syncRes = body.sincronizar ? await sincronizarHoy(true) : null;
      return responder({ ok: true, estado: await obtenerEstado(), sync: syncRes });
    }

    if (body.accion === 'sync') {
      return responder(await sincronizarHoy(true, Boolean(body.forzar)));
    }

    return responder({ error: 'Acción desconocida' }, 400);
  } catch (e) {
    return responder({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
