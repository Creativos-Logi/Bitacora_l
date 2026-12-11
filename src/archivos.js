// Lectores de archivos sin dependencias: CSV y Excel (.xlsx).
// Ambos devuelven una matriz de filas: [['Tienda','Fecha',...], ['A','10/12/2026',...], ...]
import { inflateRawSync } from 'node:zlib';

// ---------------------------------------------------------------- CSV
export function leerCsv(texto) {
  texto = texto.replace(/^﻿/, '');
  const primera = texto.split(/\r?\n/, 1)[0] || '';
  const sep = ['\t', ';', ','].map((s) => [s, primera.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
  const filas = [];
  let fila = [];
  let celda = '';
  let comillas = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (comillas) {
      if (c === '"' && texto[i + 1] === '"') { celda += '"'; i++; }
      else if (c === '"') comillas = false;
      else celda += c;
    } else if (c === '"') comillas = true;
    else if (c === sep) { fila.push(celda); celda = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && texto[i + 1] === '\n') i++;
      fila.push(celda); filas.push(fila); fila = []; celda = '';
    } else celda += c;
  }
  if (celda || fila.length) { fila.push(celda); filas.push(fila); }
  return filas.filter((f) => f.some((c) => String(c).trim()));
}

// ---------------------------------------------------------------- XLSX (zip + xml)
function descomprimirZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('El archivo no es un Excel (.xlsx) válido');
  const total = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const archivos = new Map();
  for (let n = 0; n < total; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const metodo = buf.readUInt16LE(p + 10);
    const tam = buf.readUInt32LE(p + 20);
    const lenNombre = buf.readUInt16LE(p + 28);
    const lenExtra = buf.readUInt16LE(p + 30);
    const lenComent = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const nombre = buf.toString('utf8', p + 46, p + 46 + lenNombre);
    archivos.set(nombre, () => {
      const ini = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const datos = buf.subarray(ini, ini + tam);
      return (metodo === 8 ? inflateRawSync(datos) : datos).toString('utf8');
    });
    p += 46 + lenNombre + lenExtra + lenComent;
  }
  return archivos;
}

const entidades = (s) => s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[\da-f]+);/gi, (_, e) => ({
  lt: '<', gt: '>', amp: '&', quot: '"', apos: "'",
}[e.toLowerCase()] ?? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)))));
const textoDe = (xml) => entidades([...xml.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(''));
const colIndice = (ref) => [...ref.replace(/\d+/g, '')].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

export function leerXlsx(buf) {
  const zip = descomprimirZip(buf);
  const compartidos = zip.has('xl/sharedStrings.xml')
    ? [...zip.get('xl/sharedStrings.xml')().matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textoDe(m[1]))
    : [];
  // Primera hoja según el libro
  let rutaHoja = 'xl/worksheets/sheet1.xml';
  try {
    const libro = zip.get('xl/workbook.xml')();
    const rid = libro.match(/<sheet\b[^>]*r:id="([^"]+)"/)?.[1];
    const rels = zip.get('xl/_rels/workbook.xml.rels')();
    const destino = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0])
      .find((r) => r.includes(`Id="${rid}"`))?.match(/Target="([^"]+)"/)?.[1];
    if (destino) rutaHoja = destino.startsWith('/') ? destino.slice(1) : `xl/${destino}`;
  } catch { /* usar sheet1 */ }
  if (!zip.has(rutaHoja)) rutaHoja = [...zip.keys()].find((k) => k.startsWith('xl/worksheets/sheet'));
  const xml = zip.get(rutaHoja)();
  const filas = [];
  for (const [, contenido] of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const fila = [];
    for (const m of contenido.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = m[1];
      const cuerpo = m[2] || '';
      const ref = attrs.match(/\br="([A-Z]+)\d+"/)?.[1];
      const tipo = attrs.match(/\bt="(\w+)"/)?.[1];
      const v = cuerpo.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      let valor = '';
      if (tipo === 's') valor = compartidos[Number(v)] ?? '';
      else if (tipo === 'inlineStr') valor = textoDe(cuerpo);
      else if (v !== undefined) valor = tipo === 'str' ? entidades(v) : (tipo === 'b' ? v : Number(v));
      fila[ref ? colIndice(ref) : fila.length] = valor;
    }
    filas.push(Array.from(fila, (c) => c ?? ''));
  }
  return filas.filter((f) => f.some((c) => String(c).trim()));
}

// Número de serie de Excel (ej. 46366) -> YYYY-MM-DD
export function fechaDeSerieExcel(n) {
  if (typeof n !== 'number' || n < 20000 || n > 80000) return null;
  return new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 864e5).toISOString().slice(0, 10);
}
