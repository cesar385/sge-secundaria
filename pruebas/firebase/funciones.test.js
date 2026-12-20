// Pruebas de las Cloud Functions contra los emuladores (Auth + Firestore + Functions).
// Uso: firebase emulators:exec --project demo-sge --only auth,firestore,functions "node pruebas/firebase/funciones.test.js"
'use strict';
const path = require('path');
const crypto = require('crypto');
const REPO = path.resolve(__dirname, '../..');
process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';

const { initializeApp: initAdmin } = require('firebase-admin/app');
const { getFirestore: getAdminDb, Timestamp } = require('firebase-admin/firestore');
initAdmin({ projectId: 'demo-sge' });
const adb = getAdminDb();
const { initializeApp, deleteApp } = require('firebase/app');
const { getAuth, connectAuthEmulator, signInWithEmailAndPassword, signOut } = require('firebase/auth');
const { getFirestore, connectFirestoreEmulator, doc, getDoc, setDoc, collection, query, where, getDocs, serverTimestamp } = require('firebase/firestore');
const { getFunctions, connectFunctionsEmulator, httpsCallable } = require('firebase/functions');
const { derivados, GRUPO_DE, docId } = require(REPO + '/functions/lib/comun');
const PLAN = require(REPO + '/js/sge-fb-plan.js');

let fallas = 0, oks = 0;
function eq(got, want, msg) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g !== w) { fallas++; console.error(`FALLA ${msg}: obtuve ${g} esperaba ${w}`); } else { oks++; console.log('ok  ' + msg); }
}
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
async function hasta(fn, msg, seg = 20) {
  for (let i = 0; i < seg * 4; i++) { try { if (await fn()) { oks++; console.log('ok  ' + msg); return true; } } catch (e) { /* reintenta */ } await esperar(250); }
  fallas++; console.error('FALLA ' + msg + ' (tiempo agotado)'); return false;
}

let n = 0;
function cliente() {
  const app = initializeApp({ apiKey: 'demo', projectId: 'demo-sge', authDomain: 'demo-sge.firebaseapp.com' }, 'c' + (n++));
  const auth = getAuth(app); connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  const db = getFirestore(app); connectFirestoreEmulator(db, '127.0.0.1', 8080);
  const fns = getFunctions(app, 'southamerica-east1'); connectFunctionsEmulator(fns, '127.0.0.1', 5001);
  const call = async (nombre, datos) => { try { return (await httpsCallable(fns, nombre)(datos)).data; } catch (e) { return { ok: false, codigo: e.code, error: e.message }; } };
  return { app, auth, db, call };
}
async function entrar(c, usuario, clave) {
  try { await signInWithEmailAndPassword(c.auth, `${usuario}@sge.invalid`, clave); return true; } catch (e) { return false; }
}
function fila(inst, col, rid, datos, por) {
  return Object.assign({ inst: String(inst), col, grupo: GRUPO_DE[col], rid, datos, eliminado: false },
    derivados(col, rid, datos), { actualizado: serverTimestamp(), por });
}

const BACKUP = {
  INSTITUCIONES: [
    { id: 1, nombre: 'Instituto Regional Federal', cue: '300100', estado: 'activa', usuario: 'irf', claveHash: sha('Escuela2026x') },
    { id: 1785121516561, nombre: 'EPJA N°8', cue: '3003457', estado: 'activa' },
  ],
  USUARIOS: [
    { id: 1, usuario: 'admin', rol: 'admin', nombre: 'Administración', claveHash: sha('AdminViejo2026') },
    { id: 100, usuario: 'dcesar', rol: 'director', institucionId: 1, docenteId: 10, nombre: 'Danderfert Julio Cesar',
      instituciones: [{ institucionId: 1785121516561, docenteId: 21 }], claveHash: sha('corta') },
    { id: 101, usuario: 'doc', rol: 'docente', institucionId: 1, docenteId: 11, nombre: 'Docente Once', clave: 'Docente2026' },
  ],
  INST_DATA: {
    1: {
      docentes: [{ id: 10, nombre: 'Danderfert, Julio Cesar', cargo: 'Director/a' }, { id: 11, nombre: 'Docente Once', cargo: 'Profesor/a' }],
      alumnos: [{ id: 500, nombre: 'Ana', curso: '3°A', dni: '47.300.100', codigoVinculo: 'ABCDEF12' }, { id: 501, nombre: 'Beto', curso: '4°B', dni: '1' }],
      plazas: [{ id: 5001, nroPlaza: '01-0001' }],
      designaciones: [{ id: 700, docenteId: 10, nroPlaza: '01-0001', cargo: 'Director/a', estado: 'activa' }],
      auditoriaAlumnos: [{ fecha: '2026-12-01', accion: 'ELIMINACIÓN', alumno: 'X' }],
      liquidacionCfg: { valorPunto: 1.5 },
      raro: [{ id: 1 }],
    },
    1785121516561: {
      docentes: [{ id: 21, nombre: 'Danderfert, Julio Cesar' }],
      licencias: [{ id: 'L1', docenteId: 21, estado: 'aprobada', plazaIds: [5001] }],
    },
  },
};

(async () => {
  const c0 = cliente();

  // ── Importación ──
  let r = await c0.call('importarEstado', { paso: 'inicio', estado: BACKUP });
  eq(r.codigo, 'functions/permission-denied', 'sin privado/bootstrap la importación está cerrada');
  await adb.doc('privado/bootstrap').set({ habilitado: true, hasta: Timestamp.fromMillis(Date.now() + 3600e3) });
  r = await c0.call('importarEstado', { paso: 'inicio', estado: { USUARIOS: BACKUP.USUARIOS, INSTITUCIONES: BACKUP.INSTITUCIONES } });
  eq([r.ok, r.informe && r.informe.instituciones, r.informe && r.informe.cuentas], [true, 2, 4], 'importa instituciones y cuentas (incluida la de la escuela)');
  for (const [inst, datos] of Object.entries(BACKUP.INST_DATA)) {
    r = await c0.call('importarEstado', { paso: 'registros', inst, datos });
    if (inst === '1') eq([r.ok, r.informe.registros, r.informe.omitidos], [true, 8, ['colección desconocida: raro']], 'importa los registros (con auditoriaAlumnos y liquidacionCfg)');
  }
  r = await c0.call('importarEstado', { paso: 'fin' });
  eq(r.ok, true, 'cierra la importación');
  eq((await adb.doc('privado/bootstrap').get()).get('habilitado'), false, 'la importación se apaga sola');
  r = await c0.call('importarEstado', { paso: 'inicio', estado: BACKUP, reemplazar: true });
  eq(r.codigo, 'functions/permission-denied', 'no se puede volver a importar');
  eq((await adb.doc('registros/1__liquidacionCfg__cfg').get()).get('datos.valorPunto'), 1.5, 'liquidacionCfg se guarda como un registro');
  eq((await adb.doc('registros/1785121516561__licencias__L1').get()).get('plazaInsts'), ['1'], 'la licencia queda asociada a la escuela de la plaza');
  eq((await adb.collection('auditoria').get()).size, 0, 'la importación no llena la auditoría');

  // ── Primer ingreso con la contraseña del sistema anterior ──
  const ca = cliente();
  eq(await entrar(ca, 'admin', 'AdminViejo2026'), false, 'antes de pasar la contraseña, Firebase Auth no la conoce');
  r = await ca.call('loginLegado', { usuario: 'admin', clave: 'Incorrecta1' });
  eq(r.error, 'credenciales', 'login legado rechaza la contraseña incorrecta');
  r = await ca.call('loginLegado', { usuario: 'ADMIN', clave: 'AdminViejo2026' });
  eq(r.ok, true, 'login legado acepta la contraseña vieja');
  eq(await entrar(ca, 'admin', 'AdminViejo2026'), true, 'después entra con Firebase Auth');
  eq((await adb.doc('privado_claves/admin').get()).exists, false, 'el hash viejo se borra');
  r = await ca.call('loginLegado', { usuario: 'admin', clave: 'AdminViejo2026' });
  eq(r.ok, false, 'el login legado no se puede repetir');
  const cd = cliente();
  r = await cd.call('loginLegado', { usuario: 'dcesar', clave: 'corta' });
  eq(r.error, 'clave_debil', 'una contraseña vieja demasiado corta no se pasa');
  const cdoc = cliente();
  r = await cdoc.call('loginLegado', { usuario: 'doc', clave: 'Docente2026' });
  eq(r.ok, true, 'una contraseña vieja en texto plano también se pasa (como hash)');
  for (let i = 0; i < 5; i++) await cd.call('loginLegado', { usuario: 'dcesar', clave: 'mala' + i });
  r = await cd.call('loginLegado', { usuario: 'dcesar', clave: 'corta' });
  eq(r.error, 'bloqueado', 'login legado bloquea tras 5 fallos');

  // ── Acceso calculado por el servidor ──
  const uidAdmin = ca.auth.currentUser.uid;
  eq((await getDoc(doc(ca.db, 'acceso', uidAdmin))).get('admin'), true, 'acceso del admin calculado al importar');

  // ── Cuentas ──
  r = await ca.call('adminUsuarios', { accion: 'clave', legacy_id: '100', clave: '1234' });
  eq([r.ok, typeof r.claveTemporal], [true, 'string'], 'contraseña débil → se genera una temporal');
  const claveDir = r.claveTemporal;
  eq(await entrar(cd, 'dcesar', claveDir), true, 'el director entra con la temporal');
  const uidDir = cd.auth.currentUser.uid;
  eq((await getDoc(doc(cd.db, 'perfiles', uidDir))).get('debe_cambiar_clave'), true, 'y se le exige cambiarla');
  r = await cd.call('adminUsuarios', { accion: 'crear', legacy_id: '200', usuario: 'padre1', rol: 'padre', institucion_id: 1, clave: 'Familia2026xx', datos: { nombre: 'Padre' } });
  eq([r.ok, r.claveTemporal], [true, null], 'el director crea una cuenta de familia en su escuela');
  r = await cd.call('adminUsuarios', { accion: 'crear', legacy_id: '201', usuario: 'otroadmin', rol: 'admin', clave: 'Admin2026xxx' });
  eq(r.codigo, 'functions/permission-denied', 'el director no crea administradores');
  r = await cd.call('adminUsuarios', { accion: 'crear', legacy_id: '202', usuario: 'docepja', rol: 'docente', institucion_id: 1785121516561, clave: 'Docente2026x' });
  eq(r.codigo, 'functions/permission-denied', 'el director no crea cuentas en la escuela donde sólo da horas');
  r = await cd.call('adminUsuarios', { accion: 'actualizar', legacy_id: '100', cambios: { rol: 'admin' } });
  eq(r.ok, true, 'cambiar el propio rol se ignora sin error');
  eq((await adb.collection('perfiles').where('legacy_id', '==', '100').get()).docs[0].get('rol'), 'director', 'el director sigue siendo director');
  eq(await entrar(cdoc, 'doc', 'Docente2026'), true, 'el docente entra');
  r = await cdoc.call('adminUsuarios', { accion: 'crear', legacy_id: '203', usuario: 'x1doc', rol: 'docente', institucion_id: 1, clave: 'Docente2026x' });
  eq(r.codigo, 'functions/permission-denied', 'un docente no gestiona cuentas');

  // ── El servidor recalcula el acceso cuando cambian las designaciones ──
  const uidDoc = cdoc.auth.currentUser.uid;
  await hasta(async () => (await getDoc(doc(cdoc.db, 'acceso', uidDoc))).get('activo') === true, 'el docente tiene su acceso');
  eq(((await getDoc(doc(cdoc.db, 'acceso', uidDoc))).get('alumnosDocente') || {})['1'], undefined, 'sin designación no ve alumnos');
  await setDoc(doc(cd.db, 'registros', docId('1', 'designaciones', '701')), fila(1, 'designaciones', '701', { id: 701, docenteId: 11, curso: '3°A', estado: 'activa' }, uidDir));
  await hasta(async () => JSON.stringify(((await getDoc(doc(cdoc.db, 'acceso', uidDoc))).get('alumnosDocente') || {})['1']) === '["500"]',
    'al designarlo en 3°A pasa a ver a los alumnos de ese curso');
  const a = (await getDoc(doc(cdoc.db, 'acceso', uidDoc))).data();
  const vistos = [];
  for (const p of PLAN.planRegistros(a)) {
    const s = await getDocs(query(collection(cdoc.db, p.col), ...p.where.map((w) => where(...w))));
    s.docs.forEach((d) => vistos.push(d.id));
  }
  eq(vistos.filter((x) => x.includes('__alumnos__')).sort(), ['1__alumnos__500'], 'con su plan de consultas el docente lee sólo a sus alumnos');

  // ── Licencia que afecta una plaza de otra escuela ──
  await setDoc(doc(cd.db, 'registros', docId('1785121516561', 'licencias', 'L2')),
    fila('1785121516561', 'licencias', 'L2', { id: 'L2', docenteId: 21, estado: 'pendiente', plazaIds: [5001] }, uidDir));
  await hasta(async () => JSON.stringify((await adb.doc('registros/1785121516561__licencias__L2').get()).get('plazaInsts')) === '["1"]',
    'la licencia pedida en la otra escuela queda visible para la dirección de la plaza');

  // ── Auditoría ──
  await hasta(async () => (await adb.collection('auditoria').where('col', '==', 'designaciones').get()).size > 0, 'los cambios quedan auditados');
  const au = (await adb.collection('auditoria').where('col', '==', 'designaciones').get()).docs[0].data();
  eq([au.accion, au.usuario, au.inst], ['INSERT', 'dcesar', '1'], 'la auditoría registra quién y qué');
  eq((await getDocs(query(collection(cd.db, 'auditoria'), where('inst', '==', '1')))).size > 0, true, 'la dirección lee la auditoría de su escuela');

  // ── Vínculo familia ⇄ alumno ──
  const cp = cliente();
  eq(await entrar(cp, 'padre1', 'Familia2026xx'), true, 'la familia entra');
  r = await cp.call('vincularHijo', { dni: '47300100', codigo: 'XXXXXX00' });
  eq(r.ok, false, 'vínculo con código incorrecto rechazado');
  r = await cp.call('vincularHijo', { dni: '47.300.100', codigo: 'abcdef12' });
  eq([r.ok, r.alumnoId], [true, 500], 'vínculo con DNI + código correcto');
  await hasta(async () => JSON.stringify(((await getDoc(doc(cp.db, 'acceso', cp.auth.currentUser.uid))).get('alumnosFamilia') || {})['1']) === '["500"]',
    'la familia pasa a ver a su hijo/a');
  for (let i = 0; i < 4; i++) await cp.call('vincularHijo', { dni: '1', codigo: 'AAAAAAAA' });
  r = await cp.call('vincularHijo', { dni: '47300100', codigo: 'ABCDEF12' });
  eq(r.codigo, 'functions/resource-exhausted', 'bloqueo tras 5 intentos fallidos');
  r = await cp.call('desvincularFamiliar', { padre: '200', alumno: 500 });
  eq(r.ok, true, 'la familia quita el vínculo');

  // ── Baja de cuenta ──
  r = await cd.call('adminUsuarios', { accion: 'actualizar', legacy_id: '200', cambios: { estado: 'inactivo' } });
  eq(r.ok, true, 'el director desactiva la cuenta de la familia');
  await hasta(async () => (await adb.doc(`acceso/${cp.auth.currentUser.uid}`).get()).get('activo') === false, 'la cuenta desactivada se queda sin acceso');
  r = await ca.call('adminUsuarios', { accion: 'eliminar', legacy_id: '200' });
  eq(r.ok, true, 'el admin elimina la cuenta');
  eq((await adb.collection('perfiles').where('legacy_id', '==', '200').get()).size, 0, 'el perfil se borra');

  for (const c of [c0, ca, cd, cdoc, cp]) { await signOut(c.auth).catch(() => {}); await deleteApp(c.app); }
  console.log(`\n${oks} ok, ${fallas} fallas`);
  if (fallas) { console.log('HAY FALLAS'); process.exit(1); }
  console.log('TODAS LAS PRUEBAS DE FUNCIONES PASARON');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
