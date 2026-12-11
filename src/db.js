// Base de datos SQLite (integrada en Node >= 22.13, sin dependencias externas).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const rutaDb = process.env.BITACORA_DB || join(raiz, 'data', 'bitacora.db');
mkdirSync(dirname(rutaDb), { recursive: true });

export const db = new DatabaseSync(rutaDb);

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- Tiendas: "orden" define la posición fija en la bitácora.
CREATE TABLE IF NOT EXISTS tiendas (
  id                 INTEGER PRIMARY KEY,
  nombre             TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  codigo             TEXT,
  orden              INTEGER NOT NULL DEFAULT 0,
  activa             INTEGER NOT NULL DEFAULT 1,
  cpr_objetivo       REAL,              -- CPR máximo aceptable (alerta si lo supera)
  meta_ad_account_id TEXT,              -- act_XXXX de Meta Ads
  pancake_page_id    TEXT,              -- id de página en Pancake
  ventas_ref         TEXT,              -- id de la tienda en la app de ventas
  creada_en          TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);

-- Métricas diarias: UNA fila por tienda y por día AL QUE PERTENECEN los datos.
-- (El 11/12 se llenan los datos del 10/12 -> fecha = 2026-12-10)
CREATE TABLE IF NOT EXISTS metricas_diarias (
  id             INTEGER PRIMARY KEY,
  tienda_id      INTEGER NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
  fecha          TEXT    NOT NULL,                 -- YYYY-MM-DD
  gasto          REAL    NOT NULL DEFAULT 0,
  mensajes       INTEGER NOT NULL DEFAULT 0,
  ventas         INTEGER,                          -- opcional (app de ventas)
  monto_ventas   REAL,                             -- opcional
  cpr            REAL GENERATED ALWAYS AS
                   (CASE WHEN mensajes > 0 THEN ROUND(gasto * 1.0 / mensajes, 2) END) STORED,
  fuente         TEXT    NOT NULL DEFAULT 'manual', -- manual | meta | pancake | ventas | importado
  actualizado_en TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE (tienda_id, fecha)
);
CREATE INDEX IF NOT EXISTS idx_metricas_fecha     ON metricas_diarias(fecha);
CREATE INDEX IF NOT EXISTS idx_metricas_fecha_cpr ON metricas_diarias(fecha, cpr DESC);

-- Notas de cambios: atadas a UNA tienda y UN día. No afectan a otros días ni tiendas.
CREATE TABLE IF NOT EXISTS notas_cambios (
  id          INTEGER PRIMARY KEY,
  tienda_id   INTEGER NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
  fecha       TEXT    NOT NULL,              -- día en que se hizo el cambio
  tipo        TEXT    NOT NULL DEFAULT 'modificacion',
  descripcion TEXT    NOT NULL,
  creado_en   TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_notas_tienda_fecha ON notas_cambios(tienda_id, fecha);
CREATE INDEX IF NOT EXISTS idx_notas_fecha        ON notas_cambios(fecha);

-- Presupuesto mensual por tienda.
CREATE TABLE IF NOT EXISTS presupuestos (
  id        INTEGER PRIMARY KEY,
  tienda_id INTEGER NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
  mes       TEXT    NOT NULL,                -- YYYY-MM
  monto     REAL    NOT NULL DEFAULT 0,
  UNIQUE (tienda_id, mes)
);

-- Registro: copia cruda de TODO lo que entra/cambia (manual, API, importación).
-- No se muestra en la bitácora principal, pero está indexado para consultarlo rápido.
CREATE TABLE IF NOT EXISTS registro (
  id          INTEGER PRIMARY KEY,
  fecha_hora  TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  entidad     TEXT    NOT NULL,              -- tienda | metrica | nota | presupuesto | sync | config
  accion      TEXT    NOT NULL,              -- crear | actualizar | eliminar | sincronizar | importar
  tienda_id   INTEGER,
  fecha_datos TEXT,
  datos       TEXT                           -- JSON
);
CREATE INDEX IF NOT EXISTS idx_registro_fecha_hora ON registro(fecha_hora);
CREATE INDEX IF NOT EXISTS idx_registro_tienda     ON registro(tienda_id, fecha_datos);
CREATE INDEX IF NOT EXISTS idx_registro_entidad    ON registro(entidad, accion);

-- Configuración (tokens de API, fuente de mensajes, umbrales de CPR, etc.).
CREATE TABLE IF NOT EXISTS configuracion (
  clave TEXT PRIMARY KEY,
  valor TEXT
);

-- Archivos de Google Drive ya leídos (solo se vuelven a leer si cambian).
CREATE TABLE IF NOT EXISTS archivos_drive (
  id           TEXT PRIMARY KEY,             -- id del archivo en Drive
  nombre       TEXT NOT NULL,
  modificado   TEXT NOT NULL,                -- modifiedTime de Drive
  estado       TEXT NOT NULL,                -- ok | error | ignorado
  filas        INTEGER NOT NULL DEFAULT 0,   -- métricas tienda/día cargadas
  detalle      TEXT,
  procesado_en TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
`);

// Migraciones de columnas nuevas en bases ya creadas.
const columnas = (tabla) => db.prepare(`PRAGMA table_info(${tabla})`).all().map((c) => c.name);
if (!columnas('tiendas').includes('alias')) {
  // Otros nombres con los que aparece la tienda en los archivos de Drive (separados por coma)
  db.exec('ALTER TABLE tiendas ADD COLUMN alias TEXT');
}

// Valores por defecto
db.exec(`INSERT OR IGNORE INTO configuracion (clave, valor) VALUES
  ('cpr_bueno', '700'), ('cpr_alerta', '1000'), ('drive_desfase', '1'), ('drive_intervalo_min', '60')`);

export function registrar(entidad, accion, { tienda_id = null, fecha_datos = null, datos = null } = {}) {
  db.prepare(
    'INSERT INTO registro (entidad, accion, tienda_id, fecha_datos, datos) VALUES (?,?,?,?,?)'
  ).run(entidad, accion, tienda_id, fecha_datos, datos == null ? null : JSON.stringify(datos));
}

export function transaccion(fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function getConfig() {
  const filas = db.prepare('SELECT clave, valor FROM configuracion').all();
  return Object.fromEntries(filas.map((f) => [f.clave, f.valor]));
}

export function setConfig(obj) {
  const st = db.prepare(
    'INSERT INTO configuracion (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor'
  );
  for (const [k, v] of Object.entries(obj)) st.run(k, v == null ? null : String(v));
}
