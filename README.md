# 📒 Bitácora de pautas (Meta) por tienda

Página web para llevar la bitácora diaria de las tiendas: gasto, mensajes, **CPR (gasto ÷ mensajes)**,
notas de cambios, histórico, estadísticas y presupuesto. Los datos llegan solos desde una carpeta de Google Drive.

- **Página:** GitHub Pages (carpeta `docs/`), gratis.
- **Base de datos, inicio de sesión y lectura de Drive:** Supabase, plan gratis.

---

## Instalación (una sola vez)

### 1. Base de datos — Supabase
1. Abre el proyecto → **SQL Editor** → **New query**.
2. Copia y pega **todo** el contenido de [`supabase/schema.sql`](supabase/schema.sql) → **Run**.
   Crea las tablas, la seguridad (RLS), el registro automático y la lectura de Drive cada hora.
   Se puede volver a ejecutar sin perder datos.

> Si ya tenías la base creada, ejecuta también las migraciones en `supabase/migraciones/` en orden.
> La **004** borra las tiendas `Trafficker_…` y las métricas leídas de Drive (se recalculan con **Releer todo**).

### 2. Usuarios — Supabase
1. **Authentication → Sign In / Providers** → desactiva **Allow new users to sign up**
   (así nadie puede crearse una cuenta por su cuenta).
2. **Authentication → Users → Add user → Create new user**: tu correo y contraseña,
   marca **Auto Confirm User**. Repite por cada persona que deba entrar.

### 3. Lector de Drive — Supabase Edge Function
1. **Edge Functions → Deploy a new function → Via Editor**.
2. Nombre: **`drive-sync`** (exactamente así).
3. Borra el código de ejemplo y pega el contenido de
   [`supabase/functions/drive-sync/index.ts`](supabase/functions/drive-sync/index.ts) → **Deploy**.
4. En la función → **Details / Settings**: **desactiva "Verify JWT"** (la función verifica la sesión por su cuenta).

### 4. Llave de Google — Google Cloud + Supabase
1. En [console.cloud.google.com](https://console.cloud.google.com/) crea un proyecto.
2. **APIs y servicios → Biblioteca** → **Google Drive API** → **Habilitar**.
3. **IAM y administración → Cuentas de servicio** → crear cuenta (sin roles).
4. En la cuenta → **Claves → Agregar clave → JSON**. Se descarga un archivo.
5. En Supabase: **Edge Functions → Secrets** → nuevo secreto:
   - Nombre: `GOOGLE_SERVICE_ACCOUNT`
   - Valor: el contenido completo del archivo JSON (ábrelo con el Bloc de notas).
6. En Google Drive, **comparte la carpeta** con el correo de la cuenta de servicio
   (termina en `iam.gserviceaccount.com`) como **Lector**.

> La app solo tiene permiso de **lectura** sobre Drive. La llave nunca llega a la página.

### 5. Publicar la página — GitHub Pages
1. En el repositorio: **Settings → Pages**.
2. **Source:** *Deploy from a branch* · **Branch:** `main` · **Folder:** `/docs` → **Save**.
3. En 1–2 minutos queda en `https://creativos-logi.github.io/Bitacora_l/`.

### 6. Primer uso
1. Entra con tu correo y contraseña.
2. **Tiendas:** agrega las tiendas (una por línea) y ordénalas.
3. **Configuración:** pega el enlace de la carpeta de Drive → **Guardar** → **🔍 Probar conexión**
   (muestra qué columnas detectó y cómo quedarían los datos, sin guardar nada) → **⟳ Leer archivos nuevos**.
4. Si tienes historial en Google Sheets: **Registro → Importar** pegando las celdas.

---

## Seguridad

- La **clave pública** de Supabase (`docs/js/config.js`) es pública por diseño. Sin iniciar sesión
  no permite leer ni escribir nada: todas las tablas tienen **RLS** y solo aceptan usuarios autenticados.
- La **secret key / service_role** **nunca** va en este repositorio. Solo la usa la Edge Function (Supabase la inyecta sola).
- La llave de Google vive solo como secreto de la Edge Function.
- **Importantes** se guarda solo en la caché del navegador (no en la base de datos).

---

## Reglas de la bitácora

- El **día de trabajo** siempre arranca en **hoy**; ese día se ven/cargan los datos del **día anterior**
  (el 11/12/2026 se trabajan los datos del 10/12/2026).
- Las **notas de cambios** quedan atadas a su tienda y su día; no afectan otros días ni tiendas.
  En el CPR histórico aparecen como ■ naranja.

### Semáforo de CPR (editable en Configuración)

| Color | CPR | Significado |
|---|---|---|
| 🟢 Verde | menor a $700 | Muy bueno |
| 🟡 Amarillo | $700 a $1.000 | Riesgo |
| 🔴 Rojo | mayor a $1.000 | Alerta |

### Lectura de Google Drive
- Lee **Google Sheets, Excel (.xlsx) y CSV**. Cada archivo se lee una vez; si se modifica, se vuelve a leer.
- **Automática cada hora** (minuto 5) y con el botón **⟳ Actualizar datos**.
- **Columnas** detectadas solas: `Tienda / Nombre de la cuenta / Campaña`, `Fecha / Día / Inicio del informe`,
  `Gasto / Importe gastado`, `Mensajes / Resultados / Conversaciones`. Si no, se indican en Configuración.
- **Tienda:** por nombre, código o **alias** (en Tiendas). Si el archivo no trae columna de tienda, se toma del nombre del archivo.
  Varias filas de la misma tienda y día se suman. Las filas "Total" se ignoran.
- **Fecha:** de la columna; si no hay, del nombre del archivo (`10-12-2026`) o del día de subida menos 1.

## Secciones

| Sección | Qué hace |
|---|---|
| 📋 Bitácora del día | Tiendas en su orden fijo, edición tipo hoja de cálculo, CPR con semáforo, vs día anterior y promedio 7 días, notas del día. |
| 🔥 Acción prioritaria | Tiendas ordenadas por CPR más alto (primero las que gastan sin mensajes) con sugerencias. |
| ⭐ Importantes | Pendientes rápidos, solo en la caché del navegador. |
| 📈 CPR histórico | Matriz tienda × día con colores, mini gráfica de tendencia y ▲ Sube / ▼ Baja / ● Estable. |
| 💬 Mensajes histórico | Igual, con mensajes. |
| 🛠️ Historial de cambios | Notas con filtros y efecto en el CPR (3 días antes vs 3 después). |
| 📊 Estadísticas | KPIs vs periodo anterior, gráficas, tabla por tienda, por día de semana, mejores/peores días. |
| 💰 Presupuesto | Presupuesto mensual, uso, ritmo, diario sugerido y proyección. |
| 🗂️ Registro | Consulta y exportación CSV, importar desde Sheets, log de todos los movimientos. |
| 🏪 Tiendas | Agregar, ordenar (arrastrar / ▲▼), alias para Drive, activar/desactivar. |
| ⚙️ Configuración | Semáforo, carpeta de Drive, columnas, probar y leer archivos. |

## Estructura

```
docs/                         Página (GitHub Pages)
├── index.html, styles.css, app.js
└── js/
    ├── config.js             URL y clave pública de Supabase
    ├── datos.js              Acceso a Supabase (consultas, sesión, función de Drive)
    ├── util.js, graficos.js  Formatos, gráficas SVG y mini tendencias
supabase/
├── schema.sql                Tablas, RLS, triggers, tarea programada
└── functions/drive-sync/     Edge Function que lee Google Drive
```

### Base de datos

```
tiendas 1───* metricas_diarias   (UNA fila por tienda y día; cpr = gasto/mensajes, columna calculada)
   │ 1───* notas_cambios         (tienda + día del cambio)
   │ 1───* presupuestos          (tienda + mes)
registro          (log automático de todo, lo llenan triggers)
configuracion     (semáforo, carpeta de Drive, columnas)
archivos_drive    (archivos ya leídos)
privado.ajustes   (token interno de la tarea programada; no expuesto a la API)
```

## Probar la página en tu PC
```bash
cd docs
python -m http.server 8000     # abre http://localhost:8000
```
