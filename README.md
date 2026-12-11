# 📒 Bitácora de pautas (Meta) por tienda

Aplicación web para llevar la bitácora diaria de las tiendas: gasto, mensajes, **CPR (gasto ÷ mensajes)**,
notas de cambios, histórico, estadísticas y presupuesto. Reemplaza la bitácora en Google Sheets.

## Cómo arrancar

Requiere **Node.js 22.13 o superior** (ya tienes la 26). No hay que instalar paquetes.

```bash
node server.js          # abre http://localhost:3000  (o doble clic en iniciar.bat)
npm run demo            # versión de prueba con datos inventados (usa data/demo.db, no toca tu base real)
```

Variables opcionales:

| Variable | Para qué |
|---|---|
| `PORT` | Puerto (por defecto 3000) |
| `BITACORA_CLAVE` | Si la defines, la página pide usuario/clave (cualquier usuario + esta clave). **Obligatorio si la publicas en internet.** |
| `BITACORA_DB` | Ruta del archivo de base de datos (por defecto `data/bitacora.db`) |

**Copia de seguridad:** basta con copiar el archivo `data/bitacora.db`.

---

## Regla de fechas (la más importante)

- El **día de trabajo** siempre arranca en **hoy**.
- Ese día se llenan los datos del **día anterior**: el 11/12/2026 se cargan los datos del 10/12/2026.
- Las **notas de cambios** se guardan con el día en que hiciste el cambio (hoy) y solo para esa tienda.
  No afectan otros días ni otras tiendas. En el CPR histórico aparecen como ■ naranja en el día correspondiente,
  así ves si el cambio de ese día movió el CPR.

## Semáforo de CPR

| Color | CPR | Significado |
|---|---|---|
| 🟢 Verde | menor a $700 | Muy bueno |
| 🟡 Amarillo | $700 a $1.000 | Riesgo |
| 🔴 Rojo | mayor a $1.000 | Alerta |

Los dos límites se cambian en **Configuración**. Se aplica en la bitácora, acción prioritaria, CPR histórico y estadísticas.

## Fuente de datos: carpeta de Google Drive

La app lee una carpeta de Drive que se llena cada día (Google Sheets, Excel `.xlsx` o `.csv`) y carga
gasto y mensajes por tienda y por día. Cada archivo se lee una sola vez; si se modifica, se vuelve a leer.

- **Conexión:** cuenta de servicio de Google con permiso de **solo lectura** (pasos dentro de Configuración).
- **Columnas:** se detectan solas (`Tienda / Nombre de la cuenta / Campaña`, `Fecha / Día / Inicio del informe`,
  `Gasto / Importe gastado`, `Mensajes / Resultados / Conversaciones`). Si no, se indican a mano.
- **Tienda:** de la columna de tienda/campaña (por nombre, código o **alias** definido en Tiendas). Si el archivo no
  la trae, del nombre del archivo. Varias filas de la misma tienda y día (ej. varias campañas) se suman.
- **Fecha:** de la columna de fecha; si no hay, del nombre del archivo (`10-12-2026`) o del día de subida menos 1.
- **Automático:** lee la carpeta cada hora (configurable) y también con el botón **⟳ Actualizar datos**.
- Las filas de "Total" se ignoran. Las tiendas que no se reconocen se avisan para agregarlas o ponerles alias.

## Secciones

| Sección | Qué hace |
|---|---|
| 📋 **Bitácora del día** | Tabla tipo hoja de cálculo con las tiendas en **su orden fijo**. Escribes gasto/mensajes/ventas directo en la celda (Enter baja a la siguiente tienda). Calcula el CPR, compara con el día anterior y con el promedio de 7 días, y permite añadir notas de cambio del día. Filtro por día (◀ ▶ / calendario / botón Hoy) y por nombre. |
| 🔥 **Acción prioritaria** | Las tiendas **ordenadas por CPR más alto**. Arriba de todo, las que gastaron sin recibir mensajes. Cada una trae una sugerencia (sobre objetivo, subió vs 7 días, subió vs ayer, cambios de hoy). |
| ⭐ **Importantes** | Pendientes rápidos. **Se guardan solo en la caché del navegador (localStorage), no en la base de datos.** |
| 📈 **CPR histórico** | Matriz tienda × día (7/14/30/60 días) con **mini gráfica de tendencia** y etiqueta **▲ Sube / ▼ Baja / ● Estable** (regresión lineal del periodo). Se puede ordenar por peor tendencia. |
| 💬 **Mensajes histórico** | Igual, pero con los mensajes (y aquí subir es bueno). |
| 🛠️ **Historial de cambios** | Todas las notas con filtros, y una columna de **efecto**: CPR de los 3 días antes frente a los 3 días después del cambio. |
| 📊 **Estadísticas** | KPIs frente al periodo anterior, gráficas diarias de gasto/CPR/mensajes, tabla por tienda (CPR mín/máx, variación, conversión, costo por venta, ROAS), por día de la semana y mejores/peores días. |
| 💰 **Presupuesto** | Presupuesto mensual por tienda: gastado, % de uso, restante, ritmo diario, **diario sugerido** y proyección de cierre. |
| 🗂️ **Registro** | Consulta rápida de todos los datos diarios (filtros y exportación a CSV), **importación pegando desde Google Sheets**, y el log de movimientos (todo lo que se crea, cambia, sincroniza o borra). |
| 🏪 **Tiendas** | Agregar varias a la vez (una por línea), ordenar arrastrando o con ▲▼, CPR objetivo, IDs de Meta/Pancake/app de ventas, activar/desactivar. |
| ⚙️ **Configuración** | Umbrales del semáforo, carpeta de Google Drive (probar conexión, leer archivos, ver qué se cargó) y, opcionalmente, Meta / Pancake / app de ventas. |

### Migrar desde Google Sheets
En Sheets organiza columnas `Tienda | Fecha | Gasto | Mensajes | (Ventas) | (Monto)`, copia y pega en
**Registro → Importar**. Acepta `10/12/2026`, `$ 85.000`, `1.234,56`, etc.

---

## Estructura del sistema

```
Bitacora/
├── server.js               Servidor HTTP + API REST (sin dependencias)
├── src/
│   ├── db.js               Esquema SQLite, registro de movimientos, configuración
│   ├── drive.js            Lectura de la carpeta de Google Drive (cuenta de servicio, solo lectura)
│   ├── archivos.js         Lectores de CSV y Excel (.xlsx) sin dependencias
│   ├── integraciones.js    Conectores Meta Ads, Pancake, app de ventas + sincronización
│   └── util.js             Fechas locales y lectura de números con formato
├── public/                 Frontend (HTML + CSS + JS, sin frameworks)
│   ├── index.html
│   ├── styles.css          Tema claro/oscuro
│   ├── app.js              Todas las secciones
│   └── js/ (util.js, graficos.js)  Gráficas SVG, mini tendencias
├── scripts/demo.js         Datos de ejemplo
└── data/bitacora.db        Base de datos (se crea sola)
```

Navegador ⇄ API JSON (`/api/...`) ⇄ SQLite. Las llamadas a Meta/Pancake/ventas salen **del servidor**,
así los tokens nunca llegan al navegador.

### API

| Método | Ruta | Uso |
|---|---|---|
| GET | `/api/tablero?dia=YYYY-MM-DD` | Bitácora del día (datos de dia-1, día previo, prom. 7d, notas del día) |
| GET/PUT | `/api/metricas` | Consultar rango / guardar un dato (tienda + fecha) |
| POST | `/api/metricas/importar` | Pegar filas desde Sheets |
| GET/POST/PUT/DELETE | `/api/tiendas`, `/api/tiendas/:id`, `POST /api/tiendas/orden` | Tiendas y orden |
| GET/POST/DELETE | `/api/notas` | Notas de cambios |
| GET/PUT | `/api/presupuesto?mes=YYYY-MM` | Presupuesto mensual |
| GET | `/api/registro` | Log de movimientos |
| GET/PUT | `/api/config` | Integraciones |
| POST | `/api/sync` | Sincronizar un día desde las APIs |

## Base de datos

```
tiendas 1───* metricas_diarias      (UNA fila por tienda y día; UNIQUE(tienda_id, fecha))
   │ 1───* notas_cambios         (tienda + día del cambio)
   │ 1───* presupuestos          (tienda + mes; UNIQUE(tienda_id, mes))
   └ 0───* registro              (log crudo de todo; JSON en "datos")
configuracion (clave/valor)
archivos_drive (archivos ya leídos: id, nombre, modificado, estado, filas)
```

| Tabla | Columnas clave |
|---|---|
| `tiendas` | `nombre` (único), `orden` (posición fija), `activa`, `cpr_objetivo`, `meta_ad_account_id`, `pancake_page_id`, `ventas_ref` |
| `metricas_diarias` | `fecha` = día al que **pertenecen** los datos, `gasto`, `mensajes`, `ventas`, `monto_ventas`, `cpr` (**columna calculada** = gasto/mensajes), `fuente` |
| `notas_cambios` | `tienda_id`, `fecha` (día del cambio), `tipo`, `descripcion` |
| `presupuestos` | `tienda_id`, `mes` (YYYY-MM), `monto` |
| `registro` | `fecha_hora`, `entidad`, `accion`, `tienda_id`, `fecha_datos`, `datos` (JSON) |

Índices en `metricas_diarias(fecha)`, `(fecha, cpr)`, `notas_cambios(tienda_id, fecha)` y `registro(...)` para
que las consultas por día/tienda sean inmediatas aunque haya años de datos.

---

## ¿Pancake o la app de ventas? Pros y contras

El **gasto siempre debe venir de Meta Ads**: es lo que realmente te cobran. La duda es de dónde sacar el **resultado**.

### Pancake (mensajes / conversaciones)
**Pros**
- Cuenta **conversaciones reales que llegaron a la bandeja**, no lo que Meta atribuye. Evita inflar con clics que nunca escribieron.
- Coincide con lo que ve tu equipo de ventas al atender.
- Es justo la métrica de tu CPR actual (costo por mensaje), así que no cambia la forma de trabajar.

**Contras**
- **No sabe qué conversación vino de qué anuncio** con precisión: también cuenta mensajes orgánicos, de clientes recurrentes o de otras campañas. Si una página tiene varias tiendas o tráfico orgánico, el CPR sale más bajo de lo real.
- La API pública es menos documentada y estable que la de Meta; puede cambiar la ruta y hay límites de peticiones.
- Un mensaje no es una venta: una tienda puede tener CPR bajo y vender poco.

### App de ventas (ventas reales)
**Pros**
- Mide lo que **importa al negocio**: permite calcular **costo por venta (CPA)**, conversión mensaje→venta y **ROAS** (todo esto ya está en Estadísticas).
- Detecta tiendas con CPR "bueno" que en realidad no venden (mensajes de mala calidad).
- Mejor base para decidir **presupuesto**.

**Contras**
- Las ventas llegan **con retraso** (un mensaje de hoy puede cerrarse en 2–3 días), así que el dato de ayer cambia y no sirve para reaccionar en el día.
- La atribución tienda/campaña depende de que el vendedor registre bien la venta.
- Hay que conocer su API (no sé cuál es; por eso el conector es genérico y configurable).
- Menos volumen = más ruido: con 3–5 ventas al día un día malo parece desastre.

### Recomendación
**Usar las dos, cada una para lo suyo** (la base de datos ya está lista para eso):
1. **Gasto → Meta.**
2. **Mensajes → Meta o Pancake** para el CPR diario y la *Acción prioritaria* (reacción rápida). Empieza con Meta (más simple y estable) y compara unas semanas contra Pancake; si la diferencia es grande, cambia la fuente en Integraciones.
3. **Ventas → app de ventas** para Estadísticas y Presupuesto (decisiones semanales y mensuales: costo por venta, ROAS).

Así no pierdes la velocidad del CPR y ganas la verdad de las ventas.

## Publicarla como página web
1. Define `BITACORA_CLAVE` (y usa HTTPS: Render, Railway, un VPS con Caddy/Nginx…).
2. Necesitas un servidor que mantenga el archivo `data/` (disco persistente).
3. Programa una sincronización diaria (cron) con `POST /api/sync` si usas las APIs.
