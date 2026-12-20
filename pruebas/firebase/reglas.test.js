// Pruebas de firestore.rules en el emulador (mismos casos que supabase/tests/01_politicas.sql).
// Uso: firebase emulators:exec --only firestore "node pruebas/firebase/reglas.test.js"
'use strict';
const fs = require('fs');
const path = require('path');
const REPO = path.resolve(__dirname, '../..');
const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc, updateDoc, deleteDoc, collection, query, where, getDocs, serverTimestamp } = require('firebase/firestore');
const { derivados, GRUPO_DE, docId } = require(REPO + '/functions/lib/comun');
const { calcularAcceso, instsVinculadas } = require(REPO + '/functions/lib/acceso');
const PLAN = require(REPO + '/js/sge-fb-plan.js');

let fallas = 0, oks = 0;
function eq(got, want, msg) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g !== w) { fallas++; console.error(`FALLA ${msg}: obtuve ${g} esperaba ${w}`); } else { oks++; console.log('ok  ' + msg); }
}
async function debe(p, msg) { try { await assertSucceeds(p); oks++; console.log('ok  ' + msg); } catch (e) { fallas++; console.error('FALLA ' + msg + ': ' + e.message); } }
async function noDebe(p, msg) { try { await assertFails(p); oks++; console.log('ok  ' + msg); } catch (e) { fallas++; console.error('FALLA ' + msg + ': ' + (/Expected request to fail/.test(e.message) ? 'se permitió' : e.message)); } }

// ── Datos (mismos que la prueba SQL) ──
const INST = { 1: { nombre: 'Instituto Regional Federal', estado: 'activa' }, 2: { nombre: 'EPJA N°8', estado: 'activa' } };
const PERFILES = {
  admin: { legacy_id: '1', usuario: 'admin', rol: 'admin', institucion_id: null, vinculos: {} },
  dir: { legacy_id: '2', usuario: 'dir', rol: 'director', institucion_id: 1, vinculos: { docenteId: 12, instituciones: [{ institucionId: 2, docenteId: 21 }] } },
  doc: { legacy_id: '3', usuario: 'doc', rol: 'docente', institucion_id: 1, vinculos: { docenteId: 10 } },
  doc2: { legacy_id: '4', usuario: 'doc2', rol: 'docente', institucion_id: 2, vinculos: { docenteId: 20 } },
  prec: { legacy_id: '5', usuario: 'prec', rol: 'preceptor', institucion_id: 1, vinculos: { preceptorId: 5 } },
  padre: { legacy_id: '6', usuario: 'padre', rol: 'padre', institucion_id: 1, vinculos: { hijoIds: [100] } },
  alu: { legacy_id: '7', usuario: 'alu', rol: 'alumno', institucion_id: 1, vinculos: { alumnoId: 100 } },
};
const REG = [
  [1, 'docentes', '10', { nombre: 'Docente Diez', cargo: 'Profesor/a', cbu: '111', dni: '1' }],
  [1, 'docentes', '11', { nombre: 'Docente Once', cargo: 'Profesor/a' }],
  [1, 'docentes', '12', { nombre: 'Directora', cargo: 'Director/a' }],
  [1, 'designaciones', '500', { docenteId: 10, curso: '3°A', estado: 'activa' }],
  [1, 'designaciones', '501', { docenteId: 11, curso: '4°B', estado: 'activa' }],
  [1, 'licencias', '600', { docenteId: 10, estado: 'pendiente' }],
  [1, 'licencias', '601', { docenteId: 11, estado: 'aprobada', diagnostico: 'privado' }],
  [1, 'certificacionesMedicas', '700', { docenteId: 11, detalle: 'privado' }],
  [1, 'notificaciones', '800', { docenteId: 10, texto: 'hola', leida: false }],
  [1, 'alumnos', '100', { nombre: 'Alumno Cien', curso: '3°A', dni: '47.300.100', codigoVinculo: 'ABCDEF12' }],
  [1, 'alumnos', '101', { nombre: 'Alumno CientoUno', curso: '4°B', dni: '47.300.101', codigoVinculo: 'ZZZZZZ99' }],
  [1, 'notas', '900', { alumnoId: 100, nota: 8, docenteId: 11 }],
  [1, 'notas', '901', { alumnoId: 101, nota: 6 }],
  [1, 'comunicados', '1000', { curso: '3°A', texto: 'Reunión' }],
  [1, 'auditoriaAlumnos', 'a1', { accion: 'ELIMINACIÓN', alumno: 'X' }],
  [2, 'alumnos', '200', { nombre: 'Alumno EPJA', curso: '1°' }],
  [2, 'docentes', '20', { nombre: 'Docente EPJA' }],
  [2, 'docentes', '21', { nombre: 'Director (horas en EPJA)' }],
  [2, 'designaciones', '550', { docenteId: 21, curso: '1°', estado: 'activa' }],
  [2, 'alumnos', '201', { nombre: 'Alumno EPJA 2', curso: '2°' }],
  [2, 'certificacionesMedicas', '750', { docenteId: 20, detalle: 'privado' }],
  [1, 'plazas', '5001', { nroPlaza: '01-0001' }],
  [2, 'licencias', '670', { docenteId: 22, estado: 'aprobada', plazaIds: [5001] }, ['1']],
  [2, 'licencias', '671', { docenteId: 22, estado: 'aprobada', plazaIds: [] }],
];

function fila(inst, col, rid, datos, por, plazaInsts) {
  const f = Object.assign({ inst: String(inst), col, grupo: GRUPO_DE[col], rid, datos: Object.assign({ id: isNaN(Number(rid)) ? rid : Number(rid) }, datos), eliminado: false },
    derivados(col, rid, Object.assign({ id: rid }, datos)), { actualizado: serverTimestamp(), por });
  if (plazaInsts) f.plazaInsts = plazaInsts;
  return f;
}

let env;
const regs = new Map(); // id → datos (para calcular acceso como lo hace el servidor)
async function sembrar() {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (c) => {
    const db = c.firestore();
    for (const [id, i] of Object.entries(INST)) await setDoc(doc(db, 'instituciones', id), Object.assign({ id: Number(id), datos: {} }, i));
    for (const r of REG) {
      const f = fila(r[0], r[1], r[2], r[3], 'semilla', r[4]);
      regs.set(docId(f.inst, f.col, f.rid), f);
      await setDoc(doc(db, 'registros', docId(f.inst, f.col, f.rid)), f);
    }
    for (const [uid, p] of Object.entries(PERFILES)) {
      await setDoc(doc(db, 'perfiles', uid), Object.assign({ estado: 'activo', datos: {}, instsVinc: instsVinculadas(p), debe_cambiar_clave: false, acepto_privacidad_at: null }, p));
    }
  });
  await recalcularAccesos();
}
async function recalcularAccesos() {
  await env.withSecurityRulesDisabled(async (c) => {
    const db = c.firestore();
    const est = {};
    for (const id of Object.keys(INST)) est[id] = (await getDoc(doc(db, 'instituciones', id))).get('estado');
    const todos = (await getDocs(collection(db, 'registros'))).docs.map((d) => d.data()).filter((r) => !r.eliminado);
    const datosDe = (i) => ({
      designaciones: todos.filter((r) => r.inst === i && r.col === 'designaciones').map((r) => r.datos),
      docentes: todos.filter((r) => r.inst === i && r.col === 'docentes').map((r) => r.datos),
      alumnos: todos.filter((r) => r.inst === i && r.col === 'alumnos').map((r) => r.datos),
    });
    for (const uid of Object.keys(PERFILES)) {
      const p = (await getDoc(doc(db, 'perfiles', uid))).data();
      await setDoc(doc(db, 'acceso', uid), calcularAcceso(p, est, datosDe));
    }
  });
}

// Carga lo que vería el navegador de una cuenta (mismas consultas que js/sge-firebase.js).
async function cargar(uid) {
  const db = env.authenticatedContext(uid).firestore();
  const a = (await getDoc(doc(db, 'acceso', uid))).data();
  const vistos = new Map();
  for (const p of PLAN.planRegistros(a)) {
    const s = await getDocs(query(collection(db, p.col), ...p.where.map((w) => where(...w))));
    s.docs.forEach((d) => vistos.set(d.id, d.data()));
  }
  const perfiles = new Map();
  perfiles.set(uid, (await getDoc(doc(db, 'perfiles', uid))).data());
  for (const p of PLAN.planPerfiles(a)) {
    const s = await getDocs(query(collection(db, p.col), ...p.where.map((w) => where(...w))));
    s.docs.forEach((d) => perfiles.set(d.id, d.data()));
  }
  const ids = (col) => [...vistos.values()].filter((r) => r.col === col).map((r) => `${r.inst}:${r.rid}`).sort();
  return { db, a, ids, perfiles: [...perfiles.values()].map((p) => p.usuario).sort() };
}
const ref = (db, inst, col, rid) => doc(db, 'registros', docId(String(inst), col, rid));
function nuevo(db, uid, inst, col, rid, datos) { return setDoc(ref(db, inst, col, rid), fila(inst, col, rid, datos, uid)); }
async function editar(db, uid, inst, col, rid, cambios, extra) {
  let actual;
  await env.withSecurityRulesDisabled(async (c) => { actual = (await getDoc(ref(c.firestore(), inst, col, rid))).data(); });
  const datos = Object.assign({}, actual.datos, cambios);
  const f = Object.assign({}, actual, { datos }, derivados(col, rid, datos), { actualizado: serverTimestamp(), por: uid }, extra || {});
  return setDoc(ref(db, inst, col, rid), f);
}

(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-sge',
    firestore: { rules: fs.readFileSync(REPO + '/firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
  });
  await sembrar();

  // ── Admin ──
  let v = await cargar('admin');
  eq(v.ids('alumnos'), ['1:100', '1:101', '2:200', '2:201'], 'admin ve alumnos de todas las escuelas');
  eq(v.perfiles.length, 7, 'admin ve todas las cuentas');

  // ── Director inst 1 (y docente con horas en inst 2) ──
  v = await cargar('dir');
  eq(v.ids('alumnos'), ['1:100', '1:101', '2:200'], 'director ve los alumnos de su escuela y, en la otra, sólo los de su curso');
  eq(v.ids('certificacionesMedicas'), ['1:700'], 'director ve certificados médicos de su escuela');
  eq(v.ids('auditoriaAlumnos'), ['1:a1'], 'director ve el registro de eliminaciones de alumnos');
  eq(v.perfiles, ['alu', 'dir', 'doc', 'padre', 'prec'], 'director ve las cuentas de su escuela (no el admin)');
  await debe(editar(v.db, 'dir', 1, 'licencias', '600', { estado: 'aprobada' }), 'director aprueba licencia');
  await debe(editar(v.db, 'dir', 1, 'licencias', '600', { estado: 'pendiente' }), 'director vuelve la licencia a pendiente');
  await debe(nuevo(v.db, 'dir', 1, 'designaciones', '510', { docenteId: 11, curso: '5°A', estado: 'activa', cargo: 'Profesor/a' }), 'director carga designación de docente de su escuela');
  await debe(nuevo(v.db, 'dir', 1, 'licencias', '610', { docenteId: 10, estado: 'aprobada', tipo: 'Art. 13' }), 'director carga licencia ya aprobada');
  await debe(editar(v.db, 'dir', 1, 'designaciones', '510', {}, { eliminado: true }), 'director da de baja una designación de su escuela');
  eq(v.ids('licencias').filter((x) => x.startsWith('2:')), ['2:670'], 'director ve la licencia de otra escuela que afecta una plaza suya (y no las demás)');
  await noDebe(editar(v.db, 'dir', 2, 'licencias', '670', { estado: 'rechazada' }), 'la licencia de la otra escuela es sólo de consulta');
  eq(v.ids('docentes'), ['1:10', '1:11', '1:12', '2:21'], 'en la otra escuela ve sólo su propio legajo');
  eq(v.ids('certificacionesMedicas').filter((x) => x.startsWith('2:')), [], 'en la otra escuela no ve datos de salud ajenos');
  await noDebe(nuevo(v.db, 'dir', 2, 'designaciones', '560', { docenteId: 20, curso: '1°', estado: 'activa' }), 'director no carga designaciones en otra escuela');
  await noDebe(nuevo(v.db, 'dir', 2, 'licencias', '660', { docenteId: 20, estado: 'pendiente' }), 'director no carga licencias de docentes de otra escuela');
  await debe(nuevo(v.db, 'dir', 2, 'licencias', '661', { docenteId: 21, estado: 'pendiente' }), 'en la otra escuela pide su propia licencia como docente');
  await noDebe(editar(v.db, 'dir', 2, 'licencias', '661', { estado: 'aprobada' }), 'en la otra escuela no puede aprobarse su licencia');
  await debe(nuevo(v.db, 'dir', 2, 'notas', '960', { alumnoId: 200, nota: 7 }), 'en la otra escuela carga notas de su curso');
  await noDebe(getDocs(query(collection(v.db, 'registros'), where('inst', '==', '2'), where('eliminado', '==', false))), 'no puede pedir todos los registros de la otra escuela');

  // ── Docente inst 1 (docente 10, curso 3°A) ──
  v = await cargar('doc');
  eq(v.ids('alumnos'), ['1:100'], 'docente ve sólo alumnos de sus cursos');
  eq(v.ids('notas'), ['1:900'], 'docente ve sólo notas de sus alumnos');
  eq(v.ids('licencias'), ['1:600', '1:610'], 'docente ve sólo sus licencias (incluida la que le cargó la dirección)');
  eq(v.ids('certificacionesMedicas'), [], 'docente NO ve certificados médicos ajenos');
  eq(v.ids('docentes'), ['1:10'], 'docente ve sólo su legajo');
  eq(v.ids('comunicados'), ['1:1000'], 'docente ve comunicados de su escuela');
  eq(v.ids('auditoriaAlumnos'), [], 'docente no ve el registro de eliminaciones de alumnos');
  eq(v.perfiles, ['doc'], 'docente ve sólo su propia cuenta');
  await debe(editar(v.db, 'doc', 1, 'notas', '900', { nota: 9 }), 'docente modifica nota de su alumno');
  await debe(nuevo(v.db, 'doc', 1, 'calificacionesAdultos', 'c1', { alumnoId: 100, estado: 'Aprobado' }), 'docente carga el cuadro de adultos de su alumno');
  await noDebe(nuevo(v.db, 'doc', 1, 'calificacionesAdultos', 'c2', { alumnoId: 101, estado: 'Aprobado' }), 'docente no carga cuadro de adultos a alumnos ajenos');
  await noDebe(nuevo(v.db, 'doc', 1, 'notas', '999', { alumnoId: 101, nota: 1 }), 'docente no carga notas a alumnos ajenos');
  await noDebe(editar(v.db, 'doc', 1, 'licencias', '600', { estado: 'aprobada' }), 'docente no puede aprobar su licencia');
  await debe(nuevo(v.db, 'doc', 1, 'licencias', '602', { docenteId: 10, estado: 'pendiente' }), 'docente pide licencia nueva');
  await noDebe(nuevo(v.db, 'doc', 1, 'licencias', '603', { docenteId: 11, estado: 'pendiente' }), 'docente no pide licencias por otro');
  await noDebe(nuevo(v.db, 'doc', 1, 'licencias', '604', { docenteId: 10, estado: 'aprobada' }), 'docente no pide licencias ya aprobadas');
  await noDebe(setDoc(ref(v.db, 1, 'licencias', '605'), Object.assign(fila(1, 'licencias', '605', { docenteId: 11, estado: 'pendiente' }, 'doc'), { doc: '10' })),
    'docente no puede falsear el dueño del registro');
  await noDebe(setDoc(ref(v.db, 1, 'licencias', '606'), fila(1, 'licencias', '606', { docenteId: 10, estado: 'pendiente' }, 'dir')), 'no puede firmar con otra cuenta');
  await debe(editar(v.db, 'doc', 1, 'docentes', '10', { telefono: '123' }), 'docente edita su teléfono');
  await noDebe(editar(v.db, 'doc', 1, 'docentes', '10', { cargo: 'Director/a' }), 'docente no edita su cargo');
  await noDebe(editar(v.db, 'doc', 1, 'docentes', '10', { cbu: '999' }), 'docente no edita su CBU');
  await debe(editar(v.db, 'doc', 1, 'notificaciones', '800', { leida: true }), 'docente marca notificación como leída');
  await noDebe(editar(v.db, 'doc', 1, 'notificaciones', '800', { texto: 'otro' }), 'docente sólo marca notificaciones como leídas');
  await noDebe(updateDoc(doc(v.db, 'perfiles', 'doc'), { rol: 'admin' }), 'docente no puede cambiar su rol');
  await noDebe(updateDoc(doc(v.db, 'perfiles', 'doc'), { vinculos: { docenteId: 11 }, actualizado: serverTimestamp(), por: 'doc' }), 'docente no puede cambiar sus vínculos');
  await debe(updateDoc(doc(v.db, 'perfiles', 'doc'), { datos: { nombre: 'Docente Diez' }, actualizado: serverTimestamp(), por: 'doc' }), 'docente edita sus datos personales');
  await debe(updateDoc(doc(v.db, 'perfiles', 'doc'), { acepto_privacidad_at: serverTimestamp(), actualizado: serverTimestamp(), por: 'doc' }), 'docente acepta la política de privacidad');
  await noDebe(updateDoc(doc(v.db, 'perfiles', 'doc'), { debe_cambiar_clave: true, actualizado: serverTimestamp(), por: 'doc' }), 'no se puede volver a exigir el cambio de clave desde el navegador');
  await noDebe(deleteDoc(ref(v.db, 1, 'notas', '900')), 'docente no borra físicamente');
  await noDebe(getDocs(query(collection(v.db, 'auditoria'), where('inst', '==', '1'))), 'docente no lee la auditoría');
  await noDebe(setDoc(doc(v.db, 'acceso', 'doc'), { admin: true, activo: true }), 'nadie escribe su propio acceso');
  await noDebe(getDoc(doc(v.db, 'acceso', 'dir')), 'nadie lee el acceso de otra cuenta');
  await noDebe(getDoc(doc(v.db, 'privado_claves', 'doc')), 'nadie lee las claves del sistema anterior');
  await noDebe(getDocs(query(collection(v.db, 'registros'), where('inst', '==', '1'), where('grupo', '==', 'alumno'), where('eliminado', '==', false))),
    'docente no puede pedir todos los alumnos de la escuela');

  // ── Docente de OTRA escuela ──
  v = await cargar('doc2');
  eq(v.ids('alumnos'), [], 'docente de EPJA sin cursos no ve alumnos');
  eq(v.ids('docentes'), ['2:20'], 'docente de EPJA ve sólo su legajo');
  eq(v.ids('licencias'), [], 'docente de EPJA no ve licencias del director');
  eq(v.ids('comunicados'), [], 'docente de EPJA no ve comunicados de otra escuela');

  // ── Preceptor inst 1 ──
  v = await cargar('prec');
  eq(v.ids('alumnos'), ['1:100', '1:101'], 'preceptor ve alumnos de su escuela');
  eq(v.ids('certificacionesMedicas'), [], 'preceptor NO ve datos de salud de docentes');
  eq(v.ids('docentes'), [], 'preceptor NO ve legajos de docentes');
  await noDebe(editar(v.db, 'prec', 1, 'alumnos', '100', { domicilio: 'X' }), 'preceptor no modifica la ficha del alumno (sólo solicita)');
  await debe(nuevo(v.db, 'prec', 1, 'solicitudesCambio', 's1', { alumnoId: 100, estado: 'pendiente' }), 'preceptor crea solicitud de cambio');
  await debe(nuevo(v.db, 'prec', 1, 'comunicados', '1001', { texto: 'Aviso' }), 'preceptor publica comunicados');

  // ── Familia (padre de 100) ──
  v = await cargar('padre');
  eq(v.ids('alumnos'), ['1:100'], 'familia ve sólo a su hijo/a');
  eq(v.ids('notas'), ['1:900'], 'familia ve sólo notas de su hijo/a');
  eq(v.ids('docentes'), [], 'familia no ve legajos');
  await debe(nuevo(v.db, 'padre', 1, 'solicitudesCambio', 's2', { alumnoId: 100, estado: 'pendiente' }), 'familia crea solicitud de cambio de su hijo/a');
  await noDebe(nuevo(v.db, 'padre', 1, 'solicitudesCambio', 's3', { alumnoId: 101, estado: 'pendiente' }), 'familia no pide cambios de otros alumnos');
  await noDebe(editar(v.db, 'padre', 1, 'notas', '900', { nota: 10 }), 'familia no modifica notas');
  await debe(nuevo(v.db, 'padre', 1, 'justificaciones', 'j1', { alumnoId: 100, estado: 'pendiente' }), 'familia presenta justificación de su hijo/a');
  await noDebe(nuevo(v.db, 'padre', 1, 'justificaciones', 'j2', { alumnoId: 100, estado: 'justificada' }), 'familia no da por justificada una inasistencia');

  // ── Alumno 100 ──
  v = await cargar('alu');
  eq(v.ids('alumnos'), ['1:100'], 'alumno ve sólo su ficha');
  eq(v.ids('notas'), ['1:900'], 'alumno ve sólo sus notas');
  eq(v.perfiles, ['alu', 'padre'], 'alumno ve a su familia vinculada');

  // ── Institución suspendida ──
  await env.withSecurityRulesDisabled((c) => updateDoc(doc(c.firestore(), 'instituciones', '1'), { estado: 'suspendida' }));
  await recalcularAccesos();
  v = await cargar('doc');
  eq(v.ids('notas'), [], 'escuela suspendida: el docente no ve nada');
  v = await cargar('dir');
  eq(v.ids('alumnos'), ['2:200'], 'escuela suspendida: la dirección no ve nada de esa escuela (sí su curso en la otra)');
  await noDebe(updateDoc(doc(v.db, 'instituciones', '1'), { estado: 'activa', actualizado: serverTimestamp() }), 'la dirección no reactiva su escuela');
  await env.withSecurityRulesDisabled((c) => updateDoc(doc(c.firestore(), 'instituciones', '1'), { estado: 'activa' }));
  await recalcularAccesos();
  v = await cargar('dir');
  await debe(updateDoc(doc(v.db, 'instituciones', '1'), { nombre: 'Instituto Regional Federal (sec.)', actualizado: serverTimestamp() }), 'la dirección edita los datos de su escuela');
  await noDebe(updateDoc(doc(v.db, 'instituciones', '1'), { estado: 'suspendida', actualizado: serverTimestamp() }), 'la dirección no suspende su escuela');
  await noDebe(getDoc(doc(v.db, 'instituciones', '3')), 'no se leen instituciones ajenas');

  // ── Anónimo ──
  const anon = env.unauthenticatedContext().firestore();
  await noDebe(getDocs(collection(anon, 'registros')), 'anónimo no lee registros');
  await noDebe(getDoc(doc(anon, 'perfiles', 'doc')), 'anónimo no lee cuentas');

  // ── Cuenta inactiva ──
  await env.withSecurityRulesDisabled((c) => updateDoc(doc(c.firestore(), 'perfiles', 'doc'), { estado: 'inactivo' }));
  await recalcularAccesos();
  v = await cargar('doc');
  eq(v.ids('notas'), [], 'cuenta inactiva no ve nada');
  await noDebe(getDocs(query(collection(v.db, 'registros'), where('inst', '==', '1'), where('grupo', '==', 'institucional'), where('eliminado', '==', false))), 'cuenta inactiva no consulta');

  await env.cleanup();
  console.log(`\n${oks} ok, ${fallas} fallas`);
  if (fallas) { console.log('HAY FALLAS'); process.exit(1); }
  console.log('TODAS LAS PRUEBAS DE REGLAS PASARON');
})().catch((e) => { console.error(e); process.exit(1); });
