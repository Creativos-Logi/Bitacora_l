// Utilidades del navegador: API, formatos, fechas, avisos y modal.

// Los datos vienen de Supabase (ver datos.js); api() mantiene la misma forma de siempre.
export { api } from './datos.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const nf0 = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 });
const nf2 = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 2 });
export const dinero = (n, corto = false) => {
  if (n == null || !Number.isFinite(Number(n))) return '—';
  n = Number(n);
  if (corto && Math.abs(n) >= 1e6) return `$${nf2.format(n / 1e6)}M`;
  if (corto && Math.abs(n) >= 1e4) return `$${nf0.format(n / 1e3)}k`;
  return `$${nf0.format(n)}`; // pesos: sin decimales
};
export const entero = (n) => (n == null ? '—' : nf0.format(n));
export const pct = (n, dec = 0) => (n == null || !Number.isFinite(n) ? '—' : `${n > 0 ? '+' : ''}${n.toFixed(dec)}%`);
export const cprDe = (gasto, mensajes) => (mensajes > 0 && gasto > 0 ? gasto / mensajes : null);

// ---- Fechas (siempre locales, YYYY-MM-DD)
export function hoy() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function sumarDias(fecha, n) {
  const [a, m, d] = fecha.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d + n)).toISOString().slice(0, 10);
}
export function rangoFechas(desde, hasta) {
  const r = [];
  for (let f = desde; f <= hasta; f = sumarDias(f, 1)) r.push(f);
  return r;
}
export const DIAS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
export const diaSemana = (f) => new Date(`${f}T12:00:00`).getDay();
export const fechaCorta = (f) => (f ? `${f.slice(8, 10)}/${f.slice(5, 7)}` : '');
export const fechaLarga = (f) => (f ? `${DIAS[diaSemana(f)]} ${f.slice(8, 10)}/${f.slice(5, 7)}/${f.slice(0, 4)}` : '');
export const diasDelMes = (mes) => { const [a, m] = mes.split('-').map(Number); return new Date(a, m, 0).getDate(); };

// ---- Avisos
export function aviso(texto, error = false) {
  const el = document.createElement('div');
  el.className = `aviso-toast${error ? ' error' : ''}`;
  el.textContent = texto;
  document.getElementById('avisos').append(el);
  setTimeout(() => el.remove(), error ? 5000 : 2200);
}

// ---- Modal: devuelve los valores del formulario o null si se cancela
// Con { eliminar: true } agrega un botón Eliminar: en ese caso devuelve { _eliminar: true }.
export function modal(html, { eliminar = false } = {}) {
  const dlg = document.getElementById('modal');
  dlg.innerHTML = `<form method="dialog">${html}
    <div class="fila" style="margin-top:16px;justify-content:flex-end">
      ${eliminar ? '<button value="eliminar" class="peligro" formnovalidate style="margin-right:auto">Eliminar</button>' : ''}
      <button value="cancelar" formnovalidate>Cancelar</button>
      <button value="ok" class="primario">Guardar</button>
    </div></form>`;
  dlg.showModal();
  dlg.querySelector('input, textarea, select')?.focus();
  return new Promise((ok) => {
    dlg.addEventListener('close', () => {
      if (dlg.returnValue === 'eliminar') return ok({ _eliminar: true });
      if (dlg.returnValue !== 'ok') return ok(null);
      ok(Object.fromEntries(new FormData(dlg.querySelector('form'))));
    }, { once: true });
  });
}

export const TIPOS_NOTA = {
  campana_nueva: 'Campaña nueva',
  conjunto_nuevo: 'Conjunto nuevo',
  modificacion: 'Modificación',
  presupuesto: 'Cambio de presupuesto',
  pausa: 'Pausa / apagado',
  activacion: 'Activación',
  creativo: 'Creativo / anuncio',
  publico: 'Público / segmentación',
  monitoreo: 'Monitoreo',
  rechazo_meta: 'Rechazo Meta',
  otro: 'Otro',
};
export const ICONOS_NOTA = {
  campana_nueva: '🆕', conjunto_nuevo: '🧩', modificacion: '✏️', presupuesto: '💰', pausa: '⏸️',
  activacion: '▶️', creativo: '🎨', publico: '🎯', monitoreo: '⚠️', rechazo_meta: '🚨', otro: '📝',
};
