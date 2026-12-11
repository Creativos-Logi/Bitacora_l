// Servidor web de la Bitácora. Sin dependencias: node server.js
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { timingSafeEqual } from 'node:crypto';
import { db, registrar, transaccion, getConfig, setConfig } from './src/db.js';
import { guardarMetrica, sincronizarDia } from './src/integraciones.js';
import { sumarDias, hoyLocal, parsearNumero, parsearFecha } from './src/util.js';
import { sincronizarDrive, probarDrive, driveConfigurado } from './src/drive.js';

const PUERTO = Number(process.env.PORT || 3000);
const CLAVE = process.env.BITACORA_CLAVE || ''; // si se define, la web pide usuario/clave
const PUBLICO = join(dirname(fileURLToPath(import.meta.url)), 'public');
const TIPOS = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json',
};
const SECRETOS = ['meta_token', 'pancake_token', 'pancake_tokens', 'ventas_token', 'drive_credenciales'];

class ErrorHttp extends Error { constructor(s, m) { super(m); this.status = s; } }
const requerir = (c, m) => { if (!c) throw new ErrorHttp(400, m); };
const esFecha = (f) => /^\d{4}-\d{2}-\d{2}$/.test(f || '');

// ------------------------------------------------------------------ rutas
const rutas = [];
const ruta = (metodo, patron, fn) => {
  const claves = [];
  const re = new RegExp('^' + patron.replace(/:(\w+)/g, (_, k) => (claves.push(k), '(\\d+)')) + '$');
  rutas.push({ metodo, re, claves, fn });
};

// ---- Tiendas
const SQL_TIENDAS = 'SELECT * FROM tiendas ORDER BY activa DESC, orden, nombre';
ruta('GET', '/api/tiendas', () => db.prepare(SQL_TIENDAS).all());

const CAMPOS_TIENDA = ['nombre', 'codigo', 'activa', 'cpr_objetivo', 'meta_ad_account_id', 'pancake_page_id', 'ventas_ref', 'alias'];
const limpiarTienda = (b) => {
  const t = {};
  for (const c of CAMPOS_TIENDA) if (b[c] !== undefined) t[c] = b[c] === '' ? null : b[c];
  if (t.cpr_objetivo != null) t.cpr_objetivo = parsearNumero(t.cpr_objetivo);
  if (t.activa != null) t.activa = t.activa ? 1 : 0;
  if (t.nombre != null) t.nombre = String(t.nombre).trim();
  return t;
};

ruta('POST', '/api/tiendas', ({ body }) => {
  // Admite varias a la vez: { nombres: "Tienda A\nTienda B" }
  const nombres = body.nombres
    ? String(body.nombres).split(/\r?\n|,/).map((s) => s.trim()).filter(Boolean)
    : [body.nombre];
  requerir(nombres.length && nombres[0], 'El nombre es obligatorio');
  const creadas = [];
  transaccion(() => {
    let orden = db.prepare('SELECT COALESCE(MAX(orden), 0) AS m FROM tiendas').get().m;
    for (const nombre of nombres) {
      if (db.prepare('SELECT 1 FROM tiendas WHERE nombre = ?').get(nombre)) continue;
      const t = limpiarTienda({ ...body, nombre });
      const cols = Object.keys(t);
      const r = db.prepare(
        `INSERT INTO tiendas (${cols.join(',')}, orden) VALUES (${cols.map(() => '?').join(',')}, ?)`
      ).run(...Object.values(t), ++orden);
      registrar('tienda', 'crear', { tienda_id: Number(r.lastInsertRowid), datos: t });
      creadas.push(Number(r.lastInsertRowid));
    }
  });
  return { creadas };
});

ruta('PUT', '/api/tiendas/:id', ({ id, body }) => {
  const t = limpiarTienda(body);
  const cols = Object.keys(t);
  requerir(cols.length, 'Nada que actualizar');
  db.prepare(`UPDATE tiendas SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...Object.values(t), id);
  registrar('tienda', 'actualizar', { tienda_id: id, datos: t });
  return { ok: true };
});

ruta('DELETE', '/api/tiendas/:id', ({ id }) => {
  const t = db.prepare('SELECT * FROM tiendas WHERE id = ?').get(id);
  db.prepare('DELETE FROM tiendas WHERE id = ?').run(id);
  registrar('tienda', 'eliminar', { tienda_id: id, datos: t });
  return { ok: true };
});

ruta('POST', '/api/tiendas/orden', ({ body }) => {
  requerir(Array.isArray(body.ids), 'Se esperaba una lista de ids');
  transaccion(() => {
    const st = db.prepare('UPDATE tiendas SET orden = ? WHERE id = ?');
    body.ids.forEach((id, i) => st.run(i + 1, id));
    registrar('tienda', 'reordenar', { datos: body.ids });
  });
  return { ok: true };
});

// ---- Tablero del día: el día de trabajo D muestra los datos de D-1
ruta('GET', '/api/tablero', ({ q }) => {
  const dia = esFecha(q.dia) ? q.dia : hoyLocal();
  const fechaDatos = sumarDias(dia, -1);
  const anterior = sumarDias(dia, -2);
  const ini7 = sumarDias(fechaDatos, -7);
  const tiendas = db.prepare('SELECT * FROM tiendas WHERE activa = 1 ORDER BY orden, nombre').all();
  const metricas = (f) => new Map(
    db.prepare('SELECT * FROM metricas_diarias WHERE fecha = ?').all(f).map((m) => [m.tienda_id, m])
  );
  const actual = metricas(fechaDatos);
  const previo = metricas(anterior);
  const prom7 = new Map(db.prepare(
    `SELECT tienda_id, SUM(gasto) g, SUM(mensajes) m FROM metricas_diarias
     WHERE fecha >= ? AND fecha < ? GROUP BY tienda_id`
  ).all(ini7, fechaDatos).map((r) => [r.tienda_id, r.m > 0 ? r.g / r.m : null]));
  const notas = db.prepare('SELECT * FROM notas_cambios WHERE fecha = ? ORDER BY creado_en').all(dia);
  const mes = dia.slice(0, 7);
  const presu = new Map(db.prepare('SELECT tienda_id, monto FROM presupuestos WHERE mes = ?').all(mes).map((p) => [p.tienda_id, p.monto]));
  return {
    dia, fecha_datos: fechaDatos, fecha_anterior: anterior,
    tiendas: tiendas.map((t) => ({
      ...t,
      metrica: actual.get(t.id) || null,
      previa: previo.get(t.id) || null,
      cpr_prom7: prom7.get(t.id) ?? null,
      presupuesto_mes: presu.get(t.id) ?? null,
      notas: notas.filter((n) => n.tienda_id === t.id),
    })),
  };
});

// ---- Métricas
ruta('GET', '/api/metricas', ({ q }) => {
  const hasta = esFecha(q.hasta) ? q.hasta : sumarDias(hoyLocal(), -1);
  const desde = esFecha(q.desde) ? q.desde : sumarDias(hasta, -29);
  const params = [desde, hasta];
  let extra = '';
  if (q.tienda_id) { extra = ' AND m.tienda_id = ?'; params.push(Number(q.tienda_id)); }
  const filas = db.prepare(
    `SELECT m.*, t.nombre, t.orden FROM metricas_diarias m JOIN tiendas t ON t.id = m.tienda_id
     WHERE m.fecha BETWEEN ? AND ?${extra} ORDER BY m.fecha, t.orden`
  ).all(...params);
  return { desde, hasta, filas };
});

ruta('PUT', '/api/metricas', ({ body }) => {
  requerir(body.tienda_id && esFecha(body.fecha), 'tienda_id y fecha (YYYY-MM-DD) son obligatorios');
  const m = { tienda_id: Number(body.tienda_id), fecha: body.fecha };
  for (const c of ['gasto', 'mensajes', 'ventas', 'monto_ventas']) {
    if (body[c] !== undefined) m[c] = body[c] === '' || body[c] === null ? null : parsearNumero(body[c]);
  }
  transaccion(() => guardarMetrica(m, 'manual'));
  return db.prepare('SELECT * FROM metricas_diarias WHERE tienda_id = ? AND fecha = ?').get(m.tienda_id, m.fecha);
});

ruta('DELETE', '/api/metricas/:id', ({ id }) => {
  const m = db.prepare('SELECT * FROM metricas_diarias WHERE id = ?').get(id);
  db.prepare('DELETE FROM metricas_diarias WHERE id = ?').run(id);
  registrar('metrica', 'eliminar', { tienda_id: m?.tienda_id, fecha_datos: m?.fecha, datos: m });
  return { ok: true };
});

// Pegar desde Google Sheets / Excel: tienda | fecha | gasto | mensajes | ventas | monto
ruta('POST', '/api/metricas/importar', ({ body }) => {
  const lineas = String(body.texto || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  requerir(lineas.length, 'No hay filas para importar');
  const res = { importadas: 0, tiendas_creadas: [], errores: [] };
  transaccion(() => {
    let orden = db.prepare('SELECT COALESCE(MAX(orden), 0) AS m FROM tiendas').get().m;
    lineas.forEach((linea, i) => {
      const c = linea.split(linea.includes('\t') ? '\t' : ';').map((s) => s.trim());
      if (i === 0 && /tienda/i.test(c[0])) return; // encabezado
      const [nombre, fechaTxt, gasto, mensajes, ventas, monto] = c;
      const fecha = parsearFecha(fechaTxt);
      if (!nombre || !fecha) { res.errores.push(`Fila ${i + 1}: tienda o fecha inválida`); return; }
      let t = db.prepare('SELECT id FROM tiendas WHERE nombre = ?').get(nombre);
      if (!t) {
        if (!body.crear_tiendas) { res.errores.push(`Fila ${i + 1}: la tienda "${nombre}" no existe`); return; }
        const r = db.prepare('INSERT INTO tiendas (nombre, orden) VALUES (?, ?)').run(nombre, ++orden);
        t = { id: Number(r.lastInsertRowid) };
        res.tiendas_creadas.push(nombre);
        registrar('tienda', 'crear', { tienda_id: t.id, datos: { nombre, origen: 'importacion' } });
      }
      const m = { tienda_id: t.id, fecha, gasto: parsearNumero(gasto) ?? 0, mensajes: parsearNumero(mensajes) ?? 0 };
      if (ventas !== undefined && ventas !== '') m.ventas = parsearNumero(ventas);
      if (monto !== undefined && monto !== '') m.monto_ventas = parsearNumero(monto);
      guardarMetrica(m, 'importado');
      res.importadas++;
    });
  });
  return res;
});

// ---- Notas de cambios
ruta('GET', '/api/notas', ({ q }) => {
  const w = [];
  const p = [];
  if (esFecha(q.desde)) { w.push('n.fecha >= ?'); p.push(q.desde); }
  if (esFecha(q.hasta)) { w.push('n.fecha <= ?'); p.push(q.hasta); }
  if (q.tienda_id) { w.push('n.tienda_id = ?'); p.push(Number(q.tienda_id)); }
  if (q.tipo) { w.push('n.tipo = ?'); p.push(q.tipo); }
  if (q.q) { w.push('n.descripcion LIKE ?'); p.push(`%${q.q}%`); }
  return db.prepare(
    `SELECT n.*, t.nombre FROM notas_cambios n JOIN tiendas t ON t.id = n.tienda_id
     ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY n.fecha DESC, n.creado_en DESC LIMIT 1000`
  ).all(...p);
});

ruta('POST', '/api/notas', ({ body }) => {
  requerir(body.tienda_id && esFecha(body.fecha) && body.descripcion?.trim(), 'Tienda, fecha y descripción son obligatorias');
  const r = db.prepare('INSERT INTO notas_cambios (tienda_id, fecha, tipo, descripcion) VALUES (?,?,?,?)')
    .run(Number(body.tienda_id), body.fecha, body.tipo || 'modificacion', body.descripcion.trim());
  registrar('nota', 'crear', { tienda_id: Number(body.tienda_id), fecha_datos: body.fecha, datos: body });
  return db.prepare('SELECT * FROM notas_cambios WHERE id = ?').get(r.lastInsertRowid);
});

ruta('DELETE', '/api/notas/:id', ({ id }) => {
  const n = db.prepare('SELECT * FROM notas_cambios WHERE id = ?').get(id);
  db.prepare('DELETE FROM notas_cambios WHERE id = ?').run(id);
  registrar('nota', 'eliminar', { tienda_id: n?.tienda_id, fecha_datos: n?.fecha, datos: n });
  return { ok: true };
});

// ---- Presupuesto
ruta('GET', '/api/presupuesto', ({ q }) => {
  const mes = /^\d{4}-\d{2}$/.test(q.mes || '') ? q.mes : hoyLocal().slice(0, 7);
  const filas = db.prepare(
    `SELECT t.id AS tienda_id, t.nombre, t.orden, p.monto,
            COALESCE((SELECT SUM(gasto) FROM metricas_diarias m WHERE m.tienda_id = t.id AND substr(m.fecha,1,7) = ?), 0) AS gastado,
            (SELECT COUNT(*) FROM metricas_diarias m WHERE m.tienda_id = t.id AND substr(m.fecha,1,7) = ? AND m.gasto > 0) AS dias_con_gasto
     FROM tiendas t LEFT JOIN presupuestos p ON p.tienda_id = t.id AND p.mes = ?
     WHERE t.activa = 1 ORDER BY t.orden, t.nombre`
  ).all(mes, mes, mes);
  return { mes, filas };
});

ruta('PUT', '/api/presupuesto', ({ body }) => {
  requerir(body.tienda_id && /^\d{4}-\d{2}$/.test(body.mes || ''), 'tienda_id y mes (YYYY-MM) son obligatorios');
  const monto = parsearNumero(body.monto) ?? 0;
  db.prepare(
    `INSERT INTO presupuestos (tienda_id, mes, monto) VALUES (?,?,?)
     ON CONFLICT(tienda_id, mes) DO UPDATE SET monto = excluded.monto`
  ).run(Number(body.tienda_id), body.mes, monto);
  registrar('presupuesto', 'guardar', { tienda_id: Number(body.tienda_id), datos: { mes: body.mes, monto } });
  return { ok: true };
});

// ---- Registro (consulta rápida de todo lo guardado)
ruta('GET', '/api/registro', ({ q }) => {
  const w = [];
  const p = [];
  if (q.entidad) { w.push('r.entidad = ?'); p.push(q.entidad); }
  if (q.tienda_id) { w.push('r.tienda_id = ?'); p.push(Number(q.tienda_id)); }
  if (esFecha(q.fecha_datos)) { w.push('r.fecha_datos = ?'); p.push(q.fecha_datos); }
  if (q.q) { w.push('r.datos LIKE ?'); p.push(`%${q.q}%`); }
  const limite = Math.min(Number(q.limite) || 300, 5000);
  return db.prepare(
    `SELECT r.*, t.nombre FROM registro r LEFT JOIN tiendas t ON t.id = r.tienda_id
     ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY r.id DESC LIMIT ${limite}`
  ).all(...p);
});

// ---- Configuración e integraciones
ruta('GET', '/api/config', () => {
  const cfg = getConfig();
  if (cfg.drive_credenciales) {
    try { cfg.drive_cuenta = JSON.parse(cfg.drive_credenciales).client_email; } catch { cfg.drive_cuenta = '(JSON inválido)'; }
  }
  for (const k of SECRETOS) if (cfg[k]) cfg[k] = '••••' + cfg[k].slice(-4);
  return cfg;
});

ruta('PUT', '/api/config', ({ body }) => {
  const limpio = {};
  for (const [k, v] of Object.entries(body)) {
    if (SECRETOS.includes(k) && String(v).startsWith('••••')) continue; // no cambió
    limpio[k] = v;
  }
  setConfig(limpio);
  registrar('config', 'actualizar', { datos: Object.keys(limpio) });
  return { ok: true };
});

// Sincroniza todo lo configurado: primero la carpeta de Drive, luego las APIs (si hay).
ruta('POST', '/api/sync', async ({ body }) => {
  const fecha = esFecha(body.fecha) ? body.fecha : sumarDias(hoyLocal(), -1);
  const cfg = getConfig();
  const salida = { fecha, drive: null, resultados: [] };
  if (driveConfigurado(cfg)) {
    try { salida.drive = await ejecutarDrive(); } catch (e) { salida.drive = { error: e.message }; }
  }
  if (cfg.meta_token || cfg.pancake_token || cfg.pancake_tokens || cfg.ventas_url) salida.resultados = await sincronizarDia(fecha);
  if (!salida.drive && !salida.resultados.length) throw new ErrorHttp(400, 'No hay ninguna fuente configurada (Drive o APIs). Ve a Configuración.');
  return salida;
});

// ---- Google Drive
let driveCorriendo = null;
let driveUltima = 0;
const ejecutarDrive = (opciones) => {
  // Evita dos lecturas al mismo tiempo (botón + automática)
  driveCorriendo ||= sincronizarDrive(opciones).finally(() => { driveCorriendo = null; driveUltima = Date.now(); });
  return driveCorriendo;
};
ruta('POST', '/api/drive/probar', () => probarDrive());
ruta('POST', '/api/drive/sync', ({ body }) => ejecutarDrive({ forzar: Boolean(body.forzar) }));
ruta('GET', '/api/drive/archivos', () => ({
  ultima: driveUltima ? new Date(driveUltima).toLocaleString('es-CO') : null,
  archivos: db.prepare('SELECT * FROM archivos_drive ORDER BY procesado_en DESC, nombre LIMIT 200').all(),
}));

// Lectura automática cada N minutos (drive_intervalo_min; 0 = apagado)
setInterval(() => {
  const cfg = getConfig();
  const minutos = Number(cfg.drive_intervalo_min || 0);
  if (!minutos || !driveConfigurado(cfg) || Date.now() - driveUltima < minutos * 60e3) return;
  ejecutarDrive().then(
    (r) => r.procesados.length && console.log(`Drive: ${r.procesados.length} archivo(s) cargados`),
    (e) => console.error('Drive:', e.message),
  );
}, 60e3).unref();

// ------------------------------------------------------------------ servidor
function autorizado(req) {
  if (!CLAVE) return true;
  const [tipo, valor] = (req.headers.authorization || '').split(' ');
  if (tipo !== 'Basic' || !valor) return false;
  const clave = Buffer.from(valor, 'base64').toString().split(':').slice(1).join(':');
  const a = Buffer.from(clave);
  const b = Buffer.from(CLAVE);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function leerCuerpo(req) {
  let datos = '';
  for await (const trozo of req) {
    datos += trozo;
    if (datos.length > 5e6) throw new ErrorHttp(413, 'Cuerpo demasiado grande');
  }
  if (!datos) return {};
  try { return JSON.parse(datos); } catch { throw new ErrorHttp(400, 'JSON inválido'); }
}

const responder = (res, status, obj) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
};

http.createServer(async (req, res) => {
  try {
    if (!autorizado(req)) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Bitacora", charset="UTF-8"' });
      return res.end('Acceso restringido');
    }
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) {
      for (const r of rutas) {
        const m = r.metodo === req.method && url.pathname.match(r.re);
        if (!m) continue;
        const ctx = { q: Object.fromEntries(url.searchParams), body: ['POST', 'PUT'].includes(req.method) ? await leerCuerpo(req) : {} };
        r.claves.forEach((k, i) => (ctx[k] = Number(m[i + 1])));
        return responder(res, 200, await r.fn(ctx));
      }
      return responder(res, 404, { error: 'Ruta no encontrada' });
    }
    // Archivos estáticos
    const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '') || 'index.html';
    const archivo = join(PUBLICO, rel);
    if (!archivo.startsWith(PUBLICO)) throw new ErrorHttp(403, 'Prohibido');
    try {
      const contenido = await readFile(archivo);
      res.writeHead(200, { 'Content-Type': TIPOS[extname(archivo)] || 'application/octet-stream' });
      res.end(contenido);
    } catch {
      res.writeHead(200, { 'Content-Type': TIPOS['.html'] });
      res.end(await readFile(join(PUBLICO, 'index.html')));
    }
  } catch (e) {
    const status = e.status || (/UNIQUE/.test(e.message) ? 409 : 500);
    const msg = /UNIQUE/.test(e.message) ? 'Ya existe un registro con ese nombre/fecha' : e.message;
    if (status === 500) console.error(e);
    responder(res, status, { error: msg });
  }
}).listen(PUERTO, () => {
  console.log(`Bitácora lista en http://localhost:${PUERTO}${CLAVE ? '  (protegida con clave)' : ''}`);
});
