// Prueba de punta a punta: el SGE real (index.html + js/sge-firebase.js) en Chromium,
// contra los emuladores de Firebase (Auth + Firestore + Functions + Hosting).
// Uso: firebase emulators:exec --project demo-sge --only auth,firestore,functions,hosting "node pruebas/firebase/cliente.test.js"
'use strict';
const crypto = require('crypto');
process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
const { chromium } = require('playwright');
const { initializeApp: initAdmin } = require('firebase-admin/app');
const { getFirestore: getAdminDb, Timestamp, FieldValue } = require('firebase-admin/firestore');
const { initializeApp } = require('firebase/app');
const { getFunctions, connectFunctionsEmulator, httpsCallable } = require('firebase/functions');
initAdmin({ projectId: 'demo-sge' });
const adb = getAdminDb();
const URL_SGE = 'http://127.0.0.1:5000/?emuladores=1';

let fallas = 0, oks = 0;
function eq(got, want, msg) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g !== w) { fallas++; console.error(`FALLA ${msg}: obtuve ${g} esperaba ${w}`); } else { oks++; console.log('ok  ' + msg); }
}
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
async function hasta(fn, msg, seg = 20) {
  for (let i = 0; i < seg * 4; i++) { try { if (await fn()) { oks++; console.log('ok  ' + msg); return true; } } catch (e) { /* reintenta */ } await esperar(250); }
  fallas++; console.error('FALLA ' + msg + ' (tiempo agotado)'); return false;
}
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');

const BACKUP = {
  INSTITUCIONES: [
    { id: 1, nombre: 'Instituto Regional Federal', cue: '300100', estado: 'activa' },
    { id: 1785121516561, nombre: 'EPJA N°8', cue: '3003457', estado: 'activa' },
  ],
  USUARIOS: [
    { id: 1, usuario: 'admin', rol: 'admin', nombre: 'Administración', claveHash: sha('AdminViejo2026') },
    { id: 100, usuario: 'dcesar', rol: 'director', institucionId: 1, docenteId: 10, nombre: 'Danderfert Julio Cesar',
      instituciones: [{ institucionId: 1785121516561, docenteId: 21 }], claveHash: sha('Director2026x') },
    { id: 101, usuario: 'doc', rol: 'docente', institucionId: 1, docenteId: 11, nombre: 'Docente Once', clave: 'Docente2026' },
  ],
  INST_DATA: {
    1: {
      docentes: [{ id: 10, nombre: 'Danderfert, Julio Cesar', cargo: 'Director/a' }, { id: 11, nombre: 'Docente Once', cargo: 'Profesor/a', telefono: '1' }],
      alumnos: [{ id: 500, nombre: 'Ana', curso: '3°A', dni: '47300100' }, { id: 501, nombre: 'Beto', curso: '4°B', dni: '47300101' }],
      designaciones: [{ id: 700, docenteId: 10, nroPlaza: '01-0001', cargo: 'Director/a', estado: 'activa', nroExp: 'DC0100-00001-2015' },
        { id: 701, docenteId: 11, nroPlaza: '01-0002', cargo: 'Profesor/a', curso: '3°A', estado: 'activa', nroExp: 'DC0100-00002-2015' }],
      licencias: [{ id: 600, docenteId: 11, estado: 'pendiente', tipo: 'Art. 13' }],
      comunicados: [{ id: 9000, texto: 'Bienvenida' }],
      liquidacionCfg: { valorPunto: 1.5 },
      auditoriaAlumnos: [{ fecha: '2026-12-01', accion: 'ELIMINACIÓN', alumno: 'X' }],
    },
    1785121516561: { docentes: [{ id: 21, nombre: 'Danderfert, Julio Cesar' }] },
  },
};

async function importar() {
  await adb.doc('privado/bootstrap').set({ habilitado: true, hasta: Timestamp.fromMillis(Date.now() + 3600e3) });
  const app = initializeApp({ apiKey: 'demo', projectId: 'demo-sge' });
  const fns = getFunctions(app, 'southamerica-east1'); connectFunctionsEmulator(fns, '127.0.0.1', 5001);
  const call = async (d) => (await httpsCallable(fns, 'importarEstado')(d)).data;
  await call({ paso: 'inicio', estado: { USUARIOS: BACKUP.USUARIOS, INSTITUCIONES: BACKUP.INSTITUCIONES } });
  for (const [inst, datos] of Object.entries(BACKUP.INST_DATA)) await call({ paso: 'registros', inst, datos });
  await call({ paso: 'fin' });
}

async function abrir(browser) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const errores = [];
  page.on('console', (m) => { if (m.type() === 'error' && /Content Security Policy|Refused to/i.test(m.text())) errores.push(m.text()); });
  page.on('pageerror', (e) => errores.push('pageerror: ' + e.message));
  await page.goto(URL_SGE);
  await page.waitForFunction(() => window.sgeFb && document.querySelector('#inp-user'));
  return { ctx, page, errores };
}
async function ingresar(page, usuario, clave) {
  await page.fill('#inp-user', usuario);
  await page.fill('#inp-pass', clave);
  await page.click('#login-screen button[onclick*="doLogin"]');
  await page.waitForFunction(() => document.getElementById('sge-consentimiento') || (typeof currentUser !== 'undefined' && currentUser)
    || (document.getElementById('login-error') || {}).style?.display === 'block', null, { timeout: 30000 });
  const err = await page.evaluate(() => (document.getElementById('login-error') || {}).textContent || '');
  if (await page.$('#sge-consentimiento')) {
    await page.check('#sge-cons-chk');
    await page.click('#sge-cons-si');
    await page.waitForFunction(() => !document.getElementById('sge-consentimiento'));
  }
  return err;
}
const ev = (page, expr) => page.evaluate(expr);

(async () => {
  await importar();
  const browser = await chromium.launch();

  // ── Administración ──
  let { ctx, page, errores } = await abrir(browser);
  eq(await ev(page, 'window.SGE_FIREBASE_ACTIVO && !window.SGE_SUPABASE_ACTIVO'), true, 'en el dominio de Firebase se activa la capa de Firebase');
  await ingresar(page, 'admin', 'AdminViejo2026');
  await hasta(() => ev(page, 'typeof currentUser !== "undefined" && currentUser && currentUser.usuario === "admin"'), 'el admin entra con su contraseña del sistema anterior');
  eq(await ev(page, 'INSTITUCIONES.map(i => i.nombre)'), ['Instituto Regional Federal', 'EPJA N°8'], 've las dos instituciones');
  eq(await ev(page, 'USUARIOS.map(u => u.usuario).sort()'), ['admin', 'dcesar', 'doc'], 've todas las cuentas');
  eq(await ev(page, 'INST_DATA[1].alumnos.map(a => a.nombre)'), ['Ana', 'Beto'], 'carga los alumnos');
  eq(await ev(page, 'INST_DATA[1].liquidacionCfg && INST_DATA[1].liquidacionCfg.valorPunto'), 1.5, 'carga la configuración de liquidaciones');
  eq(await ev(page, 'INST_DATA[1].auditoriaAlumnos.length'), 1, 'carga el registro de eliminaciones de alumnos');
  eq(await ev(page, 'localStorage.getItem("sge_secundaria_estado_v1")'), null, 'no guarda datos personales en el navegador');

  await ev(page, 'INST_DATA[1].comunicados.push({ id: 9001, texto: "Desde la prueba" }); guardarEstado();');
  await hasta(async () => (await adb.doc('registros/1__comunicados__9001').get()).get('datos.texto') === 'Desde la prueba', 'un cambio en la aplicación llega a Firestore');
  const reg = (await adb.doc('registros/1__comunicados__9001').get()).data();
  eq([reg.grupo, reg.inst, reg.eliminado, typeof reg.por], ['institucional', '1', false, 'string'], 'con sus campos de control');
  await ev(page, 'INST_DATA[1].comunicados = INST_DATA[1].comunicados.filter(c => c.id !== 9001); guardarEstado();');
  await hasta(async () => (await adb.doc('registros/1__comunicados__9001').get()).get('eliminado') === true, 'borrar en la aplicación es una baja lógica');
  await ev(page, 'INST_DATA[1].liquidacionCfg.valorPunto = 2; guardarEstado();');
  await hasta(async () => (await adb.doc('registros/1__liquidacionCfg__cfg').get()).get('datos.valorPunto') === 2, 'la configuración de liquidaciones se guarda');

  await adb.doc('registros/1__comunicados__9002').set({ inst: '1', col: 'comunicados', grupo: 'institucional', rid: '9002',
    datos: { id: 9002, texto: 'Desde otro dispositivo' }, eliminado: false, doc: null, prec: null, alu: null,
    actualizado: FieldValue.serverTimestamp(), por: 'otro' });
  await hasta(() => ev(page, 'INST_DATA[1].comunicados.some(c => c.id === 9002)'), 'los cambios de otros dispositivos llegan en tiempo real');

  await ev(page, 'doLogout()');
  await hasta(() => ev(page, 'INSTITUCIONES.length === 0 && Object.keys(INST_DATA).length === 0 && !currentUser'), 'al salir no queda nada en memoria');
  eq(errores, [], 'sin errores ni bloqueos de la política de seguridad (CSP)');
  await ctx.close();

  // ── Docente (curso 3°A) ──
  ({ ctx, page, errores } = await abrir(browser));
  await ingresar(page, 'doc', 'Docente2026');
  await hasta(() => ev(page, 'currentUser && currentUser.usuario === "doc"'), 'el docente entra');
  eq(await ev(page, 'Object.keys(INST_DATA)'), ['1'], 'el docente sólo carga su escuela');
  eq(await ev(page, 'INST_DATA[1].alumnos.map(a => a.nombre)'), ['Ana'], 'el docente ve sólo los alumnos de su curso');
  eq(await ev(page, 'INST_DATA[1].docentes.map(d => d.id)'), [11], 'el docente ve sólo su legajo');
  eq(await ev(page, '(INST_DATA[1].auditoriaAlumnos || []).length'), 0, 'el docente no ve el registro de eliminaciones');
  eq(await ev(page, 'USUARIOS.map(u => u.usuario)'), ['doc'], 'el docente ve sólo su cuenta');
  await ev(page, '{ const d = INST_DATA[1].docentes[0]; d.telefono = "3454000000"; d.cargo = "Director/a"; guardarEstado(); }');
  await hasta(async () => (await adb.doc('registros/1__docentes__11').get()).get('datos.telefono') === '3454000000', 'el docente actualiza su teléfono');
  eq((await adb.doc('registros/1__docentes__11').get()).get('datos.cargo'), 'Profesor/a', 'pero no su cargo');
  await ev(page, 'INST_DATA[1].licencias[0].estado = "aprobada"; guardarEstado();');
  await hasta(() => ev(page, '!!Array.from(document.querySelectorAll("*")).find(e => /no se guardaron/.test(e.textContent || "") && e.children.length === 0)'), 'si intenta aprobar su licencia, se le avisa');
  eq((await adb.doc('registros/1__licencias__600').get()).get('datos.estado'), 'pendiente', 'y la licencia sigue pendiente');
  eq(errores, [], 'sin errores en la sesión del docente');
  await ctx.close();

  // ── Dirección: al designar al docente en otro curso, el docente ve más alumnos ──
  ({ ctx, page } = await abrir(browser));
  await ingresar(page, 'dcesar', 'Director2026x');
  await hasta(() => ev(page, 'currentUser && currentUser.usuario === "dcesar"'), 'el director entra');
  eq(await ev(page, 'INST_DATA[1785121516561].docentes.map(d => d.id)'), [21], 'en la otra escuela ve sólo su legajo');
  await ev(page, 'INST_DATA[1].designaciones.push({ id: 702, docenteId: 11, nroPlaza: "01-0003", cargo: "Profesor/a", curso: "4°B", estado: "activa", nroExp: "DC0100-00003-2015" }); guardarEstado();');
  await hasta(async () => ((await adb.doc('registros/1__designaciones__702').get()).exists), 'el director carga la designación');
  await ctx.close();
  ({ ctx, page } = await abrir(browser));
  await ingresar(page, 'doc', 'Docente2026');
  await hasta(() => ev(page, 'currentUser && INST_DATA[1] && INST_DATA[1].alumnos.map(a => a.nombre).sort().join() === "Ana,Beto"'), 'con la nueva designación el docente ve también a los alumnos de 4°B');
  await ctx.close();

  await browser.close();
  console.log(`\n${oks} ok, ${fallas} fallas`);
  if (fallas) { console.log('HAY FALLAS'); process.exit(1); }
  console.log('TODAS LAS PRUEBAS DEL CLIENTE PASARON');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
