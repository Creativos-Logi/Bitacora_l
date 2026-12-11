// =====================================================================
// Edge Function "drive-sync": lee la carpeta de Google Drive y carga
// gasto/mensajes por tienda y día en la tabla metricas_diarias.
//
// Secretos necesarios (Supabase → Edge Functions → Secrets):
//   GOOGLE_SERVICE_ACCOUNT = contenido completo del JSON de la cuenta de servicio
// (SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY los pone Supabase automáticamente)
//
// Acciones (body JSON): { accion: 'probar' | 'sync' | 'cron', forzar?: boolean }
// =====================================================================
import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const DRIVE = 'https://www.googleapis.com/drive/v3';
const SHEET = 'application/vnd.google-apps.spreadsheet';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MAX_ARCHIVOS = 40; // por ejecución (límite de tiempo de la función)

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});

const responder = (cuerpo: unknown, status = 200) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

// ---------------------------------------------------------------- utilidades
type Fila = (string | number)[];

const norm = (s: unknown) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/\s+/g, ' ').trim();

function sumarDias(fecha: string, n: number) {
  const [a, m, d] = fecha.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d + n)).toISOString().slice(0, 10);
}

function parsearFecha(txt: unknown): string | null {
  if (txt === null || txt === undefined || txt === '') return null;
  const s = String(txt).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
  if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return null;
}

function parsearNumero(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return v;
  let s = String(v).replace(/[^\d.,-]/g, '');
  if (!s) return null;
  const p = s.lastIndexOf('.');
  const c = s.lastIndexOf(',');
  if (p >= 0 && c >= 0) {
    const dec = p > c ? '.' : ',';
    s = s.split(dec === '.' ? ',' : '.').join('').replace(dec, '.');
  } else if (c >= 0) {
    s = /^-?\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.');
  } else if (p >= 0 && /^-?\d{1,3}(\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, '');
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

const fechaDeSerieExcel = (n: unknown) =>
  typeof n === 'number' && n > 20000 && n < 80000
    ? new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 864e5).toISOString().slice(0, 10)
    : null;

// ---------------------------------------------------------------- lectores CSV / XLSX
function leerCsv(texto: string): Fila[] {
  texto = texto.replace(/^﻿/, '');
  const primera = texto.split(/\r?\n/, 1)[0] || '';
  const sep = ['\t', ';', ','].map((s) => [s, primera.split(s).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const filas: Fila[] = [];
  let fila: string[] = [];
  let celda = '';
  let comillas = false;
  for (let i = 0; i < texto.length; i++) {
    const ch = texto[i];
    if (comillas) {
      if (ch === '"' && texto[i + 1] === '"') { celda += '"'; i++; }
      else if (ch === '"') comillas = false;
      else celda += ch;
    } else if (ch === '"') comillas = true;
    else if (ch === sep) { fila.push(celda); celda = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && texto[i + 1] === '\n') i++;
      fila.push(celda); filas.push(fila); fila = []; celda = '';
    } else celda += ch;
  }
  if (celda || fila.length) { fila.push(celda); filas.push(fila); }
  return filas.filter((f) => f.some((x) => String(x).trim()));
}

async function inflar(datos: Uint8Array) {
  const flujo = new Blob([datos]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(flujo).arrayBuffer());
}

async function descomprimirZip(buf: Uint8Array) {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('El archivo no es un Excel (.xlsx) válido');
  const total = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  const archivos = new Map<string, () => Promise<string>>();
  for (let n = 0; n < total; n++) {
    if (v.getUint32(p, true) !== 0x02014b50) break;
    const metodo = v.getUint16(p + 10, true);
    const tam = v.getUint32(p + 20, true);
    const ln = v.getUint16(p + 28, true);
    const le = v.getUint16(p + 30, true);
    const lc = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const nombre = dec.decode(buf.subarray(p + 46, p + 46 + ln));
    archivos.set(nombre, async () => {
      const ini = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
      const datos = buf.subarray(ini, ini + tam);
      return dec.decode(metodo === 8 ? await inflar(datos) : datos);
    });
    p += 46 + ln + le + lc;
  }
  return archivos;
}

const entidades = (s: string) => s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[\da-f]+);/gi, (_, e: string) =>
  ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" } as Record<string, string>)[e.toLowerCase()] ??
  String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))));
const textoDe = (xml: string) => entidades([...xml.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(''));
const colIndice = (ref: string) => [...ref].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

async function leerXlsx(buf: Uint8Array): Promise<Fila[]> {
  const zip = await descomprimirZip(buf);
  const compartidos = zip.has('xl/sharedStrings.xml')
    ? [...(await zip.get('xl/sharedStrings.xml')!()).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textoDe(m[1]))
    : [];
  let ruta = 'xl/worksheets/sheet1.xml';
  try {
    const libro = await zip.get('xl/workbook.xml')!();
    const rid = libro.match(/<sheet\b[^>]*r:id="([^"]+)"/)?.[1];
    const rels = await zip.get('xl/_rels/workbook.xml.rels')!();
    const destino = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0])
      .find((r) => r.includes(`Id="${rid}"`))?.match(/Target="([^"]+)"/)?.[1];
    if (destino) ruta = destino.startsWith('/') ? destino.slice(1) : `xl/${destino}`;
  } catch { /* usar sheet1 */ }
  if (!zip.has(ruta)) ruta = [...zip.keys()].find((k) => k.startsWith('xl/worksheets/sheet'))!;
  const xml = await zip.get(ruta)!();
  const filas: Fila[] = [];
  for (const [, contenido] of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const fila: (string | number)[] = [];
    for (const m of contenido.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = m[1];
      const cuerpo = m[2] || '';
      const ref = attrs.match(/\br="([A-Z]+)\d+"/)?.[1];
      const tipo = attrs.match(/\bt="(\w+)"/)?.[1];
      const val = cuerpo.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      let valor: string | number = '';
      if (tipo === 's') valor = compartidos[Number(val)] ?? '';
      else if (tipo === 'inlineStr') valor = textoDe(cuerpo);
      else if (val !== undefined) valor = tipo === 'str' ? entidades(val) : tipo === 'b' ? val : Number(val);
      fila[ref ? colIndice(ref) : fila.length] = valor;
    }
    filas.push(Array.from(fila, (x) => x ?? ''));
  }
  return filas.filter((f) => f.some((x) => String(x).trim()));
}

// ---------------------------------------------------------------- Google Drive
function credenciales() {
  const txt = Deno.env.get('GOOGLE_SERVICE_ACCOUNT');
  if (!txt) throw new Error('Falta el secreto GOOGLE_SERVICE_ACCOUNT en Supabase (Edge Functions → Secrets)');
  try {
    const c = JSON.parse(txt);
    if (!c.client_email || !c.private_key) throw 0;
    return c as { client_email: string; private_key: string };
  } catch {
    throw new Error('GOOGLE_SERVICE_ACCOUNT no es un JSON de cuenta de servicio válido');
  }
}

let tokenCache = { valor: '', vence: 0 };
async function tokenGoogle() {
  if (tokenCache.valor && Date.now() < tokenCache.vence - 60e3) return tokenCache.valor;
  const c = credenciales();
  const b64 = (x: Uint8Array | string) => btoa(typeof x === 'string' ? unescape(encodeURIComponent(x)) : String.fromCharCode(...x))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const ahora = Math.floor(Date.now() / 1000);
  const cuerpo = `${b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64(JSON.stringify({
    iss: c.client_email, scope: 'https://www.googleapis.com/auth/drive.readonly',
    aud: 'https://oauth2.googleapis.com/token', iat: ahora, exp: ahora + 3600,
  }))}`;
  const pem = c.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), (ch) => ch.charCodeAt(0));
  const llave = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const firma = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', llave, new TextEncoder().encode(cuerpo)));
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${cuerpo}.${b64(firma)}` }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(`Google rechazó la cuenta de servicio: ${j.error_description || j.error}`);
  tokenCache = { valor: j.access_token, vence: Date.now() + j.expires_in * 1000 };
  return j.access_token as string;
}

async function drive(ruta: string, binario = false) {
  const res = await fetch(`${DRIVE}${ruta}`, { headers: { Authorization: `Bearer ${await tokenGoogle()}` } });
  if (!res.ok) {
    const t = await res.text();
    let msg = t.slice(0, 200);
    try { msg = JSON.parse(t).error.message; } catch { /* texto */ }
    if (res.status === 404) msg += ' (¿compartiste la carpeta con el correo de la cuenta de servicio?)';
    throw new Error(`Drive ${res.status}: ${msg}`);
  }
  return binario ? new Uint8Array(await res.arrayBuffer()) : res.json();
}

const idCarpeta = (txt = '') => txt.match(/folders\/([\w-]+)/)?.[1] || txt.match(/[?&]id=([\w-]+)/)?.[1] || txt.trim();

type Archivo = { id: string; name: string; mimeType: string; modifiedTime: string };

async function listar(cfg: Record<string, string>): Promise<Archivo[]> {
  const carpeta = idCarpeta(cfg.drive_carpeta || '');
  if (!carpeta) throw new Error('Falta el enlace de la carpeta de Drive (Configuración)');
  const archivos: Archivo[] = [];
  let pagina = '';
  do {
    const q = encodeURIComponent(`'${carpeta}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'`);
    const j = await drive(`/files?q=${q}&fields=nextPageToken,files(id,name,mimeType,modifiedTime)&orderBy=modifiedTime desc&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true${pagina ? `&pageToken=${pagina}` : ''}`);
    archivos.push(...j.files);
    pagina = j.nextPageToken;
  } while (pagina && archivos.length < 2000);
  return archivos;
}

async function descargarFilas(a: Archivo): Promise<Fila[] | null> {
  if (a.mimeType === SHEET) return leerCsv(new TextDecoder().decode(await drive(`/files/${a.id}/export?mimeType=text/csv`, true)));
  const esXlsx = a.mimeType === XLSX || /\.xlsx$/i.test(a.name);
  const esCsv = /csv|text\/plain|tab-separated/.test(a.mimeType) || /\.(csv|tsv|txt)$/i.test(a.name);
  if (!esXlsx && !esCsv) return null;
  const buf = await drive(`/files/${a.id}?alt=media&supportsAllDrives=true`, true);
  return esXlsx ? leerXlsx(buf) : leerCsv(new TextDecoder().decode(buf));
}

// ---------------------------------------------------------------- interpretación
const SINONIMOS: Record<string, string[]> = {
  tienda: ['tienda', 'nombre de la tienda', 'nombre de la cuenta', 'cuenta publicitaria', 'cuenta', 'nombre de la pagina', 'pagina', 'marca', 'store', 'account name', 'nombre de la campana', 'campana', 'campaign name'],
  fecha: ['fecha', 'dia', 'inicio del informe', 'date', 'day', 'reporting starts'],
  gasto: ['gasto', 'importe gastado', 'inversion', 'amount spent', 'spend', 'costo total', 'valor gastado'],
  mensajes: ['mensajes', 'conversaciones con mensajes iniciadas', 'conversaciones', 'resultados', 'results', 'messaging conversations started', 'leads', 'chats'],
  ventas: ['ventas', 'pedidos', 'ordenes', 'compras', 'orders', 'sales'],
};

function detectarColumnas(filas: Fila[], cfg: Record<string, string>) {
  const manual: Record<string, string | undefined> = {
    tienda: cfg.drive_col_tienda, fecha: cfg.drive_col_fecha, gasto: cfg.drive_col_gasto,
    mensajes: cfg.drive_col_mensajes, ventas: cfg.drive_col_ventas,
  };
  let mejor = { fila: -1, cols: {} as Record<string, number>, puntaje: 0 };
  for (let i = 0; i < Math.min(10, filas.length); i++) {
    const enc = filas[i].map(norm);
    const cols: Record<string, number> = {};
    for (const [campo, lista] of Object.entries(SINONIMOS)) {
      if (manual[campo]) {
        const j = enc.indexOf(norm(manual[campo]));
        if (j >= 0) cols[campo] = j;
        continue;
      }
      for (const s of lista) {
        const j = enc.findIndex((h, k) => h.startsWith(s) && !h.includes(' por ') && !Object.values(cols).includes(k));
        if (j >= 0) { cols[campo] = j; break; }
      }
    }
    const puntaje = Object.keys(cols).length + (cols.gasto !== undefined ? 1 : 0) + (cols.mensajes !== undefined ? 1 : 0);
    if (puntaje > mejor.puntaje) mejor = { fila: i, cols, puntaje };
  }
  return { filaEncabezado: mejor.fila, columnas: mejor.cols, encabezados: mejor.fila >= 0 ? filas[mejor.fila] : [] };
}

async function buscadorTiendas() {
  const { data, error } = await db.from('tiendas').select('id, nombre, codigo, alias');
  if (error) throw error;
  const claves = data.flatMap((t) => [t.nombre, t.codigo, ...(t.alias || '').split(',')]
    .map(norm).filter(Boolean).map((k) => ({ k, id: t.id as number })))
    .sort((a, b) => b.k.length - a.k.length);
  return (texto: unknown) => {
    const n = norm(texto);
    if (!n) return null;
    return (claves.find((c) => c.k === n) || claves.find((c) => n.includes(c.k)))?.id ?? null;
  };
}

type Metrica = { tienda_id: number; fecha: string; gasto: number; mensajes: number; ventas?: number };

function interpretar(filas: Fila[], a: Archivo, cfg: Record<string, string>, tiendaDe: (t: unknown) => number | null) {
  const { filaEncabezado, columnas: c } = detectarColumnas(filas, cfg);
  if (filaEncabezado < 0 || c.gasto === undefined) throw new Error('No encontré la columna de gasto');
  if (c.mensajes === undefined) throw new Error('No encontré la columna de mensajes/resultados');
  const desfase = Number(cfg.drive_desfase ?? 1);
  const zona = cfg.zona_horaria || 'America/Bogota';
  const nombreFecha = a.name.match(/(\d{4}-\d{2}-\d{2})|(\d{1,2}[-_.]\d{1,2}[-_.]\d{4})/);
  const fechaRespaldo = (nombreFecha && parsearFecha((nombreFecha[1] || nombreFecha[2]).replace(/[_.]/g, '-'))) ||
    sumarDias(new Date(a.modifiedTime).toLocaleDateString('sv-SE', { timeZone: zona }), -desfase);
  const tiendaArchivo = tiendaDe(a.name.replace(/\.[^.]+$/, ''));
  const acumulado = new Map<string, Metrica>();
  const sinTienda = new Set<string>();
  for (const f of filas.slice(filaEncabezado + 1)) {
    const primera = norm(f[0]);
    if (/^(total|resultados de|totales)/.test(primera)) continue;
    const textoTienda = c.tienda !== undefined ? f[c.tienda] : '';
    const tiendaId = (textoTienda && tiendaDe(textoTienda)) || tiendaArchivo;
    if (!tiendaId) { if (textoTienda) sinTienda.add(String(textoTienda)); continue; }
    const cruda = c.fecha !== undefined ? f[c.fecha] : '';
    const fecha = fechaDeSerieExcel(cruda) || parsearFecha(String(cruda).slice(0, 10)) || fechaRespaldo;
    const k = `${tiendaId}|${fecha}`;
    const m = acumulado.get(k) || { tienda_id: tiendaId, fecha, gasto: 0, mensajes: 0, ...(c.ventas !== undefined ? { ventas: 0 } : {}) };
    m.gasto += parsearNumero(f[c.gasto]) || 0;
    m.mensajes += parsearNumero(f[c.mensajes]) || 0;
    if (c.ventas !== undefined) m.ventas = (m.ventas || 0) + (parsearNumero(f[c.ventas]) || 0);
    acumulado.set(k, m);
  }
  const metricas = [...acumulado.values()].map((m) => ({ ...m, gasto: Math.round(m.gasto * 100) / 100, mensajes: Math.round(m.mensajes) }));
  return { metricas, sinTienda: [...sinTienda] };
}

// ---------------------------------------------------------------- acciones
async function leerConfig() {
  const { data, error } = await db.from('configuracion').select('clave, valor');
  if (error) throw error;
  return Object.fromEntries(data.map((f) => [f.clave, f.valor ?? '']));
}

async function sincronizar(forzar: boolean) {
  const cfg = await leerConfig();
  const archivos = await listar(cfg);
  const tiendaDe = await buscadorTiendas();
  const { data: previos } = await db.from('archivos_drive').select('id, modificado');
  const vistos = new Map((previos || []).map((a) => [a.id, a.modificado]));
  const pendientes = [...archivos].reverse() // del más viejo al más nuevo: gana el más reciente
    .filter((a) => forzar || vistos.get(a.id) !== a.modifiedTime);
  const res = { revisados: archivos.length, procesados: [] as unknown[], omitidos: archivos.length - pendientes.length,
    pendientes: Math.max(0, pendientes.length - MAX_ARCHIVOS), errores: [] as string[], sinTienda: new Set<string>() };
  const marcar = (a: Archivo, estado: string, filas: number, detalle: string | null) =>
    db.from('archivos_drive').upsert({ id: a.id, nombre: a.name, modificado: a.modifiedTime, estado, filas, detalle, procesado_en: new Date().toISOString() });

  for (const a of pendientes.slice(0, MAX_ARCHIVOS)) {
    try {
      const filas = await descargarFilas(a);
      if (!filas) { await marcar(a, 'ignorado', 0, `Tipo no soportado: ${a.mimeType}`); continue; }
      const { metricas, sinTienda } = interpretar(filas, a, cfg, tiendaDe);
      sinTienda.forEach((s) => res.sinTienda.add(s));
      if (metricas.length) {
        const { error } = await db.from('metricas_diarias')
          .upsert(metricas.map((m) => ({ ...m, fuente: 'drive' })), { onConflict: 'tienda_id,fecha' });
        if (error) throw new Error(error.message);
      }
      await marcar(a, 'ok', metricas.length, sinTienda.length ? `Sin tienda: ${sinTienda.join(', ')}` : null);
      res.procesados.push({ archivo: a.name, filas: metricas.length, fechas: [...new Set(metricas.map((m) => m.fecha))].sort() });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await marcar(a, 'error', 0, msg);
      res.errores.push(`${a.name}: ${msg}`);
    }
  }
  await db.from('registro').insert({ entidad: 'sync', accion: 'drive', usuario: 'sistema',
    datos: JSON.stringify({ procesados: res.procesados.length, errores: res.errores.length, pendientes: res.pendientes }) });
  return { ...res, sinTienda: [...res.sinTienda] };
}

async function probar() {
  const cfg = await leerConfig();
  const c = credenciales();
  const archivos = await listar(cfg);
  const salida: Record<string, unknown> = {
    cuenta: c.client_email, total: archivos.length,
    archivos: archivos.slice(0, 15).map((a) => ({ nombre: a.name, tipo: a.mimeType, modificado: a.modifiedTime })),
  };
  const primero = archivos.find((a) => a.mimeType === SHEET || /\.(xlsx|csv|tsv|txt)$/i.test(a.name));
  if (primero) {
    try {
      const filas = (await descargarFilas(primero))!;
      const det = detectarColumnas(filas, cfg);
      const r = interpretar(filas, primero, cfg, await buscadorTiendas());
      salida.muestra = {
        archivo: primero.name, primerasFilas: filas.slice(0, 6), encabezados: det.encabezados,
        columnas: Object.fromEntries(Object.entries(det.columnas).map(([k, i]) => [k, det.encabezados[i]])),
        resultado: r.metricas.slice(0, 20), sinTienda: r.sinTienda,
      };
    } catch (e) {
      salida.muestra = { archivo: primero.name, error: e instanceof Error ? e.message : String(e) };
    }
  }
  return salida;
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
      const cfg = await leerConfig();
      if (cfg.drive_auto === '0' || !cfg.drive_carpeta) return responder({ omitido: 'lectura automática apagada o sin carpeta' });
      return responder(await sincronizar(false));
    }

    // Llamadas desde la página: requieren un usuario con sesión iniciada.
    const { data: usuario, error } = await db.auth.getUser(token);
    if (error || !usuario?.user) return responder({ error: 'Inicia sesión de nuevo' }, 401);

    if (body.accion === 'probar') return responder(await probar());
    if (body.accion === 'sync') return responder(await sincronizar(Boolean(body.forzar)));
    return responder({ error: 'Acción desconocida' }, 400);
  } catch (e) {
    return responder({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
