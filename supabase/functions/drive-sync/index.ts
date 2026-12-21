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

// Para comparar nombres: sin tildes, signos, caracteres invisibles ni espacios dobles.
const clave = (s: unknown) => norm(s).replace(/[^a-z0-9]+/g, ' ').trim();
// Para comparar números de línea: solo dígitos, últimos 10 (ignora +57, espacios, ".0").
const digitos = (s: unknown) => String(s ?? '').replace(/\.0+$/, '').replace(/\D/g, '').slice(-10);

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

type Archivo = { id: string; name: string; mimeType: string; modifiedTime: string; ruta?: string };
const CARPETA = 'application/vnd.google-apps.folder';

// Recorre la carpeta raíz y TODAS sus subcarpetas (meses, años…), hasta 6 niveles.
async function listar(cfg: Record<string, string>): Promise<Archivo[]> {
  const raiz = idCarpeta(cfg.drive_carpeta || '');
  if (!raiz) throw new Error('Falta el enlace de la carpeta de Drive (Configuración)');
  const archivos: Archivo[] = [];
  const cola = [{ id: raiz, ruta: '', nivel: 0 }];
  while (cola.length) {
    const carpeta = cola.shift()!;
    let pagina = '';
    do {
      const q = encodeURIComponent(`'${carpeta.id}' in parents and trashed = false`);
      const j = await drive(`/files?q=${q}&fields=nextPageToken,files(id,name,mimeType,modifiedTime)&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true${pagina ? `&pageToken=${pagina}` : ''}`);
      for (const f of j.files as Archivo[]) {
        if (f.mimeType === CARPETA) {
          if (carpeta.nivel < 6) cola.push({ id: f.id, ruta: `${carpeta.ruta}${f.name}/`, nivel: carpeta.nivel + 1 });
        } else archivos.push({ ...f, ruta: `${carpeta.ruta}${f.name}` });
      }
      pagina = j.nextPageToken;
    } while (pagina);
    if (archivos.length > 5000) break;
  }
  // Más reciente primero
  return archivos.sort((a, b) => (a.modifiedTime < b.modifiedTime ? 1 : -1));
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
// El orden importa: "linea" va antes que "tienda" para que, en el formato Trafficker,
// la línea sea la tienda de la bitácora y la columna "tienda" quede como grupo.
const SINONIMOS: Record<string, string[]> = {
  tienda: ['linea', 'nombre de la tienda', 'tienda', 'nombre de la cuenta', 'cuenta publicitaria', 'cuenta', 'nombre de la pagina', 'pagina', 'store', 'account name', 'nombre de la campana', 'campana', 'campaign name'],
  numero: ['numero', 'telefono', 'whatsapp', 'celular'],
  grupo: ['tienda', 'marca', 'grupo'],
  coordinador: ['coordinador'],
  trafiker: ['trafiker', 'trafficker', 'traffiker', 'trafiquer'],
  producto: ['producto'],
  bpo: ['bpo'],
  estado: ['estado'],
  fecha: ['fecha', 'dia', 'inicio del informe', 'date', 'day', 'reporting starts'],
  presupuesto: ['presupuesto', 'budget'],
  gasto: ['gasto', 'importe gastado', 'inversion', 'amount spent', 'spend', 'costo total', 'valor gastado'],
  mensajes: ['mensajes', 'conversaciones con mensajes iniciadas', 'conversaciones', 'resultados', 'results', 'messaging conversations started', 'leads', 'chats'],
  cantadas: ['cantadas'],
  cargadas: ['cargadas'],
  entregas: ['entregas', 'entrega'],
  devoluciones: ['devoluciones', 'devolucion'],
  pendientes: ['pendientes'],
  ventas: ['ventas', 'pedidos', 'ordenes', 'compras', 'orders', 'sales'],
};
const MANUAL: Record<string, string> = {
  tienda: 'drive_col_tienda', fecha: 'drive_col_fecha', gasto: 'drive_col_gasto', mensajes: 'drive_col_mensajes', ventas: 'drive_col_ventas',
};
const ATRIBUTOS = ['grupo', 'coordinador', 'trafiker', 'producto', 'bpo'] as const;
const CONTEOS = ['ventas', 'cantadas', 'cargadas', 'entregas', 'devoluciones', 'pendientes'] as const;

function detectarColumnas(filas: Fila[], cfg: Record<string, string>) {
  let mejor = { fila: -1, cols: {} as Record<string, number>, puntaje: 0 };
  for (let i = 0; i < Math.min(10, filas.length); i++) {
    const enc = filas[i].map(norm);
    const cols: Record<string, number> = {};
    for (const [campo, lista] of Object.entries(SINONIMOS)) {
      const manual = MANUAL[campo] && cfg[MANUAL[campo]];
      if (manual) {
        const j = enc.indexOf(norm(manual));
        if (j >= 0) cols[campo] = j;
        continue;
      }
      // Primer sinónimo que aparezca al INICIO de un encabezado libre (ignora "costo por resultado"…)
      for (const s of lista) {
        const j = enc.findIndex((h, k) => (h === s || h.startsWith(`${s} `) || h.startsWith(`${s}_`) || h.startsWith(`${s}(`) || h.startsWith(s))
          && !h.includes(' por ') && !Object.values(cols).includes(k));
        if (j >= 0) { cols[campo] = j; break; }
      }
    }
    const puntaje = Object.keys(cols).length + (cols.gasto !== undefined ? 2 : 0) + (cols.mensajes !== undefined ? 2 : 0);
    if (puntaje > mejor.puntaje) mejor = { fila: i, cols, puntaje };
  }
  return { filaEncabezado: mejor.fila, columnas: mejor.cols, encabezados: mejor.fila >= 0 ? filas[mejor.fila] : [] };
}

// Fecha en el nombre: Trafficker_10122026, 10-12-2026, 2026-12-10…
function fechaDeNombre(nombre: string): string | null {
  const m = nombre.match(/(\d{4}-\d{2}-\d{2})|(\d{1,2}[-_.]\d{1,2}[-_.]\d{4})/);
  if (m) return parsearFecha((m[1] || m[2]).replace(/[_.]/g, '-'));
  const p = nombre.match(/(?:^|\D)(\d{2})(\d{2})(\d{4})(?:\D|$)/); // DDMMAAAA pegado
  if (p && Number(p[2]) >= 1 && Number(p[2]) <= 12 && Number(p[1]) >= 1 && Number(p[1]) <= 31) return `${p[3]}-${p[2]}-${p[1]}`;
  return null;
}

type FilaDatos = {
  nombre: string; numero: string; fecha: string; estado: string;
  attrs: Record<string, string>; valores: Record<string, number | null>; pos: number;
};

// Convierte las filas del archivo en registros limpios (sin tocar la base de datos).
function extraer(filas: Fila[], a: Archivo, cfg: Record<string, string>) {
  const { filaEncabezado, columnas: c, encabezados } = detectarColumnas(filas, cfg);
  if (filaEncabezado < 0 || c.gasto === undefined) throw new Error('No encontré la columna de gasto');
  if (c.mensajes === undefined) throw new Error('No encontré la columna de mensajes/resultados');
  const zona = cfg.zona_horaria || 'America/Bogota';
  const fechaRespaldo = fechaDeNombre(a.name) ||
    sumarDias(new Date(a.modifiedTime).toLocaleDateString('sv-SE', { timeZone: zona }), -Number(cfg.drive_desfase ?? 1));
  const nombreArchivo = a.name.replace(/\.[^.]+$/, '');
  const salida: FilaDatos[] = [];
  const txt = (f: Fila, k: string) => (c[k] !== undefined ? String(f[c[k]] ?? '').trim() : '');
  for (const f of filas.slice(filaEncabezado + 1)) {
    const primera = norm(f[0]);
    if (/^(total|resultados de|totales)(\s|$)/.test(primera)) continue;
    const nombre = txt(f, 'tienda');
    let numero = txt(f, 'numero');
    if (/^\d+(\.0+)?$/.test(numero)) numero = numero.replace(/\.0+$/, '');
    if (!nombre && !numero) {
      // Fila sin línea (p. ej. la fila de totales del día): solo sirve si el archivo no trae columna de tienda
      if (c.tienda !== undefined || !f.some((x) => String(x).trim())) continue;
    }
    const cruda = c.fecha !== undefined ? f[c.fecha] : '';
    // Solo las columnas que EXISTEN en el archivo (así no se borran datos escritos a mano)
    const valores: Record<string, number | null> = { gasto: parsearNumero(f[c.gasto]), mensajes: parsearNumero(f[c.mensajes]) };
    for (const k of ['presupuesto', ...CONTEOS]) if (c[k] !== undefined) valores[k] = parsearNumero(f[c[k]]);
    if (!nombre && !numero && valores.gasto == null && valores.mensajes == null) continue;
    salida.push({
      nombre: nombre || (c.tienda === undefined ? nombreArchivo : numero), numero, estado: txt(f, 'estado').toUpperCase(),
      fecha: fechaDeSerieExcel(cruda) || parsearFecha(String(cruda).slice(0, 10)) || fechaRespaldo,
      attrs: Object.fromEntries(ATRIBUTOS.map((k) => [k, txt(f, k)]).filter(([, v]) => v)),
      valores, pos: salida.length + 1,
    });
  }
  return { registros: salida, columnas: Object.fromEntries(Object.entries(c).map(([k, i]) => [k, String(encabezados[i])])), conTienda: c.tienda !== undefined };
}

type Tienda = { id: number; nombre: string; codigo: string | null; alias: string | null; orden: number } & Record<string, unknown>;

// Mantiene en memoria las tiendas y las busca por número, nombre o alias.
class Tiendas {
  lista: Tienda[] = [];
  static async cargar() {
    const t = new Tiendas();
    const { data, error } = await db.from('tiendas').select('*').order('orden');
    if (error) throw error;
    t.lista = data as Tienda[];
    return t;
  }
  // Orden de búsqueda: número de línea → nombre exacto → alias. Nunca por "contiene":
  // así "TIENDA EL CAMPITO 2" jamás se suma a "TIENDA EL CAMPITO".
  buscarConMotivo(nombre: string, numero: string): { t: Tienda | null; motivo: string } {
    const d = digitos(numero);
    if (d) {
      const t = this.lista.find((x) => x.codigo && digitos(x.codigo) === d);
      if (t) return { t, motivo: 'número' };
    }
    const n = clave(nombre);
    if (!n) return { t: null, motivo: 'sin nombre' };
    // Si la fila trae número y la tienda ya tiene OTRO número, son líneas distintas
    const compatible = (t: Tienda) => !d || !t.codigo || digitos(t.codigo) === d;
    const porNombre = this.lista.find((t) => compatible(t) && clave(t.nombre) === n);
    if (porNombre) return { t: porNombre, motivo: 'nombre exacto' };
    const porAlias = this.lista.find((t) => compatible(t) && (t.alias || '').split(',').some((a) => clave(a) === n));
    if (porAlias) return { t: porAlias, motivo: 'alias' };
    return { t: null, motivo: 'no existe' };
  }
  buscar(nombre: string, numero: string): Tienda | null {
    return this.buscarConMotivo(nombre, numero).t;
  }
  // Crea las líneas que no existen y actualiza grupo/coordinador/etc. de las existentes.
  async asegurar(registros: FilaDatos[], crear: boolean) {
    let orden = Math.max(0, ...this.lista.map((t) => t.orden || 0));
    const nuevas: Record<string, unknown>[] = [];
    const vistos = new Set<string>();
    for (const r of registros) {
      const id = digitos(r.numero) || clave(r.nombre);
      if (vistos.has(id)) continue;
      vistos.add(id);
      const t = this.buscar(r.nombre, r.numero);
      const datos: Record<string, unknown> = { ...r.attrs, ...(r.estado ? { estado_linea: r.estado } : {}) };
      if (!t) {
        if (crear) nuevas.push({ nombre: r.nombre, codigo: r.numero || null, orden: ++orden, ...datos });
        continue;
      }
      if (r.numero && !t.codigo) datos.codigo = r.numero;
      const cambios = Object.fromEntries(Object.entries(datos).filter(([k, v]) => t[k] !== v));
      if (Object.keys(cambios).length) {
        const { error } = await db.from('tiendas').update(cambios).eq('id', t.id);
        if (!error) Object.assign(t, cambios);
      }
    }
    if (nuevas.length) {
      // Evita choque de nombre: si ya existe una tienda con ese nombre, agrega el número
      const usados = new Set(this.lista.map((t) => t.nombre.toLowerCase()));
      for (const n of nuevas) {
        if (usados.has(String(n.nombre).toLowerCase())) n.nombre = `${n.nombre} (${n.codigo || orden})`;
        usados.add(String(n.nombre).toLowerCase());
      }
      const { data, error } = await db.from('tiendas').insert(nuevas).select('*');
      if (error) throw new Error(`No pude crear tiendas: ${error.message}`);
      this.lista.push(...(data as Tienda[]));
    }
    return nuevas.map((n) => String(n.nombre));
  }
  // Deja las tiendas en el mismo orden que las filas del archivo; las que no están en él van al final.
  async ordenarComo(registros: FilaDatos[]) {
    const ids: number[] = [];
    for (const r of registros) {
      const t = this.buscar(r.nombre, r.numero);
      if (t && !ids.includes(t.id)) ids.push(t.id);
    }
    const resto = [...this.lista].filter((t) => !ids.includes(t.id)).sort((a, b) => (a.orden || 0) - (b.orden || 0)).map((t) => t.id);
    const todas = [...ids, ...resto];
    const cambian = todas.filter((id, i) => this.lista.find((t) => t.id === id)!.orden !== i + 1).length;
    if (!cambian) return 0;
    const { error } = await db.rpc('reordenar_tiendas', { ids: todas });
    if (error) throw new Error(`No pude reordenar tiendas: ${error.message}`);
    todas.forEach((id, i) => { this.lista.find((t) => t.id === id)!.orden = i + 1; });
    return cambian;
  }
}

// Agrupa por tienda y día (si una línea aparece en varias filas, se suman).
function agrupar(registros: FilaDatos[], tiendas: Tiendas) {
  const acumulado = new Map<string, Record<string, unknown>>();
  const sinTienda = new Set<string>();
  for (const r of registros) {
    const t = tiendas.buscar(r.nombre, r.numero);
    if (!t) { sinTienda.add(r.nombre || r.numero); continue; }
    const k = `${t.id}|${r.fecha}`;
    const m = acumulado.get(k) || { tienda_id: t.id, fecha: r.fecha };
    m.posicion = Math.min(Number(m.posicion ?? Infinity), r.pos);
    if (r.estado) m.estado_linea = m.estado_linea === 'ACTIVA' || /^ACTIV/.test(r.estado) ? 'ACTIVA' : r.estado;
    for (const [campo, v] of Object.entries(r.valores)) {
      if (v == null && m[campo] !== undefined) continue;
      m[campo] = v == null ? (m[campo] ?? null) : Number(m[campo] || 0) + v;
    }
    acumulado.set(k, m);
  }
  const metricas = [...acumulado.values()].map((m) => {
    const fila: Record<string, unknown> = { ...m, gasto: Math.round(Number(m.gasto || 0) * 100) / 100, mensajes: Math.round(Number(m.mensajes || 0)) };
    for (const k of CONTEOS) if (fila[k] != null) fila[k] = Math.round(Number(fila[k]));
    if (fila.presupuesto != null) fila.presupuesto = Math.round(Number(fila.presupuesto) * 100) / 100;
    return fila;
  });
  return { metricas, sinTienda: [...sinTienda] };
}

// ---------------------------------------------------------------- acciones
async function leerConfig() {
  const { data, error } = await db.from('configuracion').select('clave, valor');
  if (error) throw error;
  return Object.fromEntries(data.map((f) => [f.clave, f.valor ?? '']));
}

const esHoja = (a: Archivo) => a.mimeType === SHEET || a.mimeType === XLSX || /\.(xlsx|csv|tsv|txt)$/i.test(a.name);

// Fecha del día que cubre el archivo (la del nombre; si no tiene, la de modificación).
const fechaArchivo = (a: Archivo) => fechaDeNombre(a.name) || a.modifiedTime.slice(0, 10);

async function sincronizar(forzar: boolean, salto = 0) {
  const cfg = await leerConfig();
  // Del día más viejo al más nuevo (según el nombre): si un día se repite, gana el archivo más reciente.
  const archivos = (await listar(cfg)).filter(esHoja)
    .sort((a, b) => (fechaArchivo(a) < fechaArchivo(b) ? -1 : fechaArchivo(a) > fechaArchivo(b) ? 1 : a.modifiedTime < b.modifiedTime ? -1 : 1));
  const tiendas = await Tiendas.cargar();
  const { data: previos } = await db.from('archivos_drive').select('id, modificado');
  const vistos = new Map((previos || []).map((x) => [x.id, x.modificado]));
  const todos = archivos.filter((a) => forzar || vistos.get(a.id) !== a.modifiedTime);
  const pendientes = forzar ? todos.slice(salto) : todos;
  const lote = pendientes.slice(0, MAX_ARCHIVOS);
  const res = {
    revisados: archivos.length, procesados: [] as unknown[], omitidos: archivos.length - todos.length,
    pendientes: Math.max(0, pendientes.length - MAX_ARCHIVOS), siguiente: forzar && pendientes.length > MAX_ARCHIVOS ? salto + MAX_ARCHIVOS : null,
    errores: [] as string[], sinTienda: new Set<string>(), tiendasCreadas: [] as string[], reordenadas: 0,
  };
  const ultimo = archivos[archivos.length - 1];
  let registrosUltimo: FilaDatos[] | null = null;
  const marcar = (a: Archivo, estado: string, filas: number, detalle: string | null) =>
    db.from('archivos_drive').upsert({ id: a.id, nombre: a.ruta || a.name, modificado: a.modifiedTime, estado, filas, detalle, procesado_en: new Date().toISOString() });

  for (const a of lote) {
    try {
      const filas = await descargarFilas(a);
      if (!filas) { await marcar(a, 'ignorado', 0, `Tipo no soportado: ${a.mimeType}`); continue; }
      const { registros } = extraer(filas, a, cfg);
      if (a.id === ultimo.id) registrosUltimo = registros;
      res.tiendasCreadas.push(...await tiendas.asegurar(registros, cfg.drive_crear_tiendas !== '0'));
      const { metricas, sinTienda } = agrupar(registros, tiendas);
      sinTienda.forEach((s) => res.sinTienda.add(s));
      if (metricas.length) {
        let filasUpsert = metricas.map((m) => ({ ...m, fuente: 'drive' }));
        if (!forzar) {
          const fechasArch = [...new Set(filasUpsert.map((m) => String(m.fecha)))];
          const { data: prevs } = await db.from('metricas_diarias').select('tienda_id, fecha, gasto, mensajes').in('fecha', fechasArch);
          const prevMap = new Map((prevs || []).map((p) => [`${p.tienda_id}|${p.fecha}`, p]));
          filasUpsert = filasUpsert.map((m) => {
            const p = prevMap.get(`${m.tienda_id}|${m.fecha}`);
            if (p && Number(m.gasto || 0) === 0 && Number(m.mensajes || 0) === 0 && (Number(p.gasto || 0) > 0 || Number(p.mensajes || 0) > 0)) {
              return { ...m, gasto: p.gasto, mensajes: p.mensajes };
            }
            return m;
          });
        }
        const { error } = await db.from('metricas_diarias')
          .upsert(filasUpsert, { onConflict: 'tienda_id,fecha' });
        if (error) throw new Error(error.message);
      }
      await marcar(a, 'ok', metricas.length, sinTienda.length ? `Sin tienda: ${sinTienda.join(', ')}` : null);
      res.procesados.push({ archivo: a.ruta || a.name, filas: metricas.length, fechas: [...new Set(metricas.map((m) => m.fecha))].sort() });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await marcar(a, 'error', 0, msg);
      res.errores.push(`${a.ruta || a.name}: ${msg}`);
    }
  }
  // El orden de la bitácora copia el del archivo más reciente de Drive
  if (registrosUltimo && cfg.drive_orden !== '0') {
    try { res.reordenadas = await tiendas.ordenarComo(registrosUltimo); }
    catch (e) { res.errores.push(e instanceof Error ? e.message : String(e)); }
  }
  await db.from('registro').insert({ entidad: 'sync', accion: 'drive', usuario: 'sistema', datos: JSON.stringify({
    procesados: res.procesados.length, errores: res.errores.length, pendientes: res.pendientes, tiendas_creadas: res.tiendasCreadas.length }) });
  return { ...res, sinTienda: [...res.sinTienda] };
}

// Vista previa sin guardar nada: qué archivos hay y cómo se leería el más reciente.
async function probar() {
  const cfg = await leerConfig();
  const c = credenciales();
  const archivos = (await listar(cfg)).filter(esHoja)
    .sort((a, b) => (fechaArchivo(a) < fechaArchivo(b) ? 1 : fechaArchivo(a) > fechaArchivo(b) ? -1 : a.modifiedTime < b.modifiedTime ? 1 : -1));
  const salida: Record<string, unknown> = {
    cuenta: c.client_email, total: archivos.length,
    archivos: archivos.slice(0, 15).map((a) => ({ nombre: a.ruta || a.name, tipo: a.mimeType, modificado: a.modifiedTime })),
  };
  const primero = archivos[0];
  if (primero) {
    try {
      const filas = (await descargarFilas(primero))!;
      const { registros, columnas } = extraer(filas, primero, cfg);
      const tiendas = await Tiendas.cargar();
      const nuevas = new Set<string>();
      const resultado = registros.slice(0, 200).map((r) => {
        const { t, motivo } = tiendas.buscarConMotivo(r.nombre, r.numero);
        if (!t) nuevas.add(r.nombre);
        return { tienda: t?.nombre || r.nombre, archivo: r.nombre, nueva: !t, motivo, numero: r.numero, fecha: r.fecha, ...r.attrs, ...r.valores };
      });
      salida.muestra = {
        archivo: primero.ruta || primero.name, primerasFilas: filas.slice(0, 4), columnas,
        resultado, total: registros.length, nuevas: [...nuevas], creaTiendas: cfg.drive_crear_tiendas !== '0',
      };
    } catch (e) {
      salida.muestra = { archivo: primero.ruta || primero.name, error: e instanceof Error ? e.message : String(e) };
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
    if (body.accion === 'sync') return responder(await sincronizar(Boolean(body.forzar), Number(body.salto) || 0));
    return responder({ error: 'Acción desconocida' }, 400);
  } catch (e) {
    return responder({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
