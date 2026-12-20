# SGE Secundaria en Firebase

El SGE funciona en dos lugares a la vez mientras se prueba la versión nueva:

| Dónde | Datos | Login |
|---|---|---|
| `https://cesar385.github.io/sge-secundaria/` | Google Sheets (como siempre) | el de siempre |
| `https://sge-secundaria-f2221.web.app/` | **Firestore** (Firebase) | **Firebase Authentication** |

Es el mismo `index.html`: `js/sge-config.js` activa Firebase sólo en los dominios de
Firebase Hosting (`firebaseDominios`). En GitHub Pages ni siquiera se descarga la
librería de Firebase.

## Qué hay en el proyecto

- **Proyecto**: `sge-secundaria-f2221` (plan Blaze), Firestore y funciones en **São Paulo** (`southamerica-east1`).
- **Firestore** (`firestore.rules`): cada cuenta ve y modifica sólo lo que su rol permite. Son las
  mismas políticas que estaban preparadas para Supabase:
  - Administración: todo.
  - Dirección / secretaría / cuenta de la escuela: todo lo de **su** escuela; en otra escuela donde da
    horas, sólo lo suyo como docente. Ve también las licencias de otra escuela que afectan plazas suyas.
  - Docentes: su legajo, sus trámites y los alumnos (y notas) de los cursos donde tienen designación
    vigente. Pueden pedir trámites pero no aprobarlos; del legajo propio no cambian cargo, horas, CBU, etc.
  - Preceptoría: los alumnos de su escuela (no modifica la ficha del alumno, sólo solicita cambios).
  - Familias y alumnos: sólo los datos del propio alumno.
  - Nadie puede borrar físicamente registros salvo el administrador (el resto es baja lógica).
- **Cloud Functions** (`functions/`):
  - `adminUsuarios`: altas, cambios, contraseñas y bajas de cuentas (con los mismos límites de alcance).
  - `loginLegado`: la primera vez que alguien entra, pasa su contraseña del sistema anterior a Firebase
    Auth y borra el hash viejo (máximo 5 intentos fallidos cada 15 minutos).
  - `vincularHijo` / `desvincularFamiliar` / `codigoVinculo`: vínculo familia ⇄ alumno con freno de intentos.
  - `cerrarSesiones`: cierra la sesión en todos los dispositivos.
  - `importarEstado`: migración única (ver abajo).
  - Disparadores que recalculan `acceso/{uid}` (qué puede ver cada cuenta), completan las escuelas
    afectadas por cada licencia y llevan la **auditoría** (quién cambió qué campos y cuándo; sin valores).
- **Índices** (`firestore.indexes.json`), **Hosting** (`firebase.json`, con encabezados de seguridad).

## Pruebas

Cada cambio en `main` o en la rama `firebase` corre `.github/workflows/firebase-pruebas.yml`:

1. Reglas de Firestore en el emulador (`pruebas/firebase/reglas.test.js`): mismos casos que
   `supabase/tests/01_politicas.sql`.
2. Cloud Functions con los emuladores de Auth, Firestore y Functions (`pruebas/firebase/funciones.test.js`).
3. De punta a punta: el SGE real en Chromium contra los emuladores (`pruebas/firebase/cliente.test.js`).
4. Las pruebas anteriores del sistema (`pruebas/roles.test.js`, `pruebas/cliente.test.js`).

Si todo pasa y el proyecto está configurado (variable `FIREBASE_PROJECT_ID` del repositorio), el mismo
flujo publica reglas, índices, funciones y sitio en Firebase.

Para probar localmente: `firebase emulators:start --project demo-sge` y abrir
`http://127.0.0.1:5000/?emuladores=1`.

## Migración de los datos (una sola vez)

1. En la consola de Firebase → **Firestore** → crear el documento `privado/bootstrap` con los campos
   `habilitado` (booleano) = `true` y `hasta` (marca de tiempo) = dentro de 1 hora.
   Sólo el dueño del proyecto puede hacerlo; mientras no exista, la importación está cerrada.
2. Abrir `https://cesar385.github.io/sge-secundaria/migrar-firebase.html` **en el mismo navegador donde
   se usa el SGE** (ahí están los datos más recientes) y tocar *Usar los datos de este navegador* →
   *Migrar a Firebase*. También se puede elegir un backup descargado desde Configuración → Respaldo.
3. Al terminar, la importación se cierra sola (`privado/bootstrap.habilitado = false`).

Cada persona entra en `https://sge-secundaria-f2221.web.app/` con su usuario y contraseña de siempre.
La primera vez se le pide aceptar la política de privacidad; si su contraseña era de demostración o
tenía menos de 10 caracteres, también cambiarla.

## Volver atrás

Nada de esto toca la versión de GitHub Pages ni Google Sheets. Si algo no funciona, se sigue usando
`cesar385.github.io/sge-secundaria` como siempre.

## Costos

Plan Blaze (pago por uso) con un presupuesto de alerta. Con el uso de una escuela, Firestore, Auth,
Hosting y Functions quedan dentro de la cuota gratuita. Las funciones usan Cloud Build y Artifact
Registry al publicarse; se configuró la limpieza automática de imágenes viejas.
