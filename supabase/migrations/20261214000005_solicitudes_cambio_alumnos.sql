-- Solicitudes de cambio de datos de alumnos: las crean familias (y
-- preceptores, que ya escriben en el grupo «alumno»); las resuelve la gestión.
-- Además: la edición directa de la ficha del alumno queda solo para la
-- gestión (el preceptor ya no modifica «alumnos», solo solicita).

create or replace function private.grupo(col text) returns text
language sql immutable parallel safe as $$
  select case
    when col in ('docentes','preceptores','designaciones','licencias','notificaciones',
                 'reintegros','conceptosPeriodo','traslados','permutas','bajasTramite',
                 'certificacionesMedicas','antecedentesAgente','liquidaciones',
                 'liqExcluidas','credenciales','competenciasExtra','puntajesCap',
                 'solicitudesPlaza') then 'agente'
    when col in ('alumnos','notas','asistencias','asistenciasMateria','justificaciones',
                 'movimientosAlumnos','pases','materiasAdeudadas','serviciosAlumno',
                 'preinscripciones','calificacionesAdultos','solicitudesCambio') then 'alumno'
    when col in ('cursos','plazas','comunicados','diasClase','cierreNotas','configBoletin')
                 then 'institucional'
  end
$$;

drop policy if exists reg_alta on public.registros;
create policy reg_alta on public.registros for insert to authenticated with check (
     private.es_gestion(institucion_id)
  or (private.es_rol_en('preceptor', institucion_id)
      and (private.grupo(coleccion) = 'alumno' or coleccion in ('comunicados','diasClase')))
  or (coleccion in ('notas','asistencias','asistenciasMateria','calificacionesAdultos')
      and private.es_rol_en('docente', institucion_id)
      and private.puede_ver_alumno(institucion_id, alumno_id))
  or (private.es_tramite(coleccion) and private.grupo(coleccion) = 'agente'
      and private.es_mio(institucion_id, docente_id, preceptor_id))
  or (coleccion = 'justificaciones' and private.rol() in ('padre','alumno')
      and private.puede_ver_alumno(institucion_id, alumno_id))
  or (coleccion = 'solicitudesCambio' and private.rol() in ('padre','alumno')
      and private.puede_ver_alumno(institucion_id, alumno_id))
);

drop policy if exists reg_editar on public.registros;
create policy reg_editar on public.registros for update to authenticated
  using (
       private.es_gestion(institucion_id)
    or (private.es_rol_en('preceptor', institucion_id) and coleccion <> 'alumnos'
        and (private.grupo(coleccion) = 'alumno' or coleccion in ('comunicados','diasClase')))
    or (coleccion in ('notas','asistencias','asistenciasMateria','calificacionesAdultos')
        and private.es_rol_en('docente', institucion_id)
        and private.puede_ver_alumno(institucion_id, alumno_id))
    or ((private.es_tramite(coleccion) or coleccion in ('notificaciones','docentes','preceptores'))
        and private.grupo(coleccion) = 'agente'
        and private.es_mio(institucion_id, docente_id, preceptor_id))
    or (coleccion = 'justificaciones' and private.rol() in ('padre','alumno')
        and private.puede_ver_alumno(institucion_id, alumno_id))
  )
  with check (
       private.es_gestion(institucion_id)
    or (private.es_rol_en('preceptor', institucion_id) and coleccion <> 'alumnos'
        and (private.grupo(coleccion) = 'alumno' or coleccion in ('comunicados','diasClase')))
    or (coleccion in ('notas','asistencias','asistenciasMateria','calificacionesAdultos')
        and private.es_rol_en('docente', institucion_id)
        and private.puede_ver_alumno(institucion_id, alumno_id))
    or ((private.es_tramite(coleccion) or coleccion in ('notificaciones','docentes','preceptores'))
        and private.grupo(coleccion) = 'agente'
        and private.es_mio(institucion_id, docente_id, preceptor_id))
    or (coleccion = 'justificaciones' and private.rol() in ('padre','alumno')
        and private.puede_ver_alumno(institucion_id, alumno_id))
  );
