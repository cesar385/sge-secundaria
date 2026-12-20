// Definiciones compartidas por las Cloud Functions, el importador y las pruebas.
// IMPORTANTE: las listas de colecciones y grupos tienen que coincidir con
// firestore.rules (función grupoDe) y con js/sge-firebase.js (COLECCIONES).
'use strict';

const GRUPOS = {
  agente: ['docentes', 'preceptores', 'designaciones', 'licencias', 'notificaciones',
    'reintegros', 'conceptosPeriodo', 'traslados', 'permutas', 'bajasTramite',
    'certificacionesMedicas', 'antecedentesAgente', 'liquidaciones', 'liqExcluidas',
    'credenciales', 'competenciasExtra', 'puntajesCap', 'solicitudesPlaza'],
  alumno: ['alumnos', 'notas', 'asistencias', 'asistenciasMateria', 'justificaciones',
    'movimientosAlumnos', 'pases', 'materiasAdeudadas', 'serviciosAlumno',
    'preinscripciones', 'calificacionesAdultos', 'solicitudesCambio'],
  institucional: ['cursos', 'plazas', 'comunicados', 'diasClase', 'cierreNotas', 'configBoletin'],
  // Sólo la dirección: registro de eliminaciones de alumnos y configuración de liquidaciones.
  gestion: ['auditoriaAlumnos', 'liquidacionCfg'],
};
const GRUPO_DE = {};
Object.entries(GRUPOS).forEach(([g, cols]) => cols.forEach((c) => { GRUPO_DE[c] = g; }));
const COLECCIONES = Object.keys(GRUPO_DE);
// Colecciones que en la aplicación son un objeto (no una lista). Se guardan
// como un único registro con id "cfg".
const OBJETOS = ['liquidacionCfg'];

const TRAMITES = ['licencias', 'solicitudesPlaza', 'traslados', 'permutas', 'bajasTramite',
  'certificacionesMedicas', 'reintegros', 'credenciales', 'justificaciones',
  'antecedentesAgente', 'competenciasExtra', 'puntajesCap'];
const ROLES = ['admin', 'director', 'secretario', 'preceptor', 'docente', 'padre', 'alumno', 'institucion'];
const GESTION = ['director', 'secretario', 'institucion'];

// Igual que private.a_bigint de la versión Supabase, pero como texto:
// número entero (o texto con sólo dígitos) → "123"; cualquier otra cosa → null.
function num(v) {
  if (typeof v === 'number') return Number.isSafeInteger(v) ? String(v) : null;
  if (typeof v === 'string' && /^-?[0-9]{1,15}$/.test(v)) return v;
  return null;
}
const entero = (v) => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isSafeInteger(n) ? n : null;
};

// Campos que permiten a las reglas saber de quién es cada registro.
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

const RID_OK = /^[A-Za-z0-9_.:-]{1,100}$/;
const docId = (inst, col, rid) => `${inst}__${col}__${rid}`;

module.exports = { GRUPOS, GRUPO_DE, COLECCIONES, OBJETOS, TRAMITES, ROLES, GESTION, num, entero, derivados, RID_OK, docId };
