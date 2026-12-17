// Gráficos SVG livianos: barras, línea (con cruz + tooltip) y mini-tendencias (sparklines).
import { esc } from './util.js';

function ticksBonitos(max, n = 4) {
  if (!(max > 0)) return [0, 1];
  const paso0 = max / n;
  const mag = 10 ** Math.floor(Math.log10(paso0));
  const paso = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((p) => p >= paso0);
  const ticks = [];
  for (let v = 0; v <= max + paso * 0.001; v += paso) ticks.push(v);
  if (ticks[ticks.length - 1] < max) ticks.push(ticks[ticks.length - 1] + paso);
  return ticks;
}

/**
 * datos: [{ etiqueta, valor, detalle? }]
 * opciones: { tipo: 'barras'|'linea', formato: fn, alto, color }
 */
export function grafico(contenedor, datos, { tipo = 'barras', formato = String, alto = 220, color = 'var(--serie-1)' } = {}) {
  contenedor.classList.add('grafico');
  if (!datos.length || datos.every((d) => d.valor == null)) {
    contenedor.innerHTML = '<div class="vacio">Sin datos en este rango</div>';
    return;
  }
  const ancho = Math.max(contenedor.clientWidth || 600, 280);
  const m = { arr: 10, der: 10, aba: 26, izq: 58 };
  const w = ancho - m.izq - m.der;
  const h = alto - m.arr - m.aba;
  const max = Math.max(...datos.map((d) => d.valor || 0));
  const ticks = ticksBonitos(max);
  const yMax = ticks[ticks.length - 1] || 1;
  const y = (v) => m.arr + h - (v / yMax) * h;
  const banda = w / datos.length;
  const cx = (i) => m.izq + banda * i + banda / 2;
  const cadaEtq = Math.ceil(datos.length / Math.max(1, Math.floor(w / 56)));

  let marcas = '';
  if (tipo === 'barras') {
    const bw = Math.max(2, Math.min(36, banda - 2)); // 2px de separación entre barras
    datos.forEach((d, i) => {
      if (!d.valor) return;
      const x = cx(i) - bw / 2;
      const yt = y(d.valor);
      const r = Math.min(4, bw / 2, (m.arr + h - yt));
      const base = m.arr + h;
      marcas += `<path data-i="${i}" fill="${color}" d="M${x},${base} V${yt + r} Q${x},${yt} ${x + r},${yt} H${x + bw - r} Q${x + bw},${yt} ${x + bw},${yt + r} V${base} Z"/>`;
    });
  } else {
    let tramo = '';
    let corte = true;
    datos.forEach((d, i) => {
      if (d.valor == null) { corte = true; return; }
      tramo += `${corte ? 'M' : 'L'}${cx(i)},${y(d.valor)} `;
      corte = false;
    });
    marcas += `<path d="${tramo}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
  }

  const grid = ticks.map((t) => `<line x1="${m.izq}" x2="${m.izq + w}" y1="${y(t)}" y2="${y(t)}"/>`).join('');
  const etqY = ticks.map((t) => `<text x="${m.izq - 8}" y="${y(t) + 4}" text-anchor="end">${esc(formato(t, true))}</text>`).join('');
  const etqX = datos.map((d, i) => (i % cadaEtq === 0 ? `<text x="${cx(i)}" y="${alto - 6}" text-anchor="middle">${esc(d.etiqueta)}</text>` : '')).join('');

  contenedor.innerHTML = `
    <svg viewBox="0 0 ${ancho} ${alto}" height="${alto}" role="img">
      <g class="grid">${grid}</g>
      <line class="eje" x1="${m.izq}" x2="${m.izq + w}" y1="${m.arr + h}" y2="${m.arr + h}"/>
      ${etqY}${etqX}
      <line class="cruz" x1="0" x2="0" y1="${m.arr}" y2="${m.arr + h}" stroke="var(--eje)" stroke-width="1" visibility="hidden"/>
      ${marcas}
      <circle class="punto" r="4" fill="${color}" stroke="var(--superficie)" stroke-width="2" visibility="hidden"/>
      <rect x="${m.izq}" y="${m.arr}" width="${w}" height="${h}" fill="transparent" class="captura"/>
    </svg>
    <div class="tooltip" hidden></div>`;

  const svg = contenedor.querySelector('svg');
  const tip = contenedor.querySelector('.tooltip');
  const cruz = svg.querySelector('.cruz');
  const punto = svg.querySelector('.punto');
  const captura = svg.querySelector('.captura');
  captura.addEventListener('mousemove', (ev) => {
    const caja = svg.getBoundingClientRect();
    const px = ((ev.clientX - caja.left) / caja.width) * ancho;
    const i = Math.max(0, Math.min(datos.length - 1, Math.floor((px - m.izq) / banda)));
    const d = datos[i];
    svg.querySelectorAll('path[data-i]').forEach((p) => p.setAttribute('opacity', p.dataset.i == i ? 1 : 0.55));
    cruz.setAttribute('x1', cx(i)); cruz.setAttribute('x2', cx(i));
    cruz.setAttribute('visibility', tipo === 'linea' ? 'visible' : 'hidden');
    if (tipo === 'linea' && d.valor != null) {
      punto.setAttribute('cx', cx(i)); punto.setAttribute('cy', y(d.valor)); punto.setAttribute('visibility', 'visible');
    } else punto.setAttribute('visibility', 'hidden');
    tip.hidden = false;
    tip.innerHTML = `<b>${esc(d.etiqueta)}</b><br>${d.valor == null ? 'sin dato' : esc(formato(d.valor))}${d.detalle ? `<br><span class="muted">${esc(d.detalle)}</span>` : ''}`;
    tip.style.left = `${(cx(i) / ancho) * caja.width}px`;
    tip.style.top = `${((d.valor != null ? y(d.valor) : m.arr + h) / alto) * caja.height}px`;
  });
  captura.addEventListener('mouseleave', () => {
    tip.hidden = true;
    cruz.setAttribute('visibility', 'hidden');
    punto.setAttribute('visibility', 'hidden');
    svg.querySelectorAll('path[data-i]').forEach((p) => p.setAttribute('opacity', 1));
  });
}

/**
 * Tendencia reciente: % de cambio de los últimos 2 días con dato frente a los 5 anteriores.
 * (Si hay entre 3 y 5 datos, compara el último día contra los anteriores.)
 */
export function tendencia(valores) {
  const vals = valores.filter((v) => v != null && Number.isFinite(v));
  const n = vals.length;
  if (n < 3) return null;
  const k = n >= 6 ? 2 : 1;
  const recientes = vals.slice(-k);
  const previos = vals.slice(Math.max(0, n - k - 5), n - k);
  const prom = (arr) => arr.reduce((s, v) => s + v, 0) / arr.length;
  const pPrev = prom(previos);
  if (!pPrev) return null;
  return (prom(recientes) / pPrev - 1) * 100;
}

/**
 * Etiqueta de tendencia. "subirMalo" = true para CPR (subir es malo), false para mensajes.
 */
export function etiquetaTendencia(pct, subirMalo = true, umbral = 5) {
  if (pct == null) return '<span class="estado neutro">● Sin datos</span>';
  const t = `${pct > 0 ? '+' : ''}${pct.toFixed(0)}%`;
  const tip = 'Últimos 2 días vs 5 días anteriores';
  if (Math.abs(pct) < umbral) return `<span class="estado neutro" title="${tip}">● Estable ${t}</span>`;
  const sube = pct > 0;
  const malo = sube === subirMalo;
  return `<span class="estado ${malo ? 'critico' : 'ok'}" title="${tip}">${sube ? '▲ Sube' : '▼ Baja'} ${t}</span>`;
}

/**
 * Mini-barra de tendencia. puntos: [{ fecha, valor, nota? }]
 */
export function sparkline(puntos, { ancho = 130, alto = 32, formato = String } = {}) {
  const vals = puntos.map((p) => p.valor).filter((v) => v != null);
  if (vals.length < 2) return '<span class="muted pequeño">—</span>';
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const pad = 4;
  const x = (i) => pad + (i / Math.max(1, puntos.length - 1)) * (ancho - pad * 2);
  const y = (v) => (max === min ? alto / 2 : pad + (1 - (v - min) / (max - min)) * (alto - pad * 2 - 4));
  let d = '';
  let previoNulo = true;
  puntos.forEach((p, i) => {
    if (p.valor == null) { previoNulo = true; return; }
    d += `${previoNulo ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.valor).toFixed(1)}`;
    previoNulo = false;
  });
  let ult = puntos.length - 1;
  while (ult >= 0 && puntos[ult].valor == null) ult--;
  const notas = puntos.map((p, i) => (p.nota ? `<rect x="${x(i) - 1.5}" y="${alto - 3}" width="3" height="3" fill="var(--serie-2)"><title>Cambio ${esc(p.fecha)}: ${esc(p.nota)}</title></rect>` : '')).join('');
  const hits = puntos.map((p, i) => (p.valor == null ? '' :
    `<circle cx="${x(i)}" cy="${y(p.valor)}" r="6" fill="transparent"><title>${esc(p.fecha)}: ${esc(formato(p.valor))}</title></circle>`)).join('');
  return `<svg class="spark" width="${ancho}" height="${alto}" viewBox="0 0 ${ancho} ${alto}">
    <path d="${d}" fill="none" stroke="var(--tinta-2)" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${x(ult)}" cy="${y(puntos[ult].valor)}" r="3" fill="var(--acento)"/>
    ${notas}${hits}
  </svg>`;
}
