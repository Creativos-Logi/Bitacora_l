// Lectura de una carpeta de Google Drive con una "cuenta de servicio" (solo lectura).
// Cada archivo nuevo o modificado se lee, se interpreta y se carga a metricas_diarias.
import { createSign } from 'node:crypto';
import { db, getConfig, registrar, transaccion } from './db.js';
import { leerCsv, leerXlsx, fechaDeSerieExcel } from './archivos.js';
import { guardarMetrica } from './integraciones.js';
import { parsearFecha, parsearNumero, sumarDias } from './util.js';

const API = 'https://www.googleapis.com/drive/v3';
const SHEET = 'application/vnd.google-apps.spreadsheet';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

// ---------------------------------------------------------------- autenticación
let tokenCache = { valor: null, vence: 0, email: null };

export function credenciales(cfg = getConfig()) {
  if (!cfg.drive_credenciales) throw new Error('Falta el JSON de la cuenta de servicio de Google');
  let c;
  try { c = JSON.parse(cfg.drive_credenciales); } catch { throw new Error('El JSON de la cuenta de servicio no es válido'); }
  if (!c.client_email || !c.private_key) throw new Error('El JSON no tiene client_email / private_key');
  return c;
}

async function token(cfg) {
  const c = credenciales(cfg);
  if (tokenCache.valor && tokenCache.email === c.client_email && Date.now() < tokenCache.vence - 60e3) return tokenCache.valor;
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const ahora = Math.floor(Date.now() / 1000);
  const cuerpo = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
    iss: c.client_email, scope: 'https://www.googleapis.com/auth/drive.readonly',
    aud: 'https://oauth2.googleapis.com/token', iat: ahora, exp: ahora + 3600,
  })}`;
  const firma = createSign('RSA-SHA256').update(cuerpo).sign(c.private_key, 'base64url');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${cuerpo}.${firma}` }),
    signal: AbortSignal.timeout(20000),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(`Google rechazó la cuenta de servicio: ${j.error_description || j.error}`);
  tokenCache = { valor: j.access_token, vence: Date.now() + j.expires_in * 1000, email: c.client_email };
  return j.access_token;
}

async function drive(cfg, ruta, binario = false) {
  const res = await fetch(`${API}${ruta}`, {
    headers: { Authorization: `Bearer ${await token(cfg)}` },
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) {
    const t = await res.text();
    let msg = t.slice(0, 200);
    try { msg = JSON.parse(t).error.message; } catch { /* texto */ }
    if (res.status === 404) msg += ' (¿compartiste la carpeta con el correo de la cuenta de servicio?)';
    throw new Error(`Drive ${res.status}: ${msg}`);
  }
  return binario ? Buffer.from(await res.arrayBuffer()) : res.json();
}

export const idCarpeta = (txt = '') => txt.match(/folders\/([\w-]+)/)?.[1] || txt.match(/[?&]id=([\w-]+)/)?.[1] || txt.trim();

async function listar(cfg) {
  const carpeta = idCarpeta(cfg.drive_carpeta);
  if (!carpeta) throw new Error('Falta el enlace o ID de la carpeta de Drive');
  const archivos = [];
  let pagina = '';
  do {
    const q = encodeURIComponent(`'${carpeta}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'`);
    const j = await drive(cfg, `/files?q=${q}&fields=nextPageToken,files(id,name,mimeType,modifiedTime,size)&orderBy=modifiedTime desc&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true${pagina ? `&pageToken=${pagina}` : ''}`);
    archivos.push(...j.files);
    pagina = j.nextPageToken;
  } while (pagina && archivos.length < 2000);
  return archivos;
}

async function descargarFilas(cfg, archivo) {
  if (archivo.mimeType === SHEET) {
    return leerCsv((await drive(cfg, `/files/${archivo.id}/export?mimeType=text/csv`, true)).toString('utf8'));
  }
  const buf = await drive(cfg, `/files/${archivo.id}?alt=media&supportsAllDrives=true`, true);
  if (archivo.mimeType === XLSX || /\.xlsx$/i.test(archivo.name)) return leerXlsx(buf);
  if (/csv|text\/plain|tab-separated/.test(archivo.mimeType) || /\.(csv|tsv|txt)$/i.test(archivo.name)) return leerCsv(buf.toString('utf8'));
  return null; // tipo no soportado (pdf, imagen, .xls antiguo…)
}

// ---------------------------------------------------------------- interpretación
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

const SINONIMOS = {
  tienda: ['tienda', 'nombre de la tienda', 'nombre de la cuenta', 'cuenta publicitaria', 'cuenta', 'nombre de la pagina', 'pagina', 'marca', 'store', 'account name', 'nombre de la campana', 'campana', 'campaign name'],
  fecha: ['fecha', 'dia', 'inicio del informe', 'date', 'day', 'reporting starts'],
  gasto: ['gasto', 'importe gastado', 'inversion', 'amount spent', 'spend', 'costo total', 'valor gastado'],
  mensajes: ['mensajes', 'conversaciones con mensajes iniciadas', 'conversaciones', 'resultados', 'results', 'messaging conversations started', 'leads', 'chats'],
  ventas: ['ventas', 'pedidos', 'ordenes', 'compras', 'orders', 'sales'],
};

// Busca la fila de encabezados (entre las 10 primeras) y la columna de cada dato.
export function detectarColumnas(filas, cfg = {}) {
  const manual = { tienda: cfg.drive_col_tienda, fecha: cfg.drive_col_fecha, gasto: cfg.drive_col_gasto, mensajes: cfg.drive_col_mensajes, ventas: cfg.drive_col_ventas };
  let mejor = { fila: -1, cols: {}, puntaje: 0 };
  for (let i = 0; i < Math.min(10, filas.length); i++) {
    const enc = filas[i].map(norm);
    const cols = {};
    for (const [campo, lista] of Object.entries(SINONIMOS)) {
      if (manual[campo]) {
        const j = enc.indexOf(norm(manual[campo]));
        if (j >= 0) cols[campo] = j;
        continue;
      }
      // El primer sinónimo que aparezca al INICIO de un encabezado (ignora "costo por resultado", etc.)
      for (const s of lista) {
        const j = enc.findIndex((h, k) => h.startsWith(s) && !h.includes(' por ') && !Object.values(cols).includes(k));
        if (j >= 0) { cols[campo] = j; break; }
      }
    }
    const puntaje = Object.keys(cols).length + (cols.gasto !== undefined) + (cols.mensajes !== undefined);
    if (puntaje > mejor.puntaje) mejor = { fila: i, cols, puntaje };
  }
  return { filaEncabezado: mejor.fila, columnas: mejor.cols, encabezados: mejor.fila >= 0 ? filas[mejor.fila] : [] };
}

// Relaciona un texto (columna o nombre de archivo) con una tienda por nombre, código o alias.
function buscadorTiendas() {
  const tiendas = db.prepare('SELECT id, nombre, codigo, alias FROM tiendas').all();
  const claves = tiendas.flatMap((t) => [t.nombre, t.codigo, ...(t.alias || '').split(',')]
    .map(norm).filter(Boolean).map((k) => ({ k, id: t.id })))
    .sort((a, b) => b.k.length - a.k.length); // las claves más largas primero
  return (texto) => {
    const n = norm(texto);
    if (!n) return null;
    return (claves.find((c) => c.k === n) || claves.find((c) => n.includes(c.k)))?.id ?? null;
  };
}

function fechaDeArchivo(nombre) {
  const m = nombre.match(/(\d{4}-\d{2}-\d{2})|(\d{1,2}[-_.]\d{1,2}[-_.]\d{4})/);
  return m ? parsearFecha((m[1] || m[2]).replace(/[_.]/g, '-')) : null;
}

export function interpretar(filas, archivo, cfg, tiendaDe = buscadorTiendas()) {
  const { filaEncabezado, columnas: c } = detectarColumnas(filas, cfg);
  if (filaEncabezado < 0 || c.gasto === undefined) throw new Error('No encontré la columna de gasto');
  if (c.mensajes === undefined) throw new Error('No encontré la columna de mensajes/resultados');
  const dias = Number(cfg.drive_desfase ?? 1);
  const fechaRespaldo = fechaDeArchivo(archivo.name) ||
    sumarDias(new Date(archivo.modifiedTime).toLocaleDateString('sv-SE'), -dias);
  const tiendaArchivo = tiendaDe(archivo.name.replace(/\.[^.]+$/, ''));
  const acumulado = new Map();
  const sinTienda = new Set();
  for (const f of filas.slice(filaEncabezado + 1)) {
    const primera = norm(f[0]);
    if (!primera && f.every((x) => !String(x).trim())) continue;
    if (/^(total|resultados de|totales)/.test(primera)) continue;
    const textoTienda = c.tienda !== undefined ? f[c.tienda] : '';
    const tiendaId = (textoTienda && tiendaDe(textoTienda)) || tiendaArchivo;
    if (!tiendaId) { if (textoTienda) sinTienda.add(String(textoTienda)); continue; }
    const crudaFecha = c.fecha !== undefined ? f[c.fecha] : '';
    const fecha = fechaDeSerieExcel(crudaFecha) || parsearFecha(String(crudaFecha).slice(0, 10)) || fechaRespaldo;
    const k = `${tiendaId}|${fecha}`;
    const a = acumulado.get(k) || { tienda_id: tiendaId, fecha, gasto: 0, mensajes: 0, ventas: c.ventas !== undefined ? 0 : undefined };
    a.gasto += parsearNumero(f[c.gasto]) || 0;
    a.mensajes += parsearNumero(f[c.mensajes]) || 0;
    if (c.ventas !== undefined) a.ventas += parsearNumero(f[c.ventas]) || 0;
    acumulado.set(k, a);
  }
  return { metricas: [...acumulado.values()], sinTienda: [...sinTienda], columnas: c };
}

// ---------------------------------------------------------------- sincronización
export const driveConfigurado = (cfg = getConfig()) => Boolean(cfg.drive_credenciales && cfg.drive_carpeta);

export async function sincronizarDrive({ forzar = false } = {}) {
  const cfg = getConfig();
  const archivos = await listar(cfg);
  const tiendaDe = buscadorTiendas();
  const vistos = new Map(db.prepare('SELECT id, modificado FROM archivos_drive').all().map((a) => [a.id, a.modificado]));
  const res = { revisados: archivos.length, procesados: [], omitidos: 0, errores: [], sinTienda: new Set() };
  const guardar = db.prepare(`INSERT INTO archivos_drive (id, nombre, modificado, estado, filas, detalle)
    VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET nombre=excluded.nombre, modificado=excluded.modificado,
    estado=excluded.estado, filas=excluded.filas, detalle=excluded.detalle, procesado_en=datetime('now','localtime')`);
  // Del más viejo al más nuevo: si un día se repite, gana el archivo más reciente.
  for (const a of [...archivos].reverse()) {
    if (!forzar && vistos.get(a.id) === a.modifiedTime) { res.omitidos++; continue; }
    try {
      const filas = await descargarFilas(cfg, a);
      if (!filas) { guardar.run(a.id, a.name, a.modifiedTime, 'ignorado', 0, `Tipo no soportado: ${a.mimeType}`); continue; }
      const { metricas, sinTienda } = interpretar(filas, a, cfg, tiendaDe);
      sinTienda.forEach((s) => res.sinTienda.add(s));
      transaccion(() => {
        for (const m of metricas) guardarMetrica(m, 'drive');
        guardar.run(a.id, a.name, a.modifiedTime, 'ok', metricas.length, sinTienda.length ? `Sin tienda: ${sinTienda.join(', ')}` : null);
      });
      registrar('sync', 'drive', { datos: { archivo: a.name, filas: metricas.length, sinTienda } });
      res.procesados.push({ archivo: a.name, filas: metricas.length, fechas: [...new Set(metricas.map((m) => m.fecha))].sort() });
    } catch (e) {
      guardar.run(a.id, a.name, a.modifiedTime, 'error', 0, e.message);
      res.errores.push(`${a.name}: ${e.message}`);
    }
  }
  return { ...res, sinTienda: [...res.sinTienda] };
}

// Vista previa sin guardar nada: qué archivos hay y cómo se leería el más reciente.
export async function probarDrive() {
  const cfg = getConfig();
  const c = credenciales(cfg);
  const archivos = await listar(cfg);
  const salida = { cuenta: c.client_email, archivos: archivos.slice(0, 15).map((a) => ({ nombre: a.name, tipo: a.mimeType, modificado: a.modifiedTime })), total: archivos.length };
  const primero = archivos.find((a) => a.mimeType === SHEET || /\.(xlsx|csv|tsv|txt)$/i.test(a.name));
  if (primero) {
    try {
      const filas = await descargarFilas(cfg, primero);
      const det = detectarColumnas(filas, cfg);
      const r = interpretar(filas, primero, cfg);
      salida.muestra = {
        archivo: primero.name, primerasFilas: filas.slice(0, 6), encabezados: det.encabezados,
        columnas: Object.fromEntries(Object.entries(det.columnas).map(([k, i]) => [k, det.encabezados[i]])),
        resultado: r.metricas.slice(0, 20), sinTienda: r.sinTienda,
      };
    } catch (e) { salida.muestra = { archivo: primero.name, error: e.message }; }
  }
  return salida;
}
