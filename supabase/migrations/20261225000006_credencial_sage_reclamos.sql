-- Credencial oficial de SAGE importada (credencialesSage) y reclamos sobre la
-- credencial del SGE (reclamosCredencial). Ambas son datos del agente: el propio
-- agente las crea (importa su copia de SAGE / presenta un reclamo) y la gestión
-- las resuelve. El estado «Resuelto»/«Rechazado» de un reclamo lo fija sólo la
-- gestión (lo cubre private.estado_resuelto en las políticas existentes).

create or replace function private.grupo(col text) returns text
language sql immutable parallel safe as $$
  select case
    when col in ('docentes','preceptores','designaciones','licencias','notificaciones',
                 'reintegros','conceptosPeriodo','traslados','permutas','bajasTramite',
                 'certificacionesMedicas','antecedentesAgente','liquidaciones',
                 'liqExcluidas','credenciales','competenciasExtra','puntajesCap',
                 'solicitudesPlaza','credencialesSage','reclamosCredencial') then 'agente'
    when col in ('alumnos','notas','asistencias','asistenciasMateria','justificaciones',
                 'movimientosAlumnos','pases','materiasAdeudadas','serviciosAlumno',
                 'preinscripciones','calificacionesAdultos','solicitudesCambio') then 'alumno'
    when col in ('cursos','plazas','comunicados','diasClase','cierreNotas','configBoletin')
                 then 'institucional'
  end
$$;

create or replace function private.es_tramite(col text) returns boolean
language sql immutable parallel safe as $$
  select col in ('licencias','solicitudesPlaza','traslados','permutas','bajasTramite',
                 'certificacionesMedicas','reintegros','credenciales','justificaciones',
                 'antecedentesAgente','competenciasExtra','puntajesCap',
                 'credencialesSage','reclamosCredencial')
$$;
