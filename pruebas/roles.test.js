// Uso: npm i jsdom@24 && node pruebas/roles.test.js
const { JSDOM, VirtualConsole } = require('jsdom'); const fs=require('fs'); const R=require('path').resolve(__dirname,'..');
let html=fs.readFileSync(R+'/index.html','utf8').replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/,'');
html=html.replace('<script src="js/sge-config.js"></script>','<script>'+fs.readFileSync(R+'/js/sge-config.js','utf8')+'</script>')
 .replace(/<script src="vendor\/supabase-[^"]+"[^>]*><\/script>/,'').replace('<script src="js/sge-supabase.js"></script>','');
const vc=new VirtualConsole(); vc.on('jsdomError',e=>{ if(!/Not implemented/.test(e.message)) console.log('ERR',e.message) });
const d=new JSDOM(html,{runScripts:'dangerously',url:'https://cesar385.github.io/sge-secundaria/',virtualConsole:vc,beforeParse(w){w.fetch=async()=>({ok:false,json:async()=>({})});w.alert=m=>console.log('ALERT',m);}});
const ok=(c,m)=>console.log(c?'ok ':'FALLA', m);
setTimeout(()=>{ const w=d.window, E=c=>w.eval(c);
E(`INSTITUCIONES.push({id:500,nombre:'EPJA N°8',estado:'activa'},{id:501,nombre:'Instituto Regional Federal',estado:'activa'});
INST_DATA[500]=createEmptyInstData(); INST_DATA[501]=createEmptyInstData();
INST_DATA[500].docentes.push({id:9001,nombre:'Sancuns, Laura',cuil:'27-32485908-1',dni:'32.485.908'});
INST_DATA[500].designaciones.push({id:1,docenteId:9001,cargo:'Director/a',estado:'activa',nroPlaza:'01-GEN I',desde:'2026-03-02'});
INST_DATA[500].licencias.push({id:11,docenteId:9001,tipo:'Art. 13',desde:'2026-05-01',hasta:'2026-05-03',estado:'aprobada'});
INST_DATA[501].docentes.push({id:9002,nombre:'Sancuns, Laura',cuil:'27-32485908-1'});
INST_DATA[501].designaciones.push({id:2,docenteId:9002,cargo:'Profesor/a',estado:'activa',materia:'Biología',curso:'3°A',desde:'2026-03-09',nroPlaza:'07-BIO3',horas:4});
INST_DATA[501].designaciones.push({id:3,docenteId:9002,cargo:'Profesor/a',estado:'activa',materia:'Química',curso:'4°B',desde:'2026-03-09',nroPlaza:'07-QUI4',horas:3});
INST_DATA[500].plazas.push({id:5001,nroPlaza:'01-GEN I',turno:'Mañana'});
INST_DATA[501].plazas.push({id:5101,nroPlaza:'07-BIO3',turno:'Tarde'},{id:5102,nroPlaza:'07-QUI4',turno:'Tarde'});
INST_DATA[501].licencias.push({id:12,docenteId:9002,tipo:'Art. 16',desde:'2026-06-01',hasta:'2026-06-02',estado:'pendiente'});
USUARIOS.push({id:777,usuario:'smaricel',rol:'docente',nombre:'Sancuns, Laura',estado:'activo',institucionId:500,docenteId:9001});`);
ok(E("JSON.stringify(sgeCuentasConRolDistinto().map(x=>[x.u.usuario,x.rol]))")==='[["smaricel","director"]]','detecta cuenta Docente con cargo Director/a');
E("currentUser=USUARIOS.find(u=>u.rol==='admin'); currentInstitucionId=500; DB=INST_DATA[500];");
ok(E("sgeAvisoRolesHTML()").includes('Cambiar a'),'el admin ve el aviso en Usuarios');
E("try{ sgeAplicarRolPorCargo(777,'director'); }catch(e){}");
ok(E("USUARIOS.find(u=>u.id===777).rol")==='director','el admin cambia el rol a Director/a');
ok(E("INST_DATA[500].docentes[0].rolInstitucional")==='director','queda marcado en el legajo');
ok(E("sgeCuentasConRolDistinto().length")===0,'ya no hay diferencias');
E("currentUser=USUARIOS.find(u=>u.id===777); currentInstitucionId=500; DB=INST_DATA[500];");
const lic=E("renderMisLicencias()"); ok(lic.includes('Art. 13')&&lic.includes('Art. 16')&&lic.includes('Instituto Regional Federal'),'Mis Licencias muestra las de ambas instituciones');
const des=E("renderMisDesig()");  ok(des.includes('DIRECTOR/A')&&des.includes('Biología'),'Mis Designaciones muestra las de ambas instituciones');
const tr=E("renderTramitesSageHTML(9001,'docenteId','propio')");
ok(tr.includes('Instituto Regional Federal')&&tr.includes('EPJA N°8')&&(tr.match(/ESTADO:/g)||[]).length===5,'Mi Legajo › Trámites: designaciones y licencias de ambas instituciones');
const ld=E("renderLicenciasDetalleSageHTML(9001,'docenteId','x','propio')");
ok(ld.includes('Art. 13')&&ld.includes('Art. 16'),'Mi Legajo › Licencias (detalle): las de ambas instituciones');
const tra=E("renderTramitesSageHTML(9001,'docenteId','admin')");
ok((tra.match(/ESTADO:/g)||[]).length===2,'el legajo que ve la dirección muestra sólo su institución');
// Licencia presentada en todas las instituciones, con sus plazas
E("openSolLic()");
ok(!!w.document.querySelector('.sge-lic-otra[value="501"]'),'el formulario ofrece presentar la licencia en la otra institución');
ok(w.document.querySelectorAll('.sge-lic-plaza').length===3,'muestra las plazas vigentes de cada institución (1 + 2)');
E("document.getElementById('f-tipo').selectedIndex=1; document.getElementById('f-desde').value='2026-11-25'; document.getElementById('f-hasta').value='2026-11-25';");
w.document.querySelectorAll('.sge-lic-plaza').forEach(c=>c.checked=true);
E("saveSolLic();");
const L500=E("JSON.stringify(INST_DATA[500].licencias.filter(l=>l.desde==='2026-11-25').map(l=>[l.docenteId,l.estado,l.plazaIds]))");
const L501=E("JSON.stringify(INST_DATA[501].licencias.filter(l=>l.desde==='2026-11-25').map(l=>[l.docenteId,l.estado,l.plazaIds]))");
ok(L500==='[[9001,"pendiente",[5001]]]','en su institución queda con su plaza asociada ('+L500+')');
ok(L501==='[[9002,"pendiente",[5101,5102]]]','en la otra, con su legajo de allá y sus dos plazas ('+L501+')');
ok(E("INST_DATA[500].licencias.find(l=>l.desde==='2026-11-25').grupoLicencia===INST_DATA[501].licencias.find(l=>l.desde==='2026-11-25').grupoLicencia"),'ambas quedan vinculadas');
ok(E("INST_DATA[501].licencias.find(l=>l.desde==='2026-11-25').nroExp.length>5"),'la copia tiene su propio N° de expediente');
ok(E("licenciaTienePlazaAsociada(INST_DATA[501].licencias.find(l=>l.desde==='2026-11-25'))"),'la dirección de la otra escuela ya puede aprobarla');
// Sólo una plaza de la otra institución (p. ej. licencia en un solo cargo)
E("openSolLic(); document.getElementById('f-tipo').selectedIndex=1; document.getElementById('f-desde').value='2026-12-01';");
w.document.querySelector('.sge-lic-plaza[value="07-QUI4"]').checked=true;
E("saveSolLic();");
ok(E("JSON.stringify(INST_DATA[501].licencias.filter(l=>l.desde==='2026-12-01').map(l=>l.plazaIds))")==='[[5102]]','marcar una plaza de la otra escuela presenta la licencia sólo con esa plaza');
// Licencia cargada en la otra institución que afecta una plaza de esta
E("INST_DATA[501].licencias.push({id:13,docenteId:9002,tipo:'Art. 16 j',desde:'2026-11-10',estado:'pendiente',nroExp:'LA3457-00099-2026',plazaIds:[5101,5001]});");
E("currentInstitucionId=500; DB=INST_DATA[500];");
const gl=E("renderLicencias()");
ok(gl.includes('LA3457-00099-2026')&&gl.includes('🏛️ Instituto Regional Federal'),'Gestión de Licencias muestra la licencia de la otra institución que afecta una plaza de acá');
ok(gl.includes('Gestionada por Instituto Regional Federal'),'queda en modo consulta (la gestiona la otra institución)');
const fila=gl.split('LA3457-00099-2026')[1].split('</tr>')[0];
ok(!fila.includes('Aprobar'),'sin botones de aprobar en la licencia ajena');
ok(fila.includes('01-GEN I')&&fila.includes('#fef3c7'),'resalta la plaza de esta institución');
// Historial de la plaza: incluye la licencia cargada en la otra institución
E("verHistorialPlaza('01-GEN I',500)");
const hp=(w.document.querySelector('.main-content')||{}).innerHTML||'';
ok(hp.includes('LA3457-00099-2026')&&!hp.includes('Cargada en'),'el historial de la plaza incluye la licencia de la otra institución');
E("openVerPlaza(5001)");
const vp=(w.document.querySelector('.main-content')||{}).innerHTML||'';
ok(vp.includes('Licencias asociadas a esta plaza (2)')&&vp.includes('LA3457-00099-2026'),'la ficha de la plaza cuenta la licencia de la otra institución');
E("currentUser=USUARIOS.find(u=>u.rol==='admin');"); const rd=E("renderDocentes('32485','lista')"); ok(rd.includes('acc-menu')&&rd.includes('Sancuns'),'vista Docentes: busca por DNI y muestra menú de acciones'); ok(E("renderPreceptoresAdmin()").includes('Preceptores'),'vista Preceptores se dibuja'); E("currentInstitucionId=500; DB=INST_DATA[500];"); const vpz=E("renderPlazas()"); ok(vpz.includes('acc-menu')&&vpz.includes('01-GEN I'),'vista Plazas con menú de acciones'); const vl=E("renderLicencias('todas')"); ok(vl.includes('acc-menu')&&vl.includes('LA3457-00099-2026'),'vista Licencias con menú e incluye la externa'); const vd=E("renderDesignaciones('','todas')"); ok(vd.includes('acc-menu')&&vd.includes('Notificación'),'vista Designaciones con menú (notificación adentro)'); ok(E("_tablaDesigHTML('gen i')").includes('01-GEN I')&&!E("_tablaDesigHTML('zzz')").includes('01-GEN I'),'búsqueda en Designaciones'); // ── Operaciones con alumnos: pre-inscripciones, armado y pases ──
E(`currentUser=USUARIOS.find(u=>u.rol==='admin'); currentInstitucionId=500; DB=INST_DATA[500]; luaEnsure(DB); luaEnsure(INST_DATA[501]);
  DB.cursos.push({id:1,nombre:'1°A',estado:'activo'},{id:2,nombre:'2°A',estado:'activo'}); INST_DATA[501].cursos.push({id:3,nombre:'2°B',estado:'activo'});
  DB.preinscripciones.push({id:71,dni:'50111222',apellido:'Paz',nombres:'Ana',nombre:'Paz, Ana',curso:'1°A',anio:2026,estado:'Aceptado',alumnoId:null},
                           {id:72,dni:'50111333',apellido:'Ruiz',nombres:'Leo',nombre:'Ruiz, Leo',curso:'2°A',anio:2026,estado:'Aceptado',alumnoId:null});
  DB.alumnos.push({id:81,nombre:'Gómez, Juan',dni:'49000111',curso:'1°A',estado:'activo'});
  DB.movimientosAlumnos.push({id:91,alumnoId:81,anio:2026,fecha:'2026-03-01',curso:'1°A',estado:'En transición',motivo:'Aprobacion de año'});`);
E("luaPiNueva(71)"); w.document.getElementById('lua-pi-nom').value='Ana María'; E("luaPiGuardar(71)");
ok(E("DB.preinscripciones.find(p=>p.id===71).nombre")==='Paz, Ana María','editar pre-inscripción');
E("luaF={armCurso:'2°A'}");
const arm=E("luaArmado()");
ok(arm.includes('Ruiz, Leo')&&arm.includes('Gómez, Juan')&&!arm.includes('Paz, Ana'),'armado: sólo los habilitados para 2°A (pre-inscripto a 2°A y el que aprobó 1°)');
E("luaF={armCurso:'1°A'}"); const arm1=E("luaArmado()");
ok(arm1.includes('Paz, Ana')&&!arm1.includes('Gómez, Juan'),'armado: 1°A muestra su pre-inscripta y no al que pasa a 2°');
// Tildar un alumno del sistema y cambiarle el estado
E("luaTab='preinsc'; document.querySelector('.main-content').innerHTML=luaPreinsc();");
const cb=w.document.querySelector('.lua-pi[value="A81"]'); ok(cb&&!cb.disabled,'el alumno del sistema se puede tildar');
cb.checked=true; w.document.getElementById('lua-pi-estado').value='En espera'; E("luaPiEstado()");
ok(E("DB.preinscripciones.some(p=>p.alumnoSistemaId===81&&p.estado==='En espera')")&&E("luaAlumnosSinPreinsc().every(a=>a.id!==81)"),'al tildarlo y grabar estado pasa a ser una pre-inscripción real, sin duplicarse');
E("DB.preinscripciones=DB.preinscripciones.filter(p=>p.alumnoSistemaId!==81)");
// Pase saliente habilitado por 500 hacia 501
E("luaPaseHabilitar()"); w.document.getElementById('lua-ph-al').value='81'; w.document.getElementById('lua-ph-dest').value='501'; E("luaPaseHabDestino()"); E("luaPaseHabGuardar()");
ok(E("INST_DATA[501].pases.some(p=>p.rol==='destino'&&p.estado==='Pendiente destino'&&p.alumnoDni==='49000111')"),'habilitar pase: llega a la otra institución como pendiente de aceptación');
E("currentInstitucionId=501; DB=INST_DATA[501];");
E("luaSub.pases='solicitud'"); ok(E("luaPases()").includes('Pases habilitados por otros establecimientos'),'el destino ve el pase para aceptar');
const pid=E("DB.pases.find(p=>p.rol==='destino').pedidoId");
E("luaPaseAceptarDestino("+pid+")"); w.document.getElementById('lua-pa-curso').value='2°B'; E("luaPaseAceptarOk("+pid+")");
ok(E("DB.alumnos.some(a=>a.dni==='49000111'&&a.curso==='2°B'&&a.estado==='activo')"),'al aceptar, el alumno queda inscripto en el destino');
ok(E("INST_DATA[500].alumnos.find(a=>a.id===81).estado")==='trasladado'&&E("INST_DATA[500].pases.find(p=>p.pedidoId==="+pid+").estado")==='Autorizado','en el origen queda trasladado y el pase otorgado');
// Pase entrante desde una escuela fuera del sistema
E("currentInstitucionId=500; DB=INST_DATA[500]; luaPaseNuevo();"); w.document.getElementById('lua-ps-dni').value='51000999'; E("luaPaseBuscar()");
ok(E("luaGet('lua-ps-org')")==='ext','si no está en el sistema propone "fuera del sistema"');
w.document.getElementById('lua-ps-ape').value='Sosa'; w.document.getElementById('lua-ps-nom').value='Eva'; w.document.getElementById('lua-ps-ext').value='Esc. N° 12 Concordia'; w.document.getElementById('lua-ps-curso').value='1°A'; E("luaPaseGuardar()");
const pe=E("DB.pases.find(p=>p.origenExterno).pedidoId"); w.confirm=()=>true; E("luaPaseConfirmarExterno("+pe+")");
ok(E("DB.alumnos.some(a=>a.dni==='51000999'&&a.curso==='1°A')"),'pase desde escuela externa: al confirmar se da el alta');
// ── POF / PON (administrador) ──
E("currentUser=USUARIOS.find(u=>u.rol==='admin'); currentInstitucionId=501; DB=INST_DATA[501];");
E("DB.licencias.push({id:14,docenteId:9002,tipo:'Art. 13',desde:'2020-01-01',hasta:'2099-01-01',estado:'aprobada',plazaIds:[5101],nroExp:'LA-POF-1'}); DB.plazas.push({id:5199,nroPlaza:'09-VAC',materia:'Física',curso:'5°A',turno:'Mañana',horasCatedra:3,estado:'activa'}); const dd=INST_DATA[501].docentes.find(x=>x.id===9002); dd.sexo='F'; dd.dni='32.485.908';");
const pof=E("renderPOF('profesores')");
ok(pof.includes('07-BIO3')&&pof.includes('Biología')&&pof.includes('32485908'),'POF › Profesores lista plaza, asignatura y DNI');
ok(!/PP\|PT|IN\|EX/.test(pof),'POF sin columnas PP|PT ni IN|EX');
ok(pof.includes('Art. 13'),'el estado muestra la licencia vigente del cargo');
ok(E("pofContenido('vacias')").includes('09-VAC'),'POF › Plazas vacías');
ok(E("pofContenido('horas')").includes('3°A'),'POF › Hora por año y división');
ok(E("pofContenido('completa')").includes('VACANTE'),'POF completa incluye vacantes');
ok(E("pofContenido('estructura')").includes('Cuerpo docente'),'POF › Estructura organizacional');
E("pofVerCargo(5101,2,null)"); const mc=(w.document.querySelector('.modal-body')||w.document.body).innerHTML;
ok(mc.includes('LA-POF-1')&&mc.includes('Designación'),'clic en el cargo: designación y licencias del cargo');
E("currentUser=USUARIOS.find(u=>u.id===777); currentInstitucionId=500; DB=INST_DATA[500];");
const pofDir=E("renderPOF('directivos')");
ok(pofDir.includes('POF / PON')&&pofDir.includes('01-GEN I')&&!pofDir.includes('pofCambiarInstitucion'),'el director consulta la POF de su institución (sin selector de otras)');
// ── Curso de adultos: cuadro de calificación ──
E(`currentUser=USUARIOS.find(u=>u.rol==='admin'); currentInstitucionId=500; DB=INST_DATA[500]; luaEnsure(DB);
  DB.cursos.push({id:9,nombre:'A - 1°UP8 - Noche',adultos:true,estado:'activo',nivelAdultos:'Nivel II'});
  DB.alumnos.push({id:301,nombre:'Alanis, Emanuel Brian',apellido:'Alanis',nombres:'Emanuel Brian',dni:'41.611.913',curso:'A - 1°UP8 - Noche',estado:'activo'},
                  {id:302,nombre:'Arce, Jonathan Eduardo',apellido:'Arce',nombres:'Jonathan Eduardo',dni:'38055388',curso:'A - 1°UP8 - Noche',estado:'activo'});
  luaEnsure(DB);`);
ok(E("esCursoAdultos('A - 1°UP8 - Noche')")&&!E("esCursoAdultos('1°A')"),'detecta cursos de adultos');
E("document.querySelector('.main-content').innerHTML=aduEditorHTML('A - 1°UP8 - Noche','Operador Informático Básico','lua')");
const ed=w.document.querySelector('.main-content').innerHTML;
ok(ed.includes('Módulo IV')&&ed.includes('ALANIS EMANUEL BRIAN')&&ed.includes('41611913'),'editor del cuadro: módulos I–IV, nombre y DNI');
const sels=w.document.querySelectorAll('tr[data-al="301"] .adu-m'); sels.forEach(s=>{s.value='A'}); E("aduSugerir(document.querySelector('tr[data-al=\"301\"] .adu-m'))");
ok(w.document.querySelector('tr[data-al="301"] .adu-e').value==='Aprobado','sugiere Aprobado con todos los módulos aprobados');
w.document.querySelector('tr[data-al="302"] .adu-m').value='NA'; E("aduSugerir(document.querySelector('tr[data-al=\"302\"] .adu-m'))");
ok(w.document.querySelector('tr[data-al="302"] .adu-e').value==='No Aprobado','sugiere No Aprobado si hay un módulo no aprobado');
w.document.querySelector('tr[data-al="301"] .adu-as').value='90%'; w.document.getElementById('adu-com').value='UP Nº 8';
E("aduGrabar('A - 1°UP8 - Noche','Operador Informático Básico','lua',true)");
ok(E("DB.calificacionesAdultos.find(r=>r.alumnoId===301).estado")==='Aprobado'&&E("DB.calificacionesAdultos.find(r=>r.alumnoId===301).asistencia")==='90%','guarda el cuadro');
const doc=(w.document.querySelector('.lua-doc')||w.document.body).innerHTML;
ok(doc.includes('Cuadro de Calificación')&&doc.includes('Coordinación Departamental de Educación de Jóvenes y Adultos')&&doc.includes('Comisión: <strong>UP Nº 8')&&doc.includes('Nivel II')&&doc.includes('Firma y Aclaración del Coordinador Departamental de J. y A.'),'documento con el formato de la Coordinación de J. y A.');
ok((doc.match(/<tr>/g)||[]).length>=21,'el cuadro impreso tiene al menos 20 renglones');
luaF={};
E("luaF={bnC:'A - 1°UP8 - Noche'}");
ok(E("luaBolNotas()").includes('curso de adultos'),'Boletines › carga de notas usa el cuadro de adultos');
E("INST_DATA[500].designaciones[0].estado='baja';");
ok(E("JSON.stringify(sgeCuentasConRolDistinto().map(x=>x.rol))")==='["docente"]','si termina el cargo directivo, sugiere volver a Docente');
process.exit(); },800);
