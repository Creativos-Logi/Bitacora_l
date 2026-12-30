// Capa de datos: conecta la página con Supabase.
// Expone api(metodo, ruta, cuerpo) con las MISMAS rutas que tenía el servidor Node,
// así las pantallas no dependen de dónde vivan los datos.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

export const sb = createClient(SUPABASE_URL, SUPABASE_KEY);

// ---------------------------------------------------------------- sesión
export const sesionActual = async () => (await sb.auth.getSession()).data.session;
export async function iniciarSesion(email, password) {
  const { error } = await sb.auth.signInWithPassword({ email, password });
  if (error) throw new Error(error.message === 'Invalid login credentials' ? 'Correo o contraseña incorrectos' : error.message);
}
export const cerrarSesion = () => sb.auth.signOut();

// ---------------------------------------------------------------- utilidades
const ok = ({ data, error }) => {
  if (error) {
    if (/duplicate key|unique/i.test(error.message)) throw new Error('Ya existe un registro con ese nombre/fecha');
    if (/JWT expired|invalid JWT|not authenticated/i.test(error.message)) throw new Error('Tu sesión expiró. Vuelve a iniciar sesión.');
    const sinTabla = error.message.match(/Could not find the table 'public\.(\w+)'/i);
    if (sinTabla) throw new Error(`Falta crear la tabla "${sinTabla[1]}": ejecuta la migración correspondiente de supabase/migraciones en el SQL Editor.`);
    if (/permission denied/i.test(error.message)) throw new Error(`La base de datos no dio permiso (${error.message}). Ejecuta supabase/migraciones/003_permisos.sql en Supabase.`);
    throw new Error(error.message);
  }
  return data;
};
const esFecha = (f) => /^\d{4}-\d{2}-\d{2}$/.test(f || '');
function hoyLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function sumarDias(fecha, n) {
  const [a, m, d] = fecha.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d + n)).toISOString().slice(0, 10);
}
const horaLocal = (iso) => (iso ? new Date(iso).toLocaleString('es-CO', { dateStyle: 'short', timeStyle: 'short' }) : '');

export function parsearFecha(txt) {
  if (!txt) return null;
  txt = String(txt).trim();
  let m = txt.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = txt.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (m) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return null;
}
// Acepta "$ 25.000", "25,000", "1.234,56", "1,234.56", "12.5"
export function parsearNumero(v) {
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

// Los montos (numeric) pueden llegar como texto: se convierten a número.
const num = (v) => (v == null ? null : Number(v));
const normM = (m) => ({ ...m, gasto: num(m.gasto) ?? 0, cpr: num(m.cpr), monto_ventas: num(m.monto_ventas), presupuesto: num(m.presupuesto) });

// Supabase devuelve máximo 1000 filas por consulta: esto pide todas por páginas.
async function todas(armarConsulta) {
  const salida = [];
  for (let desde = 0; ; desde += 1000) {
    const lote = ok(await armarConsulta().range(desde, desde + 999));
    salida.push(...lote);
    if (lote.length < 1000) return salida;
  }
}

async function metricasRango(desde, hasta, tiendaId) {
  const filas = await todas(() => {
    let q = sb.from('metricas_diarias').select('*, tiendas(nombre, orden)').gte('fecha', desde).lte('fecha', hasta)
      .order('fecha').order('id');
    if (tiendaId) q = q.eq('tienda_id', tiendaId);
    return q;
  });
  return filas.map(normM).map(({ tiendas, ...m }) => ({ ...m, nombre: tiendas?.nombre, orden: tiendas?.orden, actualizado_en: horaLocal(m.actualizado_en) }))
    .sort((a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : a.orden - b.orden));
}

const CAMPOS_TIENDA = ['nombre', 'codigo', 'activa', 'alias', 'grupo', 'coordinador', 'trafiker', 'producto'];
function limpiarTienda(b) {
  const t = {};
  for (const c of CAMPOS_TIENDA) if (b[c] !== undefined) t[c] = b[c] === '' ? null : b[c];
  if (t.activa != null) t.activa = Boolean(t.activa);
  if (t.nombre != null) t.nombre = String(t.nombre).trim();
  return t;
}
const maxOrden = async () => ok(await sb.from('tiendas').select('orden').order('orden', { ascending: false }).limit(1))[0]?.orden || 0;

async function guardarMetrica(m, fuente) {
  const fila = { tienda_id: Number(m.tienda_id), fecha: m.fecha, fuente };
  for (const c of ['gasto', 'mensajes', 'ventas', 'monto_ventas']) {
    if (m[c] === undefined) continue;
    let v = m[c] === '' || m[c] === null ? null : parsearNumero(m[c]);
    if ((c === 'gasto' || c === 'mensajes') && v == null) v = 0;
    if (c === 'mensajes' && v != null) v = Math.round(v);
    if (c === 'ventas' && v != null) v = Math.round(v);
    fila[c] = v;
  }
  return normM(ok(await sb.from('metricas_diarias').upsert(fila, { onConflict: 'tienda_id,fecha' }).select().single()));
}

async function invocarFuncion(nombre, cuerpo, faltante) {
  const { data, error } = await sb.functions.invoke(nombre, { body: cuerpo });
  if (error) {
    let msg = error.message;
    try { msg = (await error.context.json()).error || msg; } catch { /* sin cuerpo */ }
    if (/Failed to send|not found|404/i.test(msg)) msg = faltante;
    throw new Error(msg);
  }
  return data;
}
const funcionDrive = (cuerpo) => invocarFuncion('drive-sync', cuerpo, 'La función drive-sync no está publicada en Supabase todavía (ver README).');
const funcionLogigho = (cuerpo) => invocarFuncion('logigho-sync', cuerpo, 'La función logigho-sync no está publicada en Supabase todavía.');
const funcionPancake = (cuerpo) => invocarFuncion('pancake-sync', cuerpo, 'La función pancake-sync no está publicada en Supabase todavía.');
const funcionPerfiles = (cuerpo) => invocarFuncion('perfiles-vault', cuerpo, 'La función perfiles-vault no está publicada en Supabase todavía.');

// ---------------------------------------------------------------- rutas
const rutas = [];
const ruta = (metodo, patron, fn) => rutas.push({ metodo, re: new RegExp(`^${patron.replace(/:id/g, '(\\d+)')}$`), fn });

// ---- Tiendas
ruta('GET', '/api/tiendas', async () =>
  ok(await sb.from('tiendas').select('*').order('activa', { ascending: false }).order('orden').order('nombre')));

ruta('POST', '/api/tiendas', async ({ body }) => {
  const nombres = String(body.nombres || body.nombre || '').split(/\r?\n|,/).map((s) => s.trim()).filter(Boolean);
  if (!nombres.length) throw new Error('El nombre es obligatorio');
  const existentes = new Set(ok(await sb.from('tiendas').select('nombre')).map((t) => t.nombre.toLowerCase()));
  let orden = await maxOrden();
  const nuevas = [...new Set(nombres)].filter((n) => !existentes.has(n.toLowerCase())).map((nombre) => ({ nombre, orden: ++orden }));
  if (!nuevas.length) return { creadas: [] };
  return { creadas: ok(await sb.from('tiendas').insert(nuevas).select('id')).map((t) => t.id) };
});

ruta('PUT', '/api/tiendas/:id', async ({ id, body }) => {
  ok(await sb.from('tiendas').update(limpiarTienda(body)).eq('id', id));
  return { ok: true };
});
ruta('DELETE', '/api/tiendas/:id', async ({ id }) => { ok(await sb.from('tiendas').delete().eq('id', id)); return { ok: true }; });
ruta('POST', '/api/tiendas/orden', async ({ body }) => { ok(await sb.rpc('reordenar_tiendas', { ids: body.ids })); return { ok: true }; });

// ---- Tablero del día: el día de trabajo D muestra los datos de D-1
ruta('GET', '/api/tablero', async ({ q }) => {
  const dia = esFecha(q.dia) ? q.dia : hoyLocal();
  const fechaDatos = sumarDias(dia, -1);
  const anterior = sumarDias(dia, -2);
  const ini7 = sumarDias(fechaDatos, -7);
  const [tiendas, metricas, notas] = await Promise.all([
    sb.from('tiendas').select('*').eq('activa', true).order('orden').order('nombre').then(ok),
    todas(() => sb.from('metricas_diarias').select('*').gte('fecha', ini7).lte('fecha', fechaDatos).order('id')).then((f) => f.map(normM)),
    sb.from('notas_cambios').select('*').eq('fecha', dia).order('creado_en').then(ok),
  ]);
  const de = (f) => new Map(metricas.filter((m) => m.fecha === f).map((m) => [m.tienda_id, m]));
  const actual = de(fechaDatos);
  const previo = de(anterior);
  const prom7 = new Map();
  for (const m of metricas) {
    if (m.fecha >= fechaDatos) continue;
    const p = prom7.get(m.tienda_id) || { g: 0, m: 0 };
    p.g += Number(m.gasto); p.m += m.mensajes;
    prom7.set(m.tienda_id, p);
  }
  // Si ese día hay archivo de Drive (las métricas traen "posicion"), la bitácora se ve igual que el archivo:
  // su orden, y ocultas las líneas que no vienen o están DESACTIVA sin gasto. Sin archivo: orden general.
  const hayArchivo = [...actual.values()].some((m) => m.posicion != null);
  const lista = tiendas.map((t) => {
    const p = prom7.get(t.id);
    const m = actual.get(t.id) || null;
    const desactiva = m?.posicion != null && !/^ACTIV/i.test(m.estado_linea || 'ACTIVA');
    const oculta = hayArchivo && (m?.posicion == null ? !m : !(m.gasto > 0 || m.mensajes > 0 || m.ventas > 0));
    return { ...t, metrica: m, previa: previo.get(t.id) || null, desactiva, oculta,
      cpr_prom7: p && p.m > 0 ? p.g / p.m : null, notas: notas.filter((n) => n.tienda_id === t.id) };
  });
  if (hayArchivo) {
    const clave = (t) => [t.oculta ? 1 : 0, t.metrica?.posicion ?? 1e9, t.orden];
    lista.sort((a, b) => { const x = clave(a), y = clave(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; });
  }
  return { dia, fecha_datos: fechaDatos, fecha_anterior: anterior, hay_archivo: hayArchivo, tiendas: lista };
});

// ---- Métricas
ruta('GET', '/api/metricas', async ({ q }) => {
  const hasta = esFecha(q.hasta) ? q.hasta : sumarDias(hoyLocal(), -1);
  const desde = esFecha(q.desde) ? q.desde : sumarDias(hasta, -29);
  return { desde, hasta, filas: await metricasRango(desde, hasta, q.tienda_id ? Number(q.tienda_id) : null) };
});
ruta('PUT', '/api/metricas', async ({ body }) => {
  if (!body.tienda_id || !esFecha(body.fecha)) throw new Error('Tienda y fecha son obligatorias');
  return guardarMetrica(body, 'manual');
});
ruta('DELETE', '/api/metricas/:id', async ({ id }) => { ok(await sb.from('metricas_diarias').delete().eq('id', id)); return { ok: true }; });

// Pegar desde Google Sheets / Excel: tienda | fecha | gasto | mensajes | ventas | monto
ruta('POST', '/api/metricas/importar', async ({ body }) => {
  const lineas = String(body.texto || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lineas.length) throw new Error('No hay filas para importar');
  const res = { importadas: 0, tiendas_creadas: [], errores: [] };
  const tiendas = ok(await sb.from('tiendas').select('id, nombre'));
  const porNombre = new Map(tiendas.map((t) => [t.nombre.toLowerCase(), t.id]));
  const filas = [];
  lineas.forEach((linea, i) => {
    const c = linea.split(linea.includes('\t') ? '\t' : ';').map((s) => s.trim());
    if (i === 0 && /tienda/i.test(c[0])) return;
    const [nombre, fechaTxt, gasto, mensajes, ventas, monto] = c;
    const fecha = parsearFecha(fechaTxt);
    if (!nombre || !fecha) { res.errores.push(`Fila ${i + 1}: tienda o fecha inválida`); return; }
    filas.push({ nombre, fecha, gasto, mensajes, ventas, monto, fila: i + 1 });
  });
  const faltan = [...new Set(filas.map((f) => f.nombre).filter((n) => !porNombre.has(n.toLowerCase())))];
  if (faltan.length && body.crear_tiendas) {
    let orden = await maxOrden();
    const creadas = ok(await sb.from('tiendas').insert(faltan.map((nombre) => ({ nombre, orden: ++orden }))).select('id, nombre'));
    creadas.forEach((t) => porNombre.set(t.nombre.toLowerCase(), t.id));
    res.tiendas_creadas = creadas.map((t) => t.nombre);
  }
  const lote = new Map();
  for (const f of filas) {
    const id = porNombre.get(f.nombre.toLowerCase());
    if (!id) { res.errores.push(`Fila ${f.fila}: la tienda "${f.nombre}" no existe`); continue; }
    const m = { tienda_id: id, fecha: f.fecha, gasto: parsearNumero(f.gasto) ?? 0, mensajes: Math.round(parsearNumero(f.mensajes) ?? 0), fuente: 'importado' };
    if (f.ventas) m.ventas = Math.round(parsearNumero(f.ventas) ?? 0);
    if (f.monto) m.monto_ventas = parsearNumero(f.monto);
    lote.set(`${id}|${f.fecha}`, m); // si se repite tienda+fecha, gana la última fila
  }
  // Agrupa por columnas presentes para que el upsert no borre ventas existentes
  const grupos = new Map();
  for (const m of lote.values()) {
    const k = Object.keys(m).sort().join(',');
    grupos.set(k, [...(grupos.get(k) || []), m]);
  }
  for (const g of grupos.values()) {
    for (let i = 0; i < g.length; i += 500) {
      ok(await sb.from('metricas_diarias').upsert(g.slice(i, i + 500), { onConflict: 'tienda_id,fecha' }));
    }
  }
  res.importadas = lote.size;
  return res;
});

// ---- Notas de cambios
ruta('GET', '/api/notas', async ({ q }) => {
  let c = sb.from('notas_cambios').select('*, tiendas(nombre)').order('creado_en', { ascending: false }).limit(1000);
  if (esFecha(q.desde)) c = c.gte('fecha', q.desde);
  if (esFecha(q.hasta)) c = c.lte('fecha', q.hasta);
  if (q.tienda_id) c = c.eq('tienda_id', Number(q.tienda_id));
  if (q.tipo) c = c.eq('tipo', q.tipo);
  if (q.q) c = c.ilike('descripcion', `%${q.q}%`);
  return ok(await c).map(({ tiendas, ...n }) => ({ ...n, nombre: tiendas?.nombre, creado_en: horaLocal(n.creado_en) }));
});
ruta('POST', '/api/notas', async ({ body }) => {
  if (!body.tienda_id || !esFecha(body.fecha) || !body.descripcion?.trim()) throw new Error('Tienda, fecha y descripción son obligatorias');
  return ok(await sb.from('notas_cambios').insert({
    tienda_id: Number(body.tienda_id), fecha: body.fecha, tipo: body.tipo || 'modificacion', descripcion: body.descripcion.trim(),
  }).select().single());
});
ruta('PUT', '/api/notas/:id', async ({ id, body }) => {
  if (!esFecha(body.fecha) || !body.descripcion?.trim()) throw new Error('Fecha y descripción son obligatorias');
  return ok(await sb.from('notas_cambios').update({ tipo: body.tipo || 'modificacion', fecha: body.fecha, descripcion: body.descripcion.trim() }).eq('id', id).select().single());
});
ruta('DELETE', '/api/notas/:id', async ({ id }) => { ok(await sb.from('notas_cambios').delete().eq('id', id)); return { ok: true }; });

// ---- Presupuesto
ruta('GET', '/api/presupuesto', async ({ q }) => {
  const mes = /^\d{4}-\d{2}$/.test(q.mes || '') ? q.mes : hoyLocal().slice(0, 7);
  const [a, m] = mes.split('-').map(Number);
  const fin = `${mes}-${String(new Date(a, m, 0).getDate()).padStart(2, '0')}`;
  const [tiendas, presupuestos, metricas] = await Promise.all([
    sb.from('tiendas').select('id, nombre, orden').eq('activa', true).order('orden').order('nombre').then(ok),
    sb.from('presupuestos').select('*').eq('mes', mes).then(ok),
    todas(() => sb.from('metricas_diarias').select('tienda_id, gasto').gte('fecha', `${mes}-01`).lte('fecha', fin).order('id')),
  ]);
  const monto = new Map(presupuestos.map((p) => [p.tienda_id, Number(p.monto)]));
  return {
    mes,
    filas: tiendas.map((t) => {
      const suyas = metricas.filter((x) => x.tienda_id === t.id);
      return { tienda_id: t.id, nombre: t.nombre, orden: t.orden, monto: monto.get(t.id) ?? null,
        gastado: suyas.reduce((s, x) => s + Number(x.gasto), 0), dias_con_gasto: suyas.filter((x) => Number(x.gasto) > 0).length };
    }),
  };
});
ruta('PUT', '/api/presupuesto', async ({ body }) => {
  ok(await sb.from('presupuestos').upsert(
    { tienda_id: Number(body.tienda_id), mes: body.mes, monto: parsearNumero(body.monto) ?? 0 }, { onConflict: 'tienda_id,mes' }));
  return { ok: true };
});

// ---- Importantes: privados por usuario (la base solo deja ver/editar los propios)
const PRIORIDADES = ['alta', 'media', 'baja'];
ruta('GET', '/api/importantes', async () => ok(await sb.from('importantes').select('*').order('id')));
ruta('POST', '/api/importantes', async ({ body }) => {
  if (!body.texto?.trim()) throw new Error('Escribe el pendiente');
  return ok(await sb.from('importantes').insert({
    texto: body.texto.trim(), prioridad: PRIORIDADES.includes(body.prioridad) ? body.prioridad : 'media', tienda_id: body.tienda_id ? Number(body.tienda_id) : null,
  }).select().single());
});
ruta('PUT', '/api/importantes/:id', async ({ id, body }) => {
  const c = {};
  if (body.texto !== undefined) { if (!body.texto.trim()) throw new Error('Escribe el pendiente'); c.texto = body.texto.trim(); }
  if (PRIORIDADES.includes(body.prioridad)) c.prioridad = body.prioridad;
  if (body.tienda_id !== undefined) c.tienda_id = body.tienda_id ? Number(body.tienda_id) : null;
  if (body.hecho !== undefined) { c.hecho = Boolean(body.hecho); c.hecho_en = c.hecho ? new Date().toISOString() : null; }
  return ok(await sb.from('importantes').update(c).eq('id', id).select().single());
});
ruta('DELETE', '/api/importantes/completados', async () => { ok(await sb.from('importantes').delete().eq('hecho', true)); return { ok: true }; });
ruta('DELETE', '/api/importantes/:id', async ({ id }) => { ok(await sb.from('importantes').delete().eq('id', id)); return { ok: true }; });
// Pasa a la cuenta los pendientes que estaban guardados solo en el navegador
ruta('POST', '/api/importantes/migrar', async ({ body }) => {
  const filas = (body.items || []).filter((x) => x.texto).map((x) => ({
    texto: String(x.texto).trim(), prioridad: PRIORIDADES.includes(x.nivel) ? x.nivel : 'media', hecho: Boolean(x.hecho), hecho_en: x.hecho ? new Date().toISOString() : null,
  }));
  if (filas.length) ok(await sb.from('importantes').insert(filas));
  return { creados: filas.length };
});

// ---- Registro
ruta('GET', '/api/registro', async ({ q }) => {
  // "registro" no está enlazada a "tiendas" (así el historial sobrevive si se borra una tienda): el nombre se busca aparte.
  let c = sb.from('registro').select('*').order('id', { ascending: false }).limit(Math.min(Number(q.limite) || 300, 1000));
  if (q.entidad) c = c.eq('entidad', q.entidad);
  if (q.tienda_id) c = c.eq('tienda_id', Number(q.tienda_id));
  if (q.q) c = c.ilike('datos', `%${q.q}%`);
  const [filas, tiendas] = await Promise.all([c.then(ok), sb.from('tiendas').select('id, nombre').then(ok)]);
  const nombres = new Map(tiendas.map((t) => [t.id, t.nombre]));
  return filas.map((r) => ({ ...r, nombre: r.tienda_id ? (nombres.get(r.tienda_id) || `tienda borrada (#${r.tienda_id})`) : null, fecha_hora: horaLocal(r.fecha_hora) }));
});

// ---- Configuración
ruta('GET', '/api/config', async () =>
  Object.fromEntries(ok(await sb.from('configuracion').select('clave, valor')).map((f) => [f.clave, f.valor])));
ruta('PUT', '/api/config', async ({ body }) => {
  const filas = Object.entries(body).map(([clave, valor]) => ({ clave, valor: valor == null ? null : String(valor) }));
  ok(await sb.from('configuracion').upsert(filas));
  return { ok: true };
});

// ---- Google Drive (Edge Function)
ruta('POST', '/api/sync', async ({ body }) => {
  const fecha = esFecha(body.fecha) ? body.fecha : sumarDias(hoyLocal(), -1);
  let drive;
  try { drive = await funcionDrive({ accion: 'sync' }); } catch (e) { drive = { error: e.message }; }
  return { fecha, drive, resultados: [] };
});
ruta('POST', '/api/drive/probar', () => funcionDrive({ accion: 'probar' }));
// Repite la lectura hasta procesar todos los archivos (la función lee por tandas).
ruta('POST', '/api/drive/sync', async ({ body }) => {
  const total = { revisados: 0, procesados: [], omitidos: 0, pendientes: 0, errores: [], sinTienda: new Set(), tiendasCreadas: [], reordenadas: 0 };
  let salto = 0;
  for (let vuelta = 0; vuelta < 15; vuelta++) {
    const r = await funcionDrive({ accion: 'sync', forzar: Boolean(body.forzar), salto });
    total.revisados = r.revisados; total.omitidos = r.omitidos; total.pendientes = r.pendientes;
    total.procesados.push(...r.procesados); total.errores.push(...r.errores); total.tiendasCreadas.push(...r.tiendasCreadas);
    r.sinTienda.forEach((s) => total.sinTienda.add(s)); total.reordenadas += r.reordenadas || 0;
    if (body.forzar ? r.siguiente == null : !r.pendientes) break;
    if (body.forzar) salto = r.siguiente;
  }
  return { ...total, sinTienda: [...total.sinTienda] };
});
ruta('GET', '/api/drive/archivos', async () => {
  const archivos = ok(await sb.from('archivos_drive').select('*').order('procesado_en', { ascending: false }).limit(200));
  return { ultima: archivos[0] ? horaLocal(archivos[0].procesado_en) : null,
    archivos: archivos.map((a) => ({ ...a, procesado_en: horaLocal(a.procesado_en) })) };
});

// ---- LogiGho (Día en vivo: solo HOY, separado de metricas_diarias)
ruta('GET', '/api/logigho/hoy', async () => {
  const fecha = hoyLocal();
  const [filas, prevBudgets] = await Promise.all([
    todas(() => sb.from('logigho_hoy').select('*, tiendas(nombre, orden, activa)').eq('fecha', fecha).order('id')),
    sb.from('metricas_diarias').select('tienda_id, presupuesto, fecha').lt('fecha', fecha)
      .not('presupuesto', 'is', null).gt('presupuesto', 0).order('fecha', { ascending: false }).limit(400).then(ok),
  ]);
  const prevPresup = new Map();
  for (const p of prevBudgets) {
    if (!prevPresup.has(p.tienda_id)) prevPresup.set(p.tienda_id, num(p.presupuesto));
  }
  const normFila = ({ tiendas, ...r }) => ({
    ...r,
    nombre: tiendas?.nombre || r.linea,
    orden: tiendas?.orden ?? 999999,
    gasto: num(r.gasto) ?? 0,
    cpr: num(r.cpr),
    presupuesto: num(r.presupuesto),
    presupuesto_anterior: r.tienda_id ? (prevPresup.get(r.tienda_id) ?? null) : null,
    valor_ventas: num(r.valor_ventas) ?? 0,
    actualizado_en_iso: r.actualizado_en,
    actualizado_en: horaLocal(r.actualizado_en),
  });
  const items = filas.map(normFila).sort((a, b) => a.orden - b.orden || a.nombre.localeCompare(b.nombre));
  const ultima = items.reduce((max, x) => (!max || (x.actualizado_en_iso > max.iso) ? { iso: x.actualizado_en_iso, txt: x.actualizado_en } : max), null);
  return { fecha, ultima: ultima?.txt || null, filas: items };
});
ruta('GET', '/api/logigho/estado', () => funcionLogigho({ accion: 'estado' }));
ruta('POST', '/api/logigho/conectar', ({ body }) => funcionLogigho({ accion: 'conectar', ...body }));
ruta('POST', '/api/logigho/sync', () => funcionLogigho({ accion: 'sync' }));

// ---- Pancake (Gasto de hoy por número para Día en vivo)
ruta('GET', '/api/pancake/estado', () => funcionPancake({ accion: 'estado' }));
ruta('POST', '/api/pancake/conectar', ({ body }) => funcionPancake({ accion: 'conectar', ...body }));
ruta('POST', '/api/pancake/sync', () => funcionPancake({ accion: 'sync' }));

// ---- Perfiles FB (bóveda cifrada AES-256-GCM vía Edge Function)
ruta('GET', '/api/perfiles/estado', () => funcionPerfiles({ accion: 'estado' }));
ruta('GET', '/api/perfiles', () => funcionPerfiles({ accion: 'listar' }));
ruta('POST', '/api/perfiles', ({ body }) => funcionPerfiles({ accion: 'guardar', ...body }));
ruta('PUT', '/api/perfiles/:id', ({ id, body }) => funcionPerfiles({ accion: 'guardar', id, ...body }));
ruta('POST', '/api/perfiles/importar', ({ body }) => funcionPerfiles({ accion: 'importar', filas: body.filas || [] }));
ruta('POST', '/api/perfiles/orden', ({ body }) => funcionPerfiles({ accion: 'reordenar', ids: body.ids || [] }));
ruta('DELETE', '/api/perfiles/:id', ({ id }) => funcionPerfiles({ accion: 'eliminar', id }));

export async function api(metodo, rutaCompleta, cuerpo) {
  const [camino, consulta = ''] = rutaCompleta.split('?');
  for (const r of rutas) {
    const m = r.metodo === metodo && camino.match(r.re);
    if (m) return r.fn({ id: m[1] ? Number(m[1]) : undefined, q: Object.fromEntries(new URLSearchParams(consulta)), body: cuerpo || {} });
  }
  throw new Error(`Ruta no encontrada: ${metodo} ${camino}`);
}
