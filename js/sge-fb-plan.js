// SGE Secundaria — qué consultas a Firestore hace cada cuenta.
// Firestore no filtra por permisos: cada consulta tiene que pedir sólo lo que
// las reglas (firestore.rules) permiten, o se rechaza entera. Este plan se arma
// a partir de acceso/{uid} y lo usan el navegador (js/sge-firebase.js) y las
// pruebas (pruebas/firebase), así se prueba exactamente lo que corre.
(function (raiz) {
  'use strict';
  const LOTE = 30; // máximo de valores en un filtro "in" / "array-contains-any"
  const trozos = (l) => { const r = []; for (let i = 0; i < l.length; i += LOTE) r.push(l.slice(i, i + LOTE)); return r; };

  // Cada consulta: { col, where: [[campo, op, valor], ...] }
  function planRegistros(a) {
    if (!a || !a.activo) return [];
    const q = (where) => ({ col: 'registros', where: where.concat([['eliminado', '==', false]]) });
    if (a.admin) return [q([])];
    const out = [];
    const gestion = a.gestion || [];
    trozos(gestion).forEach((t) => out.push(q([['inst', 'in', t]])));
    trozos(gestion).forEach((t) => out.push(q([['col', '==', 'licencias'], ['plazaInsts', 'array-contains-any', t]])));
    (a.miembro || []).filter((i) => !gestion.includes(i)).forEach((i) => {
      out.push(q([['inst', '==', i], ['grupo', '==', 'institucional']]));
      trozos((a.docentes || {})[i] || []).forEach((t) => out.push(q([['inst', '==', i], ['grupo', '==', 'agente'], ['doc', 'in', t]])));
      trozos((a.preceptores || {})[i] || []).forEach((t) => out.push(q([['inst', '==', i], ['grupo', '==', 'agente'], ['prec', 'in', t]])));
      if ((a.preceptor || []).includes(i)) out.push(q([['inst', '==', i], ['grupo', '==', 'alumno']]));
      else {
        const alu = new Set();
        if ((a.docente || []).includes(i)) ((a.alumnosDocente || {})[i] || []).forEach((x) => alu.add(x));
        if ((a.familia || []).includes(i)) ((a.alumnosFamilia || {})[i] || []).forEach((x) => alu.add(x));
        trozos([...alu]).forEach((t) => out.push(q([['inst', '==', i], ['grupo', '==', 'alumno'], ['alu', 'in', t]])));
      }
    });
    return out;
  }

  function planPerfiles(a) {
    if (!a || !a.activo) return [];
    if (a.admin) return [{ col: 'perfiles', where: [] }];
    const out = [];
    const gestion = a.gestion || [];
    trozos(gestion.map(Number)).forEach((t) => out.push({ col: 'perfiles', where: [['institucion_id', 'in', t]] }));
    trozos(gestion).forEach((t) => out.push({ col: 'perfiles', where: [['instsVinc', 'array-contains-any', t]] }));
    if (a.rol === 'alumno' && a.miAlumno != null && a.instPrincipal != null) {
      out.push({ col: 'perfiles', where: [['rol', '==', 'padre'], ['institucion_id', '==', a.instPrincipal],
        ['vinculos.hijoIds', 'array-contains', a.miAlumno]] });
    }
    return out;
  }

  const api = { planRegistros, planPerfiles, LOTE };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else raiz.SGE_FB_PLAN = api;
})(typeof window !== 'undefined' ? window : this);
