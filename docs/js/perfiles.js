// Vista y utilidades de la bóveda segura de Perfiles FB (#perfiles).
// Todos los datos viven cifrados en Supabase (privado.perfiles_fb) vía Edge Function
// "perfiles-vault": no se guarda nada en GitHub, localStorage ni public.registro.
import { api, esc, aviso } from './util.js';

export const COLUMNAS_PERFIL = [
  { key: 'responsable', label: 'Responsable', ph: 'JULIO / OSCAR…' },
  { key: 'nombre_perfil', label: 'Nombre de perfil', ph: 'Ej: Kendra Mendoza' },
  { key: 'usuario', label: 'Usuario', ph: 'ID o correo FB', copiar: true },
  { key: 'contrasena', label: 'Contraseña', ph: '••••••••', secreto: true, copiar: true },
  { key: 'clave_2fa', label: 'Clave 2FA', ph: 'Base32 (ej: JBSWY3DPEHPK3PXP)', secreto: true, copiar: true, totp: true },
  { key: 'llave_acceso', label: 'Llave de acceso', ph: 'Llave / passkey', secreto: true, copiar: true },
  { key: 'hotmail', label: 'Hotmail', ph: 'correo@hotmail.com', copiar: true },
  { key: 'contrasena_hotmail', label: 'Contraseña Hotmail', ph: '••••••••', secreto: true, copiar: true },
  { key: 'correo_recuperacion', label: 'Correo de recuperación', ph: 'correo@dominio.com', copiar: true },
  { key: 'cookies', label: 'Cookies', ph: 'JSON o cadena de cookies', largo: true, secreto: true, copiar: true },
  { key: 'dominio_recuperacion', label: 'Dominio de recuperación', ph: 'midominio.com', copiar: true },
  { key: 'pancake', label: 'Pancake', ph: 'Usuario / perfil Pancake', copiar: true },
  { key: 'cantidad_bms', label: 'Cantidad de BMs', ph: '0' },
];

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const normHdr = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const ALIAS_COLUMNA = [
  ['responsable', ['responsable', 'encargado']],
  ['nombre_perfil', ['nombre de perfil', 'nombre perfil', 'perfil']],
  ['contrasena_hotmail', ['contrasena hotmail', 'pass hotmail', 'clave hotmail']],
  ['correo_recuperacion', ['correo de recuperacion', 'correo recuperacion', 'mail recuperacion']],
  ['dominio_recuperacion', ['dominio de recuperacion', 'dominio recuperacion', 'dominio']],
  ['cantidad_bms', ['cantidad de bms', 'cantidad bms', 'cant bms', 'bms']],
  ['llave_acceso', ['llave de acceso', 'llave acceso', 'access key', 'llave']],
  ['clave_2fa', ['clave 2fa', '2fa', 'codigo 2fa', 'totp', 'a2f']],
  ['contrasena', ['contrasena', 'password', 'pass', 'clave']],
  ['hotmail', ['hotmail', 'correo hotmail']],
  ['usuario', ['usuario', 'user', 'id fb']],
  ['cookies', ['cookies', 'cookie']],
  ['pancake', ['pancake']],
];

/** Normaliza una clave Base32 eliminando espacios, guiones y relleno '='. */
export function limpiarBase32(secreto) {
  return String(secreto || '').replace(/[\s-]+/g, '').toUpperCase().replace(/=+$/, '');
}

/** Verifica si una cadena parece una clave TOTP Base32 usable (>= 8 caracteres A-Z, 2-7). */
export function esBase32Valido(secreto) {
  const c = limpiarBase32(secreto);
  return c.length >= 8 && /^[A-Z2-7]+$/.test(c);
}

/** Decodifica Base32 RFC 4648 a Uint8Array. */
export function decodificarBase32(secreto) {
  const clean = limpiarBase32(secreto);
  if (clean.length < 8 || !/^[A-Z2-7]+$/.test(clean)) {
    throw new Error('La clave 2FA no es Base32 válido (solo letras A-Z y números 2-7).');
  }
  const bytes = [];
  let bits = 0;
  let val = 0;
  for (const ch of clean) {
    val = (val << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      bytes.push((val >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(bytes);
}

/** Genera código TOTP RFC 6238 de 6 dígitos (HMAC-SHA1, paso 30s) localmente en el navegador. */
export async function generarTotp(secreto, ahoraMs = Date.now()) {
  const keyBytes = decodificarBase32(secreto);
  const seg = Math.floor(ahoraMs / 1000);
  const counter = Math.floor(seg / 30);
  const msg = new Uint8Array(8);
  const view = new DataView(msg.buffer);
  view.setUint32(0, Math.floor(counter / 0x100000000), false);
  view.setUint32(4, counter >>> 0, false);

  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('Web Crypto no está disponible en este entorno.');
  const key = await subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const hmac = new Uint8Array(await subtle.sign('HMAC', key, msg));
  const off = hmac[hmac.length - 1] & 0x0f;
  const bin = ((hmac[off] & 0x7f) << 24) | ((hmac[off + 1] & 0xff) << 16) | ((hmac[off + 2] & 0xff) << 8) | (hmac[off + 3] & 0xff);
  return {
    codigo: String(bin % 1000000).padStart(6, '0'),
    restante: 30 - (seg % 30),
  };
}

const esCookieCell = (v) => /\b(?:c_user|datr|xs|sb|fr|presence)=/i.test(String(v || ''));
const es2faEstricto = (v) => {
  const s = String(v || '').trim();
  if (!s || /[a-z]/.test(s)) return false;
  const c = limpiarBase32(s);
  return c.length >= 16 && /^[A-Z2-7]+$/.test(c);
};
const esEmailCell = (v) => /\S+@\S+\.\S+/.test(String(v || ''));
const esFbIdCell = (v) => /^\d{10,20}$/.test(String(v || '').trim());

function inferirMapeoSinEncabezado(datos, maxCols) {
  const mapeo = new Array(maxCols).fill('');
  const stats = Array.from({ length: maxCols }, (_, ci) => {
    let cookies = 0, totp = 0, email = 0, fbId = 0, llenos = 0;
    for (const r of datos) {
      const v = String(r[ci] || '').trim();
      if (!v) continue;
      llenos++;
      if (esCookieCell(v)) cookies++;
      if (es2faEstricto(v)) totp++;
      if (esEmailCell(v)) email++;
      if (esFbIdCell(v)) fbId++;
    }
    return { ci, cookies, totp, email, fbId, llenos };
  });

  const idx2fa = stats.reduce((best, s) => (s.totp > 0 && (!best || s.totp > best.totp) ? s : best), null)?.ci ?? -1;
  const idxCookies = stats.reduce((best, s) => (s.cookies > 0 && (!best || s.cookies > best.cookies) ? s : best), null)?.ci ?? -1;
  const asignarDesde = (colInicio, listaKeys) => {
    for (let j = 0; j < listaKeys.length && colInicio + j < maxCols; j++) {
      mapeo[colInicio + j] = listaKeys[j];
    }
  };

  if (idx2fa >= 2) {
    mapeo[idx2fa] = 'clave_2fa';
    mapeo[idx2fa - 1] = 'contrasena';
    const idxUsuario = idx2fa - 2;
    mapeo[idxUsuario] = 'usuario';
    if (idxUsuario === 1) mapeo[0] = 'nombre_perfil';
    else if (idxUsuario >= 2) {
      mapeo[0] = 'responsable';
      mapeo[1] = 'nombre_perfil';
    }
    const postConLlave = (stats[idx2fa + 1]?.email || 0) === 0 || (stats[idx2fa + 2]?.email || 0) > (stats[idx2fa + 1]?.email || 0);
    const postKeys = postConLlave
      ? ['llave_acceso', 'hotmail', 'contrasena_hotmail', 'correo_recuperacion', 'cookies', 'dominio_recuperacion', 'pancake', 'cantidad_bms']
      : ['hotmail', 'contrasena_hotmail', 'correo_recuperacion', 'cookies', 'dominio_recuperacion', 'pancake', 'cantidad_bms'];
    asignarDesde(idx2fa + 1, postKeys);
    if (idxCookies > idx2fa && !mapeo.includes('cookies')) mapeo[idxCookies] = 'cookies';
    return mapeo;
  }

  const hayColIntermedia = maxCols >= 4 && (
    idxCookies === 10 ||
    ((stats[3].fbId + stats[3].email) > 0 && stats[2].fbId === 0 && stats[2].email === 0)
  );
  if (hayColIntermedia) {
    mapeo[0] = 'responsable';
    mapeo[1] = 'nombre_perfil';
    asignarDesde(3, COLUMNAS_PERFIL.slice(2).map((c) => c.key));
    return mapeo;
  }

  asignarDesde(0, COLUMNAS_PERFIL.map((c) => c.key));
  return mapeo;
}

/** Aplica un arreglo mapeo[colIdx] -> campoPerfil (o '' para ignorar) sobre la matriz cruda de celdas. */
export function aplicarMapeoColumnas(datosCrudos, mapeo, conEncabezado = false) {
  const colOrden = COLUMNAS_PERFIL.map((c) => c.key);
  return datosCrudos.map((cols, idx) => {
    const obj = {};
    for (const k of colOrden) obj[k] = '';
    for (let ci = 0; ci < mapeo.length; ci++) {
      const k = mapeo[ci];
      if (k && cols[ci] != null && !obj[k]) obj[k] = String(cols[ci]).trim();
    }

    const avisos = [];
    const sinAsignarConDato = cols.filter((v, ci) => String(v || '').trim() && !mapeo[ci]).length;
    if (sinAsignarConDato > 0) avisos.push(`${sinAsignarConDato} col(s) ignorada(s)`);
    if (!obj.responsable && !obj.nombre_perfil && !obj.usuario) avisos.push('Sin responsable/perfil/usuario');
    if (obj.clave_2fa && !esBase32Valido(obj.clave_2fa)) avisos.push('2FA no Base32');

    return {
      filaOrig: (conEncabezado ? 2 : 1) + idx,
      datos: obj,
      avisos,
      incluir: true,
    };
  });
}

/**
 * Parsea texto pegado desde Google Sheets / Excel (RFC-4180 con comillas, saltos dentro de celdas
 * como cookies JSON, y filas desparejas) detectando encabezados o desplazamiento por columnas extra.
 */
export function parsearTsvPerfiles(texto) {
  const raw = String(texto ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!raw.trim()) return { conEncabezado: false, encabezadosOrig: [], mapeo: [], datosCrudos: [], filas: [] };

  const sep = raw.includes('\t') || esCookieCell(raw) ? '\t' : ';';
  const matriz = [];
  let fila = [];
  let celda = '';
  let enComillas = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (enComillas) {
      if (ch === '"') {
        if (raw[i + 1] === '"') { celda += '"'; i++; }
        else enComillas = false;
      } else {
        celda += ch;
      }
    } else if (ch === '"' && celda === '') {
      enComillas = true;
    } else if (ch === sep) {
      fila.push(celda.trim());
      celda = '';
    } else if (ch === '\n') {
      fila.push(celda.trim());
      if (fila.some(Boolean)) matriz.push(fila);
      fila = [];
      celda = '';
    } else {
      celda += ch;
    }
  }
  fila.push(celda.trim());
  if (fila.some(Boolean)) matriz.push(fila);
  if (!matriz.length) return { conEncabezado: false, encabezadosOrig: [], mapeo: [], datosCrudos: [], filas: [] };

  const maxCols = Math.max(...matriz.map((r) => r.length));
  const mapCol = new Map();
  const primera = matriz[0].map(normHdr);
  primera.forEach((h, idx) => {
    if (!h) return;
    for (const [key, aliases] of ALIAS_COLUMNA) {
      if (!mapCol.has(key) && aliases.includes(h)) {
        mapCol.set(key, idx);
        break;
      }
    }
  });
  const conEncabezado = mapCol.size >= 3;
  const datosCrudos = conEncabezado ? matriz.slice(1) : matriz;
  const encabezadosOrig = conEncabezado
    ? Array.from({ length: maxCols }, (_, i) => matriz[0][i] || `Col ${i + 1}`)
    : Array.from({ length: maxCols }, (_, i) => `Col ${i + 1}`);

  let mapeo;
  if (conEncabezado) {
    mapeo = new Array(maxCols).fill('');
    for (const [k, ci] of mapCol.entries()) mapeo[ci] = k;
  } else {
    mapeo = inferirMapeoSinEncabezado(datosCrudos, maxCols);
  }

  return {
    conEncabezado,
    encabezadosOrig,
    mapeo,
    datosCrudos,
    filas: aplicarMapeoColumnas(datosCrudos, mapeo, conEncabezado),
  };
}

async function copiarTexto(txt, etiqueta = 'Valor') {
  if (!txt) return;
  try {
    await navigator.clipboard.writeText(txt);
    aviso(`${etiqueta} copiado al portapapeles`);
  } catch {
    aviso('No pude acceder al portapapeles del navegador', true);
  }
}

function abrirModalPerfil(perfil = null) {
  const dlg = document.getElementById('modal');
  const nuevo = !perfil?.id;
  dlg.classList.add('modal-ancho');

  const camposHtml = COLUMNAS_PERFIL.map((c) => {
    const val = esc(perfil?.[c.key] || '');
    if (c.largo) {
      return `<label class="campo" style="grid-column:1/-1">${esc(c.label)}
        <textarea name="${c.key}" rows="4" placeholder="${esc(c.ph || '')}">${val}</textarea></label>`;
    }
    if (c.secreto) {
      return `<label class="campo">${esc(c.label)}
        <span class="input-sec">
          <input type="password" name="${c.key}" value="${val}" placeholder="${esc(c.ph || '')}" autocomplete="new-password">
          <button type="button" class="mini" data-ver-inp="${c.key}" title="Mostrar / ocultar">👁️</button>
          ${c.totp ? '<button type="button" class="mini" data-test-2fa title="Probar código 2FA ahora">🔢 2FA</button>' : ''}
        </span>
      </label>`;
    }
    return `<label class="campo">${esc(c.label)}<input type="text" name="${c.key}" value="${val}" placeholder="${esc(c.ph || '')}" autocomplete="off"></label>`;
  }).join('');

  dlg.innerHTML = `<form method="dialog">
    <h3>${nuevo ? 'Nuevo perfil FB' : `Editar perfil · ${esc(perfil.nombre_perfil || perfil.usuario || `#${perfil.id}`)}`}</h3>
    <p class="muted pequeño">Se cifra con AES-256-GCM en la Edge Function antes de guardarse en Supabase.</p>
    <div class="formulario" style="margin-top:8px">${camposHtml}</div>
    <div id="totp-modal-res" class="pequeño" style="margin-top:8px"></div>
    <div class="fila" style="margin-top:16px;justify-content:flex-end">
      ${!nuevo ? '<button value="eliminar" class="peligro" formnovalidate style="margin-right:auto">Eliminar</button>' : ''}
      <button value="cancelar" formnovalidate>Cancelar</button>
      <button value="ok" class="primario">Guardar</button>
    </div>
  </form>`;

  dlg.querySelectorAll('[data-ver-inp]').forEach((b) => b.addEventListener('click', () => {
    const inp = dlg.querySelector(`input[name="${b.dataset.verInp}"]`);
    if (!inp) return;
    inp.type = inp.type === 'password' ? 'text' : 'password';
  }));
  dlg.querySelector('[data-test-2fa]')?.addEventListener('click', async () => {
    const sec = dlg.querySelector('input[name="clave_2fa"]')?.value || '';
    const out = dlg.querySelector('#totp-modal-res');
    try {
      const { codigo, restante } = await generarTotp(sec);
      await copiarTexto(codigo, `2FA ${codigo} (${restante}s)`);
      if (out) out.innerHTML = `<span class="estado ok">🔢 Código 2FA actual: <b>${codigo}</b> · vence en ${restante}s</span>`;
    } catch (err) {
      if (out) out.innerHTML = `<span class="delta-mal">✖ ${esc(err.message)}</span>`;
    }
  });

  dlg.showModal();
  dlg.querySelector('input')?.focus();

  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      dlg.classList.remove('modal-ancho');
      if (dlg.returnValue === 'eliminar') return resolve({ _eliminar: true });
      if (dlg.returnValue !== 'ok') return resolve(null);
      resolve(Object.fromEntries(new FormData(dlg.querySelector('form'))));
    }, { once: true });
  });
}

function abrirModalImportar(alImportar) {
  const dlg = document.getElementById('modal');
  dlg.classList.add('modal-ancho');
  let parseado = { conEncabezado: false, encabezadosOrig: [], mapeo: [], datosCrudos: [], filas: [] };

  dlg.innerHTML = `<form method="dialog">
    <h3>📥 Importar perfiles desde Google Sheets / Excel</h3>
    <p class="muted pequeño">Copia las filas desde tu hoja (con o sin títulos). Si viene alguna columna extra en medio (ej. <code>Column 30</code>),
      el sistema la detecta o puedes reasignar cualquier columna en los selectores antes de guardar.</p>
    <textarea id="tsv-perfiles" rows="6" placeholder="Pega aquí las filas de Google Sheets (Ctrl + V)…"></textarea>
    <div id="tsv-estado" class="pequeño muted" style="margin-top:6px"></div>
    <div id="tsv-previa" class="previa-wrap" hidden></div>
    <div class="fila" style="margin-top:14px;justify-content:flex-end">
      <button value="cancelar" formnovalidate>Cancelar</button>
      <button type="button" id="btn-importar-vault" class="primario" disabled>Importar a bóveda</button>
    </div>
  </form>`;

  const box = dlg.querySelector('#tsv-perfiles');
  const est = dlg.querySelector('#tsv-estado');
  const prev = dlg.querySelector('#tsv-previa');
  const btnImp = dlg.querySelector('#btn-importar-vault');

  const opcionesMap = (selKey) => [
    `<option value="" ${!selKey ? 'selected' : ''}>🚫 Ignorar</option>`,
    ...COLUMNAS_PERFIL.map((c) => `<option value="${c.key}" ${selKey === c.key ? 'selected' : ''}>${esc(c.label)}</option>`),
  ].join('');

  const resumirCelda = (val, key) => {
    const s = String(val || '');
    if (!s) return '<span class="muted">—</span>';
    if (key === 'cookies' || esCookieCell(s)) return `<span class="muted" title="${esc(s)}">🍪 ${s.length}c</span>`;
    if (key === 'contrasena' || key === 'contrasena_hotmail') return `<span title="Longitud: ${s.length}">••• (${s.length}c)</span>`;
    return `<span title="${esc(s)}">${esc(s.length > 26 ? `${s.slice(0, 26)}…` : s)}</span>`;
  };

  const renderPreviaTabla = () => {
    const total = parseado.filas.length;
    if (!total) {
      est.textContent = '';
      prev.hidden = true;
      btnImp.disabled = true;
      return;
    }
    const colsMapeadas = parseado.mapeo.filter(Boolean).length;
    const conAvisos = parseado.filas.filter((f) => f.avisos.length > 0).length;
    btnImp.disabled = !parseado.filas.some((x) => x.incluir);

    est.innerHTML = `Detectadas <b>${total}</b> fila(s) · <b>${colsMapeadas}</b> de ${parseado.mapeo.length} col(s) asignada(s)` +
      ` (${parseado.conEncabezado ? 'títulos detectados' : 'detección automática por contenido'})` +
      (conAvisos ? ` · <span class="aviso-texto">⚠️ ${conAvisos} con nota</span>` : ' · <span class="delta-bien">✔ Listo para importar</span>');
    prev.hidden = false;
    prev.innerHTML = `<table>
      <thead><tr><th>Inc.</th><th>Fila</th>
        ${parseado.mapeo.map((k, ci) => `<th><div class="muted">${esc(parseado.encabezadosOrig[ci] || `Col ${ci + 1}`)}</div>
          <select class="previa-map" data-map-col="${ci}">${opcionesMap(k)}</select></th>`).join('')}
        <th>Estado</th></tr></thead>
      <tbody>${parseado.filas.map((f, i) => `<tr>
        <td><input type="checkbox" data-imp-chk="${i}" ${f.incluir ? 'checked' : ''}></td>
        <td class="muted">${f.filaOrig}</td>
        ${parseado.mapeo.map((k, ci) => `<td>${resumirCelda(parseado.datosCrudos[i]?.[ci], k)}</td>`).join('')}
        <td>${f.avisos.length ? `<span class="estado aviso">${esc(f.avisos.join(' · '))}</span>` : '<span class="estado ok">OK</span>'}</td>
      </tr>`).join('')}</tbody></table>`;

    prev.querySelectorAll('[data-imp-chk]').forEach((chk) => chk.addEventListener('change', () => {
      parseado.filas[Number(chk.dataset.impChk)].incluir = chk.checked;
      btnImp.disabled = !parseado.filas.some((x) => x.incluir);
    }));
    prev.querySelectorAll('[data-map-col]').forEach((sel) => sel.addEventListener('change', () => {
      const ci = Number(sel.dataset.mapCol);
      const nuevoKey = sel.value;
      if (nuevoKey) {
        for (let j = 0; j < parseado.mapeo.length; j++) {
          if (j !== ci && parseado.mapeo[j] === nuevoKey) parseado.mapeo[j] = '';
        }
      }
      parseado.mapeo[ci] = nuevoKey;
      const incl = parseado.filas.map((x) => x.incluir);
      parseado.filas = aplicarMapeoColumnas(parseado.datosCrudos, parseado.mapeo, parseado.conEncabezado);
      parseado.filas.forEach((f, idx) => { f.incluir = incl[idx] ?? true; });
      renderPreviaTabla();
    }));
  };

  box.addEventListener('input', () => {
    parseado = parsearTsvPerfiles(box.value);
    renderPreviaTabla();
  });
  btnImp.addEventListener('click', async () => {
    const elegidas = parseado.filas.filter((f) => f.incluir).map((f) => f.datos);
    if (!elegidas.length) return;
    btnImp.disabled = true;
    btnImp.textContent = 'Cifrando y guardando…';
    try {
      const r = await api('POST', '/api/perfiles/importar', { filas: elegidas });
      dlg.close('ok');
      aviso(`${r.importadas} perfil(es) cifrados y guardados`);
      alImportar();
    } catch (err) {
      btnImp.disabled = false;
      btnImp.textContent = 'Importar a bóveda';
      aviso(err.message, true);
    }
  });

  dlg.addEventListener('close', () => dlg.classList.remove('modal-ancho'), { once: true });
  dlg.showModal();
  box.focus();
}

function tarjetaConfiguracionPendiente(vista, msgError) {
  vista.innerHTML = `
    <div class="cabecera"><div><h2>🔐 Perfiles FB</h2>
      <div class="sub">Bóveda cifrada vía Edge Function (cero datos en GitHub)</div></div>
      <div class="fila"><button id="reintentar-vault" class="primario">⟳ Reintentar</button></div></div>
    <div class="tarjeta">
      <h3>Activación requerida en Supabase (una sola vez)</h3>
      <p class="delta-mal">${esc(msgError)}</p>
      <ol class="pequeño" style="line-height:1.8">
        <li>En <b>Supabase → SQL Editor</b>, ejecuta el archivo <code>supabase/migraciones/009_perfiles_vault.sql</code>.</li>
        <li>En <b>Supabase → Edge Functions → Secrets</b>, crea el secreto <code>PERFILES_VAULT_KEY</code> con una clave aleatoria larga (mínimo 16 caracteres; guárdala en lugar seguro porque cifra la bóveda).</li>
        <li>En <b>Supabase → Edge Functions</b>, crea o actualiza <code>perfiles-vault</code> usando <code>supabase/functions/perfiles-vault/index.ts</code> con <b>Verify JWT desactivado</b> (la función verifica la sesión de usuario internamente).</li>
        <li>En <b>Supabase → Authentication → Providers / Settings</b>, verifica que el registro público esté deshabilitado para que nadie externo pueda crearse cuenta.</li>
      </ol>
    </div>`;
  vista.querySelector('#reintentar-vault')?.addEventListener('click', () => vPerfiles(vista));
}

export async function vPerfiles(vista) {
  vista.innerHTML = '<div class="tarjeta carga-inicial"><div class="spinner grande"></div><div>Descifrando bóveda de perfiles…</div></div>';
  let res;
  try {
    res = await api('GET', '/api/perfiles');
  } catch (err) {
    return tarjetaConfiguracionPendiente(vista, err.message);
  }

  let filas = res.filas || [];
  let q = '';
  let respFiltro = '';
  let revelarTodo = false;
  let modoRapido = false;
  const reveladas = new Set();

  const render = () => {
    const responsables = [...new Set(filas.map((f) => f.responsable).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const base = respFiltro ? filas.filter((f) => f.responsable === respFiltro) : filas;
    const coincideQ = (f, txt) => {
      const ql = txt.trim().toLowerCase();
      if (!ql) return true;
      return ['responsable', 'nombre_perfil', 'usuario', 'hotmail', 'correo_recuperacion', 'dominio_recuperacion', 'pancake', 'cantidad_bms']
        .some((k) => String(f[k] || '').toLowerCase().includes(ql));
    };

    const celdaTexto = (f, key) => {
      const val = f[key] || '';
      if (!val) return '<td><span class="muted">—</span></td>';
      return `<td><span class="sec-celda"><span title="${esc(val)}">${esc(val)}</span><button type="button" class="mini" data-copiar="${f.id}|${key}" title="Copiar">📋</button></span></td>`;
    };

    const celdaSecreta = (f, col) => {
      const val = f[col.key] || '';
      if (!val) return '<td><span class="muted">—</span></td>';
      const idCelda = `${f.id}|${col.key}`;
      if (col.key === 'cookies') {
        const tam = val.length > 999 ? `${(val.length / 1000).toFixed(1)}k` : `${val.length}`;
        return `<td><span class="sec-celda"><span class="muted pequeño">🍪 ${tam} car.</span>
          <button type="button" class="mini" data-copiar="${idCelda}" title="Copiar cookies">📋</button>
          <button type="button" class="mini" data-editar="${f.id}" title="Ver / editar cookies">👁️</button></span></td>`;
      }
      const visible = revelarTodo || reveladas.has(idCelda);
      return `<td><span class="sec-celda">
        <span class="sec-val" title="${visible ? esc(val) : 'Oculto'}">${visible ? esc(val) : '••••••••'}</span>
        <button type="button" class="mini" data-ver="${idCelda}" title="${visible ? 'Ocultar' : 'Mostrar'}">👁️</button>
        <button type="button" class="mini" data-copiar="${idCelda}" title="Copiar ${esc(col.label)}">📋</button>
        ${col.totp ? `<button type="button" class="mini" data-totp="${f.id}" title="Generar y copiar código 2FA (6 dígitos)">🔢</button><span data-totp-out="${f.id}"></span>` : ''}
      </span></td>`;
    };

    const inpRap = (idx) => {
      const c = COLUMNAS_PERFIL[idx];
      return `<input class="celda-rap" data-rap="${c.key}" placeholder="${esc(c.label)}" autocomplete="off">`;
    };
    const filaRapidaHtml = modoRapido ? `<tr class="fila-rapida">
      <td class="pos col-fija-num">+</td>
      <td class="col-fija-resp">${inpRap(0)}</td>
      <td class="col-fija-perf">${inpRap(1)}</td>
      ${COLUMNAS_PERFIL.slice(2).map((c) => `<td><input class="celda-rap" data-rap="${c.key}" placeholder="${esc(c.label)}" autocomplete="off"></td>`).join('')}
      <td><span class="fila" style="flex-wrap:nowrap;gap:4px">
        <button type="button" class="mini primario" id="p-rap-guardar" title="Guardar fila">💾</button>
        <button type="button" class="mini" id="p-rap-cancelar" title="Cancelar">✖</button>
      </span></td>
    </tr>` : '';

    vista.innerHTML = `
      <div class="cabecera">
        <div><h2>🔐 Perfiles FB</h2>
          <div class="sub" id="p-sub">Bóveda cifrada AES-256-GCM vía Edge Function · <b>${base.length}</b> de ${filas.length} perfil(es) · sin datos en GitHub</div></div>
        <div class="fila">
          <input type="search" id="p-busca" value="${esc(q)}" placeholder="Buscar perfil, usuario, correo…">
          <select id="p-resp">
            <option value="">Responsable: todos</option>
            ${responsables.map((r) => `<option value="${esc(r)}" ${r === respFiltro ? 'selected' : ''}>${esc(r)}</option>`).join('')}
          </select>
          <button type="button" id="p-revelar">${revelarTodo ? '🙈 Ocultar claves' : '👁️ Ver claves'}</button>
          <button type="button" id="p-importar">📥 Pegar de Sheets</button>
          <button type="button" id="p-rapida">+ Fila rápida</button>
          <button type="button" id="p-nuevo" class="primario">+ Nuevo perfil</button>
          <button type="button" id="p-recargar" title="Volver a consultar la bóveda">⟳</button>
        </div>
      </div>
      ${res.errores_cifrado ? `<div class="aviso-banner">⚠️ <span>${res.errores_cifrado} fila(s) no se pudieron descifrar con la llave actual.</span></div>` : ''}
      <div class="tarjeta tabla-wrap" id="p-wrap">
        ${base.length || modoRapido ? `<table class="tabla-perfiles">
          <thead><tr>
            <th class="pos col-fija-num">#</th>
            <th class="col-fija-resp">Responsable</th>
            <th class="col-fija-perf">Nombre de perfil</th>
            <th>Usuario</th>
            <th>Contraseña</th>
            <th>Clave 2FA</th>
            <th>Llave de acceso</th>
            <th>Hotmail</th>
            <th>Contraseña Hotmail</th>
            <th>Correo recuperación</th>
            <th>Cookies</th>
            <th>Dominio recuperación</th>
            <th>Pancake</th>
            <th class="num">BMs</th>
            <th>Acciones</th>
          </tr></thead>
          <tbody>${filaRapidaHtml}${base.map((f, i) => `<tr data-pid="${f.id}">
            <td class="pos col-fija-num">${i + 1}</td>
            <td class="col-fija-resp" title="${esc(f.responsable)}">${esc(f.responsable) || '<span class="muted">—</span>'}</td>
            <td class="col-fija-perf"><b>${esc(f.nombre_perfil) || '<span class="muted">—</span>'}</b></td>
            ${celdaTexto(f, 'usuario')}
            ${celdaSecreta(f, COLUMNAS_PERFIL[3])}
            ${celdaSecreta(f, COLUMNAS_PERFIL[4])}
            ${celdaSecreta(f, COLUMNAS_PERFIL[5])}
            ${celdaTexto(f, 'hotmail')}
            ${celdaSecreta(f, COLUMNAS_PERFIL[7])}
            ${celdaTexto(f, 'correo_recuperacion')}
            ${celdaSecreta(f, COLUMNAS_PERFIL[9])}
            ${celdaTexto(f, 'dominio_recuperacion')}
            ${celdaTexto(f, 'pancake')}
            <td class="num">${esc(f.cantidad_bms) || '<span class="muted">—</span>'}</td>
            <td><span class="fila" style="flex-wrap:nowrap;gap:4px">
              <button type="button" class="mini" data-editar="${f.id}" title="Editar perfil">✏️</button>
              <button type="button" class="mini peligro" data-borrar="${f.id}" title="Eliminar perfil">🗑️</button>
            </span></td>
          </tr>`).join('')}</tbody>
        </table>` : '<div class="vacio">No hay perfiles guardados todavía. Usa <b>+ Nuevo perfil</b>, <b>+ Fila rápida</b> o <b>📥 Pegar de Sheets</b>.</div>'}
      </div>`;

    const aplicarBusca = () => {
      const filt2 = base.filter((f) => coincideQ(f, q));
      const sub = vista.querySelector('#p-sub');
      if (sub) sub.innerHTML = `Bóveda cifrada AES-256-GCM vía Edge Function · <b>${filt2.length}</b> de ${filas.length} perfil(es) · sin datos en GitHub`;
      const tb = vista.querySelector('tbody');
      if (tb) {
        const idsVis = new Set(filt2.map((x) => x.id));
        let n = 0;
        tb.querySelectorAll('tr[data-pid]').forEach((tr) => {
          const ok = idsVis.has(Number(tr.dataset.pid));
          tr.hidden = !ok;
          if (ok) tr.querySelector('.col-fija-num').textContent = String(++n);
        });
      }
    };
    aplicarBusca();

    vista.querySelector('#p-busca')?.addEventListener('input', (e) => {
      q = e.target.value;
      aplicarBusca();
    });
    vista.querySelector('#p-resp')?.addEventListener('change', (e) => { respFiltro = e.target.value; render(); });
    vista.querySelector('#p-revelar')?.addEventListener('click', () => { revelarTodo = !revelarTodo; render(); });
    vista.querySelector('#p-recargar')?.addEventListener('click', () => vPerfiles(vista));
    vista.querySelector('#p-importar')?.addEventListener('click', () => abrirModalImportar(() => vPerfiles(vista)));
    vista.querySelector('#p-rapida')?.addEventListener('click', () => {
      modoRapido = true;
      render();
      vista.querySelector('.celda-rap')?.focus();
    });
    vista.querySelector('#p-rap-cancelar')?.addEventListener('click', () => { modoRapido = false; render(); });
    vista.querySelector('#p-rap-guardar')?.addEventListener('click', async () => {
      const datos = {};
      vista.querySelectorAll('.celda-rap').forEach((inp) => { datos[inp.dataset.rap] = inp.value; });
      const btn = vista.querySelector('#p-rap-guardar');
      if (btn) btn.disabled = true;
      try {
        const g = await api('POST', '/api/perfiles', { perfil: datos });
        filas.unshift(g.fila);
        modoRapido = false;
        aviso('Perfil guardado de forma segura');
        render();
      } catch (err) {
        if (btn) btn.disabled = false;
        aviso(err.message, true);
      }
    });
    vista.querySelector('.fila-rapida')?.addEventListener('paste', (e) => {
      const txt = e.clipboardData?.getData('text/plain') || '';
      if (!txt.includes('\t')) return;
      const inpActual = e.target.closest('.celda-rap');
      if (!inpActual) return;
      e.preventDefault();
      const parsed = parsearTsvPerfiles(txt);
      const primera = parsed.filas[0]?.datos;
      const keyActual = inpActual.dataset.rap;
      const idxActual = COLUMNAS_PERFIL.findIndex((c) => c.key === keyActual);
      if (idxActual === 0 && primera) {
        vista.querySelectorAll('.celda-rap').forEach((inp) => { inp.value = primera[inp.dataset.rap] || ''; });
      } else {
        const celdas = parsed.datosCrudos[0] || txt.split('\t');
        const inputs = [...vista.querySelectorAll('.celda-rap')];
        celdas.forEach((v, j) => {
          if (inputs[idxActual + j]) inputs[idxActual + j].value = String(v || '').trim();
        });
      }
      aviso('Fila pegada: revisa las columnas y pulsa 💾');
    });
    vista.querySelector('#p-nuevo')?.addEventListener('click', async () => {
      const datos = await abrirModalPerfil(null);
      if (!datos || datos._eliminar) return;
      try {
        const g = await api('POST', '/api/perfiles', { perfil: datos });
        filas.push(g.fila);
        aviso('Perfil guardado de forma segura');
        render();
      } catch (err) { aviso(err.message, true); }
    });

    vista.querySelector('tbody')?.addEventListener('click', async (e) => {
      const btnCop = e.target.closest('[data-copiar]');
      if (btnCop) {
        const [idStr, key] = btnCop.dataset.copiar.split('|');
        const p = filas.find((x) => x.id === Number(idStr));
        const col = COLUMNAS_PERFIL.find((c) => c.key === key);
        if (p) await copiarTexto(p[key], col?.label || key);
        return;
      }
      const btnVer = e.target.closest('[data-ver]');
      if (btnVer) {
        const k = btnVer.dataset.ver;
        if (reveladas.has(k)) reveladas.delete(k); else reveladas.add(k);
        render();
        return;
      }
      const btnTotp = e.target.closest('[data-totp]');
      if (btnTotp) {
        const id = Number(btnTotp.dataset.totp);
        const p = filas.find((x) => x.id === id);
        if (!p) return;
        try {
          const { codigo, restante } = await generarTotp(p.clave_2fa);
          await copiarTexto(codigo, `2FA ${codigo} (${restante}s)`);
          const slot = vista.querySelector(`[data-totp-out="${id}"]`);
          if (slot) slot.innerHTML = `<span class="totp-vivo" title="Vence en ${restante}s">${codigo}</span>`;
        } catch (err) { aviso(err.message, true); }
        return;
      }
      const btnEd = e.target.closest('[data-editar]');
      if (btnEd) {
        const id = Number(btnEd.dataset.editar);
        const p = filas.find((x) => x.id === id);
        if (!p) return;
        const datos = await abrirModalPerfil(p);
        if (!datos) return;
        try {
          if (datos._eliminar) {
            if (!confirm(`¿Eliminar el perfil "${p.nombre_perfil || p.usuario || `#${id}`}" de la bóveda?`)) return;
            await api('DELETE', `/api/perfiles/${id}`);
            filas = filas.filter((x) => x.id !== id);
            aviso('Perfil eliminado');
            render();
            return;
          }
          const g = await api('PUT', `/api/perfiles/${id}`, { perfil: datos });
          filas = filas.map((x) => (x.id === id ? g.fila : x));
          aviso('Perfil actualizado');
          render();
        } catch (err) { aviso(err.message, true); }
        return;
      }
      const btnDel = e.target.closest('[data-borrar]');
      if (btnDel) {
        const id = Number(btnDel.dataset.borrar);
        const p = filas.find((x) => x.id === id);
        if (!p || !confirm(`¿Eliminar el perfil "${p.nombre_perfil || p.usuario || `#${id}`}"?`)) return;
        try {
          await api('DELETE', `/api/perfiles/${id}`);
          filas = filas.filter((x) => x.id !== id);
          aviso('Perfil eliminado');
          render();
        } catch (err) { aviso(err.message, true); }
      }
    });
  };

  render();
}
