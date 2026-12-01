/* =========================================================
   app.js · Lógica de GeoPWA UTXJ
   1. Geolocalización (getCurrentPosition + watchPosition) con Leaflet
   2. Cámara Web        (MediaDevices.getUserMedia)
   3. Vibración háptica (Vibration API)
   4. Service Worker

   Requisito: ejecutar en HTTPS o localhost (contexto seguro).
   ========================================================= */
'use strict';

/* ---------------------------------------------------------
   Configuración
   --------------------------------------------------------- */
const CENTRO_INICIAL = [23.6345, -102.5528]; // Vista inicial: México
const ZOOM_INICIAL = 5;
const ZOOM_UBICACION = 16;

// Opciones de precisión de la Geolocation API
const OPCIONES_GPS = {
  enableHighAccuracy: true, // usa el GPS de alta precisión
  timeout: 10000,           // máximo 10 s para responder
  maximumAge: 0             // no reutilizar posiciones en caché
};

const RADIO_LLEGADA_M = 25;                      // distancia para considerar "llegada"
const PATRON_LLEGADA = [200, 100, 200, 100, 600]; // vibración al llegar al destino


/* ---------------------------------------------------------
   Referencias al DOM
   --------------------------------------------------------- */
const $ = (id) => document.getElementById(id);

const el = {
  aviso: $('aviso-seguridad'), avisoMapa: $('aviso-mapa'), red: $('red'), panel: $('panel'), btnPlegar: $('btn-plegar'),
  // Geolocalización
  btnUbicar: $('btn-ubicar'), btnSeguir: $('btn-seguir'), estado: $('estado'),
  coordenadas: $('coordenadas'), precision: $('precision'), hora: $('hora'), distancia: $('distancia'),
  // Cámara
  visor: $('visor'), video: $('video'),
  btnCamAbrir: $('btn-cam-abrir'), btnCamApagar: $('btn-cam-apagar'),
  btnCamFoto: $('btn-cam-foto'), btnCamCambiar: $('btn-cam-cambiar'),
  camEstado: $('cam-estado'),
  fotoFigura: $('foto-figura'), foto: $('foto'), fotoDescarga: $('foto-descarga'),
  // Vibración
  tarjetaVib: $('panel'), vibEstado: $('vib-estado'), btnVibStop: $('btn-vib-stop')
};

/** Muestra un mensaje en un elemento de estado. tipo: 'info' | 'ok' | 'error' */
function mostrar(elemento, texto, tipo = 'info') {
  elemento.textContent = texto;
  elemento.className = `estado ${tipo}`;
}

/** Aviso si la página no está en un contexto seguro (HTTPS/localhost). */
function verificarContextoSeguro() {
  if (!window.isSecureContext) el.aviso.hidden = false;
}

/* =========================================================
   1. GEOLOCALIZACIÓN + MAPA (Leaflet)
   ========================================================= */
let mapa = null;
let marcador = null;
let circulo = null;
let ruta = null;               // línea del recorrido durante el seguimiento
let destino = null;            // L.LatLng del destino fijado en el mapa
let marcadorDestino = null;
let idSeguimiento = null;      // id devuelto por watchPosition
let yaLlego = false;           // evita repetir la vibración de llegada

/** Crea el mapa una sola vez (evita "Map container is already initialized"). */
function mostrarAvisoMapa(texto) {
  el.avisoMapa.textContent = texto;
  el.avisoMapa.hidden = !texto;
}

function iniciarMapa() {
  if (typeof L === 'undefined') {
    mostrarAvisoMapa('⚠️ No se pudo cargar el mapa (Leaflet). Revisa tu conexión y recarga la página.');
    mostrar(el.estado, 'No se pudo cargar Leaflet. Conéctate a internet al menos una vez.', 'error');
    return;
  }
  mapa = L.map('mapa', { zoomControl: false }).setView(CENTRO_INICIAL, ZOOM_INICIAL);
  L.control.zoom({ position: 'bottomleft' }).addTo(mapa);
  const capaBase = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; Colaboradores de <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
  }).addTo(mapa);

  // Si los cuadros del mapa no llegan (sin internet o bloqueados) lo avisamos en pantalla
  capaBase.on('tileerror', () => mostrarAvisoMapa('⚠️ No cargan los cuadros del mapa. Revisa tu conexión a internet.'));
  capaBase.on('tileload', () => mostrarAvisoMapa(''));

  // Reto: un clic en el mapa fija el destino
  mapa.on('click', (e) => fijarDestino(e.latlng));
}

/** Centra el mapa y crea o mueve el marcador y el círculo de precisión. */
function actualizarMapa(lat, lng, precision) {
  if (!mapa) return;
  mapa.setView([lat, lng], Math.max(mapa.getZoom(), ZOOM_UBICACION));

  if (marcador) {
    marcador.setLatLng([lat, lng]);
    circulo.setLatLng([lat, lng]).setRadius(precision);
  } else {
    marcador = L.marker([lat, lng]).addTo(mapa).bindPopup('Ubicación actual');
    circulo = L.circle([lat, lng], { radius: precision, color: '#0d9488', weight: 1 }).addTo(mapa);
  }
}

/** Fija (o mueve) el marcador de destino y reinicia el aviso de llegada. */
function fijarDestino(latlng) {
  destino = latlng;
  yaLlego = false;
  if (marcadorDestino) {
    marcadorDestino.setLatLng(latlng);
  } else {
    marcadorDestino = L.circleMarker(latlng, {
      radius: 9, color: '#ea580c', fillColor: '#ea580c', fillOpacity: 0.85
    }).addTo(mapa).bindTooltip('Destino');
  }
  el.distancia.textContent = 'Esperando ubicación...';
  if (marcador) calcularDistancia(marcador.getLatLng().lat, marcador.getLatLng().lng);
}

/** Calcula la distancia al destino y vibra una vez al llegar. */
function calcularDistancia(lat, lng) {
  if (!destino || !mapa) return;
  const metros = mapa.distance([lat, lng], destino);
  el.distancia.textContent = metros >= 1000 ? `${(metros / 1000).toFixed(2)} km` : `${Math.round(metros)} m`;

  if (metros <= RADIO_LLEGADA_M && !yaLlego) {
    yaLlego = true;
    vibrar(PATRON_LLEGADA);
    mostrar(el.estado, '🎉 ¡Llegaste a tu destino!', 'ok');
  }
}

/** Procesa una posición: actualiza datos en pantalla, mapa y distancia. */
function procesarPosicion(posicion) {
  const { latitude, longitude, accuracy } = posicion.coords;

  el.coordenadas.textContent = `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`;
  el.precision.textContent = `±${Math.round(accuracy)} m`;
  el.hora.textContent = new Date(posicion.timestamp).toLocaleTimeString('es-MX');

  actualizarMapa(latitude, longitude, accuracy);
  calcularDistancia(latitude, longitude);
}

function terminarBusqueda() {
  el.btnUbicar.disabled = false;
  el.btnUbicar.textContent = '📍 Obtener Ubicación';
}

/** Éxito de getCurrentPosition. */
function alExito(posicion) {
  procesarPosicion(posicion);
  if (marcador) marcador.bindPopup('Ubicación actual').openPopup();
  if (!yaLlego) mostrar(el.estado, 'Ubicación obtenida correctamente.', 'ok');
  terminarBusqueda();
}

/** Error de geolocalización (códigos de la Geolocation API). */
function alError(err) {
  let mensaje;
  switch (err.code) {
    case err.PERMISSION_DENIED:      // código 1
      mensaje = 'Permiso denegado (1): autoriza el acceso a tu ubicación en el navegador y en el sistema operativo.';
      if (idSeguimiento !== null) detenerSeguimiento(); // sin permiso no tiene sentido seguir
      break;
    case err.POSITION_UNAVAILABLE:   // código 2
      mensaje = 'Ubicación no disponible (2): revisa tu señal GPS o tu conexión de red.';
      break;
    case err.TIMEOUT:                // código 3
      mensaje = 'Tiempo de espera agotado (3): inténtalo de nuevo.';
      break;
    default:
      mensaje = `Error desconocido: ${err.message}`;
  }
  mostrar(el.estado, mensaje, 'error');
  terminarBusqueda();
}

/** Botón "Obtener Ubicación": una sola lectura. */
function obtenerUbicacion() {
  if (!('geolocation' in navigator)) {                      // 1. validar soporte
    mostrar(el.estado, 'Tu navegador no soporta la Geolocation API.', 'error');
    return;
  }
  el.btnUbicar.disabled = true;                              // 2. solicitar posición
  el.btnUbicar.textContent = 'Buscando...';
  mostrar(el.estado, 'Solicitando ubicación...', 'info');
  navigator.geolocation.getCurrentPosition(alExito, alError, OPCIONES_GPS); // 3. extraer datos en alExito
}

/** Reto de ampliación: seguimiento continuo con watchPosition(). */
function iniciarSeguimiento() {
  if (!('geolocation' in navigator)) {
    mostrar(el.estado, 'Tu navegador no soporta la Geolocation API.', 'error');
    return;
  }
  yaLlego = false;
  if (mapa && ruta) { mapa.removeLayer(ruta); ruta = null; }

  idSeguimiento = navigator.geolocation.watchPosition((pos) => {
    procesarPosicion(pos);
    if (mapa) {
      const punto = [pos.coords.latitude, pos.coords.longitude];
      if (!ruta) ruta = L.polyline([punto], { color: '#ea580c', weight: 4 }).addTo(mapa);
      else ruta.addLatLng(punto);
    }
    if (!yaLlego) mostrar(el.estado, 'Seguimiento activo: moviéndote en tiempo real.', 'ok');
  }, alError, OPCIONES_GPS);

  el.btnSeguir.textContent = '⏹ Detener seguimiento';
  el.btnSeguir.classList.add('activo');
  el.btnSeguir.setAttribute('aria-pressed', 'true');
  mostrar(el.estado, 'Iniciando seguimiento...', 'info');
}

function detenerSeguimiento() {
  if (idSeguimiento !== null) navigator.geolocation.clearWatch(idSeguimiento);
  idSeguimiento = null;
  el.btnSeguir.textContent = '🧭 Iniciar seguimiento';
  el.btnSeguir.classList.remove('activo');
  el.btnSeguir.setAttribute('aria-pressed', 'false');
}

/* =========================================================
   Utilidad común: errores de getUserMedia (cámara)
   ========================================================= */
function describirErrorMedia(err, dispositivo) {
  switch (err.name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return `Permiso denegado: autoriza el acceso a ${dispositivo} en el navegador y en el sistema operativo.`;
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return `No se encontró ${dispositivo} en este dispositivo.`;
    case 'NotReadableError':
    case 'TrackStartError':
      return `No se pudo acceder a ${dispositivo}: otra aplicación lo está usando.`;
    case 'OverconstrainedError':
      return `${dispositivo} no cumple con las restricciones solicitadas.`;
    case 'SecurityError':
      return 'Bloqueado por seguridad: usa HTTPS o localhost.';
    case 'AbortError':
      return `El acceso a ${dispositivo} fue interrumpido. Inténtalo de nuevo.`;
    default:
      return `Error inesperado (${err.name || 'desconocido'}): ${err.message}`;
  }
}

/** Libera todas las pistas de un stream (apaga la luz de la cámara). */
function detenerStream(stream) {
  if (stream) stream.getTracks().forEach((pista) => pista.stop());
}

/* =========================================================
   2. CÁMARA WEB · MediaDevices API
   ========================================================= */
let streamCamara = null;
let caraCamara = 'user';       // 'user' = frontal · 'environment' = trasera
let urlFoto = null;

async function activarCamara() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    mostrar(el.camEstado, 'Tu navegador no soporta MediaDevices.getUserMedia (¿contexto inseguro?).', 'error');
    return;
  }

  apagarCamara(false);   // si había una cámara abierta, la libera antes de abrir otra
  mostrar(el.camEstado, 'Solicitando acceso a la cámara...', 'info');

  try {
    streamCamara = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: caraCamara }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false
    });

    el.video.srcObject = streamCamara;
    await el.video.play().catch(() => {});          // algunos navegadores ya reproducen por autoplay

    el.visor.classList.add('activa');
    el.visor.classList.toggle('espejo', caraCamara === 'user');
    el.btnCamAbrir.disabled = true;
    el.btnCamApagar.disabled = false;
    el.btnCamFoto.disabled = false;
    el.btnCamCambiar.disabled = false;
    mostrar(el.camEstado, 'Cámara activa.', 'ok');
  } catch (err) {
    mostrar(el.camEstado, describirErrorMedia(err, 'la cámara'), 'error');
  }
}

function apagarCamara(actualizarEstado = true) {
  detenerStream(streamCamara);
  streamCamara = null;
  el.video.srcObject = null;
  el.visor.classList.remove('activa', 'espejo');
  el.btnCamAbrir.disabled = false;
  el.btnCamApagar.disabled = true;
  el.btnCamFoto.disabled = true;
  el.btnCamCambiar.disabled = true;
  if (actualizarEstado) mostrar(el.camEstado, 'Cámara inactiva.', 'info');
}

function cambiarCamara() {
  caraCamara = caraCamara === 'user' ? 'environment' : 'user';
  activarCamara();
}

/** Captura el fotograma actual del video en un canvas y lo muestra como imagen. */
function tomarFoto() {
  if (!streamCamara || !el.video.videoWidth) {
    mostrar(el.camEstado, 'La cámara aún no está lista.', 'error');
    return;
  }
  const lienzo = document.createElement('canvas');
  lienzo.width = el.video.videoWidth;
  lienzo.height = el.video.videoHeight;
  lienzo.getContext('2d').drawImage(el.video, 0, 0, lienzo.width, lienzo.height);

  lienzo.toBlob((blob) => {
    if (!blob) { mostrar(el.camEstado, 'No se pudo generar la foto.', 'error'); return; }
    if (urlFoto) URL.revokeObjectURL(urlFoto);       // libera la foto anterior
    urlFoto = URL.createObjectURL(blob);
    el.foto.src = urlFoto;
    el.fotoDescarga.href = urlFoto;
    el.fotoFigura.hidden = false;
    mostrar(el.camEstado, `Foto capturada (${lienzo.width}×${lienzo.height}).`, 'ok');
    vibrar(40);                                      // retroalimentación háptica breve
  }, 'image/png');
}

/* =========================================================
   3. VIBRACIÓN HÁPTICA · Vibration API
   ========================================================= */

/** Vibra con un número (ms) o un patrón [vibra, pausa, vibra, ...]. Devuelve true si pudo. */
function vibrar(patron) {
  // Retroalimentación visual: así se puede probar también en equipos sin motor de vibración
  el.tarjetaVib.classList.remove('vibrando');
  void el.tarjetaVib.offsetWidth;                     // reinicia la animación
  el.tarjetaVib.classList.add('vibrando');

  if (!('vibrate' in navigator)) return false;
  return navigator.vibrate(patron);                   // Chrome exige un gesto previo del usuario
}

function probarVibracion(patron) {
  if (!('vibrate' in navigator)) {
    mostrar(el.vibEstado, 'Este dispositivo o navegador no soporta la Vibration API (p. ej. escritorio o Safari en iPhone). Se muestra solo la animación.', 'error');
    vibrar(patron);
    return;
  }
  const resultado = vibrar(patron);
  mostrar(el.vibEstado, resultado ? `Vibrando con el patrón [${patron.join(', ')}] ms.` : 'El navegador bloqueó la vibración (requiere interacción del usuario).', resultado ? 'ok' : 'error');
}

/* =========================================================
   INTERFAZ · pestañas, panel plegable y estado de red
   ========================================================= */
function activarPestana(nombre) {
  document.querySelectorAll('.tab').forEach((tab) => {
    const activa = tab.dataset.tab === nombre;
    tab.classList.toggle('activa', activa);
    tab.setAttribute('aria-selected', String(activa));
  });
  document.querySelectorAll('.vista').forEach((vista) => { vista.hidden = vista.id !== `vista-${nombre}`; });

  // Si el usuario sale de la pestaña de cámara, la apagamos para no dejarla encendida
  if (nombre !== 'camara' && streamCamara) apagarCamara();
}

function alternarPanel() {
  const plegado = el.panel.classList.toggle('plegado');
  el.btnPlegar.setAttribute('aria-expanded', String(!plegado));
}

function pintarRed() {
  const enLinea = navigator.onLine;
  el.red.textContent = enLinea ? 'En línea' : 'Sin conexión';
  el.red.className = `chip-red ${enLinea ? 'on' : 'off'}`;
}

/* =========================================================
   Limpieza al salir o ocultar la página
   ========================================================= */
function liberarTodo() {
  apagarCamara(false);
  detenerSeguimiento();
  if ('vibrate' in navigator) navigator.vibrate(0);
}

window.addEventListener('pagehide', liberarTodo);
document.addEventListener('visibilitychange', () => {
  // Si el usuario cambia de pestaña, apagamos la cámara para no dejarla encendida
  if (document.hidden && streamCamara) apagarCamara();
});

/* =========================================================
   4. SERVICE WORKER
   ========================================================= */
function registrarServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js')
      .then((reg) => console.log('Service Worker registrado:', reg.scope))
      .catch((err) => console.error('Error al registrar el Service Worker:', err));
  });
}

/* =========================================================
   Inicio y eventos
   ========================================================= */
verificarContextoSeguro();
iniciarMapa();

el.btnUbicar.addEventListener('click', obtenerUbicacion);
el.btnSeguir.addEventListener('click', () => (idSeguimiento === null ? iniciarSeguimiento() : detenerSeguimiento()));

el.btnCamAbrir.addEventListener('click', activarCamara);
el.btnCamApagar.addEventListener('click', () => apagarCamara());
el.btnCamFoto.addEventListener('click', tomarFoto);
el.btnCamCambiar.addEventListener('click', cambiarCamara);

document.querySelectorAll('.btn-vib').forEach((boton) => {
  boton.addEventListener('click', () => probarVibracion(JSON.parse(boton.dataset.patron)));
});
el.btnVibStop.addEventListener('click', () => {
  if ('vibrate' in navigator) navigator.vibrate(0);
  mostrar(el.vibEstado, 'Vibración detenida.', 'info');
});

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => activarPestana(tab.dataset.tab));
});
el.btnPlegar.addEventListener('click', alternarPanel);
window.addEventListener('online', pintarRed);
window.addEventListener('offline', pintarRed);
pintarRed();

registrarServiceWorker();
