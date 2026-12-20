// Carga la librería de Firebase y la capa js/sge-firebase.js sólo cuando
// corresponde (ver SGE_FIREBASE_ACTIVO en js/sge-config.js). En GitHub Pages no
// se descarga nada de esto. Se usa document.write para que se ejecuten en orden,
// antes de que termine de cargar la página (igual que si estuvieran en el HTML).
(function () {
  if (!window.SGE_FIREBASE_ACTIVO) return;
  ['vendor/firebase-13.5.1/firebase-app-compat.js', 'vendor/firebase-13.5.1/firebase-auth-compat.js',
   'vendor/firebase-13.5.1/firebase-firestore-compat.js', 'vendor/firebase-13.5.1/firebase-functions-compat.js',
   'js/sge-fb-plan.js', 'js/sge-firebase.js']
    .forEach(function (src) { document.write('<script src="' + src + '"><\/script>'); });
})();
