// =====================================================================
// Edge Function "pancake-sync": lee el gasto de HOY desde Pancake
// (pages.fm) usando User Access Token(s), sin regenerar tokens de página,
// y cruza por número de teléfono (últimos 10 dígitos) con logigho_hoy
// y tiendas.
//
// Acciones (body JSON):
//   { accion: 'estado' }
//   { accion: 'conectar', tokens: string, tasa_usd?: number, sincronizar?: boolean }
//   { accion: 'sync' }
//   { accion: 'cron' }
// =====================================================================
import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const PANCAKE_USER_API = 'https://pages.fm/api/v1';
const PANCAKE_PAGE_API = 'https://pages.fm/api/public_api/v1';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});

const responder = (cuerpo: unknown, status = 200) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const digitos = (s: unknown) => String(s ?? '').replace(/\.0+$/, '').replace(/\D/g, '').slice(-10);

function hoyBogota(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());
}

interface AjustesPancake {
  tokens?: string[];
  last_sync?: string | null;
  last_status?: string | null;
  pages_count?: number;
}

async function leerAjustes(): Promise<AjustesPancake> {
  const { data, error } = await db.rpc('pancake_leer_ajustes');
  if (error) throw new Error(`Falta ejecutar migración 008_pancake.sql (${error.message})`);
  return (data && typeof data === 'object' ? data : {}) as AjustesPancake;
}

async function guardarAjustes(patch: Partial<AjustesPancake>): Promise<AjustesPancake> {
  const actual = await leerAjustes();
  const siguiente: AjustesPancake = { ...actual, ...patch };
  const { error } = await db.rpc('pancake_guardar_ajustes', { datos: siguiente });
  if (error) throw new Error(`No pude guardar ajustes de Pancake: ${error.message}`);

  const estadoTxt = siguiente.last_status || (siguiente.tokens?.length ? 'Conectado' : 'Pendiente de conexión');
  await db.from('configuracion').upsert([
    { clave: 'pancake_estado', valor: estadoTxt },
    { clave: 'pancake_ultimo_sync', valor: siguiente.last_sync || '' },
  ]);
  return siguiente;
}

async function leerTasaUsd(): Promise<number> {
  const { data } = await db.from('configuracion').select('valor').eq('clave', 'pancake_tasa_usd').maybeSingle();
  const n = Number(data?.valor);
  return Number.isFinite(n) && n > 0 ? n : 4100;
}

async function pedirJson(url: string): Promise<Record<string, unknown>> {
  for (let intento = 0; intento < 2; intento++) {
    try {
      const resp = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
      const txt = await resp.text();
      if (resp.ok) return JSON.parse(txt);
      if (intento === 0 && (resp.status === 429 || resp.status >= 500)) {
        await new Promise((r) => setTimeout(r, 450));
        continue;
      }
      throw new Error(`HTTP ${resp.status}: ${txt.slice(0, 180)}`);
    } catch (e) {
      if (intento === 0) {
        await new Promise((r) => setTimeout(r, 450));
        continue;
      }
      throw e;
    }
  }
  throw new Error('Error consultando Pancake');
}

async function conConcurrencia<T, R>(items: T[], limite: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const salida: R[] = new Array(items.length);
  let idx = 0;
  const trabajadores = Array.from({ length: Math.min(limite, items.length) }, async () => {
    while (idx < items.length) {
      const i = idx++;
      salida[i] = await fn(items[i]);
    }
  });
  await Promise.all(trabajadores);
  return salida;
}

interface PaginaPancake {
  id: string;
  name: string;
  numero: string;
  pageToken: string;
  currency: string;
}

async function listarPaginasDeTokens(tokens: string[]): Promise<PaginaPancake[]> {
  const porNumero = new Map<string, PaginaPancake>();
  for (const token of tokens) {
    const data = await pedirJson(`${PANCAKE_USER_API}/pages?access_token=${encodeURIComponent(token)}`);
    if (data.success === false && data.message) {
      throw new Error(`Pancake rechazó el token: ${String(data.message)}`);
    }
    const cat = (data.categorized as Record<string, unknown>) || {};
    const lista = (Array.isArray(cat.activated) ? cat.activated : Array.isArray(data.pages) ? data.pages : []) as Array<Record<string, unknown>>;
    for (const p of lista) {
      const id = String(p.id || '').trim();
      const settings = (p.settings as Record<string, unknown>) || {};
      const pageToken = String(settings.page_access_token || p.page_access_token || '').trim();
      const extra = (p.platform_extra_info as Record<string, unknown>) || {};
      const numero = digitos(extra.display_phone_number || extra.phone_number || p.username || p.phone);
      if (!id || !pageToken || numero.length < 10) continue;
      if (!porNumero.has(numero)) {
        porNumero.set(numero, {
          id,
          name: String(p.name || numero),
          numero,
          pageToken,
          currency: String(p.currency || settings.currency || 'COP').toUpperCase(),
        });
      }
    }
  }
  return [...porNumero.values()];
}

async function datosHoyPagina(pag: PaginaPancake, since: number, until: number, tasaUsd: number) {
  const qBase = `page_access_token=${encodeURIComponent(pag.pageToken)}&since=${since}&until=${until}`;
  const [resFb, resCamp, resStats] = await Promise.all([
    pedirJson(`${PANCAKE_PAGE_API}/pages/${encodeURIComponent(pag.id)}/statistics/pages_campaigns?${qBase}&type=facebook`).catch(() => null),
    pedirJson(`${PANCAKE_PAGE_API}/pages/${encodeURIComponent(pag.id)}/statistics/pages_campaigns?${qBase}&type=by_id`).catch(() => null),
    pedirJson(`${PANCAKE_PAGE_API}/pages/${encodeURIComponent(pag.id)}/statistics/pages?${qBase}`).catch(() => null),
  ]);

  const extraerLista = (r: Record<string, unknown> | null) =>
    (r && Array.isArray(r.data) ? r.data : []) as Array<Record<string, unknown>>;

  const sumarLista = (lista: Array<Record<string, unknown>>) => {
    const vistos = new Set<string>();
    const unicas: Array<Record<string, unknown>> = [];
    for (const c of lista) {
      const claveCamp = String(c.campaign_id || c.id || c.name || c.campaign_name || '').trim();
      if (claveCamp && vistos.has(claveCamp)) continue;
      if (claveCamp) vistos.add(claveCamp);
      unicas.push(c);
    }

    // Excluir cuentas publicitarias sin entrega hoy ($0 gasto, 0 impresiones/resultados) cuando otra cuenta de la página sí está entregando
    const cuentasConEntrega = new Set<string>();
    for (const c of unicas) {
      const accId = String(c.account_id || c.ad_account_id || '').trim();
      if (!accId) continue;
      const sp = Number(c.spend ?? c.sum_spend ?? c.total_spend ?? 0);
      const imp = Number(c.impressions ?? c.sum_impressions ?? c.total_impressions ?? 0);
      const res = Number(c.results ?? c.messaging_conversation_started_7d ?? c.conversations ?? 0);
      if ((Number.isFinite(sp) && sp > 0) || (Number.isFinite(imp) && imp > 0) || (Number.isFinite(res) && res > 0)) {
        cuentasConEntrega.add(accId);
      }
    }

    let g = 0;
    let p = 0;
    for (const c of unicas) {
      const accId = String(c.account_id || c.ad_account_id || '').trim();
      if (cuentasConEntrega.size > 0 && accId && !cuentasConEntrega.has(accId)) continue;

      const esUsd = String(c.currency || pag.currency || '').toUpperCase() === 'USD';
      const factor = esUsd ? tasaUsd : 1;

      const rawSpend = Number(c.spend ?? c.sum_spend ?? c.total_spend ?? 0);
      if (Number.isFinite(rawSpend) && rawSpend > 0) g += rawSpend * factor;

      const st = String(c.status || c.ad_status || 'ACTIVE').toUpperCase();
      if (st !== 'PAUSED' && st !== 'DELETED' && st !== 'ARCHIVED') {
        const rawDaily = Number(c.daily_budget || 0);
        const rawLifetime = Number(c.lifetime_budget || 0);
        const nombreCamp = String(c.name || c.campaign_name || '');
        const mDias = nombreCamp.match(/(?:^|[^a-z0-9])(\d+)\s*d(?:ias|ías)?(?:[^a-z0-9]|$)/i);
        const diasNombre = mDias ? Number(mDias[1]) : 0;

        if (Number.isFinite(rawDaily) && rawDaily > 0) {
          const cleanDaily = esUsd && rawDaily > 500 ? rawDaily / 100 : rawDaily;
          p += cleanDaily * factor;
        } else if (Number.isFinite(rawLifetime) && rawLifetime > 0) {
          if (diasNombre > 0) {
            p += (rawLifetime / diasNombre) * factor;
          } else if (c.start_time && (c.stop_time || c.end_time)) {
            const diffDias = Math.max(1, Math.round((Date.parse(String(c.stop_time || c.end_time)) - Date.parse(String(c.start_time))) / 86400000));
            p += (rawLifetime / diffDias) * factor;
          }
        } else {
          let rawBudget = Number(c.budget || 0);
          if (Number.isFinite(rawBudget) && rawBudget > 0) {
            if (esUsd && rawBudget > 500) rawBudget = rawBudget / 100;
            const copVal = rawBudget * factor;
            if (copVal > 2000000 && diasNombre > 0) p += copVal / diasNombre;
            else if (copVal <= 2000000) p += copVal;
          }
        }
      }
    }
    return { gasto: g, presupuesto: p };
  };

  const fbRes = sumarLista(extraerLista(resFb));
  const campRes = sumarLista(extraerLista(resCamp));
  let gasto = Math.max(fbRes.gasto, campRes.gasto);
  const presupuesto = fbRes.presupuesto > 0 ? fbRes.presupuesto : campRes.presupuesto;

  let mensajes: number | null = null;
  if (resStats) {
    const statsList = extraerLista(resStats);
    let crmNew = 0;
    let crmInter = 0;
    for (const h of statsList) {
      const nc = Number(h.new_customer_count || 0) || 0;
      const ni = Number(h.new_inbox_count || 0) || 0;
      const ii = Number(h.inbox_interactive_count || 0) || 0;
      const ci = Number(h.customer_inbox_count || 0) || 0;
      const ic = Number(h.interaction_count || h.message_count || 0) || 0;
      crmNew += nc;
      crmInter += nc > 0 ? nc : (ni > 0 ? ni : (ii > 0 ? ii : (ci > 0 ? ci : ic)));
    }
    mensajes = Math.round(crmNew > 0 ? crmNew : crmInter);
  }

  // Respaldo: si pages_campaigns dio $0 pero hay presupuesto o mensajes, consultar statistics/ads
  let resAds: Record<string, unknown> | null = null;
  if (gasto === 0 && (presupuesto > 0 || (mensajes ?? 0) > 0)) {
    resAds = await pedirJson(`${PANCAKE_PAGE_API}/pages/${encodeURIComponent(pag.id)}/statistics/ads?${qBase}&type=by_id`).catch(() => null);
    const adsList = extraerLista(resAds);
    const adsVistos = new Set<string>();
    for (const ad of adsList) {
      const aid = String(ad.ad_id || ad.id || '').trim();
      if (aid && adsVistos.has(aid)) continue;
      if (aid) adsVistos.add(aid);
      const esUsd = String(ad.currency || pag.currency || '').toUpperCase() === 'USD';
      const rawSpend = Number(ad.spend ?? ad.sum_spend ?? ad.total_spend ?? 0);
      if (Number.isFinite(rawSpend) && rawSpend > 0) gasto += rawSpend * (esUsd ? tasaUsd : 1);
    }
  }

  const campOk = Boolean(resFb || resCamp || resAds);
  return {
    gasto: campOk ? Math.round(gasto * 100) / 100 : null,
    campOk,
    presupuesto: presupuesto > 0 ? Math.round(presupuesto * 100) / 100 : null,
    mensajes,
  };
}

async function sincronizarPancakeHoy() {
  const cfg = await leerAjustes();
  const tokens = (cfg.tokens || []).filter(Boolean);
  if (!tokens.length) {
    throw new Error('No hay token de Pancake configurado. Pégalo en Configuración.');
  }

  const hoy = hoyBogota();
  const since = Math.floor(Date.parse(`${hoy}T00:00:00-05:00`) / 1000);
  const until = Math.floor(Date.now() / 1000);
  const tasaUsd = await leerTasaUsd();

  const paginas = await listarPaginasDeTokens(tokens);
  const resultados = new Map<string, { pag: PaginaPancake; gasto: number | null; campOk: boolean; presupuesto: number | null; mensajes: number | null }>();

  // Pool asíncrono de 15 páginas en paralelo (sin esperar a la más lenta de un lote fijo)
  const salidas = await conConcurrencia(paginas, 15, async (pag) => {
    const m = await datosHoyPagina(pag, since, until, tasaUsd);
    return { pag, ...m };
  });
  for (const r of salidas) resultados.set(r.pag.numero, r);

  // Cargar filas actuales de logigho_hoy (de hoy) y tiendas (para cruzar por número)
  const [{ data: hoyRows }, { data: tiendas }] = await Promise.all([
    db.from('logigho_hoy').select('*').eq('fecha', hoy),
    db.from('tiendas').select('id, nombre, codigo, grupo, coordinador, trafiker, producto, bpo'),
  ]);

  const tiendaPorNumero = new Map<string, Record<string, unknown>>();
  for (const t of tiendas || []) {
    const d = digitos(t.codigo);
    if (d.length === 10) tiendaPorNumero.set(d, t);
  }

  const rowPorNumero = new Map<string, Record<string, unknown>>();
  for (const r of hoyRows || []) {
    const d = digitos(r.numero || r.clave_linea);
    if (d.length === 10) rowPorNumero.set(d, r);
  }

  const ahoraIso = new Date().toISOString();
  const upserts: Record<string, unknown>[] = [];
  let actualizadas = 0;
  let creadas = 0;

  for (const [numero, info] of resultados.entries()) {
    const existente = rowPorNumero.get(numero);
    const tienda = tiendaPorNumero.get(numero);

    if (existente) {
      actualizadas++;
      upserts.push({
        fecha: hoy,
        clave_linea: existente.clave_linea,
        tienda_id: existente.tienda_id ?? tienda?.id ?? null,
        linea: existente.linea,
        numero,
        grupo: existente.grupo ?? tienda?.grupo ?? null,
        coordinador: existente.coordinador ?? tienda?.coordinador ?? null,
        trafiker: existente.trafiker ?? tienda?.trafiker ?? null,
        producto: existente.producto ?? tienda?.producto ?? null,
        bpo: existente.bpo ?? tienda?.bpo ?? null,
        presupuesto: info.presupuesto ?? existente.presupuesto,
        gasto: info.gasto !== null ? info.gasto : Number(existente.gasto || 0),
        mensajes: info.mensajes !== null ? info.mensajes : (existente.mensajes ?? 0),
        cantadas: existente.cantadas ?? 0,
        cargadas: existente.cargadas ?? 0,
        entregas: existente.entregas ?? 0,
        devoluciones: existente.devoluciones ?? 0,
        pendientes: existente.pendientes ?? 0,
        valor_ventas: existente.valor_ventas ?? 0,
        actualizado_en: ahoraIso,
      });
    } else if (tienda || (info.gasto ?? 0) > 0 || (info.mensajes ?? 0) > 0) {
      creadas++;
      upserts.push({
        fecha: hoy,
        clave_linea: numero,
        tienda_id: tienda?.id ?? null,
        linea: String(tienda?.nombre || info.pag.name),
        numero,
        grupo: tienda?.grupo ?? null,
        coordinador: tienda?.coordinador ?? null,
        trafiker: tienda?.trafiker ?? null,
        producto: tienda?.producto ?? null,
        bpo: tienda?.bpo ?? null,
        presupuesto: info.presupuesto,
        gasto: info.gasto ?? 0,
        mensajes: info.mensajes ?? 0,
        cantadas: 0,
        cargadas: 0,
        entregas: 0,
        devoluciones: 0,
        pendientes: 0,
        valor_ventas: 0,
        actualizado_en: ahoraIso,
      });
    }
  }

  await db.from('logigho_hoy').delete().neq('fecha', hoy);
  if (upserts.length) {
    const { error } = await db.from('logigho_hoy').upsert(upserts, { onConflict: 'fecha,clave_linea' });
    if (error) throw new Error(error.message);
  }

  await guardarAjustes({
    pages_count: paginas.length,
    last_sync: ahoraIso,
    last_status: `OK · ${paginas.length} página(s) · ${actualizadas + creadas} emparejada(s)`,
  });

  return { ok: true, fecha: hoy, paginas: paginas.length, actualizadas, creadas, actualizado_en: ahoraIso };
}

async function obtenerEstado() {
  const cfg = await leerAjustes();
  const tokens = (cfg.tokens || []).filter(Boolean);
  return {
    conectado: tokens.length > 0,
    tokens_count: tokens.length,
    tokens_resumen: tokens.map((t) => `••••${t.slice(-6)}`),
    pages_count: cfg.pages_count || 0,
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
      const { data: auto } = await db.from('configuracion').select('valor').eq('clave', 'pancake_auto').maybeSingle();
      if (auto?.valor === '0') return responder({ omitido: 'sincronización automática de Pancake apagada' });
      return responder(await sincronizarPancakeHoy());
    }

    const { data: usuario, error } = await db.auth.getUser(token);
    if (error || !usuario?.user) return responder({ error: 'Inicia sesión de nuevo' }, 401);

    if (body.accion === 'estado') return responder(await obtenerEstado());

    if (body.accion === 'conectar') {
      const raw = String(body.tokens || '').split(/\r?\n|,/).map((s) => s.trim()).filter(Boolean);
      const actual = await leerAjustes();
      const tokens = raw.length ? raw : (actual.tokens || []);
      if (!tokens.length) return responder({ error: 'Pega al menos un User Access Token de Pancake' }, 400);

      const paginas = await listarPaginasDeTokens(tokens);
      await guardarAjustes({
        tokens,
        pages_count: paginas.length,
        last_status: `Conectado · ${paginas.length} línea(s) con número`,
      });

      const syncRes = body.sincronizar ? await sincronizarPancakeHoy() : null;
      return responder({ ok: true, paginas: paginas.length, estado: await obtenerEstado(), sync: syncRes });
    }

    if (body.accion === 'sync') {
      return responder(await sincronizarPancakeHoy());
    }

    return responder({ error: 'Acción desconocida' }, 400);
  } catch (e) {
    return responder({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
