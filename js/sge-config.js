// Configuración pública del SGE Secundaria.
// La configuración web de Firebase (apiKey, projectId…) también es PÚBLICA por
// diseño: lo que protege los datos son las reglas de Firestore (firestore.rules)
// y las Cloud Functions, no esta clave.
// La "publishable key" (o anon key) de Supabase es PÚBLICA por diseño: lo que
// protege los datos son las políticas RLS de la base, no esta clave.
// NUNCA pongas acá la "service_role" / "secret" key.
window.SGE_CONFIG = {
  // Completar con los datos del proyecto (Supabase → Project Settings → API).
  // Mientras supabaseUrl quede vacío, el sistema sigue funcionando como antes
  // (Google Sheets), para poder migrar sin cortar el servicio.
  supabaseUrl: '',
  supabaseKey: '',

  // Dominio ficticio para los usuarios (Supabase Auth usa e-mail como login).
  // ".invalid" está reservado: nunca se le envía un correo a nadie.
  emailDominio: 'sge.invalid',

  // Cierre automático de sesión por inactividad (minutos).
  inactividadMin: 30,

  // Cada cuántos segundos se buscan cambios hechos desde otros dispositivos.
  sondeoSeg: 20,

  // ── Firebase ──────────────────────────────────────────────────────────────
  // Configuración web del proyecto (Firebase → Configuración del proyecto →
  // Tus apps → App web → firebaseConfig). Mientras apiKey quede vacío, el
  // sistema sigue funcionando como antes (Google Sheets).
  // En Firebase Hosting la configuración completa (con apiKey) se lee del propio
  // sitio (/__/firebase/init.json), así que alcanza con el projectId.
  firebase: {
    projectId: 'sge-secundaria-f2221',
    authDomain: 'sge-secundaria-f2221.firebaseapp.com',
  },
  firebaseRegion: 'southamerica-east1',
  // Firebase se usa sólo en estos dominios (Firebase Hosting). En el resto
  // (p. ej. cesar385.github.io) sigue la versión con Google Sheets, así las dos
  // conviven mientras se prueba la nueva.
  firebaseDominios: ['.web.app', '.firebaseapp.com'],
};
(function () {
  const C = window.SGE_CONFIG, h = location.hostname;
  // Pruebas locales con los emuladores: http://127.0.0.1:5000/?emuladores=1
  if (/^(localhost|127\.0\.0\.1)$/.test(h) && /[?&]emuladores=1\b/.test(location.search)) {
    C.firebase = { apiKey: 'demo', authDomain: 'demo-sge.firebaseapp.com', projectId: 'demo-sge', appId: 'demo' };
    C.firebaseEmuladores = true;
    C.firebaseDominios = [h];
  }
  const enDominio = (C.firebaseDominios || []).some((d) => h === d || (d.charAt(0) === '.' && h.endsWith(d)));
  if (enDominio && C.firebase && !C.firebase.apiKey) {
    // Configuración pública que publica Firebase Hosting. Se pide de forma
    // síncrona porque el resto de la página la necesita al cargar.
    try {
      const x = new XMLHttpRequest();
      x.open('GET', '/__/firebase/init.json', false);
      x.send();
      if (x.status === 200) C.firebase = Object.assign({}, JSON.parse(x.responseText), C.firebase);
    } catch (e) { console.error('SGE: no se pudo leer la configuración de Firebase', e); }
  }
  window.SGE_FIREBASE_ACTIVO = !!(C.firebase && C.firebase.apiKey && enDominio);
  window.SGE_SUPABASE_ACTIVO = !window.SGE_FIREBASE_ACTIVO && !!(C.supabaseUrl && C.supabaseKey);
  window.SGE_SERVIDOR_ACTIVO = window.SGE_FIREBASE_ACTIVO || window.SGE_SUPABASE_ACTIVO;
})();
