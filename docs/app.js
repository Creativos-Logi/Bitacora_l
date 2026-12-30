import {
  api, esc, dinero, entero, pct, cprDe, hoy, sumarDias, rangoFechas, DIAS, diaSemana,
  fechaCorta, fechaLarga, diasDelMes, aviso, modal, TIPOS_NOTA, ICONOS_NOTA,
} from './js/util.js';
import { grafico, sparkline, tendencia, etiquetaTendencia } from './js/graficos.js';
import { sb, sesionActual, iniciarSesion, cerrarSesion } from './js/datos.js';
import { vPerfiles } from './js/perfiles.js';

// El día de trabajo SIEMPRE arranca en hoy; los datos mostrados son los del día anterior.
const CLAVE_FILTROS = 'bitacora.filtros';
const arrFiltro = (v) => (Array.isArray(v) ? v.filter(Boolean) : v ? [String(v)] : []);
const filtrosGuardados = () => {
  try {
    const g = JSON.parse(localStorage.getItem(CLAVE_FILTROS)) || {};
    return {
      producto: arrFiltro(g.producto),
      grupo: arrFiltro(g.grupo),
      coordinador: arrFiltro(g.coordinador),
      trafiker: arrFiltro(g.trafiker),
      q: typeof g.q === 'string' ? g.q : '',
    };
  } catch { return {}; }
};
const estado = { dia: hoy(), rangoHist: 14, ordenHist: 'orden', ordenTabla: { col: '', dir: '' }, rangoStats: '30', tiendaStats: '', filtroAbierto: '', filtros: { producto: [], grupo: [], coordinador: [], trafiker: [], q: '', ...filtrosGuardados() } };
const vista = document.getElementById('vista');
vista.addEventListener('click', (e) => {
  const btn = e.target.closest('.aviso-cerrar');
  if (btn) btn.closest('.aviso-banner')?.remove();
});

// ------------------------------------------------------------------ comunes
const opcionesTipo = (sel = '') => Object.entries(TIPOS_NOTA)
  .map(([k, v]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${v}</option>`).join('');

async function listaTiendas(soloActivas = true) {
  const t = await api('GET', '/api/tiendas');
  return soloActivas ? t.filter((x) => x.activa) : t;
}
const opcionesTiendas = (tiendas, sel = '', todas = 'Todas las tiendas') =>
  `${todas ? `<option value="">${todas}</option>` : ''}${tiendas.map((t) => `<option value="${t.id}" ${String(t.id) === String(sel) ? 'selected' : ''}>${esc(t.nombre)}</option>`).join('')}`;

// Barra de filtros común a todas las secciones: búsqueda + grupo / coordinador / trafiker.
// Se recuerda al cambiar de sección y al recargar la página.
const sinTildes = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const ATRIBUTOS_FILTRO = ['producto', 'grupo', 'coordinador', 'trafiker'];
// Tipo de tienda (columna "producto" del archivo de Drive: CAMISETAS, PIJAMAS…) como etiqueta pequeña junto al nombre
const etiquetaProducto = (t) => (t?.producto ? ` <span class="producto" title="Producto">${esc(t.producto)}</span>` : '');
const usaCantadas = (m) => Boolean(m && (m.cantadas != null || m.cargadas != null) && !(Number(m.cargadas) > 0) && Number(m.cantadas || 0) > 0);
const bannerSinCargadas = (txt) => (txt ? `<div class="aviso-banner">⚠️ <span>${esc(txt)}</span><button type="button" class="aviso-cerrar" aria-label="Cerrar advertencia" title="Cerrar advertencia">✕</button></div>` : '');
const tagCant = (titulo = 'No hubo ventas cargadas: calculado con ventas cantadas') => `<span class="tag-cant" title="${esc(titulo)}">cant.</span>`;
// Producto de cada tienda por id, para las filas que solo traen tienda_id (se refresca en cada cambio de sección)
const productos = new Map();
const cargarProductos = async () => { try { for (const t of await api('GET', '/api/tiendas')) productos.set(t.id, t.producto); } catch { /* sin etiqueta */ } };
const etiquetaProductoId = (id) => etiquetaProducto({ producto: productos.get(id) });
const hayFiltros = () => ATRIBUTOS_FILTRO.some((k) => arrFiltro(estado.filtros[k]).length > 0) || Boolean(estado.filtros.q);
function filtrosTiendas(tiendas) {
  const sel = (campo, etiqueta) => {
    const elegidos = arrFiltro(estado.filtros[campo]);
    // Opciones dinámicas: filtra tiendas según los OTROS filtros activos (+ elegidos para poder desmarcarlos)
    const compatibles = tiendas.filter((t) => ATRIBUTOS_FILTRO.every((k) => {
      if (k === campo) return true;
      const s = arrFiltro(estado.filtros[k]);
      return !s.length || s.includes(t[k]);
    }));
    const valores = [...new Set([...compatibles.map((t) => t[campo]), ...elegidos].filter(Boolean))].sort();
    if (!valores.length) return '';
    const abierto = estado.filtroAbierto === campo;
    const titulo = elegidos.length === 0 ? `${etiqueta}: todos`
      : elegidos.length === 1 ? `${etiqueta}: ${elegidos[0]}`
      : `${etiqueta} (${elegidos.length})`;
    return `<div class="filtro-multi" data-filtro-wrap="${campo}">
      <button type="button" class="filtro-btn${elegidos.length ? ' activo' : ''}" data-filtro-btn="${campo}" aria-expanded="${abierto}">${esc(titulo)} <span class="muted">▾</span></button>
      <div class="filtro-menu" ${abierto ? '' : 'hidden'}>
        <div class="filtro-top"><span>${esc(etiqueta)}</span>${elegidos.length ? `<button type="button" class="mini" data-filtro-limpiar="${campo}">Limpiar</button>` : '<span>Multi</span>'}</div>
        ${valores.map((v) => `<label class="filtro-opcion"><input type="checkbox" data-filtro-chk="${campo}" value="${esc(v)}" ${elegidos.includes(v) ? 'checked' : ''}><span>${esc(v)}</span></label>`).join('')}
      </div>
    </div>`;
  };
  return `<span class="filtros-grupo"><input type="search" data-busca placeholder="Buscar…" value="${esc(estado.filtros.q)}" title="Busca por tienda (y por el texto de cada sección)">
    ${sel('producto', 'Producto')}${sel('grupo', 'Grupo')}${sel('coordinador', 'Coordinador')}${sel('trafiker', 'Trafiker')}
    ${hayFiltros() ? '<button data-quitar-filtros title="Quitar la búsqueda y todos los filtros">✕ Quitar filtros</button>' : ''}</span>`;
}
// ¿La tienda cumple los filtros? "texto" es texto extra de la fila donde también puede coincidir la búsqueda.
function pasaFiltro(t, texto = '') {
  const f = estado.filtros;
  if (!ATRIBUTOS_FILTRO.every((k) => { const s = arrFiltro(f[k]); return !s.length || s.includes(t[k]); })) return false;
  const q = sinTildes(f.q).trim();
  return !q || sinTildes(t.nombre).includes(q) || sinTildes(texto).includes(q);
}
// Igual, para filas que solo traen tienda_id (métricas, notas, registro…). Filas sin tienda solo pasan si no hay filtro de grupo/coordinador/trafiker.
function pasaFiltroId(mapa, id, texto = '') {
  const t = mapa.get(id);
  if (t) return pasaFiltro(t, texto);
  const f = estado.filtros;
  const q = sinTildes(f.q).trim();
  return ATRIBUTOS_FILTRO.every((k) => !arrFiltro(f[k]).length) && (!q || sinTildes(texto).includes(q));
}
const mapaTiendas = (tiendas) => new Map(tiendas.map((t) => [t.id, t]));
let _filtrosDocEnlazado = false;
function enlazarFiltros(recargar) {
  const guardar = () => localStorage.setItem(CLAVE_FILTROS, JSON.stringify(estado.filtros));
  const cambiar = () => { guardar(); recargar(); };

  if (!_filtrosDocEnlazado) {
    _filtrosDocEnlazado = true;
    document.addEventListener('click', (e) => {
      if (!estado.filtroAbierto || e.target.closest('.filtro-multi')) return;
      estado.filtroAbierto = '';
      document.querySelectorAll('.filtro-menu').forEach((m) => { m.hidden = true; });
      document.querySelectorAll('[data-filtro-btn]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && estado.filtroAbierto) {
        estado.filtroAbierto = '';
        document.querySelectorAll('.filtro-menu').forEach((m) => { m.hidden = true; });
        document.querySelectorAll('[data-filtro-btn]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
      }
    });
  }

  vista.querySelectorAll('[data-filtro-btn]').forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    const campo = b.dataset.filtroBtn;
    const abrir = estado.filtroAbierto !== campo;
    estado.filtroAbierto = abrir ? campo : '';
    vista.querySelectorAll('[data-filtro-wrap]').forEach((w) => {
      const es = w.dataset.filtroWrap === estado.filtroAbierto;
      w.querySelector('.filtro-menu').hidden = !es;
      w.querySelector('[data-filtro-btn]').setAttribute('aria-expanded', String(es));
    });
  }));

  vista.querySelectorAll('[data-filtro-chk]').forEach((chk) => chk.addEventListener('change', () => {
    const campo = chk.dataset.filtroChk;
    const actuales = new Set(arrFiltro(estado.filtros[campo]));
    if (chk.checked) actuales.add(chk.value);
    else actuales.delete(chk.value);
    estado.filtros[campo] = [...actuales];
    estado.filtroAbierto = campo;
    cambiar();
  }));

  vista.querySelectorAll('[data-filtro-limpiar]').forEach((b) => b.addEventListener('click', () => {
    const campo = b.dataset.filtroLimpiar;
    estado.filtros[campo] = [];
    estado.filtroAbierto = campo;
    cambiar();
  }));

  vista.querySelector('[data-quitar-filtros]')?.addEventListener('click', () => {
    for (const k of ATRIBUTOS_FILTRO) estado.filtros[k] = [];
    estado.filtros.q = '';
    estado.filtroAbierto = '';
    cambiar();
  });

  const caja = vista.querySelector('[data-busca]');
  if (!caja) return;
  if (estado.enfocarBusqueda) { estado.enfocarBusqueda = false; caja.focus(); caja.setSelectionRange(caja.value.length, caja.value.length); }
  let espera;
  caja.addEventListener('input', () => {
    clearTimeout(espera);
    espera = setTimeout(() => { estado.filtros.q = caja.value; estado.enfocarBusqueda = true; cambiar(); }, 350);
  });
}

function selectorDia() {
  return `<div class="fila">
    <button class="icono" data-dia="-1" title="Día anterior">◀</button>
    <input type="date" id="dia" value="${estado.dia}">
    <button class="icono" data-dia="1" title="Día siguiente">▶</button>
    <button data-dia="hoy" ${estado.dia === hoy() ? 'disabled' : ''}>Hoy</button>
  </div>`;
}
function enlazarDia(recargar) {
  vista.querySelectorAll('[data-dia]').forEach((b) => b.addEventListener('click', () => {
    estado.dia = b.dataset.dia === 'hoy' ? hoy() : sumarDias(estado.dia, Number(b.dataset.dia));
    recargar();
  }));
  vista.querySelector('#dia')?.addEventListener('change', (e) => { if (e.target.value) { estado.dia = e.target.value; recargar(); } });
}

// Semáforo de CPR (umbrales editables en Configuración):
//   < bueno  -> verde "Muy bueno" · bueno..alerta -> amarillo "Riesgo" · > alerta -> rojo "Alerta"
const umbrales = () => ({ bueno: Number(estado.cfg?.cpr_bueno) || 700, alerta: Number(estado.cfg?.cpr_alerta) || 1000 });
function claseCpr(cpr) {
  if (cpr == null) return '';
  const u = umbrales();
  return cpr > u.alerta ? 'c-alerta' : cpr >= u.bueno ? 'c-riesgo' : 'c-ok';
}
function ordenarTabla(lista, getValor, getMetrica) {
  const { col, dir } = estado.ordenTabla;
  if (!col || !dir) return lista;
  return [...lista].sort((a, b) => {
    if (col === 'cpr' && dir === 'desc' && getMetrica) {
      const ma = getMetrica(a) || {}, mb = getMetrica(b) || {};
      const sa = ma.gasto > 0 && !ma.mensajes ? 1 : 0;
      const sb = mb.gasto > 0 && !mb.mensajes ? 1 : 0;
      if (sa !== sb) return sb - sa;
      if (sa) return (mb.gasto || 0) - (ma.gasto || 0);
    }
    const va = getValor(a, col), vb = getValor(b, col);
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    return dir === 'desc' ? vb - va : va - vb;
  });
}
const thOrd = (col, etiqueta) => {
  const activo = estado.ordenTabla.col === col && estado.ordenTabla.dir;
  const flecha = activo === 'desc' ? ' ▼' : activo === 'asc' ? ' ▲' : '';
  return `<th class="num ordenable${activo ? ' activo' : ''}" data-ord="${col}" data-etq="${esc(etiqueta)}" title="Clic para ordenar por ${esc(etiqueta)} (lista → mayor a menor → menor a mayor)">${esc(etiqueta)}${flecha}</th>`;
};
const rotarOrden = (col) => {
  const o = estado.ordenTabla;
  estado.ordenTabla = o.col !== col ? { col, dir: 'desc' } : o.dir === 'desc' ? { col, dir: 'asc' } : { col: '', dir: '' };
};
const actualizarCabecerasOrd = (thead) => thead?.querySelectorAll('th[data-ord]').forEach((th) => {
  const act = estado.ordenTabla.col === th.dataset.ord && estado.ordenTabla.dir;
  th.classList.toggle('activo', Boolean(act));
  th.textContent = `${th.dataset.etq}${act === 'desc' ? ' ▼' : act === 'asc' ? ' ▲' : ''}`;
});
const leyendaSemaforo = () => {
  const u = umbrales();
  return `<span class="leyenda"><span class="c-ok">✔ Muy bueno &lt; ${dinero(u.bueno)}</span>
    <span class="c-riesgo">● Riesgo ${dinero(u.bueno)}–${dinero(u.alerta)}</span><span class="c-alerta">▲ Alerta &gt; ${dinero(u.alerta)}</span></span>`;
};
function estadoCpr({ gasto, mensajes, cpr }) {
  const u = umbrales();
  if (gasto > 0 && !mensajes) return { clase: 'critico', texto: '✖ Gasta sin mensajes', nivel: 3 };
  if (cpr == null) return { clase: 'neutro', texto: gasto === 0 ? '● Sin gasto' : '● Sin datos', nivel: -1 };
  if (cpr > u.alerta) return { clase: 'critico', texto: '▲ Alerta', nivel: 2 };
  if (cpr >= u.bueno) return { clase: 'aviso', texto: '● Riesgo', nivel: 1 };
  return { clase: 'ok', texto: '✔ Muy bueno', nivel: 0 };
}

// ---- Notas compactas: un ícono por tipo + el texto (2 líneas, "ver más" si es largo). Clic = editar.
const notasPorId = new Map();
const leyendaNotas = () => `<span class="leyenda-notas">${Object.entries(TIPOS_NOTA).map(([k, v]) => `${ICONOS_NOTA[k]} ${esc(v)}`).join(' · ')}</span>`;
function notasHtml(notas, { max = 2, umbral = 110 } = {}) {
  if (!notas.length) return '<span class="muted pequeño">Sin cambios hoy</span>';
  const item = (n) => {
    notasPorId.set(n.id, n);
    return `<div class="nota" data-editar-nota="${n.id}" title="${esc(TIPOS_NOTA[n.tipo] || n.tipo)} · clic para editar">
      <span class="nota-ico">${ICONOS_NOTA[n.tipo] || '📝'}</span>
      <span class="nota-txt">${esc(n.descripcion)}${n.descripcion.length > umbral ? ' <span class="ver-mas" data-vermas>ver más</span>' : ''}</span></div>`;
  };
  const resto = notas.slice(max);
  return `<div class="notas">${notas.slice(0, max).map(item).join('')}
    ${resto.length ? `<div class="notas-resto" hidden>${resto.map(item).join('')}</div><span class="ver-mas" data-mas>+${resto.length} más</span>` : ''}</div>`;
}
async function editarNota(n) {
  if (!n) return;
  const v = await modal(`<h3>Editar nota${n.nombre ? ` · ${esc(n.nombre)}` : ''}</h3>
    <div class="formulario" style="grid-template-columns:1fr">
      <label class="campo">Tipo de cambio<select name="tipo">${opcionesTipo(n.tipo)}</select></label>
      <label class="campo">Fecha del cambio<input type="date" name="fecha" value="${n.fecha}" required></label>
      <label class="campo">¿Qué hiciste?<textarea name="descripcion" required style="min-height:140px">${esc(n.descripcion)}</textarea></label>
    </div>`, { eliminar: true });
  if (!v) return;
  try {
    if (v._eliminar) {
      if (!confirm('¿Eliminar esta nota?')) return;
      await api('DELETE', `/api/notas/${n.id}`); aviso('Nota eliminada');
    } else { await api('PUT', `/api/notas/${n.id}`, v); aviso('Nota actualizada'); }
    navegar();
  } catch (e) { aviso(e.message, true); }
}
vista.addEventListener('click', (e) => {
  const mas = e.target.closest('[data-mas]');
  if (mas) { const r = mas.previousElementSibling; r.hidden = !r.hidden; mas.textContent = r.hidden ? `+${r.children.length} más` : 'ver menos'; return; }
  const vm = e.target.closest('[data-vermas]');
  if (vm) { e.stopPropagation(); const n = vm.closest('.nota'); n.classList.toggle('abierta'); vm.textContent = n.classList.contains('abierta') ? 'ver menos' : 'ver más'; return; }
  const n = e.target.closest('[data-editar-nota]');
  if (n) editarNota(notasPorId.get(Number(n.dataset.editarNota)));
});

async function nuevaNota(tienda, fecha) {
  const v = await modal(`<h3>Nota de cambio · ${esc(tienda.nombre)}</h3>
    <p class="muted pequeño">Se guarda solo para esta tienda el ${fechaLarga(fecha)}. No afecta otros días ni otras tiendas.</p>
    <div class="formulario" style="grid-template-columns:1fr">
      <label class="campo">Tipo de cambio<select name="tipo">${opcionesTipo()}</select></label>
      <label class="campo">Fecha del cambio<input type="date" name="fecha" value="${fecha}" required></label>
      <label class="campo">¿Qué hiciste?<textarea name="descripcion" required placeholder="Ej: monté campaña nueva de mensajes con presupuesto $50.000"></textarea></label>
    </div>`);
  if (!v) return false;
  await api('POST', '/api/notas', { tienda_id: tienda.id, ...v });
  aviso('Nota guardada');
  return true;
}

// ------------------------------------------------------------------ 📋 Bitácora del día
async function vBitacora() {
  const d = await api('GET', `/api/tablero?dia=${estado.dia}`);
  const todas = d.tiendas;
  const filtradas = todas.filter((t) => pasaFiltro(t, t.notas.map((n) => n.descripcion).join(' ')));
  const nOcultas = filtradas.filter((t) => t.oculta).length;
  d.tiendas = estado.verOcultas ? filtradas : filtradas.filter((t) => !t.oculta);
  vista.innerHTML = `
    <div class="cabecera">
      <div><h2>Bitácora del día</h2>
        <div class="sub">Día de trabajo <b>${fechaLarga(d.dia)}</b> · se llenan los datos del <b>${fechaLarga(d.fecha_datos)}</b></div>
        <div style="margin-top:6px">${leyendaSemaforo()}</div>
        <div class="sub" style="margin-top:4px">${leyendaNotas()}</div></div>
      <div class="fila">${selectorDia()}
        ${filtrosTiendas(todas)}
        ${nOcultas ? `<button id="ocultas" title="Tiendas que no vienen en el archivo de ese día o están desactivadas">${estado.verOcultas ? 'Ocultar' : 'Mostrar'} ocultas (${nOcultas})</button>` : ''}
        <button id="sync" title="Traer datos de Meta / Pancake / ventas">⟳ Actualizar datos</button></div>
    </div>
    ${d.tiendas.length ? '<div id="aviso-cargadas"></div><div class="kpis" id="kpis-bitacora"></div>' : ''}
    <div class="tarjeta tabla-wrap">
      ${d.tiendas.length ? `<table>
        <thead><tr><th class="pos">#</th><th>Tienda</th>${thOrd('presupuesto', 'Presupuesto')}${thOrd('gasto', 'Gasto')}${thOrd('mensajes', 'Mensajes')}
          ${thOrd('cpr', 'CPR')}<th>Estado</th><th class="num">vs día ant.</th>${thOrd('cpr7d', 'CPR 7d')}
          ${thOrd('ventas', 'Ventas')}${thOrd('costoventa', 'Costo/venta')}<th>Cambios de hoy (${fechaCorta(d.dia)})</th></tr></thead>
        <tbody></tbody><tfoot></tfoot></table>`
      : nOcultas ? `<div class="vacio">Las ${nOcultas} tienda(s) filtradas están ocultas (no vienen con actividad en el archivo de ese día). Pulsa <b>Mostrar ocultas (${nOcultas})</b> arriba para verlas.</div>`
      : '<div class="vacio">Aún no hay tiendas. <a href="#tiendas">Agrega tus tiendas</a> para empezar.</div>'}
    </div>`;
  enlazarDia(vBitacora);
  enlazarFiltros(vBitacora);
  vista.querySelector('#ocultas')?.addEventListener('click', () => { estado.verOcultas = !estado.verOcultas; vBitacora(); });
  if (!d.tiendas.length) return;

  const kpisEl = vista.querySelector('#kpis-bitacora');
  const tbody = vista.querySelector('tbody');
  const tfoot = vista.querySelector('tfoot');
  const fila = (t, i) => {
    const m = t.metrica || {};
    const cpr = cprDe(m.gasto, m.mensajes);
    const cprPrev = t.previa ? cprDe(t.previa.gasto, t.previa.mensajes) : null;
    const delta = cpr != null && cprPrev ? (cpr / cprPrev - 1) * 100 : null;
    const est = estadoCpr({ gasto: m.gasto, mensajes: m.mensajes, cpr });
    const celda = (campo, val) => `<input class="celda" data-campo="${campo}" inputmode="decimal" value="${val ?? ''}" placeholder="—">`;
    return `<tr data-id="${t.id}" data-nombre="${esc(t.nombre.toLowerCase())}" class="${t.oculta ? 'oculta' : ''}">
      <td class="pos">${i + 1}</td>
      <td><b>${esc(t.nombre)}</b>${etiquetaProducto(t)}${t.desactiva ? ' <span class="estado neutro" title="En el archivo de Drive viene como DESACTIVA">desactiva</span>' : ''}${t.oculta ? ` <span class="estado neutro">${t.metrica ? 'sin gasto' : 'no viene hoy'}</span>` : ''}${t.grupo || t.coordinador ? `<div class="muted pequeño">${esc([t.grupo, t.coordinador, t.trafiker].filter(Boolean).join(' · '))}</div>` : ''}</td>
      <td class="num">${m.presupuesto ? `${dinero(m.presupuesto)}<div class="pequeño ${m.gasto > m.presupuesto * 1.05 ? 'delta-mal' : 'muted'}">${Math.round((m.gasto || 0) / m.presupuesto * 100)}% gastado</div>` : '<span class="muted">—</span>'}</td>
      <td class="num">${celda('gasto', m.gasto)}</td>
      <td class="num">${celda('mensajes', m.mensajes)}</td>
      <td class="num ${claseCpr(cpr)}"><b>${dinero(cpr)}</b></td>
      <td><span class="estado ${est.clase}">${est.texto}</span></td>
      <td class="num ${delta > 0 ? 'delta-mal' : delta < 0 ? 'delta-bien' : ''}">${delta == null ? '—' : `${delta > 0 ? '▲' : '▼'} ${pct(delta)}`}</td>
      <td class="num muted">${dinero(t.cpr_prom7)}</td>
      <td class="num">${celda('ventas', m.ventas)}${m.cantadas != null || m.cargadas != null ? (usaCantadas(m) ? `<div class="pequeño aviso-texto" title="No hubo ventas cargadas: se muestra con ventas cantadas">⚠️ sin cargadas · cant: ${entero(m.cantadas ?? 0)}</div>` : `<div class="muted pequeño">cant: ${entero(m.cantadas ?? 0)} · carg: ${entero(m.cargadas ?? 0)}</div>`) : ''}</td>
      <td class="num">${m.ventas > 0 ? `${dinero(m.gasto / m.ventas)}${usaCantadas(m) ? tagCant() : ''}` : '—'}</td>
      <td class="notas-celda"><button class="mini" data-nota="${t.id}">+ Nota</button>
        ${t.notas.length ? notasHtml(t.notas) : ''}</td>
    </tr>`;
  };
  const valBitacora = (t, col) => {
    const m = t.metrica || {};
    if (col === 'presupuesto') return m.presupuesto ?? null;
    if (col === 'gasto') return m.gasto ?? null;
    if (col === 'mensajes') return m.mensajes ?? null;
    if (col === 'cpr') return cprDe(m.gasto, m.mensajes);
    if (col === 'cpr7d') return t.cpr_prom7 ?? null;
    if (col === 'ventas') return m.ventas ?? null;
    if (col === 'costoventa') return m.ventas > 0 ? m.gasto / m.ventas : null;
    return null;
  };
  const pintar = () => {
    const listaOrd = ordenarTabla(d.tiendas, valBitacora, (t) => t.metrica);
    tbody.innerHTML = listaOrd.map(fila).join('');
    const tot = d.tiendas.reduce((a, t) => {
      const m = t.metrica || {};
      a.g += m.gasto || 0; a.m += m.mensajes || 0; a.v += m.ventas || 0; a.p += m.presupuesto || 0;
      a.can += m.cantadas || 0; a.car += m.cargadas || 0;
      if (m.cantadas != null || m.cargadas != null) a.logi++;
      if (usaCantadas(m)) a.sinCar++;
      return a;
    }, { g: 0, m: 0, v: 0, p: 0, can: 0, car: 0, logi: 0, sinCar: 0 });
    const cprTot = cprDe(tot.g, tot.m);
    const todoSinCar = tot.logi > 0 && tot.car === 0 && (tot.can > 0 || tot.v > 0);
    const avisoEl = vista.querySelector('#aviso-cargadas');
    if (avisoEl) {
      avisoEl.innerHTML = todoSinCar
        ? bannerSinCargadas('No hubo ventas cargadas este día; las ventas y el costo/venta se muestran con ventas cantadas.')
        : tot.sinCar > 0
          ? bannerSinCargadas(`${tot.sinCar} tienda(s) no tuvieron ventas cargadas este día y se muestran con ventas cantadas.`)
          : '';
    }
    if (kpisEl) {
      const usoP = tot.p ? `${Math.round(tot.g / tot.p * 100)}% del presupuesto` : '—';
      const convTxt = tot.v && tot.m ? `Conv. ${(tot.v / tot.m * 100).toFixed(1)}%` : '—';
      const cvTot = tot.v ? `Costo/venta ${dinero(tot.g / tot.v)}${todoSinCar ? ' (cantadas)' : ''}` : '—';
      const detV = tot.can || tot.car ? (todoSinCar ? `<span class="aviso-texto">⚠️ Sin cargadas · usa cant: ${entero(tot.can)}</span>` : `cant: ${entero(tot.can)} · carg: ${entero(tot.car)}`) : '—';
      kpisEl.innerHTML = `
        <div class="kpi"><div class="etq">Presupuesto</div><div class="valor">${tot.p ? dinero(tot.p) : '—'}</div><div class="det muted">${d.tiendas.length} tienda(s)</div></div>
        <div class="kpi"><div class="etq">Gasto total</div><div class="valor">${dinero(tot.g)}</div><div class="det muted">${usoP}</div></div>
        <div class="kpi"><div class="etq">Mensajes</div><div class="valor">${entero(tot.m)}</div><div class="det muted">${convTxt}</div></div>
        <div class="kpi"><div class="etq">CPR global</div><div class="valor ${claseCpr(cprTot)}">${dinero(cprTot)}</div><div class="det muted">${cvTot}</div></div>
        <div class="kpi"><div class="etq">Ventas</div><div class="valor">${entero(tot.v)}</div><div class="det muted">${detV}</div></div>`;
    }
    tfoot.innerHTML = `<tr><td></td><td>Total (${d.tiendas.length})</td><td class="num">${tot.p ? dinero(tot.p) : ''}</td><td class="num">${dinero(tot.g)}</td><td class="num">${entero(tot.m)}</td>
      <td class="num">${dinero(cprTot)}</td><td colspan="3"></td><td class="num">${entero(tot.v)}</td>
      <td class="num">${tot.v ? `${dinero(tot.g / tot.v)}${todoSinCar ? tagCant('Calculado con ventas cantadas') : ''}` : '—'}</td><td></td></tr>`;
  };
  pintar();

  tbody.addEventListener('change', async (e) => {
    const inp = e.target.closest('input.celda');
    if (!inp) return;
    const id = Number(inp.closest('tr').dataset.id);
    const t = d.tiendas.find((x) => x.id === id);
    try {
      t.metrica = await api('PUT', '/api/metricas', { tienda_id: id, fecha: d.fecha_datos, [inp.dataset.campo]: inp.value });
      const foco = document.activeElement?.dataset?.campo;
      const focoFila = document.activeElement?.closest?.('tr')?.dataset.id;
      pintar();
      const nueva = tbody.querySelector(`tr[data-id="${id}"] input[data-campo="${inp.dataset.campo}"]`);
      nueva?.classList.add('guardado');
      if (foco && focoFila) tbody.querySelector(`tr[data-id="${focoFila}"] input[data-campo="${foco}"]`)?.focus();
    } catch (err) { aviso(err.message, true); }
  });
  tbody.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.target.matches('input.celda')) return;
    const campo = e.target.dataset.campo;
    const filas = [...tbody.querySelectorAll('tr:not([hidden])')];
    const i = filas.indexOf(e.target.closest('tr'));
    e.target.blur();
    filas[i + (e.shiftKey ? -1 : 1)]?.querySelector(`input[data-campo="${campo}"]`)?.focus();
  });
  tbody.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-nota]');
    if (!b) return;
    const t = d.tiendas.find((x) => x.id === Number(b.dataset.nota));
    if (await nuevaNota(t, d.dia)) vBitacora();
  });
  vista.querySelector('thead')?.addEventListener('click', (e) => {
    const th = e.target.closest('th[data-ord]');
    if (!th) return;
    rotarOrden(th.dataset.ord);
    actualizarCabecerasOrd(th.closest('thead'));
    pintar();
  });
  vista.querySelector('#sync').addEventListener('click', () => sincronizar(d.fecha_datos, vBitacora));
}

// ------------------------------------------------------------------ ⚡ Día en vivo (LogiGho · solo HOY)
async function vEnVivo() {
  vista.innerHTML = '<div class="tarjeta carga-inicial"><div class="spinner grande"></div><div>Cargando datos de hoy…</div></div>';
  const d = await api('GET', '/api/logigho/hoy');
  const todas = d.filas || [];
  const filtradas = todas.filter((t) => pasaFiltro(t, `${t.linea || ''} ${t.numero || ''} ${t.bpo || ''}`));
  const tot = filtradas.reduce((a, r) => {
    a.g += r.gasto || 0;
    a.m += r.mensajes || 0;
    a.can += r.cantadas || 0;
    a.car += r.cargadas || 0;
    a.ent += r.entregas || 0;
    a.dev += r.devoluciones || 0;
    a.p += r.presupuesto || 0;
    a.v += r.valor_ventas || 0;
    if (usaCantadas(r)) a.sinCar++;
    return a;
  }, { g: 0, m: 0, can: 0, car: 0, ent: 0, dev: 0, p: 0, v: 0, sinCar: 0 });
  const cprGlobal = cprDe(tot.g, tot.m);
  const todoSinCarHoy = tot.car === 0 && tot.can > 0;
  const avisoEnVivo = todoSinCarHoy
    ? bannerSinCargadas('Aún no hay ventas cargadas hoy; el costo/venta se muestra con ventas cantadas.')
    : tot.sinCar > 0
      ? bannerSinCargadas(`${tot.sinCar} línea(s) aún no tienen ventas cargadas hoy; su costo/venta usa cantadas.`)
      : '';
  const costoVentaDe = (r) => {
    const v = (r.cargadas || 0) > 0 ? r.cargadas : (r.cantadas || 0);
    return v > 0 && (r.gasto || 0) > 0 ? r.gasto / v : null;
  };
  const valEnVivo = (r, col) => {
    if (col === 'presupuesto') return r.presupuesto ?? null;
    if (col === 'gasto') return r.gasto ?? null;
    if (col === 'mensajes') return r.mensajes ?? null;
    if (col === 'cpr') return cprDe(r.gasto, r.mensajes);
    if (col === 'cantadas') return r.cantadas ?? null;
    if (col === 'cargadas') return r.cargadas ?? null;
    if (col === 'costoventa') return costoVentaDe(r);
    if (col === 'valor_ventas') return r.valor_ventas ?? null;
    return null;
  };
  const filasOrd = ordenarTabla(filtradas, valEnVivo, (r) => r);

  vista.innerHTML = `
    <div class="cabecera">
      <div><h2>⚡ Día en vivo (LogiGho)</h2>
        <div class="sub">Hoy <b>${fechaLarga(d.fecha)}</b> · mensajes y gasto de Pancake · ventas de LogiGho (no afecta gasto/mensajes de Drive)
          ${d.ultima ? `· última actualización: <b>${esc(d.ultima)}</b>` : ''}</div>
        <div style="margin-top:6px">${leyendaSemaforo()}</div></div>
      <div class="fila">${filtrosTiendas(todas)}
        <button id="sync-logigho" class="primario">⟳ Actualizar hoy</button></div>
    </div>
    <div class="kpis">
      ${avisoEnVivo}
      <div class="kpi"><div class="etq">Gasto hoy</div><div class="valor">${dinero(tot.g)}</div><div class="det muted">${filtradas.length} línea(s)</div></div>
      <div class="kpi"><div class="etq">Mensajes hoy</div><div class="valor">${entero(tot.m)}</div><div class="det muted">Pancake en vivo</div></div>
      <div class="kpi"><div class="etq">CPR actual</div><div class="valor ${claseCpr(cprGlobal)}">${dinero(cprGlobal)}</div><div class="det muted">${tot.can ? `Costo/cantada ${dinero(tot.g / tot.can)}` : '—'}</div></div>
      <div class="kpi"><div class="etq">Ventas cantadas</div><div class="valor">${entero(tot.can)}</div><div class="det muted">${tot.m ? `Conv. ${(tot.can / tot.m * 100).toFixed(1)}%` : '—'}</div></div>
      <div class="kpi"><div class="etq">Ventas cargadas</div><div class="valor">${entero(tot.car)}</div><div class="det ${todoSinCarHoy ? 'aviso-texto' : 'muted'}">${todoSinCarHoy ? '⚠️ Sin cargadas (usa cantadas)' : (tot.v ? dinero(tot.v, true) : '—')}</div></div>
    </div>
    <div class="tarjeta tabla-wrap">
      ${filtradas.length ? `<table>
        <thead><tr><th class="pos">#</th><th>Tienda / Línea</th>${thOrd('presupuesto', 'Presupuesto')}${thOrd('gasto', 'Gasto')}
          ${thOrd('mensajes', 'Mensajes')}${thOrd('cpr', 'CPR')}<th>Estado</th>
          ${thOrd('cantadas', 'Cantadas')}${thOrd('cargadas', 'Cargadas')}${thOrd('costoventa', 'Costo/venta')}<th class="num">Ent. / Dev.</th>${thOrd('valor_ventas', 'Valor ventas')}</tr></thead>
        <tbody>${filasOrd.map((r, i) => {
          const cpr = cprDe(r.gasto, r.mensajes);
          const est = estadoCpr({ gasto: r.gasto, mensajes: r.mensajes, cpr });
          const meta = [r.grupo, r.coordinador, r.trafiker, r.bpo].filter(Boolean).join(' · ');
          const diffP = r.presupuesto && r.presupuesto_anterior ? r.presupuesto - r.presupuesto_anterior : 0;
          const badgeP = Math.abs(diffP) >= 1000
            ? `<div class="pequeño ${diffP > 0 ? 'delta-bien' : 'delta-mal'}" title="Último día: ${dinero(r.presupuesto_anterior)}">${diffP > 0 ? '▲ +' : '▼ -'}${dinero(Math.abs(diffP), true)} vs ant.</div>`
            : '';
          return `<tr>
            <td class="pos">${i + 1}</td>
            <td><b>${esc(r.nombre)}</b>${etiquetaProducto(r)}${r.numero ? ` <span class="muted pequeño">${esc(r.numero)}</span>` : ''}
              ${meta ? `<div class="muted pequeño">${esc(meta)}</div>` : ''}</td>
            <td class="num">${r.presupuesto ? `${dinero(r.presupuesto)}<div class="pequeño ${r.gasto > r.presupuesto * 1.05 ? 'delta-mal' : 'muted'}">${Math.round((r.gasto || 0) / r.presupuesto * 100)}%</div>${badgeP}` : '<span class="muted">—</span>'}</td>
            <td class="num">${dinero(r.gasto)}</td>
            <td class="num">${entero(r.mensajes)}</td>
            <td class="num ${claseCpr(cpr)}"><b>${dinero(cpr)}</b></td>
            <td><span class="estado ${est.clase}">${est.texto}</span></td>
            <td class="num">${entero(r.cantadas)}</td>
            <td class="num">${usaCantadas(r) ? `${entero(r.cargadas)} <span class="aviso-texto" title="Sin ventas cargadas: Costo/venta usa cantadas">⚠️</span>` : entero(r.cargadas)}</td>
            <td class="num" title="${(r.cargadas || 0) > 0 ? 'Gasto ÷ cargadas' : 'No hubo ventas cargadas: Gasto ÷ cantadas'}">${dinero(costoVentaDe(r))}${costoVentaDe(r) != null && usaCantadas(r) ? tagCant() : ''}</td>
            <td class="num muted">${entero(r.entregas)} / ${entero(r.devoluciones)}</td>
            <td class="num">${r.valor_ventas ? dinero(r.valor_ventas) : '—'}</td>
          </tr>`;
        }).join('')}</tbody>
        <tfoot><tr><td></td><td>Total (${filtradas.length})</td><td class="num">${tot.p ? dinero(tot.p) : ''}</td>
          <td class="num">${dinero(tot.g)}</td><td class="num">${entero(tot.m)}</td><td class="num">${dinero(cprGlobal)}</td><td></td>
          <td class="num">${entero(tot.can)}</td><td class="num">${entero(tot.car)}</td>
          <td class="num">${dinero((tot.car > 0 ? tot.car : tot.can) > 0 ? tot.g / (tot.car > 0 ? tot.car : tot.can) : null)}${todoSinCarHoy && tot.g > 0 ? tagCant() : ''}</td>
          <td class="num muted">${entero(tot.ent)} / ${entero(tot.dev)}</td><td class="num">${tot.v ? dinero(tot.v) : '—'}</td></tr></tfoot>
      </table>` : `<div class="vacio">No hay datos de hoy sincronizados desde LogiGho todavía.<br><br>
        Configura tu token o usuario en <a href="#integraciones">⚙️ Configuración</a> y pulsa <b>⟳ Actualizar hoy</b>.</div>`}
    </div>`;

  enlazarFiltros(vEnVivo);
  vista.querySelector('thead')?.addEventListener('click', (e) => {
    const th = e.target.closest('th[data-ord]');
    if (!th) return;
    rotarOrden(th.dataset.ord);
    vEnVivo();
  });
  vista.querySelector('#sync-logigho').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const txtOriginal = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Actualizando…';

    const overlay = document.createElement('div');
    overlay.className = 'carga-overlay';
    overlay.innerHTML = `<div class="carga-caja">
      <div class="carga-cab"><div class="spinner"></div><div><b>Actualizando Día en vivo</b><div class="muted pequeño">Esto puede tardar unos segundos…</div></div></div>
      <ul class="carga-pasos">
        <li data-paso="logigho" class="activo">⏳ Consultando LogiGho (ventas hoy y días anteriores)…</li>
        <li data-paso="pancake">⏸️ Esperando Pancake (mensajes y gasto de hoy)…</li>
        <li data-paso="tabla">⏸️ Esperando recarga del tablero…</li>
      </ul>
    </div>`;
    document.body.append(overlay);

    const paso = (nombre, clase, texto) => {
      const el = overlay.querySelector(`[data-paso="${nombre}"]`);
      if (!el) return;
      el.className = clase;
      el.textContent = texto;
    };

    const msgs = [];
    let huboOk = false;
    try {
      try {
        const rLogi = await api('POST', '/api/logigho/sync');
        const t = `LogiGho: ${rLogi.lineas} hoy${rLogi.historico_actualizadas ? ` · ${rLogi.historico_actualizadas} nuevos` : ''}`;
        msgs.push(t);
        paso('logigho', 'ok', `✔ ${t}`);
        huboOk = true;
      } catch (err) {
        msgs.push(`LogiGho: ${err.message}`);
        paso('logigho', 'error', `✖ LogiGho: ${err.message}`);
      }

      paso('pancake', 'activo', '⏳ Consultando Pancake (mensajes y gasto de hoy)…');
      try {
        const rPan = await api('POST', '/api/pancake/sync');
        const t = `Pancake: ${rPan.actualizadas + rPan.creadas} líneas`;
        msgs.push(t);
        paso('pancake', 'ok', `✔ ${t}`);
        huboOk = true;
      } catch (err) {
        if (/No hay token de Pancake|no está publicada/i.test(err.message)) {
          paso('pancake', '', '● Pancake: sin configurar');
        } else {
          msgs.push(`Pancake: ${err.message}`);
          paso('pancake', 'error', `✖ Pancake: ${err.message}`);
        }
      }

      if (huboOk) {
        paso('tabla', 'activo', '⏳ Actualizando tabla de hoy…');
        await vEnVivo();
        paso('tabla', 'ok', '✔ ¡Tablero actualizado!');
        await new Promise((r) => setTimeout(r, 350));
      } else {
        paso('tabla', 'error', '✖ No se pudo actualizar el tablero');
        await new Promise((r) => setTimeout(r, 700));
      }
      aviso(msgs.join(' · '), !huboOk);
    } finally {
      overlay.remove();
      if (!huboOk) {
        btn.disabled = false;
        btn.textContent = txtOriginal;
      }
    }
  });
}

async function sincronizar(fecha, despues) {
  aviso(`Sincronizando ${fechaLarga(fecha)}…`);
  try {
    const r = await api('POST', '/api/sync', { fecha });
    if (r.drive?.error) aviso(`Drive: ${r.drive.error}`, true);
    else if (r.drive) {
      aviso(`Drive: ${r.drive.procesados.length} archivo(s) nuevos leídos, ${r.drive.omitidos} sin cambios`);
      if (r.drive.errores.length) aviso(`Drive: ${r.drive.errores.slice(0, 2).join(' · ')}`, true);
      if (r.drive.tiendasCreadas?.length) aviso(`Drive: ${r.drive.tiendasCreadas.length} tienda(s) nuevas creadas`);
      if (r.drive.sinTienda.length) aviso(`Drive: no reconozco estas tiendas: ${r.drive.sinTienda.slice(0, 5).join(', ')}. Agrégalas o ponles alias.`, true);
    }
    const errores = r.resultados.filter((x) => x.errores.length);
    const ok = r.resultados.filter((x) => x.ok.length).length;
    if (r.resultados.length) aviso(`APIs: ${ok} de ${r.resultados.length} tiendas`);
    if (errores.length) aviso(`${errores.length} con problemas: ${errores.slice(0, 3).map((x) => `${x.tienda} (${x.errores[0]})`).join(' · ')}`, true);
    despues?.();
  } catch (e) { aviso(e.message, true); }
}

// ------------------------------------------------------------------ 🔥 Acción prioritaria
async function vPrioridad() {
  const d = await api('GET', `/api/tablero?dia=${estado.dia}`);
  const todas = d.tiendas;
  d.tiendas = todas.filter((t) => pasaFiltro(t, t.notas.map((n) => n.descripcion).join(' '))).filter((t) => !t.oculta);
  const items = d.tiendas.map((t) => {
    const m = t.metrica || {};
    const cpr = cprDe(m.gasto, m.mensajes);
    const prev = t.previa ? cprDe(t.previa.gasto, t.previa.mensajes) : null;
    const est = estadoCpr({ gasto: m.gasto, mensajes: m.mensajes, cpr });
    return { t, m, cpr, prev, est };
  });
  // Orden: primero las que gastan sin mensajes, luego CPR más alto, al final las que no tienen datos.
  items.sort((a, b) => {
    const ga = a.m.gasto > 0 && !a.m.mensajes ? 2 : a.cpr != null ? 1 : 0;
    const gb = b.m.gasto > 0 && !b.m.mensajes ? 2 : b.cpr != null ? 1 : 0;
    if (ga !== gb) return gb - ga;
    if (ga === 2) return b.m.gasto - a.m.gasto;
    return (b.cpr ?? 0) - (a.cpr ?? 0);
  });
  const conteo = (c) => items.filter((x) => x.est.clase === c).length;
  // Gasto del día frente a su presupuesto diario (si lo tiene)
  const barraGasto = (m) => {
    if (!m.presupuesto) return '';
    const uso = (m.gasto || 0) / m.presupuesto;
    return `<div class="medidor ${uso > 1.05 ? 'critico' : uso > 1 ? 'aviso' : ''}" title="Presupuesto del día ${dinero(m.presupuesto)}"><div style="width:${Math.min(100, uso * 100)}%"></div></div>
      <div class="pequeño ${uso > 1.05 ? 'delta-mal' : 'muted'}">${Math.round(uso * 100)}% de ${dinero(m.presupuesto)}</div>`;
  };
  // Mensajes frente al día anterior
  const deltaMensajes = (m, previa) => {
    if (m.mensajes == null || previa?.mensajes == null) return '';
    const d = m.mensajes - previa.mensajes;
    return `<div class="pequeño ${d > 0 ? 'delta-bien' : d < 0 ? 'delta-mal' : 'muted'}">${d > 0 ? `▲ +${d}` : d < 0 ? `▼ ${d}` : '= igual'} vs ayer</div>`;
  };
  const chipsNotas = (t) => notasHtml(t.notas, { max: 3, umbral: 200 });
  const sugerencia = ({ t, m, cpr, prev, est }) => {
    const s = [];
    if (est.nivel === 3) s.push(`Gastó ${dinero(m.gasto)} sin mensajes: revisar anuncios o pausar.`);
    const u = umbrales();
    if (cpr != null && cpr > u.alerta) s.push(`CPR ${pct((cpr / u.alerta - 1) * 100)} sobre el límite de alerta (${dinero(u.alerta)}).`);
    else if (cpr != null && cpr >= u.bueno) s.push(`En riesgo: le faltan ${dinero(cpr - u.bueno)} para volver a verde.`);
    if (cpr != null && t.cpr_prom7 && cpr > t.cpr_prom7 * 1.15) s.push(`Subió ${pct((cpr / t.cpr_prom7 - 1) * 100)} vs su promedio de 7 días.`);
    if (cpr != null && prev && cpr > prev * 1.2) s.push(`Subió ${pct((cpr / prev - 1) * 100)} vs el día anterior.`);
    if (t.notas.length) s.push(`Hoy ya tiene ${t.notas.length} cambio(s): ${t.notas.map((n) => n.descripcion).join('; ')}`);
    return s.join(' ') || (cpr == null ? 'Sin datos del día.' : 'Sin alertas.');
  };
  vista.innerHTML = `
    <div class="cabecera">
      <div><h2>Acción prioritaria</h2>
        <div class="sub">Ordenado por CPR más alto · datos del <b>${fechaLarga(d.fecha_datos)}</b></div>
        <div class="sub">${leyendaNotas()}</div>
        <div style="margin-top:6px">${leyendaSemaforo()}</div></div>
      <div class="fila">${filtrosTiendas(todas)}${selectorDia()}</div>
    </div>
    <div class="kpis">
      <div class="kpi"><div class="etq">Alerta (rojo)</div><div class="valor">${conteo('critico')}</div><div class="det"><span class="estado critico">▲ Atender ya</span></div></div>
      <div class="kpi"><div class="etq">Riesgo (amarillo)</div><div class="valor">${conteo('aviso')}</div><div class="det"><span class="estado aviso">● Vigilar</span></div></div>
      <div class="kpi"><div class="etq">Muy bueno (verde)</div><div class="valor">${conteo('ok')}</div><div class="det"><span class="estado ok">✔ Bien</span></div></div>
      <div class="kpi"><div class="etq">Sin datos</div><div class="valor">${conteo('neutro')}</div><div class="det"><span class="estado neutro">● Falta llenar</span></div></div>
    </div>
    <div class="tarjeta" style="padding:0">
      ${items.map((x, i) => `<div class="prioridad ${x.est.clase}">
        <div class="rango">${i + 1}</div>
        <div><b>${esc(x.t.nombre)}</b>${etiquetaProducto(x.t)}<div><span class="estado ${x.est.clase}" title="${esc(sugerencia(x))}">${x.est.texto}</span></div></div>
        <div><div class="etq">CPR</div><div class="valor"><span class="${claseCpr(x.cpr)}" style="padding:0 6px;border-radius:6px">${dinero(x.cpr)}</span></div></div>
        <div><div class="etq">GASTO</div><div class="valor">${dinero(x.m.gasto)}</div>${barraGasto(x.m)}</div>
        <div><div class="etq">MENSAJES</div><div class="valor">💬 ${entero(x.m.mensajes)}</div>${deltaMensajes(x.m, x.t.previa)}</div>
        <div class="refs"><div><span class="etq">CPR ayer</span> ${dinero(x.prev)}</div><div><span class="etq">CPR prom. 7d</span> ${dinero(x.t.cpr_prom7)}</div></div>
        <div class="fila"><div style="flex:1">${chipsNotas(x.t)}</div>
          <button class="mini" data-nota="${x.t.id}">+ Nota</button></div>
      </div>`).join('') || '<div class="vacio">Sin tiendas</div>'}
    </div>`;
  enlazarDia(vPrioridad);
  enlazarFiltros(vPrioridad);
  vista.querySelectorAll('[data-nota]').forEach((b) => b.addEventListener('click', async () => {
    if (await nuevaNota(d.tiendas.find((t) => t.id === Number(b.dataset.nota)), d.dia)) vPrioridad();
  }));
}

// ------------------------------------------------------------------ 📈 CPR histórico / 💬 Mensajes histórico
async function vHistorico(tipo) {
  const esCpr = tipo === 'cpr';
  const hasta = sumarDias(estado.dia, -1);
  const desde = sumarDias(hasta, -(estado.rangoHist - 1));
  const [todasT, { filas }, notas] = await Promise.all([
    listaTiendas(),
    api('GET', `/api/metricas?desde=${desde}&hasta=${hasta}`),
    api('GET', `/api/notas?desde=${desde}&hasta=${hasta}`),
  ]);
  const nombresNotas = new Map();
  for (const n of notas) nombresNotas.set(n.tienda_id, `${nombresNotas.get(n.tienda_id) || ''} ${n.descripcion}`);
  const tiendas = todasT.filter((t) => pasaFiltro(t, nombresNotas.get(t.id) || ''));
  const fechas = rangoFechas(desde, hasta);
  const idx = new Map(filas.map((f) => [`${f.tienda_id}|${f.fecha}`, f]));
  const notasIdx = new Map();
  for (const n of notas) {
    const k = `${n.tienda_id}|${n.fecha}`;
    notasIdx.set(k, [...(notasIdx.get(k) || []), n.descripcion]);
  }
  const fmt = esCpr ? dinero : entero;
  let datos = tiendas.map((t) => {
    const serie = fechas.map((f) => {
      const m = idx.get(`${t.id}|${f}`);
      return { fecha: fechaCorta(f), f, m, valor: m ? (esCpr ? cprDe(m.gasto, m.mensajes) : m.mensajes) : null, nota: notasIdx.get(`${t.id}|${f}`)?.join(' · ') };
    });
    const g = serie.reduce((s, p) => s + (p.m?.gasto || 0), 0);
    const ms = serie.reduce((s, p) => s + (p.m?.mensajes || 0), 0);
    const ultimo = [...serie].reverse().find((p) => p.valor != null)?.valor ?? null;
    return { t, serie, resumen: esCpr ? cprDe(g, ms) : ms, ultimo, tend: tendencia(serie.map((p) => p.valor)) };
  });
  if (estado.ordenHist === 'tendencia') datos.sort((a, b) => (esCpr ? (b.tend ?? -1e9) - (a.tend ?? -1e9) : (a.tend ?? 1e9) - (b.tend ?? 1e9)));
  if (estado.ordenHist === 'valor') datos.sort((a, b) => (b.resumen ?? -1) - (a.resumen ?? -1));

  vista.innerHTML = `
    <div class="cabecera">
      <div><h2>${esCpr ? 'CPR histórico' : 'Histórico de mensajes'}</h2>
        <div class="sub">${fechaLarga(desde)} → ${fechaLarga(hasta)} · <span style="color:var(--serie-2)">■</span> = día con cambio registrado</div>
        ${esCpr ? `<div style="margin-top:6px">${leyendaSemaforo()}</div>` : ''}</div>
      <div class="fila">
        <div class="segmentado">${[7, 14, 30, 60].map((n) => `<button data-rango="${n}" class="${estado.rangoHist === n ? 'activo' : ''}">${n}d</button>`).join('')}</div>
        <select id="orden">
          <option value="orden" ${estado.ordenHist === 'orden' ? 'selected' : ''}>Orden de tiendas</option>
          <option value="tendencia" ${estado.ordenHist === 'tendencia' ? 'selected' : ''}>${esCpr ? 'Peor tendencia primero' : 'Más caída primero'}</option>
          <option value="valor" ${estado.ordenHist === 'valor' ? 'selected' : ''}>${esCpr ? 'CPR más alto' : 'Más mensajes'}</option>
        </select>
        ${filtrosTiendas(todasT)}
        ${selectorDia()}
      </div>
    </div>
    <div class="tarjeta"><div class="tabla-wrap" id="tabla-hist">
      <table>
        <thead><tr><th class="sticky">Tienda</th>
          ${fechas.map((f) => `<th class="num">${DIAS[diaSemana(f)]}<br>${fechaCorta(f)}</th>`).join('')}
          <th class="num">${esCpr ? 'CPR periodo' : 'Total'}</th><th>Tendencia</th><th>Dirección</th></tr></thead>
        <tbody>${datos.map((x) => `<tr>
          <td class="sticky"><b>${esc(x.t.nombre)}</b>${etiquetaProducto(x.t)}</td>
          ${x.serie.map((p) => {
            const sinMsg = esCpr && p.m && p.m.gasto > 0 && !p.m.mensajes;
            return `<td class="num ${sinMsg ? 'c-alerta' : esCpr ? claseCpr(p.valor) : ''}" title="${p.nota ? `Cambio: ${esc(p.nota)}` : ''}">
              ${sinMsg ? '<span class="delta-mal">✖</span>' : fmt(p.valor)}${p.nota ? ' <span style="color:var(--serie-2)">■</span>' : ''}</td>`;
          }).join('')}
          <td class="num ${esCpr ? claseCpr(x.resumen) : ''}"><b>${fmt(x.resumen)}</b></td>
          <td>${sparkline(x.serie, { formato: fmt })}</td>
          <td>${etiquetaTendencia(x.tend, esCpr)}</td>
        </tr>`).join('')}</tbody>
      </table>
    </div></div>
    <p class="muted pequeño">Dirección = cambio estimado (regresión lineal) a lo largo del periodo. ${esCpr ? 'En CPR, subir es malo.' : 'En mensajes, subir es bueno.'}</p>`;
  enlazarDia(() => vHistorico(tipo));
  enlazarFiltros(() => vHistorico(tipo));
  vista.querySelectorAll('[data-rango]').forEach((b) => b.addEventListener('click', () => { estado.rangoHist = Number(b.dataset.rango); vHistorico(tipo); }));
  vista.querySelector('#orden').addEventListener('change', (e) => { estado.ordenHist = e.target.value; vHistorico(tipo); });
  const wrap = vista.querySelector('#tabla-hist');
  wrap.scrollLeft = wrap.scrollWidth;
}

// ------------------------------------------------------------------ 🛠️ Historial de cambios
async function vCambios() {
  const f = estado.filtroCambios ||= { desde: sumarDias(hoy(), -30), hasta: hoy(), tienda_id: '', tipo: '' };
  const qs = new URLSearchParams(Object.entries(f).filter(([k, v]) => v && k !== 'q')).toString();
  const [tiendas, notasBd, met, hoyData] = await Promise.all([
    listaTiendas(false),
    api('GET', `/api/notas?${qs}`),
    api('GET', `/api/metricas?desde=${sumarDias(f.desde, -3)}&hasta=${sumarDias(f.hasta, 3)}`),
    api('GET', '/api/logigho/hoy').catch(() => ({ filas: [] })),
  ]);
  const mapaT = mapaTiendas(tiendas);
  const notas = notasBd.filter((n) => pasaFiltroId(mapaT, n.tienda_id, n.descripcion));
  const porTienda = new Map();
  for (const m of met.filas) porTienda.set(`${m.tienda_id}|${m.fecha}`, m);
  const hoyPorTienda = new Map();
  for (const r of hoyData.filas || []) {
    if (!r.tienda_id) continue;
    const cpr = cprDe(r.gasto, r.mensajes);
    const prev = hoyPorTienda.get(r.tienda_id);
    if (!prev || (r.gasto || 0) > (prev.gasto || 0)) {
      hoyPorTienda.set(r.tienda_id, { cpr, gasto: r.gasto || 0, mensajes: r.mensajes || 0 });
    }
  }
  const vistasHoy = new Set();
  const cprVentana = (tid, ini, dias) => {
    let g = 0, ms = 0;
    for (let i = 0; i < dias; i++) { const m = porTienda.get(`${tid}|${sumarDias(ini, i)}`); if (m) { g += m.gasto; ms += m.mensajes; } }
    return cprDe(g, ms);
  };
  vista.innerHTML = `
    <div class="cabecera">
      <div><h2>Historial de cambios</h2><div class="sub">Cada nota queda atada a su tienda y a su día</div></div>
      <div class="fila">${filtrosTiendas(tiendas)}<button class="primario" id="nueva">+ Nueva nota</button></div>
    </div>
    <div class="tarjeta fila">
      <label class="campo">Desde<input type="date" name="desde" value="${f.desde}"></label>
      <label class="campo">Hasta<input type="date" name="hasta" value="${f.hasta}"></label>
      <label class="campo">Tienda<select name="tienda_id">${opcionesTiendas(tiendas, f.tienda_id)}</select></label>
      <label class="campo">Tipo<select name="tipo"><option value="">Todos</option>${opcionesTipo(f.tipo)}</select></label>
    </div>
    <div class="tarjeta tabla-wrap">
      ${notas.length ? `<table><thead><tr><th>Fecha</th><th>Tienda</th><th>Tipo</th><th>Descripción</th>
        <th class="num" title="CPR de los 3 días antes vs los 3 días desde el cambio">Efecto en CPR (3d antes → 3d después)</th><th class="num" title="CPR en vivo de hoy (solo se muestra en el cambio más reciente de cada tienda)">CPR hoy</th><th>Registrada</th><th></th></tr></thead>
        <tbody>${notas.map((n) => {
          const antes = cprVentana(n.tienda_id, sumarDias(n.fecha, -3), 3);
          const despues = cprVentana(n.tienda_id, n.fecha, 3);
          const d = antes && despues ? (despues / antes - 1) * 100 : null;
          const mostrarHoy = n.tienda_id && !vistasHoy.has(n.tienda_id) && hoyPorTienda.has(n.tienda_id);
          if (mostrarHoy) vistasHoy.add(n.tienda_id);
          const h = mostrarHoy ? hoyPorTienda.get(n.tienda_id) : null;
          notasPorId.set(n.id, n);
          return `<tr><td>${fechaLarga(n.fecha)}</td><td><b>${esc(n.nombre)}</b>${etiquetaProductoId(n.tienda_id)}</td>
            <td title="${esc(TIPOS_NOTA[n.tipo] || n.tipo)}" style="font-size:18px;text-align:center">${ICONOS_NOTA[n.tipo] || '📝'}</td>
            <td style="white-space:normal;min-width:260px">${esc(n.descripcion)}</td>
            <td class="num">${dinero(antes)} → ${dinero(despues)} ${d == null ? '' : `<span class="${d > 0 ? 'delta-mal' : 'delta-bien'}">${d > 0 ? '▲' : '▼'} ${pct(d)}</span>`}</td>
            ${h ? `<td class="num ${claseCpr(h.cpr)}" title="Hoy: ${dinero(h.gasto)} / ${entero(h.mensajes)} msj"><b>${dinero(h.cpr)}</b></td>` : '<td class="num muted">—</td>'}
            <td class="muted pequeño">${esc(n.creado_en)}</td>
            <td style="white-space:nowrap"><button class="mini" data-editar-nota="${n.id}">Editar</button> <button class="mini peligro" data-borrar="${n.id}">Eliminar</button></td></tr>`;
        }).join('')}</tbody></table>` : '<div class="vacio">No hay cambios registrados con estos filtros</div>'}
    </div>`;
  enlazarFiltros(vCambios);
  vista.querySelectorAll('.tarjeta.fila [name]').forEach((el) => el.addEventListener('change', () => { f[el.name] = el.value; vCambios(); }));
  vista.querySelectorAll('[data-borrar]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('¿Eliminar esta nota?')) return;
    await api('DELETE', `/api/notas/${b.dataset.borrar}`); aviso('Nota eliminada'); vCambios();
  }));
  vista.querySelector('#nueva').addEventListener('click', async () => {
    const activas = tiendas.filter((t) => t.activa);
    const v = await modal(`<h3>Nueva nota de cambio</h3><div class="formulario" style="grid-template-columns:1fr">
      <label class="campo">Tienda<select name="tienda_id" required>${opcionesTiendas(activas, f.tienda_id, '')}</select></label>
      <label class="campo">Fecha<input type="date" name="fecha" value="${hoy()}" required></label>
      <label class="campo">Tipo<select name="tipo">${opcionesTipo()}</select></label>
      <label class="campo">Descripción<textarea name="descripcion" required></textarea></label></div>`);
    if (!v) return;
    try { await api('POST', '/api/notas', v); aviso('Nota guardada'); vCambios(); } catch (e) { aviso(e.message, true); }
  });
}

// ------------------------------------------------------------------ 📊 Estadísticas
function rangoStats() {
  const ayer = sumarDias(hoy(), -1);
  const r = estado.rangoStats;
  if (r === 'mes') return { desde: `${ayer.slice(0, 7)}-01`, hasta: ayer };
  if (r === 'mesant') {
    const fin = sumarDias(`${ayer.slice(0, 7)}-01`, -1);
    return { desde: `${fin.slice(0, 7)}-01`, hasta: fin };
  }
  return { desde: sumarDias(ayer, -(Number(r) - 1)), hasta: ayer };
}

async function vEstadisticas() {
  const { desde, hasta } = rangoStats();
  const nDias = rangoFechas(desde, hasta).length;
  const desdePrev = sumarDias(desde, -nDias);
  const filtroT = estado.tiendaStats ? `&tienda_id=${estado.tiendaStats}` : '';
  const [tiendas, todo] = await Promise.all([
    listaTiendas(false),
    api('GET', `/api/metricas?desde=${desdePrev}&hasta=${hasta}${filtroT}`),
  ]);
  const mapaT = mapaTiendas(tiendas);
  const filtradas = todo.filas.filter((f) => pasaFiltroId(mapaT, f.tienda_id));
  const filas = filtradas.filter((f) => f.fecha >= desde);
  const previas = filtradas.filter((f) => f.fecha < desde);
  const sumar = (arr) => arr.reduce((a, f) => {
    a.g += f.gasto; a.m += f.mensajes; a.v += f.ventas || 0; a.mv += f.monto_ventas || 0; a.can += f.cantadas || 0; a.car += f.cargadas || 0; if (usaCantadas(f)) a.sinCar++; return a;
  }, { g: 0, m: 0, v: 0, mv: 0, can: 0, car: 0, sinCar: 0 });
  const T = sumar(filas);
  const P = sumar(previas);
  const estTodoSinCar = T.car === 0 && T.can > 0;
  const deltaK = (a, b, subirMalo) => {
    if (!b || a == null) return '<span class="muted">sin periodo previo</span>';
    const d = (a / b - 1) * 100;
    const malo = d > 0 === subirMalo;
    return `<span class="${Math.abs(d) < 0.5 ? 'muted' : malo ? 'delta-mal' : 'delta-bien'}">${d > 0 ? '▲' : '▼'} ${pct(d)} vs periodo anterior</span>`;
  };

  // Por día
  const fechas = rangoFechas(desde, hasta);
  const porDia = new Map(fechas.map((f) => [f, { g: 0, m: 0 }]));
  for (const f of filas) { const x = porDia.get(f.fecha); if (x) { x.g += f.gasto; x.m += f.mensajes; } }

  // Por tienda
  const porTienda = new Map();
  for (const f of filas) {
    const x = porTienda.get(f.tienda_id) || { id: f.tienda_id, nombre: f.nombre, orden: f.orden, g: 0, m: 0, v: 0, mv: 0, can: 0, car: 0, dias: 0, cprs: [] };
    x.g += f.gasto; x.m += f.mensajes; x.v += f.ventas || 0; x.mv += f.monto_ventas || 0; x.can += f.cantadas || 0; x.car += f.cargadas || 0;
    if (f.gasto > 0) x.dias++;
    if (f.cpr != null) x.cprs.push(f.cpr);
    porTienda.set(f.tienda_id, x);
  }
  const listaT = [...porTienda.values()].sort((a, b) => a.orden - b.orden);
  const desv = (arr) => { if (arr.length < 2) return null; const m = arr.reduce((s, v) => s + v, 0) / arr.length; return Math.sqrt(arr.reduce((s, v) => s + (v - m) ** 2, 0) / (arr.length - 1)); };
  const conMsgs = listaT.filter((x) => x.m >= 10);
  const mejor = conMsgs.sort((a, b) => cprDe(a.g, a.m) - cprDe(b.g, b.m))[0];

  // Por día de la semana
  const semana = DIAS.map(() => ({ g: 0, m: 0, n: new Set() }));
  for (const f of filas) { const s = semana[diaSemana(f.fecha)]; s.g += f.gasto; s.m += f.mensajes; s.n.add(f.fecha); }

  const diasConCpr = filas.filter((f) => f.cpr != null && f.mensajes >= 3);
  const peores = [...diasConCpr].sort((a, b) => b.cpr - a.cpr).slice(0, 10);
  const mejores = [...diasConCpr].sort((a, b) => a.cpr - b.cpr).slice(0, 10);

  const presets = [['7', '7 días'], ['14', '14 días'], ['30', '30 días'], ['90', '90 días'], ['mes', 'Mes actual'], ['mesant', 'Mes anterior']];
  vista.innerHTML = `
    <div class="cabecera">
      <div><h2>Estadísticas</h2><div class="sub">${fechaLarga(desde)} → ${fechaLarga(hasta)} (${nDias} días)</div></div>
      <div class="fila">
        <div class="segmentado">${presets.map(([k, v]) => `<button data-r="${k}" class="${estado.rangoStats === k ? 'activo' : ''}">${v}</button>`).join('')}</div>
        ${filtrosTiendas(tiendas)}
        <select id="tienda-stats">${opcionesTiendas(tiendas, estado.tiendaStats)}</select>
      </div>
    </div>
    <div class="kpis">
      ${estTodoSinCar ? bannerSinCargadas('No hubo ventas cargadas en este periodo; las ventas y costo/venta se muestran con ventas cantadas.') : ''}
      <div class="kpi"><div class="etq">Gasto total</div><div class="valor">${dinero(T.g)}</div><div class="det">${deltaK(T.g, P.g, true)}</div></div>
      <div class="kpi"><div class="etq">Mensajes</div><div class="valor">${entero(T.m)}</div><div class="det">${deltaK(T.m, P.m, false)}</div></div>
      <div class="kpi"><div class="etq">CPR global</div><div class="valor">${dinero(cprDe(T.g, T.m))}</div><div class="det">${deltaK(cprDe(T.g, T.m), cprDe(P.g, P.m), true)}</div></div>
      <div class="kpi"><div class="etq">Gasto diario prom.</div><div class="valor">${dinero(T.g / nDias)}</div><div class="det muted">${entero(T.m / nDias)} mensajes/día</div></div>
      <div class="kpi"><div class="etq">Ventas</div><div class="valor">${entero(T.v)}</div><div class="det">${T.v ? `Conversión ${(T.v / Math.max(1, T.m) * 100).toFixed(1)}% de mensajes` : '<span class="muted">sin datos de ventas</span>'}${estTodoSinCar ? '<div class="aviso-texto">⚠️ Sin cargadas (usa cantadas)</div>' : T.sinCar > 0 ? `<div class="aviso-texto">⚠️ ${T.sinCar} reg. sin cargadas</div>` : ''}</div></div>
      <div class="kpi"><div class="etq">Costo por venta</div><div class="valor">${T.v ? dinero(T.g / T.v) : '—'}</div><div class="det">${T.mv ? `ROAS ${(T.mv / Math.max(1, T.g)).toFixed(2)}x` : '<span class="muted">—</span>'}</div></div>
      <div class="kpi"><div class="etq">Mejor CPR (≥10 msj)</div><div class="valor" style="font-size:18px">${mejor ? esc(mejor.nombre) + etiquetaProductoId(mejor.id) : '—'}</div><div class="det">${mejor ? dinero(cprDe(mejor.g, mejor.m)) : ''}</div></div>
    </div>
    <div class="rejilla">
      <div class="tarjeta"><h3>Gasto diario</h3><div id="g-gasto"></div></div>
      <div class="tarjeta"><h3>CPR diario (todas las tiendas filtradas)</h3><div id="g-cpr"></div></div>
      <div class="tarjeta"><h3>Mensajes diarios</h3><div id="g-msg"></div></div>
      <div class="tarjeta"><h3>Por día de la semana</h3><div class="tabla-wrap"><table>
        <thead><tr><th>Día</th><th class="num">Gasto prom.</th><th class="num">Mensajes prom.</th><th class="num">CPR</th></tr></thead>
        <tbody>${[1, 2, 3, 4, 5, 6, 0].map((i) => { const s = semana[i]; const n = s.n.size || 1; return `<tr><td>${DIAS[i]}</td>
          <td class="num">${dinero(s.g / n)}</td><td class="num">${entero(s.m / n)}</td><td class="num">${dinero(cprDe(s.g, s.m))}</td></tr>`; }).join('')}</tbody>
      </table></div></div>
    </div>
    <div class="tarjeta tabla-wrap"><h3>Por tienda</h3>
      ${listaT.length ? `<table><thead><tr><th>Tienda</th><th class="num">Gasto</th><th class="num">% del gasto</th><th class="num">Mensajes</th>
        <th class="num">CPR</th><th class="num">CPR mín.</th><th class="num">CPR máx.</th><th class="num">Variación (σ)</th><th class="num" title="Días con CPR en verde / amarillo / rojo">Días 🟢 / 🟡 / 🔴</th>
        <th class="num">Ventas</th><th class="num">Costo/venta</th><th class="num">Conversión</th><th class="num">ROAS</th></tr></thead>
        <tbody>${listaT.map((x) => `<tr><td><b>${esc(x.nombre)}</b>${etiquetaProductoId(x.id)}</td>
          <td class="num">${dinero(x.g)}</td><td class="num">${T.g ? (x.g / T.g * 100).toFixed(1) + '%' : '—'}</td>
          <td class="num">${entero(x.m)}</td><td class="num ${claseCpr(cprDe(x.g, x.m))}"><b>${dinero(cprDe(x.g, x.m))}</b></td>
          <td class="num">${dinero(x.cprs.length ? Math.min(...x.cprs) : null)}</td><td class="num">${dinero(x.cprs.length ? Math.max(...x.cprs) : null)}</td>
          <td class="num">${dinero(desv(x.cprs))}</td><td class="num">${['c-ok', 'c-riesgo', 'c-alerta'].map((k) => x.cprs.filter((v) => claseCpr(v) === k).length).join(' / ')}</td>
          <td class="num">${x.v ? entero(x.v) : '—'}</td><td class="num">${x.v ? `${dinero(x.g / x.v)}${!(x.car > 0) && x.can > 0 ? tagCant() : ''}` : '—'}</td>
          <td class="num">${x.v && x.m ? (x.v / x.m * 100).toFixed(1) + '%' : '—'}</td><td class="num">${x.mv && x.g ? (x.mv / x.g).toFixed(2) + 'x' : '—'}</td></tr>`).join('')}</tbody></table>`
      : '<div class="vacio">Sin datos en este rango</div>'}
    </div>
    <div class="rejilla">
      <div class="tarjeta tabla-wrap"><h3>Días con CPR más alto</h3>${tablaDias(peores)}</div>
      <div class="tarjeta tabla-wrap"><h3>Días con CPR más bajo</h3>${tablaDias(mejores)}</div>
    </div>`;
  enlazarFiltros(vEstadisticas);
  vista.querySelectorAll('[data-r]').forEach((b) => b.addEventListener('click', () => { estado.rangoStats = b.dataset.r; vEstadisticas(); }));
  vista.querySelector('#tienda-stats').addEventListener('change', (e) => { estado.tiendaStats = e.target.value; vEstadisticas(); });

  const serieDia = (fn) => fechas.map((f) => ({ etiqueta: fechaCorta(f), valor: fn(porDia.get(f)), detalle: DIAS[diaSemana(f)] }));
  grafico(vista.querySelector('#g-gasto'), serieDia((x) => x.g || null), { formato: (v, eje) => dinero(v, eje) });
  grafico(vista.querySelector('#g-cpr'), serieDia((x) => cprDe(x.g, x.m)), { tipo: 'linea', formato: (v, eje) => dinero(v, eje) });
  grafico(vista.querySelector('#g-msg'), serieDia((x) => x.m || null), { formato: (v) => entero(v) });
}
const tablaDias = (lista) => (lista.length ? `<table><thead><tr><th>Fecha</th><th>Tienda</th><th class="num">Gasto</th><th class="num">Mensajes</th><th class="num">CPR</th></tr></thead>
  <tbody>${lista.map((f) => `<tr><td>${fechaLarga(f.fecha)}</td><td>${esc(f.nombre)}${etiquetaProductoId(f.tienda_id)}</td><td class="num">${dinero(f.gasto)}</td><td class="num">${entero(f.mensajes)}</td><td class="num"><b>${dinero(f.cpr)}</b></td></tr>`).join('')}</tbody></table>`
  : '<div class="vacio">Sin datos</div>');

// ------------------------------------------------------------------ 💰 Presupuesto
// El presupuesto es el de la columna PRESUPUESTO del archivo de Drive (diario, por línea).
// Se muestra el del día de datos y el acumulado del mes hasta ese día. Sin estimados.
async function vPresupuesto() {
  const fechaDatos = sumarDias(estado.dia, -1);
  const mes = fechaDatos.slice(0, 7);
  const [{ filas }, todasT] = await Promise.all([api('GET', `/api/metricas?desde=${mes}-01&hasta=${fechaDatos}`), listaTiendas(true)]);
  const porT = new Map();
  for (const f of filas) {
    const x = porT.get(f.tienda_id) || { pm: 0, gm: 0, dia: null };
    x.pm += f.presupuesto || 0; x.gm += f.gasto || 0;
    if (f.fecha === fechaDatos) x.dia = f;
    porT.set(f.tienda_id, x);
  }
  const lista = todasT.map((t) => {
    const x = porT.get(t.id) || { pm: 0, gm: 0, dia: null };
    const m = x.dia;
    return { t, m, pm: x.pm, gm: x.gm, oculta: !(m && (m.presupuesto > 0 || m.gasto > 0)), pos: m?.posicion ?? 1e9 };
  }).filter((x) => pasaFiltro(x.t));
  lista.sort((a, b) => a.oculta - b.oculta || a.pos - b.pos || a.t.orden - b.t.orden);
  const nOcultas = lista.filter((x) => x.oculta).length;
  const visibles = estado.verOcultasPpto ? lista : lista.filter((x) => !x.oculta);

  const tot = visibles.reduce((a, x) => {
    a.pd += x.m?.presupuesto || 0; a.gd += x.m?.gasto || 0; a.pm += x.pm; a.gm += x.gm; return a;
  }, { pd: 0, gd: 0, pm: 0, gm: 0 });
  const claseUso = (u) => (u > 1.05 ? 'critico' : u > 1 ? 'aviso' : '');
  const uso = (g, p) => {
    if (!p) return '<span class="muted">—</span>';
    const u = g / p;
    return `<div class="medidor ${claseUso(u)}" style="min-width:90px"><div style="width:${Math.min(100, u * 100)}%"></div></div>
      <span class="pequeño ${u > 1.05 ? 'delta-mal' : 'muted'}">${Math.round(u * 100)}% usado</span>`;
  };
  const pctTxt = (g, p) => (p ? `${Math.round(g / p * 100)}% del presupuesto` : '');
  const cuerpo = visibles.map((x) => {
    const dif = x.pm ? x.pm - x.gm : null;
    return `<tr class="${x.oculta ? 'oculta' : ''}"><td><b>${esc(x.t.nombre)}</b>${etiquetaProducto(x.t)}${x.oculta ? ' <span class="estado neutro">sin presupuesto hoy</span>' : ''}
        ${x.t.grupo || x.t.trafiker ? `<div class="muted pequeño">${esc([x.t.grupo, x.t.trafiker].filter(Boolean).join(' · '))}</div>` : ''}</td>
      <td class="num">${x.m?.presupuesto ? dinero(x.m.presupuesto) : '<span class="muted">—</span>'}</td>
      <td class="num">${x.m ? dinero(x.m.gasto) : '<span class="muted">—</span>'}</td>
      <td>${uso(x.m?.gasto || 0, x.m?.presupuesto)}</td>
      <td class="num">${x.pm ? dinero(x.pm) : '<span class="muted">—</span>'}</td>
      <td class="num">${dinero(x.gm)}</td>
      <td>${uso(x.gm, x.pm)}</td>
      <td class="num ${dif != null && dif < 0 ? 'delta-mal' : ''}">${dif == null ? '—' : `${dif < 0 ? '−' : ''}${dinero(Math.abs(dif))}`}</td></tr>`;
  }).join('');

  vista.innerHTML = `
    <div class="cabecera">
      <div><h2>Presupuesto</h2><div class="sub">Presupuesto del archivo de Drive · datos del <b>${fechaLarga(fechaDatos)}</b> y acumulado de ${fechaLarga(`${mes}-01`)} a esa fecha</div></div>
      <div class="fila">${filtrosTiendas(todasT)}
        ${nOcultas ? `<button id="ocultas-ppto" title="Tiendas sin presupuesto ni gasto en el archivo de ese día">${estado.verOcultasPpto ? 'Ocultar' : 'Mostrar'} ocultas (${nOcultas})</button>` : ''}
        ${selectorDia()}</div>
    </div>
    <div class="kpis">
      <div class="kpi"><div class="etq">Presupuesto del día</div><div class="valor">${dinero(tot.pd)}</div></div>
      <div class="kpi"><div class="etq">Gastado del día</div><div class="valor">${dinero(tot.gd)}</div><div class="det muted">${pctTxt(tot.gd, tot.pd)}</div></div>
      <div class="kpi"><div class="etq">Presupuesto del mes (acum.)</div><div class="valor">${dinero(tot.pm)}</div></div>
      <div class="kpi"><div class="etq">Gastado del mes</div><div class="valor">${dinero(tot.gm)}</div><div class="det muted">${pctTxt(tot.gm, tot.pm)}</div></div>
    </div>
    <div class="tarjeta tabla-wrap">${visibles.length ? `<table>
      <thead><tr><th>Tienda</th><th class="num">Ppto. día</th><th class="num">Gasto día</th><th>Uso día</th>
        <th class="num" title="Suma de los presupuestos diarios del mes hasta esta fecha">Ppto. mes (acum.)</th><th class="num">Gasto mes</th><th>Uso mes</th>
        <th class="num" title="Presupuesto acumulado menos gasto acumulado">Diferencia mes</th></tr></thead>
      <tbody>${cuerpo}</tbody></table>` : '<div class="vacio">Sin tiendas con presupuesto en esta fecha</div>'}</div>`;
  enlazarDia(vPresupuesto);
  enlazarFiltros(vPresupuesto);
  vista.querySelector('#ocultas-ppto')?.addEventListener('click', () => { estado.verOcultasPpto = !estado.verOcultasPpto; vPresupuesto(); });
}

// ------------------------------------------------------------------ ⭐ Importantes (en Supabase, privados por usuario)
const CLAVE_IMP = 'bitacora.importantes'; // versión antigua: solo en el navegador
const leerImpLocal = () => { try { return JSON.parse(localStorage.getItem(CLAVE_IMP)) || []; } catch { return []; } };
const ICONO_PRIORIDAD = { alta: '🔴', media: '🟡', baja: '⚪' };
const opcionesPrioridad = (sel = 'media') => [['alta', '🔴 Alta'], ['media', '🟡 Media'], ['baja', '⚪ Baja']]
  .map(([k, v]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${v}</option>`).join('');

async function vImportantes() {
  const [lista, tiendas, sesion] = await Promise.all([api('GET', '/api/importantes'), listaTiendas(false), sesionActual()]);
  const mapaT = mapaTiendas(tiendas);
  const peso = { alta: 0, media: 1, baja: 2 };
  lista.sort((a, b) => a.hecho - b.hecho || peso[a.prioridad] - peso[b.prioridad] || a.id - b.id);
  const visibles = lista; // Importantes no usa los filtros de las otras secciones: siempre se ven todos
  const pendientes = visibles.filter((x) => !x.hecho).length;
  const locales = leerImpLocal();
  const porId = new Map(lista.map((x) => [x.id, x]));
  vista.innerHTML = `
    <div class="cabecera">
      <div><h2>Importantes</h2><div class="sub">Solo los ves tú (${esc(sesion?.user?.email || 'tu usuario')}). Quedan guardados en tu cuenta, en cualquier equipo.</div></div>
      ${lista.some((x) => x.hecho) ? '<button id="limpiar">Borrar completados</button>' : ''}
    </div>
    ${locales.length ? `<div class="tarjeta fila">
      <span>Tienes <b>${locales.length}</b> pendiente(s) guardados solo en este navegador.</span><span class="espacio"></span>
      <button id="descartar-locales">Descartar</button><button id="migrar" class="primario">Pasar a mi cuenta</button></div>` : ''}
    <div class="tarjeta">
      <form id="form-imp" class="fila">
        <input name="texto" placeholder="Ej: Revisar creativos de Tienda X antes de las 3pm" style="flex:1;min-width:220px" required>
        <select name="prioridad">${opcionesPrioridad()}</select>
        <select name="tienda_id" title="Tienda (opcional)">${opcionesTiendas(tiendas.filter((t) => t.activa), '', 'Sin tienda')}</select>
        <button class="primario">Agregar</button>
      </form>
    </div>
    <div class="tarjeta">
      <h3>${pendientes} pendiente(s)</h3>
      ${visibles.length ? visibles.map((x) => { const t = mapaT.get(x.tienda_id); return `<div class="importante ${x.hecho ? 'hecho' : ''}">
        <input type="checkbox" data-hecho="${x.id}" ${x.hecho ? 'checked' : ''}>
        <span>${ICONO_PRIORIDAD[x.prioridad] || ''}</span>
        <div class="texto" data-editar-imp="${x.id}" style="cursor:pointer" title="Clic para editar">${esc(x.texto)}
          <div class="muted pequeño">${t ? `<b>${esc(t.nombre)}</b>${etiquetaProducto(t)}${t.trafiker ? ` · ${esc(t.trafiker)}` : ''} · ` : ''}${esc(new Date(x.creado_en).toLocaleString('es-CO'))}</div></div>
        <button class="mini peligro" data-borrar-imp="${x.id}">✕</button></div>`; }).join('')
        : '<div class="vacio">Nada importante por ahora</div>'}
    </div>`;
  const intentar = async (fn, ok) => { try { await fn(); if (ok) aviso(ok); vImportantes(); } catch (e) { aviso(e.message, true); } };
  vista.querySelector('#form-imp').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(e.target));
    intentar(() => api('POST', '/api/importantes', v), 'Pendiente guardado');
  });
  vista.querySelectorAll('[data-hecho]').forEach((c) => c.addEventListener('change', () =>
    intentar(() => api('PUT', `/api/importantes/${c.dataset.hecho}`, { hecho: c.checked }))));
  vista.querySelectorAll('[data-borrar-imp]').forEach((b) => b.addEventListener('click', () =>
    intentar(() => api('DELETE', `/api/importantes/${b.dataset.borrarImp}`))));
  vista.querySelector('#limpiar')?.addEventListener('click', () => intentar(() => api('DELETE', '/api/importantes/completados')));
  vista.querySelectorAll('[data-editar-imp]').forEach((el) => el.addEventListener('click', async () => {
    const x = porId.get(Number(el.dataset.editarImp));
    const v = await modal(`<h3>Editar pendiente</h3><div class="formulario" style="grid-template-columns:1fr">
      <label class="campo">Pendiente<textarea name="texto" required style="min-height:100px">${esc(x.texto)}</textarea></label>
      <label class="campo">Prioridad<select name="prioridad">${opcionesPrioridad(x.prioridad)}</select></label>
      <label class="campo">Tienda (opcional)<select name="tienda_id">${opcionesTiendas(tiendas, x.tienda_id, 'Sin tienda')}</select></label></div>`, { eliminar: true });
    if (!v) return;
    if (v._eliminar) { if (confirm('¿Eliminar este pendiente?')) intentar(() => api('DELETE', `/api/importantes/${x.id}`)); return; }
    intentar(() => api('PUT', `/api/importantes/${x.id}`, v));
  }));
  vista.querySelector('#migrar')?.addEventListener('click', () => intentar(async () => {
    const r = await api('POST', '/api/importantes/migrar', { items: locales });
    localStorage.removeItem(CLAVE_IMP);
    aviso(`${r.creados} pendiente(s) pasados a tu cuenta`);
  }));
  vista.querySelector('#descartar-locales')?.addEventListener('click', () => {
    if (!confirm('¿Descartar los pendientes guardados solo en este navegador?')) return;
    localStorage.removeItem(CLAVE_IMP); vImportantes();
  });
}

// ------------------------------------------------------------------ 🗂️ Registro
async function vRegistro() {
  const c = estado.consulta ||= { tienda_id: '', desde: sumarDias(hoy(), -30), hasta: sumarDias(hoy(), -1) };
  const r = estado.filtroReg ||= { entidad: '', q: '' };
  const qsC = new URLSearchParams(Object.entries(c).filter(([, v]) => v)).toString();
  const qsR = new URLSearchParams(Object.entries(r).filter(([, v]) => v)).toString();
  const [tiendas, met, reg] = await Promise.all([listaTiendas(false), api('GET', `/api/metricas?${qsC}`), api('GET', `/api/registro?${qsR}&limite=300`)]);
  const mapaT = mapaTiendas(tiendas);
  met.filas = met.filas.filter((f) => pasaFiltroId(mapaT, f.tienda_id, f.nombre));
  const movimientos = reg.filter((x) => pasaFiltroId(mapaT, x.tienda_id, `${x.nombre || ''} ${x.datos || ''}`));
  const filas = [...met.filas].reverse();
  vista.innerHTML = `
    <div class="cabecera"><div><h2>Registro</h2><div class="sub">Todos los datos guardados, listos para consultar rápido</div></div>
      <div class="fila">${filtrosTiendas(tiendas)}</div></div>

    <div class="tarjeta">
      <h3>Consulta rápida de datos diarios</h3>
      <div class="fila" id="f-consulta">
        <label class="campo">Tienda<select name="tienda_id">${opcionesTiendas(tiendas, c.tienda_id)}</select></label>
        <label class="campo">Desde<input type="date" name="desde" value="${c.desde}"></label>
        <label class="campo">Hasta<input type="date" name="hasta" value="${c.hasta}"></label>
        <span class="espacio"></span><button id="csv">⬇ Exportar CSV</button>
      </div>
      <div class="tabla-wrap" style="max-height:420px;margin-top:12px">${filas.length ? `<table>
        <thead><tr><th>Fecha datos</th><th>Tienda</th><th class="num">Gasto</th><th class="num">Mensajes</th><th class="num">CPR</th>
          <th class="num">Ventas</th><th class="num">Monto ventas</th><th>Fuente</th><th>Actualizado</th><th></th></tr></thead>
        <tbody>${filas.map((f) => `<tr><td>${fechaLarga(f.fecha)}</td><td>${esc(f.nombre)}${etiquetaProductoId(f.tienda_id)}</td><td class="num">${dinero(f.gasto)}</td>
          <td class="num">${entero(f.mensajes)}</td><td class="num">${dinero(f.cpr)}</td><td class="num">${f.ventas ?? '—'}</td>
          <td class="num">${dinero(f.monto_ventas)}</td><td class="muted">${esc(f.fuente)}</td><td class="muted pequeño">${esc(f.actualizado_en)}</td>
          <td><button class="mini peligro" data-borrar-m="${f.id}">✕</button></td></tr>`).join('')}</tbody></table>` : '<div class="vacio">Sin datos en este rango</div>'}</div>
    </div>

    <div class="tarjeta">
      <h3>Importar desde Google Sheets / Excel</h3>
      <p class="muted pequeño">Copia las celdas y pégalas aquí. Columnas: <b>Tienda · Fecha · Gasto · Mensajes</b> · Ventas (opcional) · Monto ventas (opcional).
        Fechas como 10/12/2026 o 2026-12-10. Si la fila ya existe para esa tienda y fecha, se actualiza.</p>
      <textarea id="imp-texto" placeholder="Tienda A&#9;10/12/2026&#9;85000&#9;42"></textarea>
      <div class="fila" style="margin-top:8px"><label><input type="checkbox" id="imp-crear" checked> Crear tiendas que no existan</label>
        <span class="espacio"></span><button class="primario" id="importar">Importar</button></div>
    </div>

    <div class="tarjeta">
      <h3>Movimientos (todo lo que se crea, cambia, sincroniza o borra)</h3>
      <div class="fila" id="f-reg">
        <label class="campo">Tipo<select name="entidad"><option value="">Todos</option>
          ${['metrica', 'nota', 'tienda', 'presupuesto', 'sync', 'config'].map((e) => `<option ${r.entidad === e ? 'selected' : ''}>${e}</option>`).join('')}</select></label>
        <label class="campo" style="flex:1">Buscar en datos<input name="q" value="${esc(r.q)}"></label>
      </div>
      <div class="tabla-wrap" style="max-height:420px;margin-top:12px"><table>
        <thead><tr><th>Fecha y hora</th><th>Tipo</th><th>Acción</th><th>Tienda</th><th>Fecha datos</th><th>Datos</th></tr></thead>
        <tbody>${movimientos.map((x) => `<tr><td class="pequeño">${esc(x.fecha_hora)}</td><td>${esc(x.entidad)}</td><td>${esc(x.accion)}</td>
          <td>${esc(x.nombre || '')}${x.tienda_id ? etiquetaProductoId(x.tienda_id) : ''}</td><td>${x.fecha_datos ? fechaCorta(x.fecha_datos) : ''}</td><td><pre class="json">${esc(x.datos || '')}</pre></td></tr>`).join('')}</tbody>
      </table></div>
    </div>`;
  enlazarFiltros(vRegistro);
  vista.querySelectorAll('#f-consulta [name]').forEach((el) => el.addEventListener('change', () => { c[el.name] = el.value; vRegistro(); }));
  vista.querySelectorAll('#f-reg [name]').forEach((el) => el.addEventListener('change', () => { r[el.name] = el.value; vRegistro(); }));
  vista.querySelectorAll('[data-borrar-m]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('¿Eliminar este dato diario?')) return;
    await api('DELETE', `/api/metricas/${b.dataset.borrarM}`); aviso('Eliminado'); vRegistro();
  }));
  vista.querySelector('#csv').addEventListener('click', () => {
    const lineas = [['fecha', 'tienda', 'gasto', 'mensajes', 'cpr', 'ventas', 'monto_ventas', 'fuente'].join(';'),
      ...met.filas.map((f) => [f.fecha, `"${f.nombre.replace(/"/g, '""')}"`, f.gasto, f.mensajes, f.cpr ?? '', f.ventas ?? '', f.monto_ventas ?? '', f.fuente].join(';'))];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + lineas.join('\n')], { type: 'text/csv' }));
    a.download = `bitacora_${c.desde}_${c.hasta}.csv`; a.click();
  });
  vista.querySelector('#importar').addEventListener('click', async () => {
    try {
      const res = await api('POST', '/api/metricas/importar', { texto: vista.querySelector('#imp-texto').value, crear_tiendas: vista.querySelector('#imp-crear').checked });
      aviso(`Importadas ${res.importadas} filas${res.tiendas_creadas.length ? ` · ${res.tiendas_creadas.length} tiendas nuevas` : ''}`);
      if (res.errores.length) aviso(`${res.errores.length} errores: ${res.errores.slice(0, 3).join(' · ')}`, true);
      vRegistro();
    } catch (e) { aviso(e.message, true); }
  });
}

// ------------------------------------------------------------------ 🏪 Tiendas
async function vTiendas() {
  const todasT = await listaTiendas(false);
  const tiendas = todasT.filter((t) => pasaFiltro(t, `${t.codigo || ''} ${t.alias || ''}`));
  const filtrando = hayFiltros(); // con filtros no se puede reordenar: solo se verían algunas tiendas
  const inp = (t, campo, ph = '', ancho = 110) => `<input class="celda" style="width:${ancho}px;text-align:left" data-campo="${campo}" value="${esc(t[campo] ?? '')}" placeholder="${ph}">`;
  vista.innerHTML = `
    <div class="cabecera"><div><h2>Tiendas</h2><div class="sub">${filtrando ? 'Quita los filtros para poder reordenar las tiendas' : 'Arrastra ⠿ o usa ▲▼ para definir el orden en que aparecen en la bitácora'}</div></div>
      <div class="fila">${filtrosTiendas(todasT)}</div></div>
    <div class="tarjeta">
      <h3>Agregar tiendas</h3>
      <div class="fila" style="align-items:flex-start">
        <textarea id="nuevas" placeholder="Escribe una tienda por línea (o separadas por coma)" style="min-height:60px;flex:1"></textarea>
        <button class="primario" id="agregar">Agregar</button>
      </div>
    </div>
    <div class="tarjeta tabla-wrap">
      ${tiendas.length ? `<table><thead><tr><th></th><th class="pos">#</th><th>Nombre</th><th>Número</th><th>Producto</th><th>Grupo</th><th>Coordinador</th><th>Trafiker</th><th title="Otros nombres con los que aparece en los archivos de Drive, separados por coma">Alias en Drive</th>
        <th>Activa</th><th>Orden</th><th></th></tr></thead>
        <tbody>${tiendas.map((t) => `<tr class="tienda-fila" draggable="${!filtrando}" data-id="${t.id}">
          <td class="asa">${filtrando ? '' : '⠿'}</td><td class="pos">${t.activa ? todasT.indexOf(t) + 1 : '—'}</td>
          <td>${inp(t, 'nombre', '', 180)}</td><td>${inp(t, 'codigo', 'número', 110)}</td><td>${inp(t, 'producto', 'CAMISETAS…', 110)}</td><td>${inp(t, 'grupo', '', 140)}</td><td>${inp(t, 'coordinador', '', 110)}</td><td>${inp(t, 'trafiker', '', 80)}</td><td>${inp(t, 'alias', 'nombre1, nombre2', 200)}</td>
          <td><input type="checkbox" data-activa ${t.activa ? 'checked' : ''}></td>
          <td>${filtrando ? '' : '<button class="mini" data-mover="-1">▲</button> <button class="mini" data-mover="1">▼</button>'}</td>
          <td><button class="mini peligro" data-borrar>Eliminar</button></td></tr>`).join('')}</tbody></table>`
      : `<div class="vacio">${filtrando ? 'Ninguna tienda coincide con los filtros' : 'Todavía no hay tiendas'}</div>`}
    </div>`;

  vista.querySelector('#agregar').addEventListener('click', async () => {
    const nombres = vista.querySelector('#nuevas').value;
    if (!nombres.trim()) return;
    try { const r = await api('POST', '/api/tiendas', { nombres }); aviso(`${r.creadas.length} tienda(s) agregada(s)`); vTiendas(); } catch (e) { aviso(e.message, true); }
  });
  enlazarFiltros(vTiendas);
  const tbody = vista.querySelector('tbody');
  if (!tbody) return;
  const guardarOrden = async () => {
    if (filtrando) return;
    const ids = [...tbody.querySelectorAll('tr')].map((tr) => Number(tr.dataset.id));
    await api('POST', '/api/tiendas/orden', { ids }); aviso('Orden guardado'); vTiendas();
  };
  tbody.addEventListener('change', async (e) => {
    const tr = e.target.closest('tr');
    const id = tr.dataset.id;
    try {
      if (e.target.matches('[data-activa]')) await api('PUT', `/api/tiendas/${id}`, { activa: e.target.checked });
      else await api('PUT', `/api/tiendas/${id}`, { [e.target.dataset.campo]: e.target.value });
      if (e.target.dataset.campo === 'producto') productos.set(Number(id), e.target.value || null);
      aviso('Guardado');
      if (e.target.matches('[data-activa]')) vTiendas();
    } catch (err) { aviso(err.message, true); }
  });
  tbody.addEventListener('click', async (e) => {
    const tr = e.target.closest('tr');
    if (e.target.matches('[data-mover]')) {
      const hermano = Number(e.target.dataset.mover) < 0 ? tr.previousElementSibling : tr.nextElementSibling;
      if (!hermano) return;
      Number(e.target.dataset.mover) < 0 ? hermano.before(tr) : hermano.after(tr);
      guardarOrden();
    }
    if (e.target.matches('[data-borrar]')) {
      const nombre = tr.querySelector('[data-campo="nombre"]').value;
      if (!confirm(`¿Eliminar "${nombre}" y TODOS sus datos, notas y presupuestos?\nSi solo quieres ocultarla, desmarca "Activa".`)) return;
      await api('DELETE', `/api/tiendas/${tr.dataset.id}`); aviso('Tienda eliminada'); vTiendas();
    }
  });
  let arrastrada = null;
  tbody.addEventListener('dragstart', (e) => {
    if (filtrando || e.target.matches?.('input')) return e.preventDefault();
    arrastrada = e.target.closest('tr'); arrastrada.classList.add('arrastrando');
  });
  tbody.addEventListener('dragover', (e) => {
    e.preventDefault();
    const tr = e.target.closest('tr');
    tbody.querySelectorAll('.sobre').forEach((x) => x.classList.remove('sobre'));
    if (tr && tr !== arrastrada) tr.classList.add('sobre');
  });
  tbody.addEventListener('drop', (e) => {
    e.preventDefault();
    const tr = e.target.closest('tr');
    if (tr && arrastrada && tr !== arrastrada) { tr.before(arrastrada); guardarOrden(); }
  });
  tbody.addEventListener('dragend', () => {
    arrastrada?.classList.remove('arrastrando');
    tbody.querySelectorAll('.sobre').forEach((x) => x.classList.remove('sobre'));
  });
}

// ------------------------------------------------------------------ ⚙️ Configuración (semáforo, Drive, otras APIs)
async function vIntegraciones() {
  const cfg = await api('GET', '/api/config');
  estado.cfg = cfg;
  const [{ archivos, ultima }, logighoEst, pancakeEst] = await Promise.all([
    api('GET', '/api/drive/archivos'),
    api('GET', '/api/logigho/estado').catch((e) => ({ error: e.message })),
    api('GET', '/api/pancake/estado').catch((e) => ({ error: e.message })),
  ]);
  const campo = (k, etq, ph = '', tipo = 'text') => `<label class="campo">${etq}<input type="${tipo}" name="${k}" value="${esc(cfg[k] || '')}" placeholder="${esc(ph)}" autocomplete="off"></label>`;
  vista.innerHTML = `
    <div class="cabecera"><div><h2>Configuración</h2><div class="sub">Semáforo de CPR y lectura de la carpeta de Google Drive.</div></div></div>
    <form id="cfg">
      <div class="tarjeta">
        <h3>Semáforo de CPR</h3>
        <div class="formulario">
          ${campo('cpr_bueno', '🟢 Muy bueno si el CPR es menor a', '700')}
          ${campo('cpr_alerta', '🔴 Alerta si el CPR es mayor a', '1000')}
        </div>
        <p class="muted pequeño">Entre los dos valores queda en 🟡 riesgo. Ahora mismo: ${leyendaSemaforo()}</p>
      </div>

      <div class="tarjeta">
        <h3>📁 Google Drive (fuente principal)</h3>
        <div class="formulario">
          ${campo('drive_carpeta', 'Enlace o ID de la carpeta', 'https://drive.google.com/drive/folders/…')}
          <label class="campo">Archivos de la carpeta traen datos de…<select name="drive_desfase">
            <option value="1" ${String(cfg.drive_desfase ?? '1') === '1' ? 'selected' : ''}>El día anterior a cuando se suben</option>
            <option value="0" ${String(cfg.drive_desfase) === '0' ? 'selected' : ''}>El mismo día en que se suben</option></select></label>
          <label class="campo">Leer la carpeta automáticamente<select name="drive_auto">
            <option value="1" ${String(cfg.drive_auto ?? '1') === '1' ? 'selected' : ''}>Sí, cada hora</option>
            <option value="0" ${String(cfg.drive_auto) === '0' ? 'selected' : ''}>No (solo con el botón)</option></select></label>
          <label class="campo">Orden de las tiendas<select name="drive_orden">
            <option value="1" ${String(cfg.drive_orden ?? '1') === '1' ? 'selected' : ''}>Igual que el archivo de Drive</option>
            <option value="0" ${String(cfg.drive_orden) === '0' ? 'selected' : ''}>Manual (el que pongo en Tiendas)</option></select></label>
          ${campo('zona_horaria', 'Zona horaria', 'America/Bogota')}
        </div>
        <p class="pequeño" style="margin-top:12px">🔑 La llave de Google <b>no se guarda en la página</b>: vive como secreto en Supabase
          (<code>GOOGLE_SERVICE_ACCOUNT</code>). Pulsa <b>Probar conexión</b> para ver con qué correo compartir la carpeta.</p>
        <details style="margin-top:10px"><summary>Columnas (opcional: solo si no las detecta sola)</summary>
          <p class="muted pequeño">Escribe el encabezado exacto como aparece en el archivo. Si se deja vacío se detecta solo
            (busca "Tienda / Nombre de la cuenta / Campaña", "Fecha / Día / Inicio del informe", "Gasto / Importe gastado", "Mensajes / Resultados / Conversaciones").
            Si el archivo no trae columna de tienda, se toma del nombre del archivo; si no trae fecha, del nombre del archivo o de su fecha de subida.</p>
          <div class="formulario">
            ${campo('drive_col_tienda', 'Columna tienda', 'auto')}${campo('drive_col_fecha', 'Columna fecha', 'auto')}
            ${campo('drive_col_gasto', 'Columna gasto', 'auto')}${campo('drive_col_mensajes', 'Columna mensajes', 'auto')}
            ${campo('drive_col_ventas', 'Columna ventas (si existe)', 'auto')}
          </div>
        </details>
        <details style="margin-top:6px"><summary>¿Cómo conseguir la llave? (una sola vez, ~5 min)</summary>
          <ol class="pequeño" style="line-height:1.7">
            <li>Entra a <a href="https://console.cloud.google.com/" target="_blank" rel="noopener">console.cloud.google.com</a> y crea un proyecto (ej. "Bitacora").</li>
            <li>En "APIs y servicios → Biblioteca" busca <b>Google Drive API</b> y pulsa <b>Habilitar</b>.</li>
            <li>En "IAM y administración → Cuentas de servicio" crea una cuenta (no necesita roles).</li>
            <li>Entra a la cuenta → pestaña <b>Claves</b> → Agregar clave → <b>JSON</b>. Se descarga un archivo.</li>
            <li>Abre ese archivo con el Bloc de notas y copia todo. En Supabase ve a <b>Edge Functions → Secrets</b>, crea el secreto
              <code>GOOGLE_SERVICE_ACCOUNT</code> y pega el contenido como valor.</li>
            <li>En Drive, comparte la carpeta con el correo de la cuenta de servicio (termina en <code>iam.gserviceaccount.com</code>) como Lector.</li>
          </ol>
          <p class="muted pequeño">La app solo pide permiso de <b>lectura</b>: no puede modificar ni borrar nada de tu Drive.</p>
        </details>
      </div>

      <div class="fila"><button class="primario">Guardar configuración</button></div>
    </form>

    <div class="tarjeta" style="margin-top:16px">
      <div class="fila"><h3 style="margin:0">Lectura de Drive</h3><span class="espacio"></span>
        <span class="muted pequeño">${ultima ? `Última lectura: ${esc(ultima)}` : ''}</span>
        <button id="probar">🔍 Probar conexión</button>
        <button id="leer" class="primario">⟳ Leer archivos nuevos</button>
        <button id="releer" title="Vuelve a leer todos los archivos aunque ya se hayan leído">Releer todo</button></div>
      <div id="res-drive" style="margin-top:12px"></div>
      <div class="tabla-wrap" style="max-height:360px;margin-top:12px">${archivos.length ? `<table>
        <thead><tr><th>Archivo</th><th>Estado</th><th class="num">Tienda/días cargados</th><th>Detalle</th><th>Leído</th></tr></thead>
        <tbody>${archivos.map((a) => `<tr><td>${esc(a.nombre)}</td>
          <td><span class="estado ${{ ok: 'ok', error: 'critico' }[a.estado] || 'neutro'}">${{ ok: '✔ OK', error: '✖ Error' }[a.estado] || '● Ignorado'}</span></td>
          <td class="num">${a.filas}</td><td class="pequeño" style="white-space:normal">${esc(a.detalle || '')}</td><td class="muted pequeño">${esc(a.procesado_en)}</td></tr>`).join('')}</tbody></table>`
      : '<div class="vacio">Aún no se ha leído ningún archivo</div>'}</div>
    </div>

    <div class="tarjeta" style="margin-top:16px">
      <div class="fila">
        <h3 style="margin:0">⚡ LogiGho (JWT para Día en vivo)</h3>
        <span class="espacio"></span>
        ${logighoEst.error ? `<span class="estado neutro">● Función sin desplegar</span>`
          : logighoEst.auth_blocked ? `<span class="estado critico">✖ Bloqueado (${esc(logighoEst.auth_error || 'Auth')})</span>`
          : logighoEst.conectado ? `<span class="estado ok">✔ Conectado${logighoEst.minutos_restantes != null ? ` · JWT ${logighoEst.minutos_restantes > 0 ? `${logighoEst.minutos_restantes} min` : 'expirado'}` : ''}</span>`
          : `<span class="estado neutro">● Pendiente</span>`}
      </div>
      <p class="muted pequeño" style="margin-top:6px">Trae las métricas de <b>hoy</b> en tiempo real a la pestaña <b>⚡ Día en vivo</b>. Los días pasados siguen viniendo de Google Drive.
        ${logighoEst.last_sync ? ` Última lectura: <b>${esc(new Date(logighoEst.last_sync).toLocaleString('es-CO', { dateStyle: 'short', timeStyle: 'short' }))}</b>.` : ''}</p>
      ${logighoEst.error ? `<p class="delta-mal pequeño">${esc(logighoEst.error)}</p>` : ''}
      <form id="form-logigho" style="margin-top:12px">
        <div class="formulario">
          <label class="campo">Usuario LogiGho (correo, para renovación automática)
            <input type="text" name="username" value="${esc(logighoEst.username || '')}" placeholder="usuario@correo.com" autocomplete="off"></label>
          <label class="campo">Contraseña LogiGho (opcional si solo usas JWT)
            <input type="password" name="password" placeholder="${logighoEst.usuario_configurado ? '•••••••• (guardada; dejar vacío para mantener)' : 'Contraseña de Cognito'}" autocomplete="new-password"></label>
          <label class="campo">JWT (IdToken, opcional si pones usuario y contraseña)
            <input type="text" name="token" placeholder="${logighoEst.token_configurado ? '•••••••• (JWT guardado; pegar solo para reemplazar)' : 'eyJraWQiOi...'}" autocomplete="off"></label>
          <label class="campo">Refresh Token (opcional)
            <input type="text" name="refresh_token" placeholder="${logighoEst.refresh_configurado ? '•••••••• (guardado)' : 'eyJjdHkiOi...'}" autocomplete="off"></label>
          <label class="campo">Sincronización automática (cada 30 min)
            <select name="logigho_auto">
              <option value="1" ${String(cfg.logigho_auto ?? '1') === '1' ? 'selected' : ''}>Sí, automática</option>
              <option value="0" ${String(cfg.logigho_auto) === '0' ? 'selected' : ''}>No (solo manual)</option>
            </select></label>
        </div>
        <div class="fila" style="margin-top:12px">
          <button class="primario">Guardar y conectar</button>
          <button type="button" id="probar-logigho">⟳ Sincronizar hoy ahora</button>
        </div>
      </form>
      <div id="res-logigho" style="margin-top:10px"></div>
      <details style="margin-top:10px"><summary>¿Cómo conectar LogiGho? (paso a paso)</summary>
        <ol class="pequeño" style="line-height:1.7">
          <li>En Supabase → <b>SQL Editor</b>, ejecuta <code>supabase/migraciones/007_logigho.sql</code> (una sola vez).</li>
          <li>En Supabase → <b>Edge Functions</b>, crea y despliega la función <b><code>logigho-sync</code></b> con el código de <code>supabase/functions/logigho-sync/index.ts</code> y <b>desactiva "Verify JWT"</b> en sus ajustes.</li>
          <li><b>Opción recomendada (renovación automática):</b> escribe aquí tu <b>Usuario</b> y <b>Contraseña</b> de LogiGho y pulsa <b>Guardar y conectar</b>. Supabase guardará el secreto en el esquema privado y renovará el JWT en AWS Cognito automáticamente cada vez que venza.</li>
          <li><b>Opción manual (solo JWT):</b> entra a <code>logigho.com</code>, abre DevTools (F12 → Red/Network), haz clic en cualquier reporte, busca una petición a <code>7elgyten88...</code>, copia la cabecera <code>Token</code> y pégala en el campo <b>JWT (IdToken)</b> (dura ~1 hora si no pones usuario/contraseña).</li>
        </ol>
      </details>
    </div>

    <div class="tarjeta" style="margin-top:16px">
      <div class="fila">
        <h3 style="margin:0">🥞 Pancake (Gasto de hoy por número)</h3>
        <span class="espacio"></span>
        ${pancakeEst.error ? `<span class="estado neutro">● Función sin desplegar</span>`
          : pancakeEst.conectado ? `<span class="estado ok">✔ Conectado · ${pancakeEst.tokens_count} token(s) · ${pancakeEst.pages_count || 0} línea(s)</span>`
          : `<span class="estado neutro">● Pendiente</span>`}
      </div>
      <p class="muted pequeño" style="margin-top:6px">Lee el <b>gasto de hoy</b> desde Pancake y lo cruza automáticamente por <b>número de teléfono (últimos 10 dígitos)</b> en <b>⚡ Día en vivo</b>.
        ${pancakeEst.last_sync ? ` Última lectura: <b>${esc(new Date(pancakeEst.last_sync).toLocaleString('es-CO', { dateStyle: 'short', timeStyle: 'short' }))}</b>.` : ''}</p>
      ${pancakeEst.error ? `<p class="delta-mal pequeño">${esc(pancakeEst.error)}</p>` : ''}
      <form id="form-pancake" style="margin-top:12px">
        <div class="formulario">
          <label class="campo" style="grid-column:1/-1">User Access Token(s) de Pancake (uno por línea si tienes varias cuentas)
            <textarea name="tokens" rows="2" placeholder="${pancakeEst.conectado ? `Guardado(s): ${(pancakeEst.tokens_resumen || []).join(', ')} (pegar solo para reemplazar)` : 'Pega aquí el access_token de Pancake...'}"></textarea></label>
          <label class="campo">Tasa USD → COP (solo si alguna cuenta está en USD)
            <input type="number" name="pancake_tasa_usd" value="${esc(cfg.pancake_tasa_usd || '4100')}" min="1" step="1"></label>
          <label class="campo">Sincronización automática (cada 30 min)
            <select name="pancake_auto">
              <option value="1" ${String(cfg.pancake_auto ?? '1') === '1' ? 'selected' : ''}>Sí, automática</option>
              <option value="0" ${String(cfg.pancake_auto) === '0' ? 'selected' : ''}>No (solo manual)</option>
            </select></label>
        </div>
        <div class="fila" style="margin-top:12px">
          <button class="primario">Guardar y probar</button>
          <button type="button" id="probar-pancake">⟳ Sincronizar gasto de hoy</button>
        </div>
      </form>
      <div id="res-pancake" style="margin-top:10px"></div>
      <details style="margin-top:10px"><summary>¿Cómo conectar Pancake? (paso a paso)</summary>
        <ol class="pequeño" style="line-height:1.7">
          <li>En Supabase → <b>SQL Editor</b>, ejecuta <code>supabase/migraciones/008_pancake.sql</code> (una sola vez).</li>
          <li>En Supabase → <b>Edge Functions</b>, despliega <b><code>pancake-sync</code></b> con el código de <code>supabase/functions/pancake-sync/index.ts</code> y <b>desactiva "Verify JWT"</b>.</li>
          <li>En <code>pages.fm</code>, abre DevTools (F12 → Red/Network o Application → LocalStorage) y copia tu <code>access_token</code> (dura ~90 días si no cierras sesión). Pégalo arriba y pulsa <b>Guardar y probar</b>.</li>
        </ol>
      </details>
    </div>`;

  vista.querySelector('#cfg').addEventListener('submit', async (e) => {
    e.preventDefault();
    const datos = Object.fromEntries(new FormData(e.target));
    try { await api('PUT', '/api/config', datos); estado.cfg = null; await cargarConfig(); aviso('Configuración guardada'); vIntegraciones(); }
    catch (err) { aviso(err.message, true); }
  });

  const out = vista.querySelector('#res-drive');
  vista.querySelector('#probar').addEventListener('click', async () => {
    out.innerHTML = '<div class="muted">Conectando con Drive…</div>';
    try {
      const r = await api('POST', '/api/drive/probar');
      const m = r.muestra;
      out.innerHTML = `<p><span class="estado ok">✔ Conectado</span> como <code>${esc(r.cuenta)}</code> · ${r.total} archivo(s) en la carpeta</p>
        ${m ? `<p class="pequeño">Vista previa del archivo más reciente: <b>${esc(m.archivo)}</b></p>
          ${m.error ? `<p class="delta-mal">✖ ${esc(m.error)}</p>` : `<p class="pequeño">Columnas detectadas: ${Object.entries(m.columnas).map(([k, v]) => `<b>${k}</b> → "${esc(v)}"`).join(' · ') || 'ninguna'}</p>
          ${m.nuevas.length ? `<p class="pequeño">${m.creaTiendas ? '🆕 Se crearán automáticamente' : '⚠️ No reconozco (agrégalas o ponlas como alias)'}: <b>${m.nuevas.length}</b> tienda(s) nuevas.</p>` : ''}
          <p class="pequeño muted">${m.total} fila(s) en el archivo. Se muestran las primeras ${m.resultado.length}.</p>
          <div class="tabla-wrap" style="max-height:420px"><table><thead><tr><th>Tienda</th><th>Unida por</th><th>Número</th><th>Grupo</th><th>Coordinador</th><th>Fecha</th>
            <th class="num">Presupuesto</th><th class="num">Gasto</th><th class="num">Mensajes</th><th class="num">CPR</th></tr></thead>
          <tbody>${m.resultado.map((x) => { const c = cprDe(x.gasto, x.mensajes);
            return `<tr><td>${esc(x.tienda)} ${x.nueva ? '<span class="estado neutro">🆕 nueva</span>' : ''}</td><td class="muted pequeño">${esc(x.motivo || '')}</td><td class="muted">${esc(x.numero || '')}</td>
              <td>${esc(x.grupo || '')}</td><td>${esc(x.coordinador || '')}</td><td>${fechaLarga(x.fecha)}</td>
              <td class="num">${dinero(x.presupuesto)}</td><td class="num">${dinero(x.gasto)}</td><td class="num">${entero(x.mensajes)}</td>
              <td class="num ${claseCpr(c)}"><b>${dinero(c)}</b></td></tr>`; }).join('')}</tbody></table></div>`}
          <details><summary class="pequeño">Primeras filas del archivo tal como vienen</summary><pre class="json">${esc(m.primerasFilas.map((f) => f.join(' | ')).join('\n'))}</pre></details>`
        : '<p class="muted">No hay archivos de hoja de cálculo (Sheets, .xlsx o .csv) en la carpeta.</p>'}`;
    } catch (err) { out.innerHTML = `<p class="delta-mal">✖ ${esc(err.message)}</p>`; }
  });
  const leer = async (forzar) => {
    out.innerHTML = '<div class="muted">Leyendo archivos…</div>';
    try {
      const r = await api('POST', '/api/drive/sync', { forzar });
      aviso(`${r.procesados.length} archivo(s) cargados${r.pendientes ? ` · faltan ${r.pendientes}, pulsa de nuevo` : ''}`);
      await vIntegraciones();
      vista.querySelector('#res-drive').innerHTML = `<p>Revisados ${r.revisados} · cargados ${r.procesados.length} · sin cambios ${r.omitidos}</p>
        ${r.errores.length ? `<p class="delta-mal pequeño">${r.errores.map(esc).join('<br>')}</p>` : ''}
        ${r.tiendasCreadas?.length ? `<p class="pequeño">🆕 Tiendas creadas: ${r.tiendasCreadas.map(esc).join(', ')}</p>` : ''}
        ${r.reordenadas ? `<p class="pequeño">↕ Se reordenaron ${r.reordenadas} tienda(s) como en Drive.</p>` : ''}
        ${r.pendientes ? `<p class="pequeño">Faltan ${r.pendientes} archivo(s): pulsa <b>Leer archivos nuevos</b> otra vez (o espera la lectura automática).</p>` : ''}
        ${r.sinTienda.length ? `<p class="delta-mal pequeño">No reconozco estas tiendas: ${r.sinTienda.map(esc).join(', ')}</p>` : ''}`;
    } catch (err) { out.innerHTML = `<p class="delta-mal">✖ ${esc(err.message)}</p>`; }
  };
  vista.querySelector('#leer').addEventListener('click', () => leer(false));
  vista.querySelector('#releer').addEventListener('click', () => confirm('¿Volver a leer TODOS los archivos? Se sobrescriben los datos de esos días.') && leer(true));

  const outLogi = vista.querySelector('#res-logigho');
  vista.querySelector('#form-logigho').addEventListener('submit', async (e) => {
    e.preventDefault();
    const datos = Object.fromEntries(new FormData(e.target));
    const auto = datos.logigho_auto;
    delete datos.logigho_auto;
    outLogi.innerHTML = '<div class="muted">Conectando con LogiGho / Cognito…</div>';
    try {
      await api('PUT', '/api/config', { logigho_auto: auto });
      const r = await api('POST', '/api/logigho/conectar', { ...datos, sincronizar: true });
      aviso(`LogiGho conectado${r.sync ? ` · ${r.sync.lineas} línea(s) de hoy` : ''}`);
      await vIntegraciones();
    } catch (err) {
      outLogi.innerHTML = `<p class="delta-mal pequeño">✖ ${esc(err.message)}</p>`;
      aviso(err.message, true);
    }
  });
  vista.querySelector('#probar-logigho').addEventListener('click', async () => {
    outLogi.innerHTML = '<div class="muted">Sincronizando métricas de hoy desde LogiGho…</div>';
    try {
      const r = await api('POST', '/api/logigho/sync');
      aviso(`LogiGho: ${r.lineas} línea(s) de hoy`);
      await vIntegraciones();
      vista.querySelector('#res-logigho').innerHTML = `<p class="pequeño"><span class="estado ok">✔ OK</span> ${r.lineas} línea(s) cargadas para hoy (${esc(r.fecha)}).</p>`;
    } catch (err) {
      outLogi.innerHTML = `<p class="delta-mal pequeño">✖ ${esc(err.message)}</p>`;
    }
  });

  const outPan = vista.querySelector('#res-pancake');
  vista.querySelector('#form-pancake').addEventListener('submit', async (e) => {
    e.preventDefault();
    const datos = Object.fromEntries(new FormData(e.target));
    outPan.innerHTML = '<div class="muted">Conectando con Pancake y leyendo líneas…</div>';
    try {
      await api('PUT', '/api/config', { pancake_auto: datos.pancake_auto, pancake_tasa_usd: datos.pancake_tasa_usd });
      const r = await api('POST', '/api/pancake/conectar', { tokens: datos.tokens, sincronizar: true });
      aviso(`Pancake conectado: ${r.paginas} línea(s) detectadas`);
      await vIntegraciones();
    } catch (err) {
      outPan.innerHTML = `<p class="delta-mal pequeño">✖ ${esc(err.message)}</p>`;
      aviso(err.message, true);
    }
  });
  vista.querySelector('#probar-pancake').addEventListener('click', async () => {
    outPan.innerHTML = '<div class="muted">Leyendo gasto de hoy en Pancake…</div>';
    try {
      const r = await api('POST', '/api/pancake/sync');
      aviso(`Pancake: ${r.actualizadas + r.creadas} línea(s) actualizadas`);
      await vIntegraciones();
      vista.querySelector('#res-pancake').innerHTML = `<p class="pequeño"><span class="estado ok">✔ OK</span> ${r.paginas} página(s) leídas · ${r.actualizadas} emparejadas por número · ${r.creadas} nuevas de hoy.</p>`;
    } catch (err) {
      outPan.innerHTML = `<p class="delta-mal pequeño">✖ ${esc(err.message)}</p>`;
    }
  });

  estado.tiendasCache = await listaTiendas(false);
}

// ------------------------------------------------------------------ enrutador
const VISTAS = {
  bitacora: vBitacora, envivo: vEnVivo, prioridad: vPrioridad, importantes: vImportantes,
  cpr: () => vHistorico('cpr'), mensajes: () => vHistorico('mensajes'),
  cambios: vCambios, estadisticas: vEstadisticas, presupuesto: vPresupuesto,
  registro: vRegistro, tiendas: vTiendas, perfiles: () => vPerfiles(vista), integraciones: vIntegraciones,
};
// ------------------------------------------------------------------ 🔐 Inicio de sesión
function vLogin() {
  document.body.classList.add('sin-sesion');
  vista.innerHTML = `
    <div class="login tarjeta">
      <div class="marca" style="padding:0 0 6px">📒 Bitácora</div>
      <p class="muted" style="margin-top:0">Inicia sesión para continuar</p>
      <form id="form-login" class="formulario" style="grid-template-columns:1fr">
        <label class="campo">Correo<input type="email" name="email" autocomplete="username" required></label>
        <label class="campo">Contraseña<input type="password" name="password" autocomplete="current-password" required></label>
        <button class="primario">Entrar</button>
        <div id="login-error" class="delta-mal pequeño"></div>
      </form>
    </div>`;
  vista.querySelector('#form-login').addEventListener('submit', async (e) => {
    e.preventDefault();
    const { email, password } = Object.fromEntries(new FormData(e.target));
    const btn = e.target.querySelector('button');
    btn.disabled = true;
    try { await iniciarSesion(email, password); navegar(); }
    catch (err) { vista.querySelector('#login-error').textContent = err.message; btn.disabled = false; }
  });
}

async function navegar() {
  if (!(await sesionActual())) return vLogin();
  document.body.classList.remove('sin-sesion');
  const nombre = location.hash.slice(1) || 'bitacora';
  const fn = VISTAS[nombre] || vBitacora;
  document.querySelectorAll('#menu a[href^="#"]').forEach((a) => a.classList.toggle('activo', a.getAttribute('href') === `#${nombre}`));
  try { if (!estado.cfg) await cargarConfig(); await cargarProductos(); await fn(); } catch (e) { vista.innerHTML = `<div class="tarjeta"><b class="delta-mal">Error:</b> ${esc(e.message)}</div>`; }
}
window.addEventListener('hashchange', navegar);
sb.auth.onAuthStateChange((evento) => { if (evento === 'SIGNED_OUT') { estado.cfg = null; vLogin(); } });
document.getElementById('btn-salir').addEventListener('click', async (e) => { e.preventDefault(); await cerrarSesion(); });
async function cargarConfig() { estado.cfg = await api('GET', '/api/config').catch(() => ({})); }
document.getElementById('btn-tema').addEventListener('click', (e) => {
  e.preventDefault();
  const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = t;
  localStorage.setItem('bitacora.tema', t);
  navegar();
});
let redimension;
window.addEventListener('resize', () => { clearTimeout(redimension); redimension = setTimeout(() => location.hash === '#estadisticas' && navegar(), 250); });
navegar();
