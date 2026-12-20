// ════════════════════════════════════════════════════════════════════════════
// SGE Secundaria — capa segura con Firebase (Auth + Firestore + Cloud Functions)
//
// Reemplaza la sincronización con Google Sheets y el guardado en localStorage:
//   • Login con Firebase Authentication (las contraseñas nunca se guardan en el navegador).
//   • Cada cuenta descarga SÓLO lo que las reglas de Firestore le permiten ver
//     (el plan de consultas sale de acceso/{uid}, ver js/sge-fb-plan.js).
//   • Los cambios se suben registro por registro; Firestore rechaza lo que el
//     rol no puede modificar (aunque alguien manipule el navegador).
//   • Los cambios hechos en otros dispositivos llegan en tiempo real.
//   • No queda ninguna copia de los datos en el navegador al cerrar sesión.
//   • Cierre de sesión por inactividad, aceptación de la política de privacidad,
//     descarga de "mis datos" y cierre de sesión en todos los dispositivos.
// Se carga DESPUÉS del código principal y reemplaza algunas de sus funciones.
// ════════════════════════════════════════════════════════════════════════════
(function () {
  'use strict';
  const CFG = window.SGE_CONFIG || {};
  if (!window.SGE_FIREBASE_ACTIVO) return;
  if (!window.firebase || !window.firebase.firestore || !window.SGE_FB_PLAN) {
    console.error('SGE: falta la librería de Firebase (vendor/firebase-*) o js/sge-fb-plan.js');
    return;
  }
  const fb = window.firebase;
  const app = fb.initializeApp(CFG.firebase);
  const auth = app.auth();
  const db = app.firestore();
  const fns = app.functions(CFG.firebaseRegion || 'southamerica-east1');
  if (CFG.firebaseEmuladores) {
    auth.useEmulator('http://127.0.0.1:9099');
    db.useEmulator('127.0.0.1', 8080);
    fns.useEmulator('127.0.0.1', 5001);
  }
  const FV = fb.firestore.FieldValue;
  const PLAN = window.SGE_FB_PLAN;
  window.sgeFb = { app, auth, db, fns };

  const DOMINIO = CFG.emailDominio || 'sge.invalid';
  const CLAVE_MIN = 10;
  // Tienen que coincidir con functions/lib/comun.js y firestore.rules (lo verifica pruebas/firebase/cliente.test.js).
  const GRUPOS = {
    agente: ['docentes', 'preceptores', 'designaciones', 'licencias', 'notificaciones', 'reintegros',
      'conceptosPeriodo', 'traslados', 'permutas', 'bajasTramite', 'certificacionesMedicas',
      'antecedentesAgente', 'liquidaciones', 'liqExcluidas', 'credenciales', 'competenciasExtra',
      'puntajesCap', 'solicitudesPlaza'],
    alumno: ['alumnos', 'notas', 'asistencias', 'asistenciasMateria', 'justificaciones',
      'movimientosAlumnos', 'pases', 'materiasAdeudadas', 'serviciosAlumno', 'preinscripciones',
      'calificacionesAdultos', 'solicitudesCambio'],
    institucional: ['cursos', 'plazas', 'comunicados', 'diasClase', 'cierreNotas', 'configBoletin'],
    gestion: ['auditoriaAlumnos', 'liquidacionCfg'],
  };
  const GRUPO_DE = {};
  Object.keys(GRUPOS).forEach((g) => GRUPOS[g].forEach((c) => { GRUPO_DE[c] = g; }));
  const COLECCIONES = Object.keys(GRUPO_DE);
  const OBJETOS = ['liquidacionCfg']; // en la aplicación son un objeto, no una lista
  const PROTEGIDOS = ['cargo', 'horas', 'estado', 'rolInstitucional', 'materia', 'fechaIngreso',
    'escalafon', 'cursos', 'antiguedad', 'otrasInstituciones', 'cbu'];
  const RID_OK = /^[A-Za-z0-9_.:-]{1,100}$/;
  const VINCULOS = ['docenteId', 'preceptorId', 'alumnoId', 'hijoIds', 'instituciones'];
  const NO_DATOS = ['id', 'usuario', 'rol', 'estado', 'institucionId', 'claveHash', 'clave', ...VINCULOS];

  function num(v) {
    if (typeof v === 'number') return Number.isSafeInteger(v) ? String(v) : null;
    if (typeof v === 'string' && /^-?[0-9]{1,15}$/.test(v)) return v;
    return null;
  }
  function derivados(col, rid, d) {
    d = d || {};
    let doc, prec;
    if (col === 'docentes') doc = num(rid);
    else if (col === 'liquidaciones') doc = d.sujetoTipo === 'docente' ? num(d.sujetoId) : null;
    else if (col === 'credenciales') doc = d.campo === 'docenteId' ? num(d.personaId) : null;
    else doc = num(d.docenteId);
    if (col === 'preceptores') prec = num(rid);
    else if (col === 'liquidaciones') prec = d.sujetoTipo === 'preceptor' ? num(d.sujetoId) : null;
    else if (col === 'credenciales') prec = d.campo === 'preceptorId' ? num(d.personaId) : null;
    else prec = num(d.preceptorId);
    const alu = col === 'alumnos' ? num(rid) : num(d.alumnoId);
    return { doc: doc == null ? null : doc, prec: prec == null ? null : prec, alu: alu == null ? null : alu };
  }
  const docId = (inst, col, rid) => `${inst}__${col}__${rid}`;
  window.sgeFbInterno = { GRUPO_DE, COLECCIONES, OBJETOS, num, derivados, docId };

  // Estado de la sincronización (sólo en memoria)
  let perfilYo = null, accesoYo = null, accesoJson = '';
  let baseReg = new Map();      // "inst|col|id" → JSON del registro tal como está en el servidor
  let crudo = new Map();        // "inst|col|id" → datos exactamente como los guarda Firestore (sin normalizar)
  let baseUsr = new Map();      // legacy_id → JSON de la proyección del perfil
  let baseInst = new Map();     // id → JSON de la institución
  let uidDeLegacy = new Map();  // legacy_id → uid de Firebase
  const rechazados = new Set(); // cambios que el servidor no aceptó (no se reintentan)
  const clavesPendientes = new WeakMap();
  let sincronizando = false, otraVuelta = false, temporizador = null;
  let sesionActiva = false, recargaPendiente = false;
  let escuchas = [];            // funciones para cortar los listeners

  // Arranque: sin datos de demostración en memoria y sin restos del sistema viejo.
  USUARIOS.length = 0;
  INSTITUCIONES.length = 0;
  INST_DATA = {};
  DB = createEmptyInstData();

  const clave = (inst, col, id) => `${inst}|${col}|${id}`;
  const idApp = (legacy) => (/^-?\d{1,15}$/.test(legacy) ? Number(legacy) : legacy);
  const aviso = (msg, color) => { try { showToast(msg, color || '#991b1b'); } catch (e) { console.warn(msg); } };
  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const esGestion = (inst) => !!(accesoYo && (accesoYo.admin || (accesoYo.gestion || []).includes(String(inst))));

  function purgarDatosLocalesViejos() {
    try {
      Object.keys(localStorage).forEach((k) => {
        if (/^sge_(secundaria_estado|backup|sesion|dispositivo|sheets|secundaria_sheets)/.test(k)) localStorage.removeItem(k);
      });
    } catch (e) { /* sin acceso a localStorage */ }
  }

  async function llamar(nombre, datos) {
    try { return (await fns.httpsCallable(nombre)(datos || {})).data || { ok: true }; }
    catch (e) { return { ok: false, codigo: e.code, error: e.message || 'Error del servidor' }; }
  }

  // ── Proyecciones entre la aplicación y Firestore ─────────────────────────
  function usuarioDesdePerfil(p) {
    const u = Object.assign({}, p.datos || {});
    u.id = idApp(p.legacy_id);
    u.usuario = p.usuario;
    u.rol = p.rol;
    u.estado = p.estado;
    u.institucionId = p.institucion_id;
    VINCULOS.forEach((k) => { if (p.vinculos && p.vinculos[k] !== undefined) u[k] = p.vinculos[k]; });
    if (!u.nombre) u.nombre = p.usuario;
    return u;
  }
  function proyeccion(u) {
    const datos = {}, vinculos = {};
    Object.keys(u).forEach((k) => {
      if (VINCULOS.includes(k)) { if (u[k] !== undefined && u[k] !== null) vinculos[k] = u[k]; }
      else if (!NO_DATOS.includes(k)) datos[k] = u[k];
    });
    return { usuario: String(u.usuario || '').toLowerCase(), rol: u.rol, estado: u.estado === 'inactivo' ? 'inactivo' : 'activo',
      institucion_id: u.institucionId == null ? null : Number(u.institucionId), vinculos, datos };
  }
  function institucionDesdeDoc(i) {
    return Object.assign({}, i.datos || {}, { id: Number(i.id), nombre: i.nombre, cue: i.cue, estado: i.estado });
  }
  function proyeccionInst(i) {
    const { id, nombre, cue, estado, usuario, clave: _c, claveHash, ...datos } = i;
    return { id: Number(id), nombre: nombre || '', cue: cue == null ? null : String(cue), estado: estado || 'activa', datos: JSON.parse(JSON.stringify(datos)) };
  }
  const ordenId = (a, b) => {
    const na = Number(a.id), nb = Number(b.id);
    if (!isNaN(na) && !isNaN(nb)) return na - nb;
    return String(a.id).localeCompare(String(b.id));
  };
  // Sólo datos que Firestore acepta (sin undefined ni funciones), igual que JSON.
  const limpio = (o) => JSON.parse(JSON.stringify(o));

  function aplicarRegistro(r) {
    const d = INST_DATA[r.inst] || (INST_DATA[r.inst] = createEmptyInstData());
    if (OBJETOS.includes(r.col)) { d[r.col] = sgeSanearProfundo(r.datos || {}); return; }
    const lista = d[r.col] || (d[r.col] = []);
    const idx = lista.findIndex((o) => o && String(o.id) === String(r.rid));
    const nuevo = sgeSanearProfundo(Object.assign({}, r.datos));
    if (idx >= 0) lista[idx] = nuevo; else lista.push(nuevo);
  }
  function quitarRegistro(inst, col, rid) {
    const d = INST_DATA[inst];
    if (!d) return;
    if (OBJETOS.includes(col)) { delete d[col]; return; }
    const lista = d[col] || [];
    const idx = lista.findIndex((o) => o && String(o.id) === String(rid));
    if (idx >= 0) lista.splice(idx, 1);
  }
  function jsonLocal(inst, col, rid) {
    const d = INST_DATA[inst];
    if (!d) return undefined;
    if (OBJETOS.includes(col)) return d[col] ? JSON.stringify(d[col]) : undefined;
    const o = (d[col] || []).find((x) => x && String(x.id) === String(rid));
    return o ? JSON.stringify(o) : undefined;
  }

  // ── Carga inicial y cambios en tiempo real ───────────────────────────────
  function aConsulta(p) {
    let q = db.collection(p.col);
    p.where.forEach((w) => { q = q.where(w[0], w[1], w[2]); });
    return q;
  }
  function cortarEscuchas() { escuchas.forEach((f) => { try { f(); } catch (e) {} }); escuchas = []; }

  // Abre un listener por consulta. La primera respuesta de cada uno es la carga
  // inicial; después llegan sólo los cambios.
  function escuchar(consultas, alPrimero, alCambio) {
    return Promise.all(consultas.map((p, i) => new Promise((res, rej) => {
      let primero = true;
      const f = aConsulta(p).onSnapshot((snap) => {
        if (primero) { primero = false; alPrimero(i, snap); res(); return; }
        alCambio(i, snap);
      }, (err) => {
        if (primero) { primero = false; rej(err); return; }
        console.warn('SGE: se cortó la conexión de una consulta', err);
        programarRecarga();
      });
      escuchas.push(f);
    })));
  }

  async function leerAcceso(uid) {
    for (let i = 0; i < 20; i++) {
      const s = await db.doc(`acceso/${uid}`).get();
      if (s.exists && s.get('activo') === true) return s.data();
      await new Promise((r) => setTimeout(r, 500)); // el servidor lo está calculando
    }
    return null;
  }

  async function cargarDesdeServidor() {
    cortarEscuchas();
    const uid = auth.currentUser.uid;
    accesoYo = await leerAcceso(uid);
    if (!accesoYo) throw new Error('sin-acceso');
    accesoJson = JSON.stringify(accesoYo);

    // Instituciones
    let insts;
    if (accesoYo.admin) insts = (await db.collection('instituciones').get()).docs.map((d) => d.data());
    else insts = (await Promise.all((accesoYo.todas || []).map((id) => db.doc(`instituciones/${id}`).get())))
      .filter((s) => s.exists).map((s) => s.data());

    // Registros (con listeners)
    const visto = new Map(); // id de documento → Set(índice de consulta)
    const filas = new Map();
    await escuchar(PLAN.planRegistros(accesoYo), (i, snap) => {
      snap.docs.forEach((d) => { (visto.get(d.id) || visto.set(d.id, new Set()).get(d.id)).add(i); filas.set(d.id, d.data()); });
    }, (i, snap) => cambiosRegistros(i, snap, visto));

    // Cuentas (propia + las que la cuenta gestiona)
    const perfiles = new Map();
    const propio = await db.doc(`perfiles/${uid}`).get();
    perfiles.set(uid, propio.data());
    await escuchar(PLAN.planPerfiles(accesoYo), (i, snap) => {
      snap.docs.forEach((d) => perfiles.set(d.id, d.data()));
    }, (i, snap) => cambiosPerfiles(snap));
    escuchas.push(db.doc(`perfiles/${uid}`).onSnapshot((s) => {
      if (!sesionActiva || s.metadata.hasPendingWrites) return;
      if (!s.exists || s.get('estado') !== 'activo') window.doLogout('⊘ Tu cuenta fue desactivada. Contactá a la dirección.');
      else cambiosPerfiles({ docChanges: () => [{ type: 'modified', doc: s }] });
    }, () => {}));
    // Si cambia lo que la cuenta puede ver (nueva designación, vínculo, etc.) se vuelve a cargar.
    escuchas.push(db.doc(`acceso/${uid}`).onSnapshot((s) => {
      if (!sesionActiva || !s.exists) return;
      const j = JSON.stringify(s.data());
      if (j !== accesoJson) programarRecarga();
    }, () => {}));

    INSTITUCIONES.length = 0;
    insts.forEach((i) => INSTITUCIONES.push(institucionDesdeDoc(i)));
    uidDeLegacy = new Map();
    const lista = [...perfiles.entries()].filter(([, p]) => p);
    lista.forEach(([id, p]) => uidDeLegacy.set(String(p.legacy_id), id));
    lista.filter(([, p]) => p.rol === 'institucion' && p.institucion_id != null).forEach(([, p]) => {
      const i = INSTITUCIONES.find((x) => x.id === Number(p.institucion_id));
      if (i) i.usuario = p.usuario;
    });
    USUARIOS_INST.clear();
    lista.filter(([, p]) => p.rol === 'institucion').forEach(([, p]) => USUARIOS_INST.add(String(p.institucion_id)));
    USUARIOS.length = 0;
    lista.filter(([, p]) => p.rol !== 'institucion').forEach(([, p]) => USUARIOS.push(usuarioDesdePerfil(p)));

    INST_DATA = {};
    INSTITUCIONES.forEach((i) => { INST_DATA[i.id] = createEmptyInstData(); });
    crudo = new Map();
    filas.forEach((r) => { aplicarRegistro(r); crudo.set(clave(r.inst, r.col, OBJETOS.includes(r.col) ? 'cfg' : r.rid), r.datos); });
    Object.values(INST_DATA).forEach((d) => COLECCIONES.forEach((c) => { if (Array.isArray(d[c])) d[c].sort(ordenId); }));

    try { sgeSanearProfundo(USUARIOS); sgeSanearProfundo(INSTITUCIONES); } catch (e) {}
    try { normalizarTodosLosDocentes(); } catch (e) {}
    try { asegurarNroExpDesignacionesTodas(); } catch (e) {}
    try { sgeSanearEstado(); } catch (e) {}
    tomarFoto();
    return propio.data();
  }

  // Foto de "lo que hay en el servidor" para saber después qué cambió.
  function tomarFoto() {
    baseReg = new Map();
    Object.keys(INST_DATA).forEach((inst) => COLECCIONES.forEach((col) => {
      const v = INST_DATA[inst][col];
      if (OBJETOS.includes(col)) { if (v && typeof v === 'object') baseReg.set(clave(inst, col, 'cfg'), JSON.stringify(v)); return; }
      (v || []).forEach((o) => { if (o && o.id != null) baseReg.set(clave(inst, col, o.id), JSON.stringify(o)); });
    }));
    baseUsr = new Map(USUARIOS.map((u) => [String(u.id), JSON.stringify(proyeccion(u))]));
    baseInst = new Map(INSTITUCIONES.map((i) => [String(i.id), JSON.stringify(proyeccionInst(i))]));
  }

  function editando() {
    const a = document.activeElement;
    if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return true;
    const mc = document.querySelector('.main-content');
    return !!(mc && mc.querySelector('.form-actions')) || !!document.getElementById('sge-cambio-clave');
  }
  let refresco = null;
  function refrescarPantalla() {
    clearTimeout(refresco);
    refresco = setTimeout(() => {
      if (!currentUser || editando()) { refresco = null; if (currentUser) refrescarPantallaLuego(); return; }
      if (currentInstitucionId != null && INST_DATA[currentInstitucionId]) DB = INST_DATA[currentInstitucionId];
      try { navigate(currentSection); } catch (e) {}
    }, 400);
  }
  function refrescarPantallaLuego() { setTimeout(refrescarPantalla, 3000); }

  function cambiosRegistros(i, snap, visto) {
    let hubo = false;
    snap.docChanges().forEach((ch) => {
      if (ch.doc.metadata.hasPendingWrites) return; // es un cambio propio todavía sin confirmar
      const r = ch.doc.data();
      const k = clave(r.inst, r.col, OBJETOS.includes(r.col) ? 'cfg' : r.rid);
      const local = jsonLocal(r.inst, r.col, OBJETOS.includes(r.col) ? 'cfg' : r.rid);
      const pendiente = local !== undefined && local !== baseReg.get(k);
      if (ch.type === 'removed') {
        const s = visto.get(ch.doc.id);
        if (s) { s.delete(i); if (s.size) return; visto.delete(ch.doc.id); }
        if (pendiente) return;
        quitarRegistro(r.inst, r.col, r.rid); baseReg.delete(k); crudo.delete(k); hubo = true;
        return;
      }
      (visto.get(ch.doc.id) || visto.set(ch.doc.id, new Set()).get(ch.doc.id)).add(i);
      if (pendiente) return; // hay cambios locales sin subir: ganan los locales
      crudo.set(k, r.datos);
      const j = JSON.stringify(OBJETOS.includes(r.col) ? r.datos : sgeSanearProfundo(Object.assign({}, r.datos)));
      if (j === local) { baseReg.set(k, j); return; }
      aplicarRegistro(r);
      baseReg.set(k, jsonLocal(r.inst, r.col, OBJETOS.includes(r.col) ? 'cfg' : r.rid));
      hubo = true;
    });
    marcarEstado(true);
    if (hubo) refrescarPantalla();
  }

  function cambiosPerfiles(snap) {
    let hubo = false;
    snap.docChanges().forEach((ch) => {
      if (ch.doc.metadata && ch.doc.metadata.hasPendingWrites) return;
      const p = ch.doc.data();
      if (!p || ch.type === 'removed') return;
      uidDeLegacy.set(String(p.legacy_id), ch.doc.id);
      if (p.rol === 'institucion') return;
      const id = String(p.legacy_id), nuevo = usuarioDesdePerfil(p);
      const idx = USUARIOS.findIndex((u) => String(u.id) === id);
      if (idx >= 0 && JSON.stringify(proyeccion(USUARIOS[idx])) !== baseUsr.get(id)) return; // cambios locales pendientes
      if (idx >= 0 && JSON.stringify(proyeccion(USUARIOS[idx])) === JSON.stringify(proyeccion(nuevo))) return;
      if (idx >= 0) Object.assign(USUARIOS[idx], nuevo); else USUARIOS.push(nuevo);
      baseUsr.set(id, JSON.stringify(proyeccion(idx >= 0 ? USUARIOS[idx] : nuevo)));
      hubo = true;
    });
    if (hubo) refrescarPantalla();
  }

  // Cambió lo que la cuenta puede ver: se recarga todo cuando no haya cambios por subir.
  function programarRecarga() {
    if (recargaPendiente || !sesionActiva) return;
    recargaPendiente = true;
    const intentar = async () => {
      if (!sesionActiva) { recargaPendiente = false; return; }
      if (sincronizando || temporizador || editando() || hayCambiosLocales()) { setTimeout(intentar, 3000); return; }
      try {
        await cargarDesdeServidor();
        const yo = USUARIOS.find((x) => String(x.id) === String(perfilYo.legacy_id));
        if (yo && currentUser && currentUser.rol !== 'institucion') { currentUser = yo; if (_sgeCuentaActual) _sgeCuentaActual.cuenta = yo; }
        refrescarPantalla();
      } catch (e) { console.warn('SGE: no se pudo recargar', e); }
      recargaPendiente = false;
    };
    setTimeout(intentar, 800);
  }

  // ── Subida de cambios ─────────────────────────────────────────────────────
  function programarSync(demora) {
    if (!sesionActiva) return;
    clearTimeout(temporizador);
    temporizador = setTimeout(() => { temporizador = null; sincronizar(); }, demora == null ? 1200 : demora);
  }

  async function sincronizar() {
    if (!sesionActiva) return;
    if (sincronizando) { otraVuelta = true; return; }
    sincronizando = true;
    try {
      try { asegurarNroExpDesignacionesTodas(); } catch (e) {}
      try { sgeSanearEstado(); } catch (e) {}
      await subirRegistros();
      await subirInstituciones();
      await subirUsuarios();
      marcarEstado(true);
    } catch (e) {
      console.warn('SGE: no se pudo sincronizar', e);
      marcarEstado(false);
      setTimeout(() => programarSync(), 15000);
    } finally {
      sincronizando = false;
      if (otraVuelta) { otraVuelta = false; programarSync(300); }
    }
  }

  // Recorre los datos en memoria y devuelve los que difieren de la foto del servidor.
  function calcularCambios() {
    const actuales = new Map();
    const cambios = [];
    Object.keys(INST_DATA).forEach((inst) => {
      const d = INST_DATA[inst];
      if (!d || !num(inst)) return;
      COLECCIONES.forEach((col) => {
        const v = d[col];
        const items = OBJETOS.includes(col)
          ? (v && typeof v === 'object' && !Array.isArray(v) ? [['cfg', v]] : [])
          : (Array.isArray(v) ? v : []).filter((o) => o && typeof o === 'object').map((o) => { if (o.id == null) o.id = uid(); return [String(o.id), o]; });
        items.forEach(([rid, o]) => {
          const k = clave(inst, col, rid);
          const j = JSON.stringify(o);
          actuales.set(k, j);
          if (baseReg.get(k) === j || rechazados.has(k + '\u0000' + j)) return;
          if (!RID_OK.test(rid)) { rechazados.add(k + '\u0000' + j); console.warn('SGE: identificador no válido', k); return; }
          const datos = limpio(o);
          // Legajo propio: los campos que sólo cambia la dirección (cargo, horas, CBU,
          // antigüedad…) se envían tal como están en el servidor, aunque el sistema
          // los haya completado o recalculado en pantalla.
          if ((col === 'docentes' || col === 'preceptores') && !esGestion(inst) && crudo.has(k)) {
            const srv = crudo.get(k) || {};
            PROTEGIDOS.forEach((p) => { if (p in srv) datos[p] = srv[p]; else delete datos[p]; });
          }
          cambios.push({ k, j, inst, col, rid, datos, eliminado: false });
        });
      });
    });
    baseReg.forEach((j, k) => {
      if (actuales.has(k) || rechazados.has(k + '\u0000baja')) return;
      const [inst, col, ...resto] = k.split('|');
      cambios.push({ k, j: null, inst, col, rid: resto.join('|'), datos: JSON.parse(j), eliminado: true });
    });
    return cambios;
  }
  function hayCambiosLocales() { try { return calcularCambios().length > 0; } catch (e) { return false; } }

  const CAMPOS = ['inst', 'col', 'grupo', 'rid', 'datos', 'eliminado', 'doc', 'prec', 'alu', 'actualizado', 'por'];
  function filaDe(c) {
    return Object.assign({ inst: String(c.inst), col: c.col, grupo: GRUPO_DE[c.col], rid: c.rid, datos: c.datos, eliminado: c.eliminado },
      derivados(c.col, c.rid, c.datos), { actualizado: FV.serverTimestamp(), por: auth.currentUser.uid });
  }
  const refDe = (c) => db.doc(`registros/${docId(c.inst, c.col, c.rid)}`);
  // mergeFields: se reemplazan esos campos y se conserva lo que agrega el servidor (plazaInsts).
  const escribir = (b, c) => b.set(refDe(c), filaDe(c), { mergeFields: CAMPOS });

  async function subirRegistros() {
    const cambios = calcularCambios();
    if (!cambios.length) return;
    let rechazos = 0;
    const aplicar = (c) => {
      if (c.j === null) { baseReg.delete(c.k); crudo.delete(c.k); } else { baseReg.set(c.k, c.j); crudo.set(c.k, c.datos); }
    };
    for (let i = 0; i < cambios.length; i += 400) {
      const lote = cambios.slice(i, i + 400);
      const b = db.batch();
      lote.forEach((c) => escribir(b, c));
      try { await b.commit(); lote.forEach(aplicar); continue; } catch (e) { if (e.code !== 'permission-denied') throw e; }
      // Algún registro del lote no está permitido: se prueba uno por uno.
      for (const c of lote) {
        const b1 = db.batch();
        escribir(b1, c);
        try { await b1.commit(); aplicar(c); }
        catch (e) {
          if (e.code !== 'permission-denied') throw e;
          rechazos++;
          rechazados.add(c.k + '\u0000' + (c.j === null ? 'baja' : c.j));
          console.warn('SGE: el servidor rechazó', c.k);
        }
      }
    }
    if (rechazos) aviso(`⚠️ ${rechazos} cambio(s) no se guardaron: tu rol no tiene permiso para modificarlos.`);
  }

  async function subirInstituciones() {
    for (const i of INSTITUCIONES) {
      const p = proyeccionInst(i), j = JSON.stringify(p), id = String(i.id);
      if (baseInst.get(id) === j || rechazados.has('inst' + id + j)) continue;
      try {
        await db.doc(`instituciones/${p.id}`).set(Object.assign({}, p, { actualizado: FV.serverTimestamp(), por: auth.currentUser.uid }));
        baseInst.set(id, j);
        if (!INST_DATA[id]) INST_DATA[id] = createEmptyInstData();
      } catch (e) {
        rechazados.add('inst' + id + j);
        aviso('⚠️ No se pudo guardar la institución: ' + (e.code === 'permission-denied' ? 'tu rol no puede modificarla' : e.message));
      }
    }
    // Cuenta de acceso de la escuela (usuario + contraseña de la institución)
    for (const i of INSTITUCIONES) {
      const pw = clavesPendientes.get(i);
      if (!i.usuario || !pw) continue;
      clavesPendientes.delete(i);
      const existe = USUARIOS_INST.has(String(i.id));
      const r = existe
        ? await llamar('adminUsuarios', { accion: 'clave', legacy_id: 'inst_' + i.id, clave: pw })
        : await llamar('adminUsuarios', { accion: 'crear', legacy_id: 'inst_' + i.id, usuario: i.usuario, rol: 'institucion',
          institucion_id: i.id, clave: pw, datos: { nombre: i.nombre } });
      if (!r.ok) aviso('⚠️ Cuenta de la institución: ' + esc(r.error || 'error'));
      else { USUARIOS_INST.add(String(i.id)); if (r.claveTemporal) mostrarClaveTemporal(i.usuario, r.claveTemporal); }
    }
  }
  const USUARIOS_INST = new Set();

  async function subirUsuarios() {
    const actuales = new Map(USUARIOS.map((u) => [String(u.id), u]));
    for (const [id, u] of actuales) {
      const p = proyeccion(u), j = JSON.stringify(p);
      const pw = clavesPendientes.get(u);
      const propia = perfilYo && String(perfilYo.legacy_id) === id;
      if (!baseUsr.has(id)) {
        if (rechazados.has('usr' + id + j)) continue;
        const r = await llamar('adminUsuarios', Object.assign({ accion: 'crear', legacy_id: id, clave: pw || '' }, limpio(p)));
        clavesPendientes.delete(u);
        if (!r.ok) { rechazados.add('usr' + id + j); aviso('⚠️ No se creó la cuenta "' + esc(u.usuario) + '": ' + esc(r.error)); continue; }
        baseUsr.set(id, j);
        if (r.claveTemporal) mostrarClaveTemporal(u.usuario, r.claveTemporal);
        continue;
      }
      if (baseUsr.get(id) !== j && !rechazados.has('usr' + id + j)) {
        const antes = JSON.parse(baseUsr.get(id));
        if (p.usuario !== antes.usuario) aviso('ℹ️ El nombre de usuario no se puede cambiar: se mantiene "' + esc(antes.usuario) + '".', '#a16207');
        let r;
        const gestion = perfilYo && ['admin', 'director', 'secretario'].includes(perfilYo.rol);
        if (propia && !(gestion && JSON.stringify(p.vinculos) !== JSON.stringify(antes.vinculos))) {
          try {
            await db.doc(`perfiles/${auth.currentUser.uid}`).update({ datos: limpio(p.datos), actualizado: FV.serverTimestamp(), por: auth.currentUser.uid });
            r = { ok: true };
          } catch (e) { r = { ok: false, error: e.message }; }
        } else {
          const cambios = {};
          ['rol', 'estado', 'institucion_id', 'vinculos', 'datos'].forEach((k) => {
            if (JSON.stringify(p[k]) !== JSON.stringify(antes[k])) cambios[k] = p[k];
          });
          r = await llamar('adminUsuarios', { accion: 'actualizar', legacy_id: id, cambios: limpio(cambios) });
        }
        if (!r.ok) { rechazados.add('usr' + id + j); aviso('⚠️ Cuenta "' + esc(u.usuario) + '": ' + esc(r.error)); }
        else baseUsr.set(id, j);
      }
      if (pw && !propia) {
        clavesPendientes.delete(u);
        const r = await llamar('adminUsuarios', { accion: 'clave', legacy_id: id, clave: pw });
        if (!r.ok) aviso('⚠️ Contraseña de "' + esc(u.usuario) + '": ' + esc(r.error));
        else if (r.claveTemporal) mostrarClaveTemporal(u.usuario, r.claveTemporal);
      }
    }
    for (const id of [...baseUsr.keys()]) {
      if (actuales.has(id) || rechazados.has('usr-baja' + id)) continue;
      const r = await llamar('adminUsuarios', { accion: 'eliminar', legacy_id: id });
      if (!r.ok) { rechazados.add('usr-baja' + id); aviso('⚠️ No se eliminó la cuenta: ' + esc(r.error)); }
      else baseUsr.delete(id);
    }
  }

  function mostrarClaveTemporal(usuario, temporal) {
    const ov = document.createElement('div');
    ov.style.cssText = 'position:fixed;inset:0;z-index:100001;background:rgba(15,23,42,.7);display:flex;align-items:center;justify-content:center;padding:16px';
    ov.innerHTML = `<div style="background:#fff;border-radius:14px;max-width:440px;width:100%;padding:22px;font-family:inherit">
      <div style="font-size:17px;font-weight:800;color:#1a3a5c;margin-bottom:8px">🔐 Contraseña temporal</div>
      <div style="font-size:13px;color:#475569;line-height:1.5;margin-bottom:12px">La contraseña indicada no era segura (mínimo ${CLAVE_MIN} caracteres con letras y números), así que se generó una temporal para <strong>${esc(usuario)}</strong>. Entregásela en persona: la va a tener que cambiar al ingresar.</div>
      <div style="font-family:monospace;font-size:22px;font-weight:800;letter-spacing:2px;text-align:center;background:#f1f5f9;border-radius:8px;padding:12px;margin-bottom:14px;user-select:all">${esc(temporal)}</div>
      <div style="text-align:right"><button class="btn btn-primary">Listo, ya la anoté</button></div></div>`;
    ov.querySelector('button').onclick = () => ov.remove();
    document.body.appendChild(ov);
  }

  function marcarEstado(ok) {
    let b = document.getElementById('sge-estado-sync');
    if (ok) { if (b) b.remove(); return; }
    if (!b) {
      b = document.createElement('div');
      b.id = 'sge-estado-sync';
      b.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:9999;background:#fef3c7;color:#854d0e;border-top:1px solid #fcd34d;padding:8px 14px;font-size:13px;text-align:center';
      b.textContent = '📴 Sin conexión con el servidor: los cambios se guardarán al volver la conexión (no cierres la pestaña).';
      document.body.appendChild(b);
    }
  }

  // ── Login / sesión ───────────────────────────────────────────────────────
  function errorLogin(msg) {
    const e = document.getElementById('login-error');
    if (e) { e.textContent = msg; e.style.display = 'block'; }
  }
  const FALLA_CRED = ['auth/invalid-credential', 'auth/invalid-login-credentials', 'auth/wrong-password', 'auth/user-not-found', 'auth/invalid-email'];

  window.doLogin = async function () {
    const u = (document.getElementById('inp-user').value || '').trim().toLowerCase();
    const p = document.getElementById('inp-pass').value || '';
    const e = document.getElementById('login-error');
    if (e) e.style.display = 'none';
    if (!u || !p) return errorLogin('⚠️ Ingresá usuario y contraseña');
    if (!/^[a-z0-9._-]{2,60}$/.test(u)) return errorLogin('⚠️ Usuario o contraseña incorrectos');
    const btn = document.querySelector('#login-screen button[onclick*="doLogin"]');
    const txt = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Ingresando…'; }
    try {
      const email = `${u}@${DOMINIO}`;
      try {
        await auth.signInWithEmailAndPassword(email, p);
      } catch (err) {
        if (err.code === 'auth/too-many-requests') return errorLogin('⛔ Demasiados intentos. Esperá unos minutos.');
        if (!FALLA_CRED.includes(err.code)) throw err;
        // ¿Cuenta del sistema anterior que todavía no pasó su contraseña?
        const l = await llamar('loginLegado', { usuario: u, clave: p });
        if (l.error === 'bloqueado') return errorLogin('⛔ Demasiados intentos fallidos. Esperá 15 minutos.');
        if (l.error === 'clave_debil') return errorLogin('🔐 Tu contraseña anterior no cumple el mínimo de seguridad. Pedile a la dirección que te asigne una nueva.');
        if (!l.ok) return errorLogin('⚠️ Usuario o contraseña incorrectos');
        await auth.signInWithEmailAndPassword(email, p);
      }
      document.getElementById('inp-pass').value = '';
      await entrar();
    } catch (err) {
      console.error(err);
      errorLogin('📴 No se pudo conectar con el servidor. Revisá tu conexión.');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = txt; }
    }
  };

  async function entrar() {
    const user = auth.currentUser;
    if (!user) return false;
    const s = await db.doc(`perfiles/${user.uid}`).get().catch(() => null);
    const yo = s && s.exists ? s.data() : null;
    if (!yo) { await auth.signOut(); errorLogin('⚠️ La cuenta no tiene perfil en el sistema. Contactá a la dirección.'); return false; }
    if (yo.estado !== 'activo') { await auth.signOut(); errorLogin('⊘ Este usuario está inactivo. Contactá al administrador.'); return false; }
    perfilYo = Object.assign({ user_id: user.uid }, yo);
    try { await cargarDesdeServidor(); }
    catch (e) {
      cortarEscuchas(); await auth.signOut();
      errorLogin(e.message === 'sin-acceso' ? '⏳ Tu cuenta se está preparando. Probá de nuevo en un minuto.' : '📴 No se pudo cargar la información.');
      return false;
    }
    if (INSTITUCIONES.length) purgarDatosLocalesViejos();

    let tipo, cuenta;
    if (yo.rol === 'institucion') {
      tipo = 'inst';
      cuenta = INSTITUCIONES.find((i) => i.id === Number(yo.institucion_id));
    } else {
      tipo = 'usuario';
      cuenta = USUARIOS.find((x) => String(x.id) === String(yo.legacy_id));
    }
    if (!cuenta) { cortarEscuchas(); await auth.signOut(); errorLogin('⚠️ No se pudo abrir la cuenta.'); return false; }
    const bloq = tipo === 'usuario' ? sgeInstitucionBloqueada(cuenta) : (cuenta.estado !== 'activa' ? cuenta : null);
    if (bloq) { cortarEscuchas(); await auth.signOut(); errorLogin(`⊘ La institución "${bloq.nombre}" está ${bloq.estado}. Contactá al administrador.`); return false; }

    sesionActiva = true;
    _entrarConCuenta(tipo, cuenta);
    agregarBotonPrivacidad();
    reiniciarInactividad();
    if (!yo.acepto_privacidad_at) pedirConsentimiento();
    else if (yo.debe_cambiar_clave) setTimeout(sgePedirCambioClaveObligatorio, 300);
    return true;
  }

  // Al cerrar sesión no queda nada en memoria ni en el navegador.
  const doLogoutOriginal = window.doLogout;
  window.doLogout = async function (motivo) {
    if (sesionActiva) { clearTimeout(temporizador); temporizador = null; await sincronizar(); }
    sesionActiva = false;
    cortarEscuchas();
    try { doLogoutOriginal(); } catch (e) {}
    try { await auth.signOut(); } catch (e) {}
    perfilYo = null; accesoYo = null; accesoJson = '';
    USUARIOS.length = 0; INSTITUCIONES.length = 0; INST_DATA = {}; DB = createEmptyInstData();
    baseReg = new Map(); crudo = new Map(); baseUsr = new Map(); baseInst = new Map(); rechazados.clear();
    try { await db.clearPersistence(); } catch (e) {}
    const p = document.getElementById('sge-privacidad-btn'); if (p) p.remove();
    if (typeof motivo === 'string') errorLogin(motivo);
  };

  // ── Reemplazos de funciones del sistema original ─────────────────────────
  window.guardarEstado = function () { programarSync(); return true; };
  window.guardarEstadoInmediato = function () { programarSync(0); };
  window.cargarEstadoGuardado = function () { return false; };
  window.borrarEstadoGuardado = function () { return true; };
  window.autoguardadoTick = function () { if (sesionActiva) programarSync(); };
  window.recordarSesion = async function () {};
  window.olvidarSesion = function () {};
  window.restaurarSesionRecordada = async function () { return false; };
  window.sgeClaveEsDemo = function () { return false; };
  window.actualizarBannerSheets = function () {};
  window.sincronizarSheets = async function () { return false; };
  window.sheetsConfigurado = function () { return false; };
  window.sheetsListoParaUsar = function () { return false; };

  // Contraseñas: nunca se calculan ni guardan hashes en el navegador.
  window.establecerClave = async function (cuenta, claveNueva) {
    if (!cuenta) return;
    delete cuenta.clave;
    delete cuenta.claveHash;
    const esPropia = (_sgeCuentaActual && _sgeCuentaActual.cuenta === cuenta) ||
      (perfilYo && String(cuenta.id) === String(perfilYo.legacy_id)) ||
      (perfilYo && perfilYo.rol === 'institucion' && Number(cuenta.id) === Number(perfilYo.institucion_id) && !cuenta.rol);
    if (!esPropia) { clavesPendientes.set(cuenta, String(claveNueva || '')); programarSync(); return; }
    await cambiarMiClave(claveNueva);
  };
  window.sgeRegistrarClavePendiente = function (cuenta, claveNueva) {
    if (cuenta && claveNueva) { clavesPendientes.set(cuenta, String(claveNueva)); programarSync(); }
  };

  function validarMiClave(c) {
    if (c.length < CLAVE_MIN) return `La contraseña debe tener al menos ${CLAVE_MIN} caracteres.`;
    if (!/[A-Za-zÁÉÍÓÚáéíóúñÑ]/.test(c) || !/[0-9]/.test(c)) return 'La contraseña debe combinar letras y números.';
    if (perfilYo && c.toLowerCase().includes(perfilYo.usuario.toLowerCase())) return 'La contraseña no puede contener tu nombre de usuario.';
    return null;
  }
  async function cambiarMiClave(c) {
    const err = validarMiClave(String(c || ''));
    if (err) { aviso('⚠️ ' + err); throw new Error(err); }
    try { await auth.currentUser.updatePassword(c); }
    catch (e) {
      const m = e.code === 'auth/requires-recent-login'
        ? 'Por seguridad, cerrá sesión, volvé a ingresar y cambiá la contraseña enseguida.'
        : 'No se pudo cambiar la contraseña: ' + (e.message || e.code);
      aviso('⚠️ ' + m); throw new Error(m);
    }
    if (perfilYo.debe_cambiar_clave) {
      await db.doc(`perfiles/${auth.currentUser.uid}`).update({ debe_cambiar_clave: false, actualizado: FV.serverTimestamp(), por: auth.currentUser.uid });
      perfilYo.debe_cambiar_clave = false;
    }
  }

  window.sgeGuardarCambioClaveObligatorio = async function () {
    const c1 = (document.getElementById('sge-cc-1') || {}).value || '';
    const c2 = (document.getElementById('sge-cc-2') || {}).value || '';
    const err = document.getElementById('sge-cc-err');
    const mal = (m) => { err.textContent = m; err.style.display = 'block'; };
    const v = validarMiClave(c1);
    if (v) return mal(v);
    if (c1 !== c2) return mal('Las contraseñas no coinciden.');
    try { await cambiarMiClave(c1); } catch (e) { return mal(e.message || 'No se pudo cambiar la contraseña.'); }
    const ov = document.getElementById('sge-cambio-clave'); if (ov) ov.remove();
    aviso('🔑 Contraseña actualizada', '#166534');
  };
  const pedirCambioOriginal = window.sgePedirCambioClaveObligatorio;
  window.sgePedirCambioClaveObligatorio = function () {
    pedirCambioOriginal();
    const ov = document.getElementById('sge-cambio-clave');
    if (!ov) return;
    const t = ov.querySelector('div > div:nth-child(2)');
    if (t) t.textContent = `Por seguridad tenés que elegir una contraseña nueva y personal (mínimo ${CLAVE_MIN} caracteres, con letras y números). No la compartas con nadie.`;
  };

  // Vínculo familia ⇄ alumno: lo valida el servidor (con freno de intentos).
  window.ptVincular = async function () {
    const dni = luaGet('pt-v-dni'), cod = luaGet('pt-v-cod').trim().toUpperCase();
    if (!dni || !cod) { aviso('Ingresá el DNI y el código.'); return; }
    const r = await llamar('vincularHijo', { dni, codigo: cod });
    if (!r.ok) { aviso(r.codigo ? esc(r.error) : 'DNI o código incorrectos.'); return; }
    await cargarDesdeServidor();
    const yo = USUARIOS.find((x) => String(x.id) === String(perfilYo.legacy_id));
    if (yo) { currentUser = yo; if (_sgeCuentaActual) _sgeCuentaActual.cuenta = yo; }
    currentInstitucionId = yo && yo.institucionId; DB = INST_DATA[currentInstitucionId] || createEmptyInstData();
    padreHijoSel = r.alumnoId;
    aviso('✅ Vinculaste a ' + esc(r.nombre) + '.', '#166534');
    navigate('resumen');
  };
  window.ptDesvincularOk = async function (uid_, alId) {
    const r = await llamar('desvincularFamiliar', { padre: String(uid_), alumno: alId });
    if (!r.ok) { aviso(esc(r.error)); return; }
    const u = USUARIOS.find((x) => x.id === uid_);
    if (u) { u.hijoIds = (u.hijoIds || []).filter((i) => i !== alId); baseUsr.set(String(u.id), JSON.stringify(proyeccion(u))); }
    aviso('Vínculo eliminado.', '#166534'); closeModal();
    if (ptFam()) { if (padreHijoSel === alId) padreHijoSel = null; navigate('hijos'); } else navigate('familia');
  };
  const ptCodigoOriginal = window.ptCodigo;
  window.ptCodigo = function (al, nuevo) {
    if (!perfilYo || perfilYo.rol !== 'alumno') return ptCodigoOriginal(al, nuevo);
    if (al.codigoVinculo && !nuevo) return al.codigoVinculo;
    llamar('codigoVinculo', { nuevo: !!nuevo }).then((r) => {
      if (!r.ok) { aviso(esc(r.error)); return; }
      al.codigoVinculo = r.codigo;
      baseReg.set(clave(currentInstitucionId, 'alumnos', al.id), JSON.stringify(al));
      if (currentSection === 'familia') navigate('familia');
    });
    return al.codigoVinculo || '······';
  };

  window.confirmarReset = function () {
    alert('Por seguridad, el reseteo de datos está deshabilitado en la versión con servidor.\nSi necesitás borrar datos, hacelo desde la consola de Firebase con un respaldo previo.');
  };

  // ── Política de privacidad y derechos del titular (Ley 25.326) ────────────
  function pedirConsentimiento() {
    if (document.getElementById('sge-consentimiento')) return;
    const ov = document.createElement('div');
    ov.id = 'sge-consentimiento';
    ov.style.cssText = 'position:fixed;inset:0;z-index:100002;background:rgba(15,23,42,.8);display:flex;align-items:center;justify-content:center;padding:16px';
    ov.innerHTML = `<div style="background:#fff;border-radius:14px;max-width:520px;width:100%;padding:24px;font-family:inherit;max-height:90vh;overflow:auto">
      <div style="font-size:18px;font-weight:800;color:#1a3a5c;margin-bottom:10px">🔒 Tus datos personales</div>
      <div style="font-size:13.5px;color:#334155;line-height:1.55">
        <p style="margin-bottom:8px">El SGE trata datos personales de agentes, estudiantes y familias <strong>sólo para la gestión escolar</strong> (Ley 25.326 de Protección de Datos Personales y Ley 26.061 de Protección Integral de Niñas, Niños y Adolescentes).</p>
        <ul style="margin:0 0 8px 18px">
          <li>Cada persona accede únicamente a la información que su función requiere.</li>
          <li>Los datos de salud y de menores tienen acceso restringido.</li>
          <li>Todas las modificaciones quedan registradas.</li>
          <li>Podés pedir acceso, rectificación o supresión de tus datos a la dirección de la escuela.</li>
          <li>No compartas tu contraseña ni la información a la que accedés por tu función (deber de confidencialidad, art. 10).</li>
        </ul>
        <p><a href="privacidad.html" target="_blank" rel="noopener">Leer la política de privacidad completa</a></p>
      </div>
      <label style="display:flex;gap:8px;align-items:flex-start;font-size:13.5px;margin:14px 0"><input type="checkbox" id="sge-cons-chk" style="margin-top:3px"> Leí la política de privacidad y me comprometo a usar los datos sólo para mi función.</label>
      <div style="display:flex;gap:8px;justify-content:flex-end">
        <button class="btn btn-ghost" id="sge-cons-no">No acepto (salir)</button>
        <button class="btn btn-primary" id="sge-cons-si">Aceptar y continuar</button>
      </div></div>`;
    document.body.appendChild(ov);
    ov.querySelector('#sge-cons-no').onclick = () => { ov.remove(); window.doLogout('Para usar el sistema es necesario aceptar la política de privacidad.'); };
    ov.querySelector('#sge-cons-si').onclick = async () => {
      if (!ov.querySelector('#sge-cons-chk').checked) { aviso('Marcá la casilla para continuar.'); return; }
      try {
        await db.doc(`perfiles/${auth.currentUser.uid}`).update({ acepto_privacidad_at: FV.serverTimestamp(), actualizado: FV.serverTimestamp(), por: auth.currentUser.uid });
      } catch (e) { aviso('No se pudo registrar la aceptación: ' + e.message); return; }
      perfilYo.acepto_privacidad_at = new Date().toISOString();
      ov.remove();
      if (perfilYo.debe_cambiar_clave) setTimeout(sgePedirCambioClaveObligatorio, 200);
    };
  }

  function agregarBotonPrivacidad() {
    if (document.getElementById('sge-privacidad-btn')) return;
    const cont = document.querySelector('.topbar-user') || document.querySelector('.topbar');
    if (!cont) return;
    const b = document.createElement('button');
    b.id = 'sge-privacidad-btn';
    b.className = 'btn-logout';
    b.textContent = '🔒 Mi cuenta';
    b.onclick = abrirMiCuenta;
    cont.insertBefore(b, cont.firstChild);
  }

  function abrirMiCuenta() {
    const ov = document.createElement('div');
    ov.style.cssText = 'position:fixed;inset:0;z-index:100001;background:rgba(15,23,42,.6);display:flex;align-items:center;justify-content:center;padding:16px';
    ov.innerHTML = `<div style="background:#fff;border-radius:14px;max-width:440px;width:100%;padding:22px;font-family:inherit">
      <div style="font-size:17px;font-weight:800;color:#1a3a5c;margin-bottom:4px">🔒 Mi cuenta</div>
      <div style="font-size:12.5px;color:#64748b;margin-bottom:14px">Usuario: <strong>${esc(perfilYo && perfilYo.usuario)}</strong></div>
      <div style="display:flex;flex-direction:column;gap:8px">
        <button class="btn btn-ghost" data-a="clave">🔑 Cambiar mi contraseña</button>
        <button class="btn btn-ghost" data-a="datos">📥 Descargar mis datos (derecho de acceso)</button>
        <button class="btn btn-ghost" data-a="global">🚪 Cerrar sesión en todos mis dispositivos</button>
        <a class="btn btn-ghost" href="privacidad.html" target="_blank" rel="noopener" style="text-align:center;text-decoration:none">📄 Política de privacidad</a>
        <button class="btn btn-primary" data-a="cerrar">Cerrar</button>
      </div></div>`;
    ov.onclick = async (ev) => {
      const a = ev.target && ev.target.dataset && ev.target.dataset.a;
      if (!a && ev.target !== ov) return;
      ov.remove();
      if (a === 'clave') sgePedirCambioClaveObligatorio();
      if (a === 'datos') descargarMisDatos();
      if (a === 'global') { await llamar('cerrarSesiones'); window.doLogout('Se cerró la sesión en todos tus dispositivos.'); }
    };
    document.body.appendChild(ov);
  }

  // Exporta lo que el sistema tiene sobre la persona (su cuenta y sus registros).
  function descargarMisDatos() {
    const u = currentUser || {};
    const mios = {};
    Object.keys(INST_DATA).forEach((inst) => COLECCIONES.forEach((col) => {
      if (OBJETOS.includes(col)) return;
      (INST_DATA[inst][col] || []).forEach((o) => {
        const propio =
          (col === 'docentes' && (o.id === u.docenteId || (u.instituciones || []).some((v) => v.docenteId === o.id))) ||
          (col === 'preceptores' && o.id === u.preceptorId) ||
          (col === 'alumnos' && o.id === u.alumnoId) ||
          (u.docenteId != null && o.docenteId === u.docenteId) ||
          (u.preceptorId != null && o.preceptorId === u.preceptorId) ||
          (u.alumnoId != null && o.alumnoId === u.alumnoId);
        if (propio) ((mios[inst] = mios[inst] || {})[col] = mios[inst][col] || []).push(o);
      });
    }));
    const salida = {
      generado: new Date().toISOString(),
      aviso: 'Datos personales del titular según Ley 25.326 art. 14. Uso personal.',
      cuenta: { usuario: perfilYo.usuario, rol: perfilYo.rol, institucion: perfilYo.institucion_id,
        aceptoPrivacidad: perfilYo.acepto_privacidad_at && perfilYo.acepto_privacidad_at.toDate
          ? perfilYo.acepto_privacidad_at.toDate().toISOString() : perfilYo.acepto_privacidad_at, datos: perfilYo.datos },
      registros: mios,
    };
    const blob = new Blob([JSON.stringify(salida, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `mis-datos-sge-${perfilYo.usuario}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  // ── Cierre por inactividad ───────────────────────────────────────────────
  let tInactivo = null;
  function reiniciarInactividad() {
    if (!sesionActiva) return;
    clearTimeout(tInactivo);
    tInactivo = setTimeout(() => {
      if (sesionActiva) window.doLogout(`⏱️ Se cerró la sesión por ${CFG.inactividadMin || 30} minutos de inactividad.`);
    }, (CFG.inactividadMin || 30) * 60 * 1000);
  }
  ['click', 'keydown', 'mousemove', 'touchstart', 'scroll'].forEach((ev) =>
    document.addEventListener(ev, reiniciarInactividad, { passive: true, capture: true }));

  window.addEventListener('online', () => { if (sesionActiva) programarSync(0); });
  // Si quedan cambios sin subir, el navegador pregunta antes de cerrar la pestaña.
  window.addEventListener('beforeunload', (ev) => {
    if (sesionActiva && (sincronizando || temporizador)) { programarSync(0); ev.preventDefault(); ev.returnValue = ''; }
  });

  // Reabre la sesión si el navegador ya tenía una válida.
  let arrancado = false;
  auth.onAuthStateChanged(async (user) => {
    if (!arrancado) {
      arrancado = true;
      try { ['sge_sesion_v1', 'sge_sheets_token_v2', 'sge_dispositivo_v1'].forEach((k) => localStorage.removeItem(k)); } catch (e) {}
      if (!user || sesionActiva) return;
      const btn = document.querySelector('#login-screen button[onclick*="doLogin"]');
      const txt = btn ? btn.textContent : '';
      if (btn) { btn.disabled = true; btn.textContent = '⏳ Cargando…'; }
      try { await entrar(); } catch (e) { console.error(e); errorLogin('📴 No se pudo conectar con el servidor.'); }
      finally { if (btn) { btn.disabled = false; btn.textContent = txt; } }
      return;
    }
    // La sesión se invalidó desde el servidor (cuenta borrada, cierre global…)
    if (!user && sesionActiva) window.doLogout('La sesión terminó. Ingresá nuevamente.');
  });
})();
