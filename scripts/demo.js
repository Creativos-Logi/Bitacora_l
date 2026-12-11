// Arranca la bitácora con datos de ejemplo en data/demo.db (tu base real no se toca).
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.BITACORA_DB = join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'demo.db');
const { db } = await import('../src/db.js');
const { hoyLocal, sumarDias } = await import('../src/util.js');

if (!db.prepare('SELECT COUNT(*) n FROM tiendas').get().n) {
  const tiendas = [
    ['Tienda Norte', 550], ['Tienda Centro', 800], ['Tienda Sur', 650],
    ['Moda Express', 1050], ['Hogar Plus', 900], ['Tech Store', 720],
  ];
  const insT = db.prepare('INSERT INTO tiendas (nombre, orden) VALUES (?,?)');
  const insM = db.prepare('INSERT INTO metricas_diarias (tienda_id, fecha, gasto, mensajes, ventas, monto_ventas, fuente) VALUES (?,?,?,?,?,?,?)');
  const insN = db.prepare('INSERT INTO notas_cambios (tienda_id, fecha, tipo, descripcion) VALUES (?,?,?,?)');
  const insP = db.prepare('INSERT INTO presupuestos (tienda_id, mes, monto) VALUES (?,?,?)');
  const hoy = hoyLocal();
  let semilla = 7;
  const azar = () => ((semilla = (semilla * 16807) % 2147483647) / 2147483647);
  db.exec('BEGIN');
  tiendas.forEach(([nombre, objetivo], i) => {
    const id = Number(insT.run(nombre, i + 1).lastInsertRowid);
    const deriva = (azar() - 0.5) * 0.8; // en 75 días unas tiendas empeoran hasta +40%, otras mejoran
    for (let d = 75; d >= 1; d--) {
      const fecha = sumarDias(hoy, -d);
      const gasto = Math.round((60000 + azar() * 60000) * (1 + i * 0.15));
      const cprBase = objetivo * (0.8 + azar() * 0.4) * (1 + deriva * ((75 - d) / 75));
      const mensajes = i === 2 && d === 1 ? 0 : Math.max(1, Math.round(gasto / cprBase));
      const ventas = Math.round(mensajes * (0.08 + azar() * 0.1));
      insM.run(id, fecha, gasto, mensajes, ventas, ventas * (45000 + azar() * 30000), 'manual');
    }
    for (let k = 0; k < 4; k++) {
      const tipos = ['campana_nueva', 'presupuesto', 'creativo', 'pausa'];
      insN.run(id, sumarDias(hoy, -Math.floor(azar() * 30)), tipos[k], ['Monté campaña nueva de mensajes', 'Subí presupuesto 20%', 'Cambié creativos por videos', 'Pausé conjunto con CPR alto'][k]);
    }
    insP.run(id, hoy.slice(0, 7), 2500000 * (1 + i * 0.15));
  });
  db.exec('COMMIT');
  console.log('Datos de ejemplo creados en data/demo.db');
}
await import('../server.js');
