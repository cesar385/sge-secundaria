// ════════════════════════════════════════════════════════════════════════════
// SGE Secundaria — Cloud Functions (Firebase, plan Blaze)
//
// Equivalen a las Edge Functions y a los triggers de la versión Supabase:
//   adminUsuarios      altas, cambios, contraseñas y bajas de cuentas
//   loginLegado        pasa la contraseña del sistema anterior (SHA-256) a Firebase Auth
//   vincularHijo / desvincularFamiliar / codigoVinculo   vínculo familia ⇄ alumno
//   cerrarSesiones     cierra la sesión en todos los dispositivos
//   importarEstado     migración ÚNICA desde el backup del SGE anterior
//   alCambiarRegistro / alCambiarPerfil / alCambiarInstitucion
//                      recalculan acceso/{uid}, llevan la auditoría y completan
//                      las instituciones afectadas por cada licencia.
// ════════════════════════════════════════════════════════════════════════════
'use strict';
const crypto = require('crypto');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, FieldValue, Timestamp } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onDocumentWritten } = require('firebase-functions/v2/firestore');
const { setGlobalOptions, logger } = require('firebase-functions/v2');
const { GRUPO_DE, COLECCIONES, OBJETOS, ROLES, GESTION, num, entero, derivados, RID_OK, docId } = require('./lib/comun');
const { calcularAcceso, instsVinculadas } = require('./lib/acceso');

initializeApp();
const db = getFirestore();
const REGION = 'southamerica-east1';
setGlobalOptions({ region: REGION, maxInstances: 10 });

const DOMINIO = process.env.SGE_EMAIL_DOMINIO || 'sge.invalid';
const CLAVE_MIN = 10;
// Orígenes desde los que se aceptan llamadas (Firebase Hosting del proyecto).
const ORIGENES = [/\.web\.app$/, /\.firebaseapp\.com$/, /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/];
const OPC = { cors: ORIGENES, enforceAppCheck: false };
// La migración se hace desde el SGE anterior (GitHub Pages), donde están los datos.
const OPC_IMPORTAR = { cors: [...ORIGENES, 'https://cesar385.github.io'], timeoutSeconds: 540, memory: '512MiB' };

class Rechazo extends HttpsError {
  constructor(msg, code = 'permission-denied') { super(code, msg); }
}

// ── Utilidades ────────────────────────────────────────────────────────────
const sha256 = (t) => crypto.createHash('sha256').update(t, 'utf8').digest('hex');
function claveValida(c) {
  const s = String(c == null ? '' : c);
  return s.length >= CLAVE_MIN && s.length <= 128 && /[A-Za-zÁÉÍÓÚáéíóúñÑ]/.test(s) && /[0-9]/.test(s);
}
// Contraseña temporal legible (sin 0/O, 1/l/I) con letras y números garantizados.
function claveTemporal() {
  const L = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ', D = '23456789', T = L + D;
  const r = crypto.randomBytes(12);
  const c = Array.from(r, (n, i) => { const set = i === 0 ? L : i === 5 ? D : T; return set[n % set.length]; });
  return `${c.slice(0, 4).join('')}-${c.slice(4, 8).join('')}-${c.slice(8).join('')}`;
}
function elegirClave(c) {
  if (claveValida(c)) return { clave: String(c), temporal: null };
  const t = claveTemporal();
  return { clave: t, temporal: t };
}
function limpiarVinculos(v) {
  const o = v && typeof v === 'object' ? v : {};
  const r = {};
  for (const k of ['docenteId', 'preceptorId', 'alumnoId']) { const n = entero(o[k]); if (n !== null) r[k] = n; }
  if (Array.isArray(o.hijoIds)) r.hijoIds = [...new Set(o.hijoIds.map(entero).filter((n) => n !== null))];
  if (Array.isArray(o.instituciones)) {
    r.instituciones = o.instituciones
      .map((x) => ({ institucionId: entero(x && x.institucionId), docenteId: entero(x && x.docenteId) }))
      .filter((x) => x.institucionId !== null && x.docenteId !== null);
  }
  return r;
}
function limpiarDatos(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return {};
  const s = JSON.stringify(d);
  if (s.length > 50000) throw new Rechazo('Datos demasiado grandes', 'invalid-argument');
  const o = JSON.parse(s);
  for (const k of ['clave', 'claveHash', 'password', 'rol', 'estado']) delete o[k];
  return o;
}
const email = (usuario) => `${usuario}@${DOMINIO}`;

async function perfilPorLegacy(legacy) {
  const q = await db.collection('perfiles').where('legacy_id', '==', String(legacy)).limit(1).get();
  return q.empty ? null : Object.assign({ user_id: q.docs[0].id }, q.docs[0].data());
}
async function perfilDe(uid) {
  const s = await db.doc(`perfiles/${uid}`).get();
  return s.exists ? Object.assign({ user_id: uid }, s.data()) : null;
}
async function exigirSesion(req) {
  if (!req.auth) throw new Rechazo('Sesión inválida', 'unauthenticated');
  const yo = await perfilDe(req.auth.uid);
  if (!yo || yo.estado !== 'activo') throw new Rechazo('Cuenta inactiva', 'unauthenticated');
  return yo;
}
// Instituciones que la cuenta GESTIONA (sólo la que tiene a cargo, y activa).
async function institucionesDe(p) {
  const ids = new Set();
  if (p.institucion_id == null) return ids;
  const s = await db.doc(`instituciones/${Number(p.institucion_id)}`).get();
  if (s.exists && s.get('estado') === 'activa') ids.add(Number(p.institucion_id));
  return ids;
}
function exigirAlcance(yo, misInst, rol, inst) {
  if (yo.rol === 'admin') return;
  if (!GESTION.includes(yo.rol)) throw new Rechazo('No tenés permisos para gestionar cuentas');
  if (rol === 'admin' || rol === 'institucion') throw new Rechazo('Sólo el administrador gestiona ese tipo de cuenta');
  if (yo.rol === 'secretario' && rol === 'director') throw new Rechazo('Un/a secretario/a no gestiona cuentas de dirección');
  if (inst === null || inst === undefined || !misInst.has(Number(inst))) throw new Rechazo('La cuenta no pertenece a tu institución');
}
function vinculosPermitidos(yo, misInst, nuevos, viejos) {
  if (yo.rol === 'admin') return nuevos;
  const nuevasInst = (nuevos.instituciones || []).filter((x) => misInst.has(x.institucionId));
  const ajenas = (viejos.instituciones || []).filter((x) => !misInst.has(Number(x.institucionId)));
  return Object.assign({}, nuevos, { instituciones: [...ajenas, ...nuevasInst] });
}
async function cuantosIntentos(clave, minutos) {
  const desde = Timestamp.fromMillis(Date.now() - minutos * 60000);
  const q = await db.collection('privado_intentos').where('clave', '==', clave).where('fecha', '>', desde).count().get();
  return q.data().count;
}
const anotarIntento = (clave) => db.collection('privado_intentos').add({ clave, fecha: FieldValue.serverTimestamp() });

// ── Cuentas ───────────────────────────────────────────────────────────────
exports.adminUsuarios = onCall(OPC, async (req) => {
  const yo = await exigirSesion(req);
  const misInst = await institucionesDe(yo);
  const b = req.data || {};
  const accion = String(b.accion || '');

  if (accion === 'crear') {
    if (yo.rol !== 'admin' && !GESTION.includes(yo.rol)) throw new Rechazo('No tenés permisos para gestionar cuentas');
    const usuario = String(b.usuario || '').trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,60}$/.test(usuario)) throw new Rechazo('Usuario inválido: 3 a 60 letras, números, punto, guion', 'invalid-argument');
    const rol = String(b.rol || '');
    if (!ROLES.includes(rol)) throw new Rechazo('Rol inválido', 'invalid-argument');
    const inst = entero(b.institucion_id);
    exigirAlcance(yo, misInst, rol, inst);
    const legacy = String(b.legacy_id || '').trim();
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(legacy)) throw new Rechazo('Identificador inválido', 'invalid-argument');
    if (await perfilPorLegacy(legacy)) throw new Rechazo('Identificador repetido', 'already-exists');
    const { clave, temporal } = elegirClave(b.clave);
    const vinculos = vinculosPermitidos(yo, misInst, limpiarVinculos(b.vinculos), {});
    let nu;
    try {
      nu = await getAuth().createUser({ email: email(usuario), password: clave, emailVerified: true });
    } catch (e) {
      throw new Rechazo(/exists/i.test(e.code || '') ? 'Ese usuario ya existe' : 'No se pudo crear la cuenta', 'already-exists');
    }
    try {
      await db.doc(`perfiles/${nu.uid}`).create({
        legacy_id: legacy, usuario, rol, estado: b.estado === 'inactivo' ? 'inactivo' : 'activo',
        institucion_id: inst, vinculos, instsVinc: instsVinculadas({ vinculos }), datos: limpiarDatos(b.datos),
        debe_cambiar_clave: true, acepto_privacidad_at: null,
        actualizado: FieldValue.serverTimestamp(), por: req.auth.uid,
      });
    } catch (e) {
      await getAuth().deleteUser(nu.uid).catch(() => {});
      throw new Rechazo('No se pudo crear el perfil', 'internal');
    }
    return { ok: true, claveTemporal: temporal };
  }

  const obj = await perfilPorLegacy(b.legacy_id);
  if (!obj) throw new Rechazo('Cuenta no encontrada', 'not-found');
  const propia = obj.user_id === yo.user_id;
  if (!propia) exigirAlcance(yo, misInst, obj.rol, obj.institucion_id);

  if (accion === 'actualizar') {
    const c = b.cambios && typeof b.cambios === 'object' ? b.cambios : {};
    const upd = {};
    if ('datos' in c) upd.datos = limpiarDatos(c.datos);
    if (!propia || yo.rol === 'admin') {
      if ('rol' in c && c.rol !== obj.rol) {
        if (propia) throw new Rechazo('No podés cambiar tu propio rol');
        if (!ROLES.includes(c.rol)) throw new Rechazo('Rol inválido', 'invalid-argument');
        upd.rol = c.rol;
      }
      if ('estado' in c && c.estado !== obj.estado) {
        if (propia) throw new Rechazo('No podés desactivar tu propia cuenta');
        upd.estado = c.estado === 'inactivo' ? 'inactivo' : 'activo';
      }
      if ('institucion_id' in c) upd.institucion_id = entero(c.institucion_id);
    }
    if ('vinculos' in c && (!propia || yo.rol === 'admin' || GESTION.includes(yo.rol))) {
      upd.vinculos = vinculosPermitidos(yo, misInst, limpiarVinculos(c.vinculos), obj.vinculos || {});
      upd.instsVinc = instsVinculadas({ vinculos: upd.vinculos });
    }
    if (!propia) exigirAlcance(yo, misInst, String(upd.rol || obj.rol), 'institucion_id' in upd ? upd.institucion_id : obj.institucion_id);
    if (!Object.keys(upd).length) return { ok: true };
    await db.doc(`perfiles/${obj.user_id}`).update(Object.assign(upd, { actualizado: FieldValue.serverTimestamp(), por: req.auth.uid }));
    if (upd.estado === 'inactivo') await getAuth().revokeRefreshTokens(obj.user_id).catch(() => {});
    return { ok: true };
  }

  if (accion === 'clave') {
    if (propia) throw new Rechazo("Para tu propia contraseña usá 'Cambiar contraseña'", 'invalid-argument');
    const { clave, temporal } = elegirClave(b.clave);
    await getAuth().updateUser(obj.user_id, { password: clave });
    await db.doc(`privado_claves/${obj.usuario}`).delete().catch(() => {});
    await db.doc(`perfiles/${obj.user_id}`).update({ debe_cambiar_clave: true, actualizado: FieldValue.serverTimestamp(), por: req.auth.uid });
    return { ok: true, claveTemporal: temporal };
  }

  if (accion === 'eliminar') {
    if (propia) throw new Rechazo('No podés eliminar tu propia cuenta');
    await getAuth().deleteUser(obj.user_id).catch((e) => { if (e.code !== 'auth/user-not-found') throw e; });
    await db.doc(`perfiles/${obj.user_id}`).delete();
    await db.doc(`acceso/${obj.user_id}`).delete();
    return { ok: true };
  }
  throw new Rechazo('Acción desconocida', 'invalid-argument');
});

// Contraseñas de demostración publicadas en el código viejo: obligan a cambiarla.
const HASHES_DEMO = new Set([
  '240be518fabd2724ddb6f04eeb1da5967448d7e831c08c8fa822809f74c720a9',
  '9b8769a4a742959a2d0298c36fb70623f2dfacda8436237df08d8dfd5b37374c',
  'ee63c6506c68d4613b9553820393f22db66a1dbc9ba6dc5640df9fce741e6258',
]);

// Primera vez que alguien entra: si la contraseña coincide con el hash del
// sistema anterior, pasa a Firebase Auth y el hash viejo se borra.
// Máximo 5 intentos fallidos cada 15 minutos por usuario.
exports.loginLegado = onCall(OPC, async (req) => {
  const b = req.data || {};
  const usuario = String(b.usuario || '').trim().toLowerCase();
  const clave = String(b.clave || '');
  if (!/^[a-z0-9._-]{2,60}$/.test(usuario) || !clave || clave.length > 200) return { ok: false, error: 'credenciales' };
  const k = 'login:' + usuario;
  if (await cuantosIntentos(k, 15) >= 5) return { ok: false, error: 'bloqueado' };
  const hashes = [...new Set([sha256(clave), sha256(clave.trim())])];
  const leg = await db.doc(`privado_claves/${usuario}`).get();
  const q = await db.collection('perfiles').where('usuario', '==', usuario).where('estado', '==', 'activo').limit(1).get();
  const hash = leg.exists ? String(leg.get('hash')).toLowerCase() : null;
  if (!hash || q.empty || !hashes.includes(hash)) {
    await anotarIntento(k);
    return { ok: false, error: 'credenciales' };
  }
  const uid = q.docs[0].id;
  try {
    await getAuth().updateUser(uid, { password: clave });
  } catch (e) {
    return { ok: false, error: /password/i.test(e.code || '') ? 'clave_debil' : 'servidor' };
  }
  await leg.ref.delete();
  if (hashes.some((h) => HASHES_DEMO.has(h)) || clave.length < CLAVE_MIN) {
    await q.docs[0].ref.update({ debe_cambiar_clave: true, actualizado: FieldValue.serverTimestamp(), por: 'sistema' });
  }
  return { ok: true };
});

// Cierra la sesión en todos los dispositivos de la cuenta.
exports.cerrarSesiones = onCall(OPC, async (req) => {
  await exigirSesion(req);
  await getAuth().revokeRefreshTokens(req.auth.uid);
  return { ok: true };
});

// ── Vínculo familia ⇄ alumno ─────────────────────────────────────────────
const soloDigitos = (s) => String(s == null ? '' : s).replace(/\D/g, '');
exports.vincularHijo = onCall(OPC, async (req) => {
  const yo = await exigirSesion(req);
  if (yo.rol !== 'padre') throw new Rechazo('Sólo una cuenta de familia puede vincular alumnos');
  const k = 'vinculo:' + yo.user_id;
  if (await cuantosIntentos(k, 60) >= 5) throw new Rechazo('Demasiados intentos. Probá de nuevo en una hora.', 'resource-exhausted');
  const dni = soloDigitos((req.data || {}).dni);
  const codigo = String((req.data || {}).codigo || '').trim().toUpperCase();
  let al = null;
  if (dni && codigo.length >= 6) {
    let q = db.collection('registros').where('col', '==', 'alumnos').where('eliminado', '==', false);
    if (yo.institucion_id != null) q = q.where('inst', '==', String(yo.institucion_id));
    const s = await q.get();
    al = s.docs.map((d) => d.data()).find((r) => soloDigitos(r.datos.dni) === dni
      && String(r.datos.codigoVinculo || '').toUpperCase() === codigo) || null;
  }
  if (!al) { await anotarIntento(k); return { ok: false, error: 'DNI o código incorrectos' }; }
  const alumnoId = entero(al.rid);
  const ref = db.doc(`perfiles/${yo.user_id}`);
  await db.runTransaction(async (t) => {
    const p = (await t.get(ref)).data();
    const v = Object.assign({}, p.vinculos || {});
    v.hijoIds = [...new Set([...(v.hijoIds || []), alumnoId])];
    t.update(ref, { vinculos: v, institucion_id: p.institucion_id == null ? Number(al.inst) : p.institucion_id,
      actualizado: FieldValue.serverTimestamp(), por: yo.user_id });
  });
  return { ok: true, alumnoId, nombre: al.datos.nombre || '', institucionId: Number(al.inst) };
});

exports.desvincularFamiliar = onCall(OPC, async (req) => {
  const yo = await exigirSesion(req);
  const p = await perfilPorLegacy((req.data || {}).padre);
  const alumno = entero((req.data || {}).alumno);
  if (!p || p.rol !== 'padre') throw new Rechazo('Cuenta no encontrada');
  let permitido = p.user_id === yo.user_id
    || (yo.rol === 'alumno' && yo.institucion_id === p.institucion_id && entero((yo.vinculos || {}).alumnoId) === alumno);
  if (!permitido && p.institucion_id != null) {
    const a = (await db.doc(`acceso/${yo.user_id}`).get()).data() || {};
    permitido = a.admin === true || (a.gestion || []).includes(String(p.institucion_id));
  }
  if (!permitido) throw new Rechazo('No podés modificar este vínculo');
  const v = Object.assign({}, p.vinculos || {});
  v.hijoIds = (v.hijoIds || []).filter((x) => entero(x) !== alumno);
  await db.doc(`perfiles/${p.user_id}`).update({ vinculos: v, actualizado: FieldValue.serverTimestamp(), por: yo.user_id });
  return { ok: true };
});

exports.codigoVinculo = onCall(OPC, async (req) => {
  const yo = await exigirSesion(req);
  const alumnoId = num((yo.vinculos || {}).alumnoId);
  if (yo.rol !== 'alumno' || !alumnoId || yo.institucion_id == null) throw new Rechazo('Sólo disponible para cuentas de alumno');
  const ref = db.doc(`registros/${docId(String(yo.institucion_id), 'alumnos', alumnoId)}`);
  const s = await ref.get();
  if (!s.exists) throw new Rechazo('No se encontró el legajo del alumno', 'not-found');
  let cod = s.get('datos.codigoVinculo');
  if (!cod || (req.data || {}).nuevo) {
    const letras = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    cod = Array.from(crypto.randomBytes(8), (b) => letras[b % 32]).join('');
    await ref.update({ 'datos.codigoVinculo': cod, actualizado: FieldValue.serverTimestamp(), por: yo.user_id });
  }
  return { ok: true, codigo: cod };
});

// ── Importación única desde el SGE anterior ─────────────────────────────────
// Sólo funciona mientras exista privado/bootstrap con habilitado = true y
// "hasta" en el futuro. Ese documento lo crea el dueño del proyecto desde la
// consola de Firebase (nadie más tiene acceso), y la importación lo apaga al terminar.
async function exigirBootstrap() {
  const s = await db.doc('privado/bootstrap').get();
  const hasta = s.exists && s.get('hasta');
  if (!s.exists || s.get('habilitado') !== true || !hasta || hasta.toMillis() < Date.now()) {
    throw new Rechazo('La importación no está habilitada. Ver docs/MIGRACION-FIREBASE.md');
  }
}

function filaRegistro(inst, col, o, idx) {
  let rid = o && o.id !== undefined && o.id !== null ? String(o.id) : `imp${idx}`;
  if (!RID_OK.test(rid)) rid = 'imp' + sha256(rid).slice(0, 20);
  return Object.assign({ inst: String(inst), col, grupo: GRUPO_DE[col], rid, datos: o, eliminado: false },
    derivados(col, rid, o), { actualizado: FieldValue.serverTimestamp(), por: 'importacion' });
}

exports.importarEstado = onCall(OPC_IMPORTAR, async (req) => {
  await exigirBootstrap();
  const b = req.data || {};
  const informe = { instituciones: 0, registros: 0, cuentas: 0, omitidos: [] };

  if (b.paso === 'inicio') {
    const est = b.estado || {};
    if (!Array.isArray(est.USUARIOS) || !Array.isArray(est.INSTITUCIONES)) throw new Rechazo('El cuerpo no es un backup del SGE', 'invalid-argument');
    const hay = await db.collection('registros').limit(1).get();
    if (!hay.empty && b.reemplazar !== true) throw new Rechazo('La base ya tiene datos.', 'failed-precondition');

    for (const i of est.INSTITUCIONES) {
      const id = entero(i && i.id);
      if (id === null) { informe.omitidos.push(`institución sin id: ${i && i.nombre}`); continue; }
      const { usuario: _u, clave: _c, claveHash: _h, id: _i, nombre, cue, estado, ...resto } = i;
      await db.doc(`instituciones/${id}`).set({
        id, nombre: String(nombre || `Institución ${id}`), cue: cue == null ? null : String(cue),
        estado: estado === 'activa' || !estado ? 'activa' : String(estado), datos: resto,
        actualizado: FieldValue.serverTimestamp(), por: 'importacion',
      });
      informe.instituciones++;
    }

    const cuentas = [];
    for (const u of est.USUARIOS) {
      const usuario = String((u && u.usuario) || '').trim().toLowerCase();
      if (!/^[a-z0-9._-]{2,60}$/.test(usuario) || !ROLES.includes(u.rol) || u.rol === 'institucion') { informe.omitidos.push(`cuenta inválida: ${u && u.usuario}`); continue; }
      const hash = u.claveHash ? String(u.claveHash) : (u.clave ? sha256(String(u.clave)) : null);
      const { id, usuario: _u, rol, estado, institucionId, claveHash: _h, clave: _c,
        docenteId: _d, preceptorId: _p, alumnoId: _a, hijoIds: _hi, instituciones: _in, ...datos } = u;
      cuentas.push({ legacy: String(id), usuario, rol, estado: estado === 'inactivo' ? 'inactivo' : 'activo',
        inst: entero(institucionId), vinculos: limpiarVinculos(u), datos, hash });
    }
    for (const i of est.INSTITUCIONES) {
      if (!i || !i.usuario || entero(i.id) === null) continue;
      const hash = i.claveHash ? String(i.claveHash) : (i.clave ? sha256(String(i.clave)) : null);
      cuentas.push({ legacy: `inst_${i.id}`, usuario: String(i.usuario).trim().toLowerCase(), rol: 'institucion',
        estado: i.estado === 'activa' || !i.estado ? 'activo' : 'inactivo', inst: entero(i.id), vinculos: {}, datos: { nombre: i.nombre }, hash });
    }
    for (const c of cuentas) {
      if (await perfilPorLegacy(c.legacy)) { informe.omitidos.push(`ya existía: ${c.usuario}`); continue; }
      let nu;
      try {
        nu = await getAuth().createUser({ email: email(c.usuario), password: crypto.randomBytes(24).toString('base64'), emailVerified: true });
      } catch (e) { informe.omitidos.push(`cuenta ${c.usuario}: ${e.code || e.message}`); continue; }
      await db.doc(`perfiles/${nu.uid}`).set({
        legacy_id: c.legacy, usuario: c.usuario, rol: c.rol, estado: c.estado, institucion_id: c.inst,
        vinculos: c.vinculos, instsVinc: instsVinculadas({ vinculos: c.vinculos }), datos: limpiarDatos(c.datos),
        debe_cambiar_clave: false, acepto_privacidad_at: null,
        actualizado: FieldValue.serverTimestamp(), por: 'importacion',
      });
      if (c.hash) await db.doc(`privado_claves/${c.usuario}`).set({ hash: c.hash.toLowerCase() });
      informe.cuentas++;
    }
    return { ok: true, informe };
  }

  if (b.paso === 'registros') {
    const inst = entero(b.inst);
    if (inst === null || !b.datos || typeof b.datos !== 'object') throw new Rechazo('Lote inválido', 'invalid-argument');
    const filas = [];
    for (const [col, valor] of Object.entries(b.datos)) {
      if (!GRUPO_DE[col]) { informe.omitidos.push(`colección desconocida: ${col}`); continue; }
      if (OBJETOS.includes(col)) {
        if (valor && typeof valor === 'object' && !Array.isArray(valor)) filas.push(filaRegistro(inst, col, Object.assign({}, valor, { id: 'cfg' }), 0));
        continue;
      }
      if (!Array.isArray(valor)) continue;
      valor.forEach((o, idx) => { if (o && typeof o === 'object') filas.push(filaRegistro(inst, col, o, idx)); });
    }
    for (let i = 0; i < filas.length; i += 400) {
      const lote = db.batch();
      filas.slice(i, i + 400).forEach((f) => lote.set(db.doc(`registros/${docId(f.inst, f.col, f.rid)}`), f));
      await lote.commit();
    }
    informe.registros = filas.length;
    return { ok: true, informe };
  }

  if (b.paso === 'fin') {
    const perf = await db.collection('perfiles').get();
    for (const d of perf.docs) await recalcularUsuario(d.id);
    const lic = await db.collection('registros').where('col', '==', 'licencias').get();
    for (const d of lic.docs) await completarPlazaInsts(d.ref, d.data());
    await db.doc('privado/bootstrap').set({ habilitado: false, importadoEn: FieldValue.serverTimestamp() }, { merge: true });
    return { ok: true, informe: { cuentasRecalculadas: perf.size, licencias: lic.size } };
  }
  throw new Rechazo('Paso desconocido', 'invalid-argument');
});

// ── Acceso de cada cuenta (acceso/{uid}) ────────────────────────────────────
async function datosInst(inst) {
  const leer = async (col) => (await db.collection('registros').where('inst', '==', inst).where('col', '==', col)
    .where('eliminado', '==', false).get()).docs.map((d) => d.get('datos'));
  const [designaciones, docentes, alumnos] = await Promise.all([leer('designaciones'), leer('docentes'), leer('alumnos')]);
  return { designaciones, docentes, alumnos };
}
async function recalcularUsuario(uid, cache) {
  cache = cache || {};
  const perfil = (await db.doc(`perfiles/${uid}`).get()).data() || null;
  const ids = perfil ? [perfil.institucion_id, ...instsVinculadas(perfil)].map(num).filter(Boolean) : [];
  const estado = {};
  await Promise.all([...new Set(ids)].map(async (i) => {
    const s = await db.doc(`instituciones/${i}`).get();
    estado[i] = s.exists ? s.get('estado') : null;
  }));
  // Primero sin datos: sólo se leen los registros de las escuelas donde actúa como docente.
  const previo = calcularAcceso(perfil, estado, () => ({}));
  for (const i of previo.docente) if (!cache[i]) cache[i] = await datosInst(i);
  const a = calcularAcceso(perfil, estado, (i) => cache[i]);
  const ref = db.doc(`acceso/${uid}`);
  const viejo = (await ref.get()).data();
  const { actualizado: _x, ...viejoSin } = viejo || {};
  if (viejo && JSON.stringify(ordenar(viejoSin)) === JSON.stringify(ordenar(a))) return;
  await ref.set(Object.assign(a, { actualizado: FieldValue.serverTimestamp() }));
}
function ordenar(o) {
  if (Array.isArray(o)) return o.map(ordenar);
  if (o && typeof o === 'object') return Object.keys(o).sort().reduce((r, k) => { r[k] = ordenar(o[k]); return r; }, {});
  return o;
}
// Cuentas que actúan en una institución (para recalcular cuando cambian sus datos).
async function cuentasDeInst(inst, soloDocentes) {
  const [a, b] = await Promise.all([
    db.collection('perfiles').where('institucion_id', '==', Number(inst)).get(),
    db.collection('perfiles').where('instsVinc', 'array-contains', String(inst)).get(),
  ]);
  const uids = new Set();
  a.docs.forEach((d) => { if (!soloDocentes || d.get('rol') === 'docente') uids.add(d.id); });
  b.docs.forEach((d) => uids.add(d.id));
  return [...uids];
}

// Instituciones de las plazas asociadas a una licencia (para que esa dirección la vea).
async function completarPlazaInsts(ref, r) {
  const ids = Array.isArray(r.datos && r.datos.plazaIds) ? r.datos.plazaIds.map(String).filter((x) => RID_OK.test(x)) : [];
  const insts = new Set();
  for (let i = 0; i < ids.length; i += 30) {
    const s = await db.collection('registros').where('col', '==', 'plazas').where('rid', 'in', ids.slice(i, i + 30)).get();
    s.docs.forEach((d) => { if (!d.get('eliminado')) insts.add(d.get('inst')); });
  }
  insts.delete(r.inst);
  const nuevo = [...insts].sort();
  const viejo = Array.isArray(r.plazaInsts) ? [...r.plazaInsts].sort() : [];
  if (JSON.stringify(nuevo) !== JSON.stringify(viejo)) await ref.update({ plazaInsts: nuevo });
}

// ── Auditoría (Ley 25.326 art. 9): sólo los NOMBRES de los campos cambiados ──
function camposCambiados(a, b) {
  a = a || {}; b = b || {};
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).sort();
}
async function auditar(tabla, antes, despues, extra) {
  const fila = despues || antes;
  if (fila && fila.por === 'importacion') return;
  let accion = !antes ? 'INSERT' : !despues ? 'DELETE' : 'UPDATE';
  let campos = null;
  if (accion === 'UPDATE') {
    campos = tabla === 'registros' ? camposCambiados(antes.datos, despues.datos)
      : camposCambiados(antes, despues).filter((k) => !['actualizado', 'por', 'instsVinc'].includes(k));
    if (tabla === 'registros' && despues.eliminado && !antes.eliminado) accion = 'BAJA';
    if (!campos.length && accion === 'UPDATE') return;
  }
  const uid = despues && despues.por && !['sistema', 'importacion'].includes(despues.por) ? despues.por : null;
  let usuario = null;
  if (uid) { const p = await db.doc(`perfiles/${uid}`).get(); usuario = p.exists ? p.get('usuario') : null; }
  await db.collection('auditoria').add(Object.assign({
    fecha: FieldValue.serverTimestamp(), uid, usuario, accion, tabla, campos,
  }, extra));
}

const RELEVANTE = { designaciones: ['docenteId', 'curso', 'estado'], docentes: ['cursos'], alumnos: ['curso'] };
exports.alCambiarRegistro = onDocumentWritten({ document: 'registros/{id}', retry: false }, async (ev) => {
  const antes = ev.data.before.exists ? ev.data.before.data() : null;
  const despues = ev.data.after.exists ? ev.data.after.data() : null;
  const r = despues || antes;
  // Cambio hecho sólo por el servidor (plazaInsts): no es un cambio de datos.
  const soloServidor = antes && despues && antes.actualizado && despues.actualizado
    && antes.actualizado.isEqual(despues.actualizado);
  if (!soloServidor) {
    await auditar('registros', antes, despues, { inst: r.inst, col: r.col, rid: r.rid });
  }
  if (r.por === 'importacion' || soloServidor) return;

  if (r.col === 'licencias' && despues) await completarPlazaInsts(ev.data.after.ref, despues);
  if (r.col === 'plazas') {
    const s = await db.collection('registros').where('col', '==', 'licencias').where('datos.plazaIds', 'array-contains', r.rid).get();
    for (const d of s.docs) await completarPlazaInsts(d.ref, d.data());
  }
  const campos = RELEVANTE[r.col];
  if (campos) {
    const cambio = !antes || !despues || antes.eliminado !== despues.eliminado
      || campos.some((k) => JSON.stringify((antes.datos || {})[k]) !== JSON.stringify((despues.datos || {})[k]));
    if (cambio) {
      const cache = {};
      for (const uid of await cuentasDeInst(r.inst, true)) await recalcularUsuario(uid, cache);
    }
  }
});

exports.alCambiarPerfil = onDocumentWritten({ document: 'perfiles/{uid}', retry: false }, async (ev) => {
  const antes = ev.data.before.exists ? ev.data.before.data() : null;
  const despues = ev.data.after.exists ? ev.data.after.data() : null;
  await auditar('perfiles', antes, despues, { inst: num((despues || antes).institucion_id), rid: (despues || antes).legacy_id });
  if (despues) {
    const iv = instsVinculadas(despues);
    if (JSON.stringify(iv) !== JSON.stringify(despues.instsVinc || [])) {
      await ev.data.after.ref.update({ instsVinc: iv });
      return; // el cambio vuelve a disparar esta función, que recalcula
    }
  }
  if (despues && despues.por === 'importacion') return;
  if (!despues) { await db.doc(`acceso/${ev.params.uid}`).delete(); return; }
  await recalcularUsuario(ev.params.uid);
});

exports.alCambiarInstitucion = onDocumentWritten({ document: 'instituciones/{id}', retry: false }, async (ev) => {
  const antes = ev.data.before.exists ? ev.data.before.data() : null;
  const despues = ev.data.after.exists ? ev.data.after.data() : null;
  await auditar('instituciones', antes, despues, { inst: ev.params.id });
  if ((despues && despues.por === 'importacion') || (antes && despues && antes.estado === despues.estado)) return;
  const cache = {};
  for (const uid of await cuentasDeInst(ev.params.id, false)) await recalcularUsuario(uid, cache);
});
