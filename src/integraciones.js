// Conectores a APIs externas. Todas las llamadas salen del servidor
// (los tokens nunca llegan al navegador).
import { db, getConfig, registrar, transaccion } from './db.js';

const META_MSG_ACTION = 'onsite_conversion.messaging_conversation_started_7d';

function plantilla(url, vars) {
  return url.replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(vars[k] ?? ''));
}

function leerRuta(obj, ruta) {
  if (!ruta) return undefined;
  return ruta.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);
}

async function getJson(url, opciones = {}) {
  const res = await fetch(url, { ...opciones, signal: AbortSignal.timeout(20000) });
  const texto = await res.text();
  let json;
  try { json = JSON.parse(texto); } catch { json = { _texto: texto.slice(0, 500) }; }
  if (!res.ok) {
    const msg = json?.error?.message || json?.message || texto.slice(0, 200);
    throw new Error(`HTTP ${res.status}: ${msg}`);
  }
  return json;
}

// ---------- Meta Ads (gasto y, opcionalmente, mensajes) ----------
export async function metaDia(cfg, cuenta, fecha) {
  if (!cfg.meta_token) throw new Error('Falta el token de Meta');
  const version = cfg.meta_version || 'v21.0';
  const act = cuenta.startsWith('act_') ? cuenta : `act_${cuenta}`;
  const params = new URLSearchParams({
    fields: 'spend,actions',
    level: 'account',
    time_range: JSON.stringify({ since: fecha, until: fecha }),
    access_token: cfg.meta_token,
  });
  const json = await getJson(`https://graph.facebook.com/${version}/${act}/insights?${params}`);
  const fila = json.data?.[0];
  if (!fila) return { gasto: 0, mensajes: 0, crudo: json };
  const accion = (fila.actions || []).find((a) => a.action_type === (cfg.meta_accion_mensajes || META_MSG_ACTION));
  return { gasto: Number(fila.spend || 0), mensajes: Number(accion?.value || 0), crudo: fila };
}

// ---------- Pancake (mensajes / conversaciones nuevas) ----------
// La URL es configurable porque la API pública de Pancake puede cambiar;
// verifica la ruta exacta en su documentación (pages.fm -> Configuración -> API).
const PANCAKE_URL_DEF =
  'https://pages.fm/api/public_api/v1/pages/{page_id}/conversations?page_access_token={token}&since={since}&until={until}';

function tokenPancake(cfg, pageId) {
  for (const linea of (cfg.pancake_tokens || '').split(/\r?\n/)) {
    const [id, tok] = linea.split('=').map((s) => s?.trim());
    if (id === pageId && tok) return tok;
  }
  return cfg.pancake_token;
}

export async function pancakeDia(cfg, pageId, fecha) {
  const token = tokenPancake(cfg, pageId);
  if (!token) throw new Error('Falta el token de Pancake');
  const inicio = new Date(`${fecha}T00:00:00`);
  const fin = new Date(`${fecha}T23:59:59`);
  const url = plantilla(cfg.pancake_url || PANCAKE_URL_DEF, {
    page_id: pageId,
    token,
    since: Math.floor(inicio / 1000),
    until: Math.floor(fin / 1000),
    fecha,
  });
  const json = await getJson(url);
  const ruta = cfg.pancake_ruta_conteo; // ej: "total" si la API devuelve un conteo directo
  let mensajes = ruta ? Number(leerRuta(json, ruta) || 0) : undefined;
  if (mensajes === undefined) {
    const lista = json.conversations || json.data || [];
    mensajes = Array.isArray(lista) ? lista.length : 0;
  }
  return { mensajes, crudo: { conteo: mensajes } };
}

// ---------- App de ventas (genérica) ----------
export async function ventasDia(cfg, ref, fecha) {
  if (!cfg.ventas_url) throw new Error('Falta la URL de la app de ventas');
  const url = plantilla(cfg.ventas_url, { ref, fecha, token: cfg.ventas_token });
  const headers = cfg.ventas_token ? { Authorization: `Bearer ${cfg.ventas_token}` } : {};
  const json = await getJson(url, { headers });
  return {
    ventas: Number(leerRuta(json, cfg.ventas_ruta_cantidad || 'ventas') || 0),
    monto_ventas: Number(leerRuta(json, cfg.ventas_ruta_monto || 'monto') || 0),
    mensajes: cfg.ventas_ruta_mensajes ? Number(leerRuta(json, cfg.ventas_ruta_mensajes) || 0) : undefined,
    crudo: json,
  };
}

// ---------- Sincronización de un día ----------
export async function sincronizarDia(fecha) {
  const cfg = getConfig();
  const fuenteMsg = cfg.fuente_mensajes || 'meta'; // meta | pancake | ventas | manual
  const tiendas = db.prepare('SELECT * FROM tiendas WHERE activa = 1 ORDER BY orden').all();
  const resultados = [];

  for (const t of tiendas) {
    const r = { tienda: t.nombre, ok: [], errores: [] };
    const datos = {};
    if (t.meta_ad_account_id && cfg.meta_token) {
      try {
        const m = await metaDia(cfg, t.meta_ad_account_id, fecha);
        datos.gasto = m.gasto;
        if (fuenteMsg === 'meta') datos.mensajes = m.mensajes;
        r.ok.push('meta');
        registrar('sync', 'sincronizar', { tienda_id: t.id, fecha_datos: fecha, datos: { fuente: 'meta', ...m } });
      } catch (e) { r.errores.push(`Meta: ${e.message}`); }
    }
    if (fuenteMsg === 'pancake' && t.pancake_page_id && (cfg.pancake_token || cfg.pancake_tokens)) {
      try {
        const p = await pancakeDia(cfg, t.pancake_page_id, fecha);
        datos.mensajes = p.mensajes;
        r.ok.push('pancake');
        registrar('sync', 'sincronizar', { tienda_id: t.id, fecha_datos: fecha, datos: { fuente: 'pancake', ...p } });
      } catch (e) { r.errores.push(`Pancake: ${e.message}`); }
    }
    if (t.ventas_ref && cfg.ventas_url) {
      try {
        const v = await ventasDia(cfg, t.ventas_ref, fecha);
        datos.ventas = v.ventas;
        datos.monto_ventas = v.monto_ventas;
        if (fuenteMsg === 'ventas' && v.mensajes !== undefined) datos.mensajes = v.mensajes;
        r.ok.push('ventas');
        registrar('sync', 'sincronizar', { tienda_id: t.id, fecha_datos: fecha, datos: { fuente: 'ventas', ...v } });
      } catch (e) { r.errores.push(`Ventas: ${e.message}`); }
    }
    if (Object.keys(datos).length) {
      transaccion(() => guardarMetrica({ tienda_id: t.id, fecha, ...datos }, r.ok.join('+')));
    } else if (!r.errores.length) {
      r.errores.push('Sin conexión configurada para esta tienda');
    }
    resultados.push(r);
  }
  return resultados;
}

// Inserta o actualiza SOLO los campos recibidos (no pisa lo demás).
export function guardarMetrica(m, fuente = 'manual') {
  const campos = ['gasto', 'mensajes', 'ventas', 'monto_ventas'].filter((c) => m[c] !== undefined);
  const valores = campos.map((c) => (m[c] === '' || m[c] === null ? null : Number(m[c])));
  for (const c of ['gasto', 'mensajes']) {
    const i = campos.indexOf(c);
    if (i >= 0 && (valores[i] === null || Number.isNaN(valores[i]))) valores[i] = 0;
  }
  const cols = ['tienda_id', 'fecha', ...campos, 'fuente'];
  const set = [...campos, 'fuente'].map((c) => `${c} = excluded.${c}`).join(', ');
  db.prepare(
    `INSERT INTO metricas_diarias (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})
     ON CONFLICT(tienda_id, fecha) DO UPDATE SET ${set}, actualizado_en = datetime('now','localtime')`
  ).run(m.tienda_id, m.fecha, ...valores, fuente);
  registrar('metrica', 'guardar', {
    tienda_id: m.tienda_id,
    fecha_datos: m.fecha,
    datos: { fuente, ...Object.fromEntries(campos.map((c, i) => [c, valores[i]])) },
  });
}
