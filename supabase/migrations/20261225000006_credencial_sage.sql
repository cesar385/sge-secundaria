-- Datos de la credencial de SAGE de cada agente (credencialesSage): son datos
-- del agente (grupo «agente»); los carga la gestión.
create or replace function private.grupo(col text) returns text
language sql immutable parallel safe as $$
  select case
    when col in ('docentes','preceptores','designaciones','licencias','notificaciones',
                 'reintegros','conceptosPeriodo','traslados','permutas','bajasTramite',
                 'certificacionesMedicas','antecedentesAgente','liquidaciones',
                 'liqExcluidas','credenciales','competenciasExtra','puntajesCap',
                 'solicitudesPlaza','credencialesSage') then 'agente'
    when col in ('alumnos','notas','asistencias','asistenciasMateria','justificaciones',
                 'movimientosAlumnos','pases','materiasAdeudadas','serviciosAlumno',
                 'preinscripciones','calificacionesAdultos','solicitudesCambio') then 'alumno'
    when col in ('cursos','plazas','comunicados','diasClase','cierreNotas','configBoletin')
                 then 'institucional'
  end
$$;
