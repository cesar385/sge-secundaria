// Cálculo de "qué puede ver cada cuenta". Es la traducción de las funciones
// private.* de la versión Supabase (mis_instituciones, rol_en, es_gestion,
// mis_docentes, mis_preceptores, mis_alumnos, mis_cursos, puede_ver_alumno).
// El resultado se guarda en acceso/{uid} y lo leen las reglas de Firestore.
// Función pura: recibe los datos ya leídos, así se puede probar sin servidor.
'use strict';
const { num, GESTION } = require('./comun');

/**
 * @param {object|null} perfil  documento perfiles/{uid}
 * @param {Object<string,string>} estadoInst  id (texto) → estado de la institución
 * @param {(inst:string)=>{designaciones:object[], docentes:object[], alumnos:object[]}} datosDe
 *        registros (campo datos) de una institución; sólo se pide para las
 *        instituciones donde la cuenta actúa como docente.
 */
function calcularAcceso(perfil, estadoInst, datosDe) {
  const vacio = {
    activo: false, admin: false, rol: null, instPrincipal: null, miAlumno: null,
    todas: [], miembro: [], gestion: [], preceptor: [], docente: [], familia: [],
    docentes: {}, preceptores: {}, alumnosDocente: {}, alumnosFamilia: {},
  };
  if (!perfil || perfil.estado !== 'activo') return vacio;
  const v = perfil.vinculos || {};
  const principal = num(perfil.institucion_id);
  const vinc = (Array.isArray(v.instituciones) ? v.instituciones : [])
    .map((x) => ({ inst: num(x && x.institucionId), doc: num(x && x.docenteId) }))
    .filter((x) => x.inst);
  const activa = (i) => estadoInst[i] === 'activa';

  const todas = [...new Set([principal, ...vinc.map((x) => x.inst)].filter(Boolean))];
  const rolEn = (i) => (i === principal ? perfil.rol : vinc.some((x) => x.inst === i) ? 'docente' : null);

  const a = Object.assign(vacio, {
    activo: true,
    admin: perfil.rol === 'admin',
    rol: perfil.rol,
    instPrincipal: perfil.institucion_id == null ? null : Number(perfil.institucion_id),
    todas,
  });
  a.miembro = todas.filter(activa);
  a.gestion = a.miembro.filter((i) => GESTION.includes(rolEn(i)));
  a.preceptor = a.miembro.filter((i) => rolEn(i) === 'preceptor');
  a.docente = a.miembro.filter((i) => rolEn(i) === 'docente');
  if (['padre', 'alumno'].includes(perfil.rol) && principal && activa(principal)) a.familia = [principal];

  for (const i of a.miembro) {
    const docs = new Set();
    if (i === principal && num(v.docenteId)) docs.add(num(v.docenteId));
    vinc.filter((x) => x.inst === i && x.doc).forEach((x) => docs.add(x.doc));
    if (docs.size) a.docentes[i] = [...docs];
    if (i === principal && num(v.preceptorId)) a.preceptores[i] = [num(v.preceptorId)];
  }

  if (a.familia.length) {
    const i = a.familia[0];
    const ids = perfil.rol === 'alumno'
      ? [num(v.alumnoId)]
      : (Array.isArray(v.hijoIds) ? v.hijoIds.map(num) : []);
    const lista = [...new Set(ids.filter(Boolean))];
    if (lista.length) a.alumnosFamilia[i] = lista;
    if (perfil.rol === 'alumno' && num(v.alumnoId)) a.miAlumno = Number(v.alumnoId);
  }

  // Docentes: alumnos de los cursos donde tiene designación vigente o cursos en su legajo.
  for (const i of a.docente) {
    const mios = new Set(a.docentes[i] || []);
    if (!mios.size) continue;
    const d = datosDe(i) || {};
    const cursos = new Set();
    (d.designaciones || []).forEach((x) => {
      const est = x.estado == null ? 'activa' : x.estado;
      if (mios.has(num(x.docenteId)) && ['activa', 'licencia'].includes(est) && x.curso) cursos.add(String(x.curso));
    });
    (d.docentes || []).forEach((x) => {
      if (mios.has(num(x.id)) && Array.isArray(x.cursos)) x.cursos.forEach((c) => c && cursos.add(String(c)));
    });
    const alumnos = (d.alumnos || []).filter((x) => x.curso && cursos.has(String(x.curso))).map((x) => num(x.id)).filter(Boolean);
    if (alumnos.length) a.alumnosDocente[i] = [...new Set(alumnos)];
  }
  return a;
}

// Instituciones (texto) a las que está vinculado un perfil además de la principal.
function instsVinculadas(perfil) {
  const v = (perfil && perfil.vinculos) || {};
  return [...new Set((Array.isArray(v.instituciones) ? v.instituciones : [])
    .map((x) => num(x && x.institucionId)).filter(Boolean))];
}

module.exports = { calcularAcceso, instsVinculadas };
