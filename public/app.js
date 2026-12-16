import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, EmailAuthProvider, reauthenticateWithCredential } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  getFirestore, collection, doc, getDoc, getDocs, writeBatch as loteFirestore,
  onSnapshot, query, where, or, orderBy, documentId, startAfter, limit, getDocsFromServer, runTransaction, serverTimestamp, arrayUnion, arrayRemove, deleteField
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { getMessaging, getToken, isSupported } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging.js';
import { firebaseConfig, VAPID_KEY, NOMBRE, DOMINIO, SUFIJO_PIN } from './config.js';
import { I, T } from './iconos.js';
import { pdfInforme, nombreArchivo, mesLargo, textoBanco } from './informe.js';
import { hoy, enPeriodo, coincidencias, cuadre, ingresosMes, mesActual, addMes, mesNom, fmt, fFecha, r2, expensaDe, aprobados, vigentes, suma, cuenta, saldoTeorico, claveExtra } from './calc.js';

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

// Cada lote administrativo deja una entrada en el mismo commit.
function entradaHistorial(cambios) {
  return { uid: S.user.uid, rol: rol(), usuario: S.perfil.usuario || S.user.email || S.user.uid,
    creado: serverTimestamp(), cambios };
}
function writeBatch(db) {
  const lote = loteFirestore(db), cambios = [];
  function guardar(accion, ref, datos = {}, opciones) {
    const grupo = ref.parent.id;
    if (isStaff() && !['usuarios', 'imagenes'].includes(grupo)) {
      const anterior = grupo === 'egresos' ? S.egresos.find(x => x.id === ref.id)
        : grupo === 'comprobantes' ? S.comps.find(x => x.id === ref.id)
        : grupo === 'casas' ? S.casas[ref.id] : grupo === 'config' ? cfg() : null;
      const resumen = x => Object.fromEntries(['imgId','proveedor','aplicaA','casaId','estado','fecha','monto','categoria','motivo','deudaInicial','inicioMes','saldoInicial','expensas','extras','bancoId']
        .filter(k => x?.[k] !== undefined).map(k => [k,x[k]]));
      cambios.push({ accion, ruta: ref.path, campos: Object.keys(datos), antes: resumen(anterior), despues: resumen(datos) });
    }
    if (accion === 'borrar') lote.delete(ref);
    else if (accion === 'modificar') lote.update(ref, datos);
    else lote.set(ref, datos, opciones);
  }
  return {
    set: (...args) => guardar('guardar', ...args),
    update: (...args) => guardar('modificar', ...args),
    delete: ref => guardar('borrar', ref),
    commit() {
      if (cambios.some(x => x.ruta.startsWith('comprobantes/')))
        lote.set(doc(db, 'actividad', 'pagos'), { fecha: serverTimestamp() });
      if (cambios.length) lote.set(doc(collection(db, 'historial')), entradaHistorial(cambios));
      return lote.commit();
    }
  };
}
async function setDoc(ref, datos, opciones) {
  const b = writeBatch(db); b.set(ref, datos, opciones); await b.commit();
}
async function addDoc(col, datos) {
  const ref = doc(col); await setDoc(ref, datos); return ref;
}
async function updateDoc(ref, datos) {
  const b = writeBatch(db); b.update(ref, datos); await b.commit();
}
async function deleteDoc(ref) {
  const b = writeBatch(db); b.delete(ref); await b.commit();
}

const CATS = ['Seguridad', 'Jardinero', 'Piscinero', 'Luz', 'Agua', 'Mantenimiento', 'Otros'];
const S = { avisos: [], unsubVista: [], user: null, perfil: null, cfg: null, cfgExiste: false, casas: {}, comps: [], egresos: [], unsub: [], ready: false, live: false, onData: null, shared: null, imgs: {} };

// ---------- utilidades ----------
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rol = () => S.perfil?.rol;
const isAdmin = () => rol() === 'admin';            // administrador: todo
const isOper = () => rol() === 'operador';          // operador: gastos, pagos manuales, avisos, categorías
const isStaff = () => isAdmin() || isOper();
const cfg = () => S.cfg;
const view = () => $('#view');
const tsMs = x => x?.creado?.toMillis ? x.creado.toMillis() : Date.now();
const fTs = ts => {
  const d = ts?.toDate ? ts.toDate() : null;
  return d ? d.toLocaleDateString('es-BO') + ' ' + d.toLocaleTimeString('es-BO', { hour: '2-digit', minute: '2-digit' }) : 'recién';
};
function toast(msg, ms = 3000) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove('show'), ms);
}
const casasOrden = () => Object.values(S.casas).sort((a, b) => (a.orden ?? 999) - (b.orden ?? 999) || a.id.localeCompare(b.id));
const expensaHoy = () => expensaDe(cfg(), mesActual());
const cuentaDe = id => S.casas[id] ? cuenta(cfg(), S.casas[id], S.comps) : null;
const saldo = hasta => saldoTeorico(cfg(), S.comps, S.egresos, hasta);
const ESTADOS = { pendiente: ['warn', 'Pendiente'], aprobado: ['ok', 'Aprobado'], rechazado: ['bad', 'Rechazado'], conciliado: ['ok', 'Conciliado'], anulado: ['neu', 'Anulado'], registrado: ['ok', 'Registrado'] };
const chipEstado = e => { const [c, t] = ESTADOS[e] || ['neu', e]; return `<span class="chip ${c}">${t}</span>`; };
function chipDeuda(cu) {
  if (!cu) return '';
  if (cu.deuda <= 0.004) return `<span class="chip ok">${cu.deuda < -0.004 ? 'A favor ' + fmt(-cu.deuda) : 'Al día'}</span>`;
  if (cu.soloMesActual) return '<span class="chip warn">Mes en curso</span>';
  if (cu.mesesAdeudados > 0) return `<span class="chip bad">${cu.mesesAdeudados} ${cu.mesesAdeudados === 1 ? 'mes' : 'meses'}</span>`;
  return '<span class="chip bad">Debe</span>';
}
function normCfg(d) {
  d = d || {};
  return {
    nombre: d.nombre || NOMBRE,
    inicioReal: d.inicioReal === true,
    inicioMes: d.inicioMes || mesActual(),
    saldoInicial: +d.saldoInicial || 0,
    expensas: d.expensas?.length ? d.expensas : [{ desde: d.inicioMes || mesActual(), monto: 550 }],
    extras: d.extras || [],
    categorias: d.categorias?.length ? d.categorias : CATS,
    banco: d.banco || null, cortes: d.cortes || {},
    benef: d.benef || [],
    recordatorio: d.recordatorio !== false,
    ultimoRecordatorio: d.ultimoRecordatorio || ''
  };
}

async function api(action, data = {}) {
  const t = await S.user.getIdToken();
  const r = await fetch('/.netlify/functions/api', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + t },
    body: JSON.stringify({ action, ...data })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || ('Error ' + r.status));
  if (j.avisoHistorial) toast('Operación realizada. No se pudo registrar en el historial.', 6000);
  return j;
}
const notificar = (tipo, id, extra = {}) => api('notificar', { tipo, id, ...extra }).catch(e => console.warn('notificación:', e.message));

// ---------- archivos: imagen/PDF → JPEG comprimido ----------
async function sha256(buf) {
  const h = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
}
function cargarScript(src) {
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('No se pudo cargar ' + src)); document.head.appendChild(s); });
}
function abrirImagen(file) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file); const img = new Image();
    img.onload = () => res(img); img.onerror = () => rej(new Error('No se pudo leer la imagen')); img.src = url;
  });
}
async function cargarPdfJs() {
  if (!window.pdfjsLib) {
    await cargarScript('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js');
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  }
  return window.pdfjsLib;
}
async function pdfACanvas(buf) {
  const pdf = await (await cargarPdfJs()).getDocument({ data: buf }).promise;
  const page = await pdf.getPage(1);
  const v0 = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: Math.min(3, 1600 / Math.max(v0.width, v0.height)) });
  const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  return c;
}
function comprimir(src) {
  const W = src.naturalWidth || src.width, H = src.naturalHeight || src.height;
  let max = 1600, q = 0.75, out = '';
  for (let i = 0; i < 7; i++) {
    const k = Math.min(1, max / Math.max(W, H));
    const c = document.createElement('canvas'); c.width = Math.round(W * k); c.height = Math.round(H * k);
    const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(src, 0, 0, c.width, c.height);
    out = c.toDataURL('image/jpeg', q);
    if (out.length < 700000) return out;
    max *= 0.8; q = Math.max(0.5, q - 0.06);
  }
  return out;
}
async function procesarArchivo(file) {
  const buf = await file.arrayBuffer();
  const hash = await sha256(buf);
  const esPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
  const src = esPdf ? await pdfACanvas(buf.slice(0)) : await abrirImagen(file);
  return { dataUrl: comprimir(src), hash };
}
async function existeDuplicado(hash) {
  if (!isStaff()) return S.propios.some(p => p.hash === hash && p.estado !== 'rechazado');
  const s = await getDocs(query(collection(db, 'comprobantes'), where('hash', '==', hash), limit(10)));
  return s.docs.some(d => d.data().estado !== 'rechazado');
}
async function mostrarImagen(imgId, sel) {
  const box = $(sel); if (!box) return;
  if (!imgId) { box.textContent = 'Sin imagen adjunta'; return; }
  try {
    let data = S.imgs[imgId];
    if (!data) { const s = await getDoc(doc(db, 'imagenes', imgId)); data = s.exists() ? s.data().data : ''; if (data) S.imgs[imgId] = data; }
    const b = $(sel); if (b !== box) return;
    if (!data) { b.textContent = 'Imagen no disponible'; return; }
    b.innerHTML = `<img src="${esc(data)}" alt="comprobante">`;
    b.querySelector('img').onclick = () => verGrande(data);
  } catch (e) { const b = $(sel); if (b) b.textContent = 'No se pudo cargar la imagen'; }
}
function verGrande(data) {
  const ov = $('#ov');
  ov.innerHTML = `<button class="cerrar">${I('cerrar')} Cerrar</button><img src="${esc(data)}">`;
  ov.hidden = false; ov.classList.remove('zoom', 'claro');
  ov.querySelector('.cerrar').onclick = () => { ov.hidden = true; ov.innerHTML = ''; };
  ov.querySelector('img').onclick = () => ov.classList.toggle('zoom');
}
async function verImagenId(imgId) {
  if (!imgId) return toast('Sin imagen');
  let data = S.imgs[imgId];
  if (!data) { const s = await getDoc(doc(db, 'imagenes', imgId)); data = s.exists() ? s.data().data : ''; if (data) S.imgs[imgId] = data; }
  data ? verGrande(data) : toast('Imagen no disponible');
}

// Zona grande para elegir/sacar foto del comprobante
function zonaArchivo(id, titulo, sub) {
  return `<label class="drop" id="${id}" data-t="${esc(titulo)}" data-s="${esc(sub)}">
    <input type="file" accept="image/*,application/pdf" hidden>
    <div class="drop-ic">${T('camara', 'xl')}</div><div class="drop-t">${esc(titulo)}</div><div class="drop-s">${esc(sub)}</div><div class="drop-prev"></div></label>`;
}
function enlazarZona(id, onCambio) {
  const z = $('#' + id), inp = z.querySelector('input');
  const t = z.querySelector('.drop-t'), s = z.querySelector('.drop-s'), pv = z.querySelector('.drop-prev'), ic = z.querySelector('.drop-ic');
  let P = null;
  const poner = (icono, tt, ss) => { ic.innerHTML = T(icono, 'xl'); t.textContent = tt; s.textContent = ss; };
  const cargar = async f => {
    P = null; z.classList.remove('lleno', 'error'); pv.innerHTML = ''; poner('cargando', 'Procesando…', ''); onCambio && onCambio(null);
    try {
      P = await procesarArchivo(f);
      z.classList.add('lleno'); pv.innerHTML = `<img src="${P.dataUrl}">`; poner('ok', 'Comprobante listo', 'Tocá para cambiarlo');
    } catch (e) { P = null; z.classList.add('error'); poner('alerta', 'No se pudo leer el archivo', e.message); }
    onCambio && onCambio(P);
  };
  inp.onchange = e => { const f = e.target.files[0]; inp.value = ''; if (f) cargar(f); };
  return {
    get: () => P, cargar,
    reset: () => { P = null; pv.innerHTML = ''; z.classList.remove('lleno', 'error'); poner('camara', z.dataset.t, z.dataset.s); onCambio && onCambio(null); }
  };
}

// ---------- service worker, compartir y notificaciones ----------
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('message', e => {
    if (e.data?.type === 'nav') { const u = new URL(e.data.url, location.origin); location.hash = u.hash || '#/'; }
  });
}
async function tomarCompartido() {
  if (!new URLSearchParams(location.search).has('share')) return;
  try {
    const c = await caches.open('share-target');
    const r = await c.match('/shared-file');
    if (r) {
      const b = await r.blob();
      S.shared = new File([b], decodeURIComponent(r.headers.get('x-file-name') || 'comprobante'), { type: b.type });
      await c.delete('/shared-file');
    }
  } catch (e) {}
  history.replaceState(null, '', location.pathname + location.hash);
}
const tomandoCompartido = tomarCompartido();

const esIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const instalada = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

// ---------- botón "Instalar app" (se ve solo mientras la app no está instalada) ----------
// Android/Chrome/Edge avisan que se puede instalar (beforeinstallprompt); iPhone no: ahí se muestran los pasos.
let pedidoInstalar = null, recienInstalada = false;
const enModoApp = () => instalada || recienInstalada || matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const puedeInstalar = () => !enModoApp() && (!!pedidoInstalar || esIOS);
const repintarInstalar = () => { pintarHeader(); const b = $('#linst'); if (b) b.hidden = !puedeInstalar(); };
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); pedidoInstalar = e; repintarInstalar(); });
window.addEventListener('appinstalled', () => { pedidoInstalar = null; recienInstalada = true; repintarInstalar(); toast('App instalada ✓ Abrila desde el ícono.', 4000); });
async function instalarApp() {
  if (pedidoInstalar) {
    const p = pedidoInstalar; p.prompt();
    const r = await p.userChoice.catch(() => ({}));
    if (r.outcome === 'accepted') { pedidoInstalar = null; recienInstalada = true; }
    repintarInstalar();
    return;
  }
  const ov = $('#ov');
  ov.innerHTML = `<div class="modal"><h3>Instalar en iPhone / iPad</h3>
    <ol><li>Abrí esta página en <b>Safari</b>.</li>
    <li>Tocá el botón <b>Compartir</b> (el cuadrado con la flecha hacia arriba).</li>
    <li>Elegí <b>"Agregar a inicio"</b> y tocá <b>Agregar</b>.</li>
    <li>Abrí la app desde el ícono nuevo de la pantalla de inicio (así también te llegan los avisos).</li></ol>
    <button class="btn primary block" id="ovok">Entendido</button></div>`;
  ov.hidden = false; ov.classList.add('claro');
  const cerrar = () => { ov.hidden = true; ov.innerHTML = ''; ov.classList.remove('claro'); };
  $('#ovok').onclick = cerrar; ov.onclick = e => { if (e.target === ov) cerrar(); };
}
const avisosPosibles = () => 'Notification' in window && 'serviceWorker' in navigator && VAPID_KEY;

async function registrarToken(pedirPermiso) {
  try {
    if (!avisosPosibles() || !(await isSupported())) {
      if (pedirPermiso) toast(esIOS && !instalada ? 'En iPhone: Compartir → "Agregar a inicio" y abrí la app desde ahí para activar avisos.' : 'Este navegador no admite avisos.', 5000);
      return;
    }
    if (pedirPermiso) {
      const p = await Notification.requestPermission();
      if (p !== 'granted') { toast('Avisos no permitidos'); return; }
    } else if (Notification.permission !== 'granted') return;
    const reg = await navigator.serviceWorker.ready;
    const token = await getToken(getMessaging(app), { vapidKey: VAPID_KEY, serviceWorkerRegistration: reg });
    if (token) await updateDoc(doc(db, 'usuarios', S.user.uid), { tokens: arrayUnion(token) });
    if (pedirPermiso) toast('Avisos activados ✓');
    pintarHeader();
  } catch (e) { console.warn(e); if (pedirPermiso) toast('No se pudieron activar los avisos: ' + e.message, 5000); }
}

// ---------- sesión y datos ----------
onAuthStateChanged(auth, async u => {
  S.unsubVista.forEach(f => f()); S.unsubVista = []; S.banco = []; S.otros = []; S.propios = []; S.general = false; S.cargando = false; S.revision = 0; S.egresos = []; S.titulares = {};
  S.unsub.forEach(f => f()); S.unsub = []; S.ready = false; S.perfil = null; S.imgs = {};
  if (!u) { S.user = null; vLogin(); return; }
  S.user = u;
  try {
    const p = await getDoc(doc(db, 'usuarios', u.uid));
    if (!p.exists()) throw new Error('sin perfil');
    S.perfil = p.data();
  } catch (e) {
    await signOut(auth); vLogin('Este usuario no tiene acceso al sistema.'); return;
  }
  $('#app').innerHTML = '<div class="cargando">Cargando…</div>';
  suscribir();
});

function suscribir() {
  const llegados = new Set();
  const llego = k => {
    if (!llegados.has(k)) { llegados.add(k); if (llegados.size === 5) arranque(); }
    else datosCambiaron();
  };
  const err = e => { console.error(e); toast('Error de datos: ' + (e.code || e.message), 5000); };
  S.unsub.push(onSnapshot(doc(db, 'config', 'general'), s => { S.cfgExiste = s.exists(); S.cfg = normCfg(s.data()); llego('cfg'); }, err));
  S.unsub.push(onSnapshot(collection(db, 'casas'), s => { const m = {}; s.forEach(d => m[d.id] = { id: d.id, ...d.data() }); S.casas = m; llego('casas'); }, err));
  const visibles = (nombre, filtro) => isStaff() ? collection(db, nombre) : query(collection(db, nombre), filtro);
  const casa = S.perfil.casaId || '';
  S.unsub.push(onSnapshot(visibles('comprobantes', where('casaId', '==', casa)), s => {
    S.propios = s.docs.map(d => ({ ...d.data(), id: d.id }));
    S.comps = [...S.propios, ...S.otros]; llego('comps');
  }, err));
  if (isStaff()) S.unsub.push(onSnapshot(collection(db, 'egresos'), s => {
    S.egresos = s.docs.map(d => ({ ...d.data(), id: d.id })); llego('egr');
  }, err));
  else llego('egr');
  // si falla (p. ej. reglas sin publicar) la app igual arranca, sin avisos
  S.unsub.push(onSnapshot(visibles('avisos', or(where('todas', '==', true), where('casas', 'array-contains', casa))), s => { S.avisos = s.docs.map(d => ({ id: d.id, ...d.data() })); llego('av'); }, e => { err(e); S.avisos = []; llego('av'); }));
}

async function arranque() {
  await tomandoCompartido;
  S.ready = true;
  pintarShell();
  registrarToken(false);
  if (S.shared) { location.hash = isStaff() ? '#/admin/pago' : '#/subir'; }
  pila.length = 0; pila.push(location.hash);
  route(true);
}
function datosCambiaron() {
  if (!S.ready) return;
  pintarHeader(); pintarNav();
  if (S.live) route(false);
  else if (S.onData) S.onData();
}

// ---------- login ----------
function vLogin(msg = '') {
  $('#app').innerHTML = `
  <div class="login">
    <div class="login-logo">${T('casa', 'xl')}</div>
    <h1>${esc(NOMBRE)}</h1>
    <div class="card">
      ${msg ? `<div class="aviso bad">${esc(msg)}</div>` : ''}
      <label>Usuario<input id="lu" autocomplete="username" placeholder="CASA1" autocapitalize="characters"></label>
      <label>PIN o contraseña<input id="lp" type="password" inputmode="numeric" autocomplete="current-password" placeholder="••••"></label>
      <button id="lb" class="btn primary block lg">Entrar</button>
    </div>
    <button id="linst" class="btn block" ${puedeInstalar() ? '' : 'hidden'}>${I('bajar')} Instalar app en este teléfono</button>
  </div>`;
  $('#linst').onclick = instalarApp;
  const lu = $('#lu'), lp = $('#lp');
  // las casas entran con PIN numérico; el admin y los operadores con contraseña
  lu.oninput = () => { lp.inputMode = /^casa/i.test(lu.value.trim()) || !lu.value.trim() ? 'numeric' : 'text'; };
  const go = async () => {
    const u = lu.value.trim().toLowerCase().replace(/\s+/g, '');
    const p = lp.value;
    if (!u || !p) return toast('Completá usuario y PIN');
    const email = u.includes('@') ? u : u + '@' + DOMINIO;
    const pass = u === 'admin' || u.includes('@') ? p : p + SUFIJO_PIN;
    $('#lb').disabled = true;
    try { await signInWithEmailAndPassword(auth, email, pass); }
    catch (e) {
      $('#lb').disabled = false;
      toast(e.code === 'auth/too-many-requests' ? 'Demasiados intentos. Esperá unos minutos.' : 'Usuario o PIN incorrecto', 4000);
    }
  };
  $('#lb').onclick = go;
  lp.onkeydown = e => { if (e.key === 'Enter') go(); };
}

// ---------- estructura ----------
function pintarShell() {
  $('#app').innerHTML = `<header id="hdr"></header><main id="view"></main><nav id="nav"></nav>`;
  pintarHeader(); pintarNav();
}
const nombreRol = () => isAdmin() ? 'Administrador' : isOper() ? 'Operador' + (S.perfil.usuario ? ' · ' + S.perfil.usuario : '') : S.perfil.casaId;
function pintarHeader() {
  const h = $('#hdr'); if (!h) return;
  const faltanAvisos = avisosPosibles() && Notification.permission === 'default';
  const volver = !esRaiz(location.hash);
  h.innerHTML = `<div class="hizq">${volver ? `<button id="hvol" class="hb ic" title="Volver a la pantalla anterior" aria-label="Volver">${I('atras')}</button>` : ''}
      <div class="htit"><b>${esc(cfg().nombre)}</b><small>${esc(nombreRol())}</small></div></div>
    <div class="acc">${puedeInstalar() ? `<button id="hins" class="hb" title="Instalar la app en este dispositivo">${I('bajar')}<span class="hide-sm">Instalar app</span></button>` : ''}${faltanAvisos ? `<button id="hav" class="hb" title="Activar avisos">${I('campana')}<span class="hide-sm">Avisos</span></button>` : ''}<button id="hsal" class="hb" title="Cerrar sesión">${I('salir')}<span>Cerrar sesión</span></button></div>`;
  if ($('#hvol')) $('#hvol').onclick = volverAtras;
  if ($('#hav')) $('#hav').onclick = () => registrarToken(true);
  if ($('#hins')) $('#hins').onclick = instalarApp;
  $('#hsal').onclick = () => { if (confirm('¿Cerrar sesión en este dispositivo?\nPara volver a entrar vas a necesitar tu usuario y PIN/contraseña.')) signOut(auth); };
}
const NAV_CASA = [['#/mi-casa', 'casa', 'Mi casa'], ['#/estado', 'grafico', 'Resumen'], ['#/reportes', 'documento', 'Movimientos'], ['#/avisos', 'megafono', 'Avisos']];
const NAV_ADMIN = [['#/admin/pendientes', 'bandeja', 'Pendientes'], ['#/admin/egresos', 'billetera', 'Gastos'], ['#/estado', 'grafico', 'Estado'], ['#/reportes', 'documento', 'Reportes'], ['#/admin/mas', 'mas', 'Más']];
const NAV_OPER = [['#/admin/egresos', 'billetera', 'Gastos'], ['#/admin/pago', 'recibo', 'Pago'], ['#/admin/avisos', 'megafono', 'Avisos'], ['#/estado', 'grafico', 'Estado'], ['#/admin/mas', 'mas', 'Más']];
const navRol = () => isAdmin() ? NAV_ADMIN : isOper() ? NAV_OPER : NAV_CASA;
const esRaiz = h => navRol().some(([href]) => href === h);
// pestaña del menú de abajo a la que pertenece cada pantalla
function pestana(h) {
  const tabs = navRol().map(x => x[0]);
  if (tabs.includes(h)) return h;
  if (h === '#/subir') return '#/mi-casa';
  if (/^#\/admin\/pendiente\//.test(h)) return '#/admin/pendientes';
  if (/^#\/subir\//.test(h)) return '#/mi-casa';
  if (/^#\/admin\//.test(h) || (isOper() && h === '#/reportes')) return '#/admin/mas';
  return '';
}
// pantalla "de arriba" cuando no hay historial (p. ej. se abrió desde una notificación)
function padre(h) {
  if (/^#\/admin\/pendiente\//.test(h)) return '#/admin/pendientes';
  if (/^#\/subir\//.test(h)) return '#/mi-casa';
  if (/^#\/egreso\//.test(h)) return isStaff() ? '#/admin/egresos' : '#/estado';
  if (/^#\/admin\//.test(h) || h === '#/reportes') return '#/admin/mas';
  return inicio();
}
function pintarNav() {
  const n = $('#nav'); if (!n) return;
  const pend = S.comps.filter(c => c.estado === 'pendiente').length;
  const act = pestana(location.hash);
  n.innerHTML = navRol().map(([href, ic, t]) => {
    const nAv = href === '#/avisos' ? avisosNoLeidos() : 0;
    const badge = href === '#/admin/pendientes' && pend ? `<i>${pend}</i>` : nAv ? `<i>${nAv}</i>` : '';
    return `<a href="${href}" class="${href === act ? 'on' : ''}">${T(ic)}${t}${badge}</a>`;
  }).join('');
}

// ---------- historial (botón Volver) ----------
const pila = [];
function registrarNav(h) {
  if (S.reemplazo) { S.reemplazo = false; pila[pila.length - 1] = h; return; }
  if (pila.length > 1 && pila[pila.length - 2] === h) pila.pop();
  else if (pila[pila.length - 1] !== h) pila.push(h);
  if (pila.length > 50) pila.shift();
}
function irReemplazando(h) { S.reemplazo = true; location.replace(h); }
function volverAtras() {
  if (pila.length > 1) history.back();
  else irReemplazando(padre(location.hash));
}

// ---------- rutas ----------
// rol: 'admin' = solo administrador · 'staff' = administrador y operador · 'casa' = copropietarios
const RUTAS = [
  [/^#\/admin\/historial$/, vHistorial, false, 'admin'],
  [/^#\/estado$/, vEstado, true],
  [/^#\/egreso\/(.+)$/, vEgreso, true],
  [/^#\/reportes$/, vReportes, false],
  [/^#\/mi-casa$/, vMiCasa, true, 'casa'],
  [/^#\/subir(?:\/rechazo\/(.+))?$/, vSubir, false, 'casa'],
  [/^#\/admin\/pendientes$/, vPendientes, true, 'admin'],
  [/^#\/admin\/pendiente\/(.+)$/, vPendiente, false, 'admin'],
  [/^#\/admin\/egresos$/, vEgresos, false, 'staff'],
  [/^#\/admin\/mas$/, vMas, false, 'staff'],
  [/^#\/admin\/casas$/, vCasas, false, 'admin'],
  [/^#\/admin\/pago$/, vPagoManual, false, 'staff'],
  [/^#\/admin\/pagos$/, vPagos, true, 'staff'],
  [/^#\/admin\/banco$/, vBanco, false, 'admin'],
  [/^#\/admin\/avisos$/, vAvisosAdmin, false, 'staff'],
  [/^#\/admin\/operadores$/, vOperadores, false, 'admin'],
  [/^#\/avisos$/, vAvisos, true, 'casa'],
  [/^#\/admin\/config$/, vConfig, false, 'admin'],
];
const inicio = () => isAdmin() ? '#/estado' : isOper() ? '#/admin/egresos' : '#/mi-casa';
const puede = r => !r || (r === 'admin' ? isAdmin() : r === 'staff' ? isStaff() : !isStaff());
// Mi casa abre con sus propios pagos. El resto del libro se carga al consultarlo.
function cargarLibro() {
  if (S.cargando) return;
  S.cargando = true;
  const usuario = S.user;
  let gastosListos = false, pagosListos = false;
  const refrescar = () => {
    if (!gastosListos || !pagosListos || usuario !== S.user) return;
    if (S.general) datosCambiaron();
    else {
      S.general = true;
      if (/^#\/(estado|reportes|egreso)/.test(location.hash)) route(true);
    }
  };
  const fallo = e => {
    if (usuario !== S.user) return;
    toast('No se pudo actualizar el libro. ' + e.message, 5000);
    if (!S.general && $('#cargaLibro')) $('#cargaLibro').innerHTML = '<button class="btn" id="reintentar">Reintentar</button>';
    if ($('#reintentar')) $('#reintentar').onclick = () => location.reload();
  };
  S.unsub.push(onSnapshot(collection(db, 'egresos'), s => {
    S.egresos = s.docs.map(d => ({ ...d.data(), id: d.id }));
    gastosListos = true; refrescar();
  }, fallo));
  S.unsub.push(onSnapshot(doc(db, 'actividad', 'pagos'), async () => {
    const revision = ++S.revision;
    try {
      const { pagos } = await api('libro');
      if (usuario !== S.user || revision !== S.revision) return;
      S.otros = pagos;
      S.comps = [...S.propios, ...pagos];
      pagosListos = true; refrescar();
    } catch (e) { fallo(e); }
  }, fallo));
}

function route(nuevo) {
  if (!S.ready || !view()) return;
  const h = location.hash;
  for (const [re, fn, live, r] of RUTAS) {
    const m = h.match(re);
    if (!m) continue;
    if (!puede(r)) break;
    S.live = live; S.onData = null;
    S.unsubVista.forEach(f => f()); S.unsubVista = [];
    pintarNav(); pintarHeader();
    if (!isStaff() && !S.general && [vEstado, vReportes, vEgreso].includes(fn)) {
      view().innerHTML = '<div class="card" id="cargaLibro">Cargando movimientos…</div>';
      cargarLibro(); return;
    }
    fn(...m.slice(1));
    if (nuevo) window.scrollTo(0, 0);
    return;
  }
  irReemplazando(inicio());
}
window.addEventListener('hashchange', () => { registrarNav(location.hash); route(true); });

// ---------- vistas: todos ----------
function vEstado() {
  const c = cfg(), mes = mesActual();
  const delMes = x => enPeriodo(c, x.fecha) && x.fecha.startsWith(mes);
  const ingMes = suma(aprobados(S.comps).filter(delMes));
  const gastos = vigentes(S.egresos).filter(delMes);
  const egrMes = suma(gastos);
  const categorias = new Map();
  for (const x of gastos) categorias.set(x.categoria, (categorias.get(x.categoria) || 0) + x.monto);
  const sinFoto = gastos.filter(x => !x.imgId).length;
  const pend = S.comps.filter(x => x.estado === 'pendiente').length;
  const filas = casasOrden().map(k => ({ k, cu: cuenta(c, k, S.comps) }));
  const deudaTotal = r2(filas.reduce((s, f) => s + Math.max(0, f.cu.deuda), 0));
  const cuotas = filas.flatMap(f => f.cu.cargos.filter(x => x.mes === mes && x.tipo === 'expensa'));
  const meta = suma(cuotas), cobrado = suma(cuotas, 'pagado');
  const pct = meta ? Math.floor(100 * cobrado / meta) : 0;
  const ult = gastos.sort((a, b) => (b.fecha || '').localeCompare(a.fecha || '') || tsMs(b) - tsMs(a)).slice(0, 8);
  view().innerHTML = `
    ${isAdmin() && !S.cfgExiste ? '<div class="aviso">Falta la configuración inicial: <a href="#/admin/config">Más → Configuración</a>.</div>' : ''}
    <section class="card balance">
      <div class="row"><span>Saldo registrado</span><span>${mesLargo(mes)}</span></div>
      <div class="big">${fmt(saldo())} Bs</div>
      <p>${c.banco ? `Banco al ${fFecha(c.banco.fecha)} · ${fmt(c.banco.saldo)} Bs${isAdmin() ? '<span id="difCorte"></span>' : ""}` : 'Sin extracto bancario'}</p>
      <div class="row"><span>Saldo anterior</span><b>${fmt(r2(saldo() - ingMes + egrMes))}</b></div>
      <div class="row"><span>Ingresos</span><b>+ ${fmt(ingMes)}</b></div>
      <div class="row"><span>Gastos</span><b>− ${fmt(egrMes)}</b></div>
    </section>
    ${isAdmin() ? `<div class="card list"><h3>Tareas de administración</h3>
      <a class="it" href="#/admin/pendientes">Comprobantes por revisar <b>${pend}</b></a>
      <a class="it" href="#/admin/egresos">Gastos del mes sin respaldo <b>${sinFoto}</b></a>
      <a class="it" href="#/admin/banco">Conciliar con el banco <b id="porResolver">›</b></a></div>` : ''}
    ${meta ? `<div class="card">
      <div class="row"><b>Expensas de ${mesNom(mes)}</b><b>${pct}%</b></div>
      <progress max="${meta}" value="${cobrado}"></progress>
      <div class="row"><span>${cuotas.filter(x => x.pagado >= x.monto).length} de ${cuotas.length} cubiertas</span><b>Faltan ${fmt(meta - cobrado)} Bs</b></div>
      <div class="mut">Incluye anticipos aplicados al mes.</div></div>` : ''}
    <div class="card list"><h3>Gastos de ${mesNom(mes)}</h3>
      ${[...categorias].sort((a,b) => b[1]-a[1]).map(([k,v]) => `<div class="it"><span>${esc(k)}</span><b>${fmt(v)} Bs</b></div>`).join('') || 'Sin gastos'}
      <a class="btn block" href="#/reportes">Movimientos e informes</a></div>
    <details class="card"><summary>Deuda por casa · ${fmt(deudaTotal)} Bs</summary>
      <table><tr><th>Casa</th><th>Estado</th><th class="n">Deuda Bs</th></tr>
      ${filas.map(f => `<tr><td>${esc(f.k.id)}</td><td>${chipDeuda(f.cu)}</td><td class="n">${fmt(Math.max(0, f.cu.deuda))}</td></tr>`).join('') || '<tr><td colspan="3" class="mut">Sin casas cargadas</td></tr>'}
      <tr class="tot"><td colspan="2">Total adeudado</td><td class="n">${fmt(deudaTotal)}</td></tr></table>
    </details>
    <div class="card"><h3>Últimos gastos del mes</h3><div class="list">
      ${ult.map(e => `<a class="it" href="#/egreso/${e.id}"><span>${fFecha(e.fecha)} · ${esc(e.categoria)}<br><span class="mut">${esc(e.detalle || '')}${e.imgId ? '' : ' · Sin respaldo'}</span></span><b>${fmt(e.monto)}</b></a>`).join('') || '<div class="mut">Sin gastos registrados</div>'}
    </div></div>`;
  if (isAdmin()) {
    const badge = $('#porResolver');
    const diferencia = $('#difCorte');
    const banco = collection(db, 'banco');
    const consulta = c.banco ? banco : query(banco, where('estado','==','pendiente'));
    S.unsubVista.push(onSnapshot(consulta, snap => {
      const movimientos = snap.docs.map(d => ({ ...d.data(), id: d.id }));
      badge.textContent = movimientos.filter(m => m.estado === 'pendiente').length + ' pendientes';
      const resultado = cuadre(c, S.comps, S.egresos, movimientos);
      if (diferencia && resultado) diferencia.innerHTML = '<br>Diferencia al corte · ' + fmt(resultado.diferencia) + ' Bs';
    }, () => { badge.textContent = 'Revisar'; }));
  }
}

function vEgreso(id) {
  const e = S.egresos.find(x => x.id === id);
  if (!e) { view().innerHTML = '<div class="card">Gasto no encontrado (puede haber sido eliminado).</div><a class="btn block" href="#/estado">Estado general</a>'; return; }
  view().innerHTML = `
    <h2>${esc(e.categoria)}</h2>
    ${e.estado === 'anulado' ? `<div class="aviso bad">Gasto ANULADO. Motivo: ${esc(e.motivo || '—')}. No cuenta en el saldo.</div>` : ''}
    <div class="card">
      <div class="big" ${e.estado === 'anulado' ? 'style="text-decoration:line-through"' : ''}>${fmt(e.monto)} Bs</div>
      <div class="mut">${fFecha(e.fecha)}</div>
      ${e.proveedor ? `<p>Proveedor · ${esc(e.proveedor)}</p>` : ''}
      <p class="mut">${e.estado === 'conciliado' ? 'Conciliado' : esc(e.estado)} · ${e.imgId ? 'Con respaldo' : 'Sin respaldo'}</p>
      ${e.detalle ? `<p>${esc(e.detalle)}</p>` : ''}
      <div class="row" style="margin-top:8px"><span class="mut">Saldo teórico al ${fFecha(e.fecha)}</span><b>${fmt(saldo(e.fecha))} Bs</b></div>
      <div class="row"><span class="mut">Saldo teórico hoy</span><b>${fmt(saldo())} Bs</b></div>
    </div>
    <div class="imgbox" id="eimg">Cargando…</div>
    ${isAdmin() && !e.imgId && e.estado !== 'anulado' ? `<div class="card">
      ${zonaArchivo('adjunto','Adjuntar factura o recibo','Visible para todas las casas · ocultá los datos sensibles')}
      <button class="btn primary block" id="adjuntar" disabled>Guardar respaldo</button></div>` : ''}
    <a class="btn block" href="#/estado">Ver estado general</a>
    ${puedeAnular(e) ? '<button id="eanu" class="btn block" style="margin-top:10px;color:var(--bad)">Anular este gasto</button>' : ''}`;
  mostrarImagen(e.imgId, '#eimg');
  const boton = $('#adjuntar');
  if (boton) {
    const zona = enlazarZona('adjunto', p => { boton.disabled = !p; });
    boton.onclick = async () => {
      boton.disabled = true;
      try {
        const lote = writeBatch(db), img = doc(collection(db, 'imagenes'));
        lote.set(img, { data: zona.get().dataUrl, casaId: '', publica: true, creado: serverTimestamp() });
        lote.update(doc(db, 'egresos', id), { imgId: img.id });
        await lote.commit();
        toast('Respaldo guardado');
      } catch (err) { boton.disabled = false; toast(err.message); }
    };
  }
  if ($('#eanu')) $('#eanu').onclick = () => anularEgreso(e);
}
// el operador solo anula gastos que todavía no se conciliaron con el banco
const puedeAnular = e => e.estado !== 'anulado' && (isAdmin() || (isOper() && e.estado === 'registrado' && !e.bancoId));
async function anularEgreso(e) {
  const motivo = prompt(`Anular gasto de ${fmt(e.monto)} Bs (${e.categoria}).\nMotivo (lo ven todos):`);
  if (motivo === null) return;
  if (!motivo.trim()) return toast('Escribí el motivo');
  try {
    await desvincularBanco(e.bancoId, doc(db, 'egresos', e.id), { estado: 'anulado', motivo: motivo.trim(), anuladoEn: serverTimestamp(), bancoId: '' });
    notificar('gastoAnulado', e.id, { saldo: saldo() });
    toast('Gasto anulado');
  } catch (err) { toast('Error: ' + err.message, 5000); }
}

// ---------- vistas: copropietario ----------
function vMiCasa() {
  const casa = S.casas[S.perfil.casaId];
  if (!casa) { view().innerHTML = '<div class="card">Tu casa no está cargada. Avisale al administrador.</div>'; return; }
  const cu = cuenta(cfg(), casa, S.comps);
  const mis = S.comps.filter(x => x.casaId === casa.id).sort((a, b) => tsMs(b) - tsMs(a));
  const deudaTxt = cu.deuda > 0.004 ? `Debés <b>${fmt(cu.deuda)} Bs</b>` : cu.deuda < -0.004 ? `Saldo a favor <b>${fmt(-cu.deuda)} Bs</b>` : '<b>Al día</b> ✓';
  view().innerHTML = `
    <div class="card"><div class="row"><h3 style="margin:0">${esc(casa.id)}${casa.titular ? ' · ' + esc(casa.titular) : ''}</h3>${chipDeuda(cu)}</div>
      <p style="font-size:18px;margin:10px 0 4px">${deudaTxt}</p>
      <div class="mut">${cu.pagadoHasta ? 'Pagado hasta ' + mesNom(cu.pagadoHasta) : 'Sin meses pagados desde el inicio'} · Expensa actual ${fmt(expensaHoy())} Bs</div>
    </div>
    <a class="btn primary block lg" href="#/subir">${I('subir')} Enviar comprobante</a>
    ${cu.impagos.length ? `<div class="card" style="margin-top:12px"><h3>Pendiente de pago</h3><table>
      ${cu.impagos.map(c => `<tr><td>${esc(c.concepto)}</td><td class="n">${fmt(c.monto - c.pagado)}</td></tr>`).join('')}
      <tr class="tot"><td>Total</td><td class="n">${fmt(cu.deuda)}</td></tr></table></div>` : ''}
    <div class="card" style="margin-top:12px"><h3>Mis comprobantes</h3><div class="list">
      ${mis.map(c => `<div class="it" data-img="${esc(c.imgId || '')}">
        <span>${fTs(c.creado)}${c.estado !== 'pendiente' && c.monto ? ' · ' + fmt(c.monto) + ' Bs' : ''}
        ${c.estado === 'rechazado' ? `<br><span class="mut">Motivo: ${esc(c.motivo || '—')}</span> <a href="#/subir/rechazo/${c.id}">Subir otro</a>` : ''}
        ${c.estado === 'anulado' ? `<br><span class="mut">Anulado: ${esc(c.motivo || '—')}</span>` : ''}</span>
        ${chipEstado(c.estado)}</div>`).join('') || '<div class="mut">Todavía no enviaste comprobantes.</div>'}
    </div></div>`;
  $$('.it[data-img]').forEach(el => el.onclick = ev => { if (ev.target.tagName !== 'A' && el.dataset.img) verImagenId(el.dataset.img); });
}

function vSubir(rechazoId) {
  const r = rechazoId ? S.comps.find(x => x.id === rechazoId) : null;
  view().innerHTML = `
    <h2>Subir comprobante</h2>
    ${r && r.estado === 'rechazado' ? `<div class="aviso bad">Tu comprobante del ${fTs(r.creado)} fue rechazado.<br><b>Motivo:</b> ${esc(r.motivo || '—')}</div>` : ''}
    <div id="sbox">
      ${zonaArchivo('szona', 'Tocá para sacar una foto o elegir el comprobante', 'Captura del banco, foto o PDF')}
      <button id="senv" class="btn primary block lg" style="margin-top:14px" disabled>Enviar comprobante</button>
      <p class="mut" style="text-align:center">El administrador lo revisa y te avisa cuando está aprobado.</p>
    </div>`;
  const Z = enlazarZona('szona', P => { $('#senv').disabled = !P; });
  if (S.shared) { const f = S.shared; S.shared = null; Z.cargar(f); }
  $('#senv').onclick = async () => {
    const P = Z.get(); if (!P) return;
    const b = $('#senv'); b.disabled = true; b.textContent = 'Enviando…';
    try {
      if (await existeDuplicado(P.hash)) { toast('Este comprobante ya fue enviado.', 4000); b.textContent = 'Enviar comprobante'; return; }
      const casaId = S.perfil.casaId;
      const img = await addDoc(collection(db, 'imagenes'), { data: P.dataUrl, casaId, publica: false, creado: serverTimestamp() });
      const ref = await addDoc(collection(db, 'comprobantes'), { casaId, uid: S.user.uid, imgId: img.id, hash: P.hash, estado: 'pendiente', monto: 0, origen: 'app', creado: serverTimestamp() });
      notificar('comprobante', ref.id);
      $('#sbox').innerHTML = `<div class="ok-grande">${T('okCirculo', 'xl ok')}<b>Comprobante enviado</b><p class="mut">Te avisamos cuando se apruebe.</p></div>
        <a class="btn primary block lg" href="#/mi-casa">Ver mi casa</a>`;
    } catch (e) { toast('No se pudo enviar: ' + e.message, 5000); b.disabled = false; b.textContent = 'Enviar comprobante'; }
  };
}

// ---------- vistas: administrador ----------
function vPendientes() {
  const pend = S.comps.filter(x => x.estado === 'pendiente').sort((a, b) => tsMs(a) - tsMs(b));
  const res = S.comps.filter(x => x.estado !== 'pendiente').sort((a, b) => (b.resueltoEn?.toMillis?.() || 0) - (a.resueltoEn?.toMillis?.() || 0)).slice(0, 10);
  view().innerHTML = `
    <h2>Comprobantes pendientes</h2>
    <div class="card"><div class="list">
      ${pend.map(c => { const cu = cuentaDe(c.casaId); return `<a class="it" href="#/admin/pendiente/${c.id}">
        <span><b>${esc(c.casaId)}</b><br><span class="mut">${fTs(c.creado)}</span></span>
        <span style="text-align:right">${chipDeuda(cu)}<br><span class="mut">${cu ? 'Debe ' + fmt(Math.max(0, cu.deuda)) : ''}</span></span></a>`; }).join('') || '<div class="mut">No hay comprobantes pendientes ✓</div>'}
    </div></div>
    <div class="card"><h3>Últimos resueltos</h3><div class="list">
      ${res.map(c => `<a class="it" href="#/admin/pendiente/${c.id}"><span>${esc(c.casaId)} · ${fFecha(c.fecha) || fTs(c.creado)}${c.monto ? ' · ' + fmt(c.monto) + ' Bs' : ''}</span>${chipEstado(c.estado)}</a>`).join('') || '<div class="mut">—</div>'}
    </div></div>`;
}

// Cuotas extraordinarias ya cobradas (mes entre inicio y hoy) que la casa no pagó con un pago dirigido a ellas
function cuotasPendientes(casaId) {
  const casa = S.casas[casaId];
  if (!casa) return [];
  return cuenta(cfg(), casa, S.comps).impagos.filter(x => x.tipo === 'extra')
    .map(x => ({ id: x.key, detalle: x.concepto, monto: r2(x.monto - x.pagado) }));
}

function selectorPago(cont, inputMonto, getCasa) {
  let sel = { meses: 1, aplicaA: '' };
  const pintar = () => {
    const extras = cuotasPendientes(getCasa());
    if (sel.aplicaA && !extras.some(x => x.id === sel.aplicaA)) {
      sel = { meses: 1, aplicaA: '' };
      inputMonto.value = r2(expensaHoy());
    }
    cont.innerHTML = [1, 2, 3, 4, 5, 6].map(i => `<button type="button" data-n="${i}" class="${!sel.aplicaA && sel.meses === i ? 'on' : ''}">×${i}</button>`).join('')
      + extras.map(x => `<button type="button" data-x="${esc(claveExtra(x))}" class="${sel.aplicaA === claveExtra(x) ? 'on' : ''}" style="flex-basis:100%">${esc(x.detalle || 'Cuota extraordinaria')} · ${fmt(x.monto)}</button>`).join('');
    $$('[data-n]', cont).forEach(b => b.onclick = () => { sel = { meses: +b.dataset.n, aplicaA: '' }; inputMonto.value = r2(expensaHoy() * sel.meses); pintar(); });
    $$('[data-x]', cont).forEach(b => b.onclick = () => { const x = extras.find(e => claveExtra(e) === b.dataset.x); sel = { meses: 0, aplicaA: b.dataset.x }; inputMonto.value = r2(x?.monto || 0); pintar(); });
  };
  inputMonto.value = r2(expensaHoy()); pintar();
  return { get: () => sel, repintar: pintar };
}

function vPendiente(id) {
  const c = S.comps.find(x => x.id === id);
  if (!c) { view().innerHTML = '<div class="card">Comprobante no encontrado.</div><a class="btn block" href="#/admin/pendientes">Volver</a>'; return; }
  const casa = S.casas[c.casaId]; const cu = cuentaDe(c.casaId);
  const pend = c.estado === 'pendiente';
  view().innerHTML = `
    <div class="row"><h2>${esc(c.casaId)}${casa?.titular ? ' · ' + esc(casa.titular) : ''}</h2>${chipEstado(c.estado)}</div>
    <div class="mut" style="margin:-6px 2px 10px">Enviado ${fTs(c.creado)}${c.origen === 'admin' ? ' · cargado por admin' : ''}</div>
    <div class="imgbox" id="pimg">Cargando imagen…</div>
    ${pend ? `<div class="card">
      <div class="row"><span>Deuda actual</span><span>${chipDeuda(cu)} <b>${cu ? fmt(Math.max(0, cu.deuda)) : '—'} Bs</b></span></div>
      <div class="mult" id="pmult"></div>
      <div class="grid2"><label>Monto (Bs)<input id="pmonto" type="number" inputmode="decimal" step="0.01"></label>
      <label>Fecha<input id="pfecha" type="date" value="${hoy()}"></label></div>
      <button id="papr" class="btn primary block lg">Aprobar</button>
      <details><summary>Rechazar</summary>
        <textarea id="pmot" placeholder="Motivo (lo ve el copropietario)" style="width:100%;margin-top:8px"></textarea>
        <button id="prech" class="btn danger block" style="margin-top:8px">Rechazar comprobante</button></details>
    </div>` : `<div class="card">
      ${c.monto ? `<div class="row"><span>Monto</span><b ${c.estado === 'anulado' ? 'style="text-decoration:line-through"' : ''}>${fmt(c.monto)} Bs${c.meses > 1 ? ' (×' + c.meses + ')' : ''}</b></div><div class="row"><span>Fecha</span><span>${fFecha(c.fecha)}</span></div>` : ''}
      ${c.motivo ? `<div>Motivo: ${esc(c.motivo)}</div>` : ''}
      <button id="pvolver" class="btn block" style="margin-top:12px">${I('deshacer')} Volver a pendiente</button>
      ${c.estado === 'aprobado' || c.estado === 'conciliado' ? '<button id="panu" class="btn block" style="margin-top:8px;color:var(--bad)">Anular pago</button>' : ''}
    </div>`}
    <a class="btn block" href="#/admin/pendientes">Ver todos los pendientes</a>`;
  mostrarImagen(c.imgId, '#pimg');
  const siguiente = () => {
    const sig = S.comps.filter(x => x.estado === 'pendiente' && x.id !== id).sort((a, b) => tsMs(a) - tsMs(b))[0];
    irReemplazando(sig ? '#/admin/pendiente/' + sig.id : '#/admin/pendientes');
  };
  if (pend) {
    const SP = selectorPago($('#pmult'), $('#pmonto'), () => c.casaId);
    $('#papr').onclick = async () => {
      const monto = r2($('#pmonto').value);
      if (!(monto > 0)) return toast('Monto inválido');
      if (!enPeriodo(cfg(), $('#pfecha').value || hoy())) return toast('Fecha fuera del período de administración');
      if (c.hash && S.comps.some(x => x.id !== id && x.hash === c.hash && ['aprobado','conciliado'].includes(x.estado)))
        return toast('Ese archivo ya corresponde a un pago aprobado. Revisá el historial.');
      $('#papr').disabled = true;
      try {
        await updateDoc(doc(db, 'comprobantes', id), { estado: 'aprobado', monto, ...SP.get(), fecha: $('#pfecha').value || hoy(), motivo: '', resueltoEn: serverTimestamp() });
        notificar('resolucion', id);
        toast(`Aprobado: ${fmt(monto)} Bs`); siguiente();
      } catch (e) { $('#papr').disabled = false; toast('Error: ' + e.message, 5000); }
    };
    $('#prech').onclick = async () => {
      const motivo = $('#pmot').value.trim();
      if (!motivo) return toast('Escribí el motivo');
      $('#prech').disabled = true;
      try {
        await updateDoc(doc(db, 'comprobantes', id), { estado: 'rechazado', monto: 0, motivo, resueltoEn: serverTimestamp() });
        notificar('resolucion', id);
        toast('Rechazado'); siguiente();
      } catch (e) { $('#prech').disabled = false; toast('Error: ' + e.message, 5000); }
    };
  } else {
    $('#pvolver').onclick = async () => {
      if (!confirm('¿Volver este comprobante a pendiente? Se descuenta del saldo hasta que lo apruebes de nuevo.')) return;
      await desvincularBanco(c.bancoId, doc(db, 'comprobantes', id), { estado: 'pendiente', monto: 0, meses: 0, aplicaA: '', motivo: '', fecha: '', bancoId: '' });
    };
    if ($('#panu')) $('#panu').onclick = async () => {
      const motivo = prompt(`Anular pago de ${fmt(c.monto)} Bs de ${c.casaId}.\nMotivo (lo ve el copropietario):`);
      if (motivo === null) return;
      if (!motivo.trim()) return toast('Escribí el motivo');
      await desvincularBanco(c.bancoId, doc(db, 'comprobantes', id), { estado: 'anulado', motivo: motivo.trim(), anuladoEn: serverTimestamp(), bancoId: '' });
      notificar('resolucion', id);
      toast('Pago anulado');
    };
  }
  // Solo se redibuja si cambia el estado de este comprobante (no pisa lo que se está escribiendo)
  S.onData = () => { const c2 = S.comps.find(x => x.id === id); if (!c2 || c2.estado !== c.estado) route(false); };
}

function vEgresos() {
  view().innerHTML = `
    <h2>Gastos</h2>
    <div class="card"><h3>Registrar gasto</h3>
      <div class="grid2"><label>Fecha<input id="ef" type="date" value="${hoy()}"></label>
      <label>Monto (Bs)<input id="em" type="number" inputmode="decimal" step="0.01"></label></div>
      <label>Categoría<select id="ec">${opcionesCat()}</select></label>
      <label>Proveedor o beneficiario<input id="eprov" maxlength="100" placeholder="Opcional"></label>
      <label>Detalle<input id="ed" placeholder="Ej.: factura CRE noviembre"></label>
      ${zonaArchivo('ezona', 'Foto de la factura o recibo', 'Opcional · imagen o PDF')}
      <button id="eg" class="btn primary block lg" style="margin-top:12px">${I('enviar')} Guardar y notificar</button>
    </div>
    <div class="card"><div class="row"><h3 style="margin:0">Registrados</h3><input id="emes" type="month" value="${mesActual()}"></div><div id="elista" class="list" style="margin-top:8px"></div></div>`;
  const Z = enlazarZona('ezona');
  let catAnt = $('#ec').value;
  $('#ec').onchange = async () => {
    if ($('#ec').value !== NUEVA_CAT) { catAnt = $('#ec').value; return; }
    const nueva = await crearCategoria();
    $('#ec').innerHTML = opcionesCat();
    $('#ec').value = nueva || catAnt; catAnt = $('#ec').value;
  };
  $('#eg').onclick = async () => {
    const monto = r2($('#em').value), fecha = $('#ef').value || hoy(), categoria = $('#ec').value, detalle = $('#ed').value.trim();
    if (!enPeriodo(cfg(), fecha)) return toast('Usá una fecha entre el inicio de la administración y hoy');
    if (!(monto > 0)) return toast('Monto inválido');
    if (!categoria || categoria === NUEVA_CAT) return toast('Elegí la categoría');
    const b = $('#eg'); b.disabled = true; b.textContent = 'Guardando…';
    try {
      const P = Z.get();
      let imgId = '';
      if (P) imgId = (await addDoc(collection(db, 'imagenes'), { data: P.dataUrl, casaId: '', publica: true, creado: serverTimestamp() })).id;
      const saldoNuevo = r2(saldo() - monto);
      const ref = await addDoc(collection(db, 'egresos'), { fecha, categoria, monto, detalle, proveedor: $('#eprov').value.trim(), imgId, estado: 'registrado', cargadoPor: S.user.uid, creado: serverTimestamp() });
      notificar('gasto', ref.id, { saldo: saldoNuevo });
      toast('Gasto registrado y notificado');
      $('#em').value = ''; $('#ed').value = ''; $('#eprov').value = ''; Z.reset();
    } catch (e) { toast('Error: ' + e.message, 5000); }
    b.disabled = false; b.textContent = 'Guardar y notificar';
  };
  const lista = () => {
    const m = $('#emes')?.value || ''; const el = $('#elista'); if (!el) return;
    const items = S.egresos.filter(e => !m || (e.fecha || '').startsWith(m)).sort((a, b) => (b.fecha || '').localeCompare(a.fecha || '') || tsMs(b) - tsMs(a));
    el.innerHTML = items.map(e => { const an = e.estado === 'anulado'; return `<div class="it">
      <a href="#/egreso/${e.id}" style="flex:1;text-decoration:none;color:inherit${an ? ';opacity:.55' : ''}">${fFecha(e.fecha)} · ${esc(e.categoria)}${an ? ' <span class="chip neu">Anulado</span>' : e.imgId ? '' : ' <span class="chip warn">Sin respaldo</span>'}${e.bancoId ? ' ' + I('banco', 'mut') : ''}<br><span class="mut">${esc(an ? 'Motivo: ' + (e.motivo || '') : (e.detalle || ''))}</span></a>
      <b style="${an ? 'text-decoration:line-through;opacity:.55' : ''}">${fmt(e.monto)}</b>
      ${puedeAnular(e) ? `<button class="btn" data-anu="${e.id}" title="Anular">Anular</button>` : ''}</div>`; }).join('')
      + (items.length ? `<div class="it"><b>Total vigente</b><b>${fmt(suma(vigentes(items)))} Bs</b></div>` : '<div class="mut">Sin gastos en este mes</div>');
    $$('[data-anu]', el).forEach(btn => btn.onclick = () => { const e = S.egresos.find(x => x.id === btn.dataset.anu); if (e) anularEgreso(e); });
  };
  $('#emes').onchange = lista;
  S.onData = lista; lista();
}

// ---------- categorías de gasto (las puede agregar el admin o el operador) ----------
const NUEVA_CAT = '__nueva__';
const opcionesCat = () => cfg().categorias.map(c => `<option>${esc(c)}</option>`).join('') + `<option value="${NUEVA_CAT}">＋ Nueva categoría…</option>`;
async function crearCategoria() {
  const n = (prompt('Nombre de la nueva categoría de gasto:') || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!n) return '';
  const ya = cfg().categorias.find(c => c.toLowerCase() === n.toLowerCase());
  if (ya) { toast('Esa categoría ya existe'); return ya; }
  try {
    // se agrega al final; el operador no puede borrar ni renombrar las existentes (lo controlan las reglas)
    await updateDoc(doc(db, 'config', 'general'), { categorias: [...cfg().categorias, n] });
    toast('Categoría "' + n + '" creada');
    return n;
  } catch (e) { toast('No se pudo crear: ' + e.message, 5000); return ''; }
}

const itemMas = (href, ic, t, sub = '') => `<a class="it" href="${href}"><span class="li">${T(ic)}<span>${t}${sub ? `<br><span class="mut">${sub}</span>` : ''}</span></span>${I('derecha', 'mut')}</a>`;
async function descargarRespaldo(btn) {
  if (!confirm('El archivo contiene datos personales, extractos y comprobantes. Guardalo en un lugar privado. ¿Descargar?')) return;
  btn.disabled = true;
  try {
    const partes = ['{"formato":1,"fecha":"' + new Date().toISOString() + '","colecciones":{'];
    let total = 0;
    for (const grupo of ['config','casas','titulares','usuarios','comprobantes','egresos','banco','avisos','cierres','historial','imagenes']) {
      partes.push((grupo === 'config' ? '' : ',') + JSON.stringify(grupo) + ':[');
      let ultimo;
      do {
        btn.textContent = 'Descargando ' + grupo + ' · ' + total;
        const pagina = await getDocsFromServer(query(collection(db, grupo), orderBy(documentId()),
          ...(ultimo ? [startAfter(ultimo)] : []), limit(30)));
        for (const d of pagina.docs) {
          const datos = d.data();
          if (grupo === 'usuarios') delete datos.tokens;
          partes.push(new Blob([(ultimo ? ',' : '') + JSON.stringify({ id: d.id, datos })]));
          ultimo = d; total++;
        }
        if (pagina.size < 30) break;
      } while (true);
      partes.push(']');
    }
    partes.push('}}');
    const url = URL.createObjectURL(new Blob(partes, { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url; a.download = 'Condominio-' + hoy() + '.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    toast('Respaldo generado · ' + total + ' registros');
  } catch (e) { toast('No se completó el respaldo. ' + e.message, 6000); }
  finally { btn.disabled = false; btn.textContent = 'Descargar respaldo'; }
}

function vHistorial() {
  view().innerHTML = `<h2>Historial y respaldo</h2>
    <div class="card"><h3>Respaldo privado</h3>
      <p class="mut">Datos y comprobantes en JSON. Descargalo cuando nadie esté cargando movimientos.</p>
      <button class="btn primary block" id="backup">Descargar respaldo</button></div>
    ${cfg().benef.length || casasOrden().some(k => k.claves?.length) || S.avisos.some(a => a.detalle && a.casas?.length > 1)
      ? '<div class="card"><h3>Privacidad de datos anteriores</h3><p>Se detectaron datos bancarios o recordatorios compartidos de una versión anterior. Descargá un respaldo antes de separarlos.</p><button class="btn block" id="migrar">Separar datos privados</button></div>' : ''}
    <h3>Cambios recientes</h3><div id="log"></div><button class="btn block" id="anteriores">Ver anteriores</button>`;
  if ($('#migrar')) $('#migrar').onclick = async e => {
    if (!confirm('¿Mover identificadores a titulares privados y separar los recordatorios anteriores por casa?')) return;
    const btn = e.currentTarget; btn.disabled = true;
    try {
      const lote = writeBatch(db);
      if (cfg().benef.length) {
        const ref = doc(db, 'titulares', 'beneficiarios');
        const prev = (await getDoc(ref)).data()?.lista || [];
        lote.set(ref, { lista: [...prev, ...cfg().benef.filter(b => !prev.some(x => x.k === b.k))] }, { merge: true });
        lote.update(doc(db, 'config', 'general'), { benef: deleteField() });
      }
      for (const casa of casasOrden().filter(k => k.claves?.length)) {
        lote.set(doc(db, 'titulares', casa.id), { claves: arrayUnion(...casa.claves) }, { merge: true });
        lote.update(doc(db, 'casas', casa.id), { claves: deleteField() });
      }
      await lote.commit();
      for (const a of S.avisos.filter(x => x.detalle && x.casas?.length > 1 && !x.informe)) {
        const b = writeBatch(db);
        const { id, ...datos } = a;
        a.casas.forEach((casa, i) => {
          const ref = i ? doc(collection(db, 'avisos')) : doc(db, 'avisos', id);
          b.set(ref, { ...datos, todas: false, casas: [casa], detalle: { [casa]: a.detalle[casa] || {} } });
        });
        await b.commit();
      }
      btn.textContent = 'Datos separados';
    } catch (err) { toast(err.message); btn.disabled = false; }
  };
  $('#backup').onclick = e => descargarRespaldo(e.currentTarget);
  const lista = $('#log'), boton = $('#anteriores');
  let ultimo;
  boton.onclick = async () => {
    boton.disabled = true;
    try {
      const pagina = await getDocs(query(collection(db, 'historial'), orderBy('creado','desc'),
        ...(ultimo ? [startAfter(ultimo)] : []), limit(20)));
      for (const d of pagina.docs) {
        const x = d.data();
        lista.insertAdjacentHTML('beforeend', `<details class="card">
          <summary>${esc(x.cambios[0]?.accion)} · ${esc(x.cambios[0]?.ruta)} ${x.cambios.length > 1 ? '+' + (x.cambios.length - 1) : ''}
          <br><span class="mut">${esc(x.usuario)} · ${esc(x.rol)} · ${fTs(x.creado)}</span></summary>
          ${x.cambios.map(c => `<p>${esc(c.accion)} · ${esc(c.ruta)}<br>${esc(c.motivo || '')}
          ${(c.campos || []).map(k => `<br>${esc(k)} ${esc(JSON.stringify(c.antes?.[k]) || '')} → ${esc(JSON.stringify(c.despues?.[k]) || 'actualizado')}`).join('')}</p>`).join('')}
          <small>ID de usuario · ${esc(x.uid)}</small></details>`);
        ultimo = d;
      }
      if (!ultimo) lista.textContent = 'Todavía no hay cambios registrados.';
      boton.hidden = pagina.size < 20;
    } catch (e) { toast(e.message); }
    finally { boton.disabled = false; }
  };
  boton.click();
}

function vMas() {
  view().innerHTML = `
    <h2>Más</h2>
    <div class="card list">
      ${isAdmin() ? `
      ${itemMas('#/admin/casas', 'casas', 'Casas, PINs y deudas iniciales')}
      ${itemMas('#/admin/pagos', 'libro', 'Historial de pagos')}
      ${itemMas('#/admin/banco', 'banco', 'Conciliar con el banco')}
      ${itemMas('#/admin/pago', 'recibo', 'Registrar pago manual')}
      ${itemMas('#/admin/avisos', 'megafono', 'Enviar aviso a los copropietarios')}
      ${itemMas('#/admin/operadores', 'operador', 'Usuarios operadores', 'Cargan gastos, pagos y avisos sin tocar la configuración')}
      ${itemMas('#/admin/historial', 'libro', 'Historial y respaldo')}
      ${itemMas('#/admin/config', 'ajustes', 'Configuración')}` : `
      ${itemMas('#/admin/pagos', 'libro', 'Historial de pagos')}
      ${itemMas('#/reportes', 'documento', 'Reportes')}`}
    </div>
    <button class="btn block" id="mav">${I('campana')} Activar avisos en este dispositivo</button>`;
  $('#mav').onclick = () => registrarToken(true);
}

function vPagos() {
  const f = S.filtroPagos || (S.filtroPagos = { casa: '', mes: '', estado: '' });
  const casas = casasOrden();
  view().innerHTML = `
    <h2>Historial de pagos</h2>
    <div class="card">
      <div class="grid2"><label>Casa<select id="hc"><option value="">Todas</option>${casas.map(k => `<option ${k.id === f.casa ? 'selected' : ''}>${esc(k.id)}</option>`).join('')}</select></label>
      <label>Mes (aprobación)<input id="hm" type="month" value="${esc(f.mes)}"></label></div>
      <label>Estado<select id="he"><option value="">Todos</option>${Object.keys(ESTADOS).filter(k => k !== 'registrado').map(k => `<option value="${k}" ${k === f.estado ? 'selected' : ''}>${ESTADOS[k][1]}</option>`).join('')}</select></label>
    </div>
    <div class="card list" id="hl"></div>`;
  const items = S.comps.filter(c => (!f.casa || c.casaId === f.casa) && (!f.estado || c.estado === f.estado) && (!f.mes || (c.fecha || '').startsWith(f.mes)))
    .sort((a, b) => (b.fecha || '').localeCompare(a.fecha || '') || tsMs(b) - tsMs(a));
  // el operador ve el historial pero no abre el detalle (aprobar/anular es del administrador)
  const tag = isAdmin() ? 'a' : 'div';
  $('#hl').innerHTML = items.map(c => `<${tag} class="it" ${isAdmin() ? `href="#/admin/pendiente/${c.id}"` : ''}>
      <span><b>${esc(c.casaId)}</b> · ${c.fecha ? fFecha(c.fecha) : fTs(c.creado)}${c.origen === 'admin' ? ' · manual' : ''}<br><span class="mut">${c.monto ? fmt(c.monto) + ' Bs' : ''}${c.meses > 1 ? ' (×' + c.meses + ')' : ''}</span></span>${chipEstado(c.estado)}</${tag}>`).join('')
    + (items.length ? `<div class="it"><b>Total aprobado</b><b>${fmt(suma(aprobados(items)))} Bs</b></div>` : '<div class="mut">Sin pagos con ese filtro</div>');
  const upd = () => { S.filtroPagos = { casa: $('#hc').value, mes: $('#hm').value, estado: $('#he').value }; route(false); };
  $('#hc').onchange = upd; $('#hm').onchange = upd; $('#he').onchange = upd;
}

function vPagoManual() {
  const opts = casasOrden().map(k => `<option value="${esc(k.id)}">${esc(k.id)}${k.titular ? ' · ' + esc(k.titular) : ''}</option>`).join('');
  view().innerHTML = `
    <h2>Registrar pago manual</h2>
    <div class="card">
      <p class="mut" style="margin-top:0">Para comprobantes que te llegan por otro medio. Queda aprobado directamente.</p>
      <label>Casa<select id="mc">${opts}</select></label>
      <div class="mult" id="mmult"></div>
      <div class="grid2"><label>Monto (Bs)<input id="mm" type="number" inputmode="decimal" step="0.01"></label>
      <label>Fecha<input id="mf" type="date" value="${hoy()}"></label></div>
      ${zonaArchivo('mzona', 'Comprobante', 'Opcional · imagen o PDF')}
      <button id="mg" class="btn primary block lg" style="margin-top:12px">${I('ok')} Registrar pago</button>
    </div>`;
  const SP = selectorPago($('#mmult'), $('#mm'), () => $('#mc').value);
  $('#mc').onchange = () => SP.repintar();
  const Z = enlazarZona('mzona');
  if (S.shared) { const f = S.shared; S.shared = null; Z.cargar(f); }
  $('#mg').onclick = async () => {
    const casaId = $('#mc').value, monto = r2($('#mm').value), fecha = $('#mf').value || hoy(), P = Z.get();
    if (!enPeriodo(cfg(), fecha)) return toast('Usá una fecha entre el inicio de la administración y hoy');
    if (!casaId) return toast('Elegí la casa');
    if (!(monto > 0)) return toast('Monto inválido');
    const b = $('#mg'); b.disabled = true;
    try {
      if (P && await existeDuplicado(P.hash)) { toast('Ese comprobante ya está registrado.', 4000); b.disabled = false; return; }
      let imgId = '';
      if (P) imgId = (await addDoc(collection(db, 'imagenes'), { data: P.dataUrl, casaId, publica: false, creado: serverTimestamp() })).id;
      const ref = await addDoc(collection(db, 'comprobantes'), { casaId, uid: S.user.uid, imgId, hash: P?.hash || '', estado: 'aprobado', monto, ...SP.get(), fecha, motivo: '', origen: 'admin', cargadoPor: S.user.uid, creado: serverTimestamp(), resueltoEn: serverTimestamp() });
      notificar('resolucion', ref.id);
      toast(`Pago de ${casaId} registrado`);
      irReemplazando('#/admin/pagos');
    } catch (e) { toast('Error: ' + e.message, 5000); b.disabled = false; }
  };
}

// CI y nombres de propietarios/inquilinos + lo aprendido del banco: colección 'titulares' (solo la ve el admin)
function suscribirTitulares(cb) {
  S.unsubVista.push(onSnapshot(collection(db, 'titulares'), s => { const m = {}; s.forEach(d => m[d.id] = d.data()); S.titulares = m; cb(); },
    e => { console.warn('titulares:', e.code || e.message); S.titulares = S.titulares || {}; cb(); }));
}
const filaPersona = (p = {}) => `<div class="prow"><input class="pn" placeholder="Nombre y apellidos" value="${esc(p.nombre || '')}"><input class="pc" placeholder="CI" value="${esc(p.ci || '')}" style="width:120px"><button type="button" class="btn pq" title="Quitar">${I('cerrar')}</button></div>`;
const textoClave = k => k.startsWith('CI:') ? 'CI ' + k.slice(3) : k.slice(2);

function vCasas() {
  view().innerHTML = `
    <h2>Casas, PINs y deudas</h2>
    <div id="cres"></div>
    <div id="clista"></div>
    <div class="card"><h3>Crear casas en lote</h3>
      <div class="grid2"><label>Desde<input id="cl1" type="number" value="1" min="1"></label><label>Hasta<input id="cl2" type="number" value="19" min="1"></label></div>
      <div class="mut">Se crean CASA1, CASA2… con PIN aleatorio de 4 dígitos. Las que ya existen se saltan.</div>
      <button id="clb" class="btn primary block" style="margin-top:8px">Crear casas</button>
    </div>
    <div class="card"><h3>Agregar una casa</h3>
      <div class="grid2"><label>ID<input id="cn" placeholder="CASA20"></label><label>PIN (vacío = aleatorio)<input id="cp" inputmode="numeric" maxlength="4"></label></div>
      <button id="cnb" class="btn block">Agregar</button>
    </div>`;
  const mostrarPins = (lista, titulo) => {
    const ok = lista.filter(x => x.pin);
    const txt = ok.map(x => `${x.casaId}: PIN ${x.pin}`).join('\n');
    $('#cres').innerHTML = `<div class="card"><h3>${titulo}</h3>
      <pre class="mono" style="white-space:pre-wrap;margin:0">${esc(txt)}${lista.filter(x => x.error).map(x => `\n${esc(x.casaId)}: ${esc(x.error)}`).join('')}</pre>
      <p class="mut">Anotalos ahora: no se vuelven a mostrar.</p>
      <button class="btn block" id="ccopy">Copiar</button></div>`;
    $('#ccopy').onclick = () => navigator.clipboard.writeText(txt).then(() => toast('Copiado'));
    window.scrollTo(0, 0);
  };
  $('#clb').onclick = async () => {
    const d = +$('#cl1').value, h = +$('#cl2').value;
    if (!(d >= 1 && h >= d && h - d < 100)) return toast('Rango inválido');
    $('#clb').disabled = true; $('#clb').textContent = 'Creando…';
    try { const r = await api('crearLote', { prefijo: 'CASA', desde: d, hasta: h }); mostrarPins(r.casas, 'Casas creadas'); }
    catch (e) { toast('Error: ' + e.message, 5000); }
    $('#clb').disabled = false; $('#clb').textContent = 'Crear casas';
  };
  $('#cnb').onclick = async () => {
    const casaId = $('#cn').value.trim().toUpperCase(), pin = $('#cp').value.trim();
    if (!casaId) return toast('Poné el ID');
    if (pin && !/^\d{4}$/.test(pin)) return toast('El PIN son 4 dígitos');
    try { const r = await api('crearCasa', { casaId, pin }); mostrarPins([r], 'Casa creada'); $('#cn').value = ''; $('#cp').value = ''; }
    catch (e) { toast('Error: ' + e.message, 5000); }
  };
  let firma = '';
  const lista = () => {
    const el = $('#clista'); if (!el) return;
    const cs = casasOrden();
    const f = JSON.stringify([cs, S.titulares || {}]); if (f === firma) return; firma = f;
    el.innerHTML = cs.length ? `<p class="mut" style="margin:0 2px 10px"><b>Deuda inicial</b> = lo que debía cada casa al momento del corte (${mesNom(cfg().inicioMes) || 'mes de inicio'}). Si tenía saldo a favor, ponelo en negativo.</p>`
      + cs.map(k => { const cu = cuenta(cfg(), k, S.comps); return `<div class="card" data-id="${esc(k.id)}">
        <div class="row"><h3 style="margin:0">${esc(k.id)}</h3>${chipDeuda(cu)}</div>
        <div class="grid2"><label>Titular<input class="ct" value="${esc(k.titular || '')}"></label>
        <label>Deuda inicial (Bs)<input class="cd" type="number" inputmode="decimal" step="0.01" value="${+k.deudaInicial || 0}"></label></div>
        <label style="margin-bottom:4px">Propietarios / inquilinos (para reconocer sus depósitos en el banco)</label>
        <div class="pers">${(personasDe(k.id).length ? personasDe(k.id) : [{}]).map(filaPersona).join('')}</div>
        <button type="button" class="btn padd" style="padding:6px 10px;margin:2px 0 8px">${I('mas1')} Otra persona</button>
        ${clavesDe(k.id).length ? `<div class="mut">Aprendido del banco (tocá ✕ si está mal):</div><div class="claves">${clavesDe(k.id).map(x => `<span class="chip neu">${esc(textoClave(x))} <button type="button" class="cq" data-k="${esc(x)}" title="Olvidar">✕</button></span>`).join('')}</div>` : ''}
        <div class="grid2"><button class="btn primary cg">Guardar</button><button class="btn cr">${I('llave')} PIN nuevo</button></div>
      </div>`; }).join('')
      : '<div class="card mut">Todavía no hay casas. Crealas con el lote de abajo.</div>';
    $$('[data-id]', el).forEach(card => {
      const id = card.dataset.id;
      const enlazarPers = () => $$('.pq', card).forEach(b => b.onclick = () => { b.closest('.prow').remove(); if (!$('.prow', card)) $('.pers', card).insertAdjacentHTML('beforeend', filaPersona()); enlazarPers(); });
      enlazarPers();
      card.querySelector('.padd').onclick = () => { $('.pers', card).insertAdjacentHTML('beforeend', filaPersona()); enlazarPers(); $('.prow:last-child .pn', card).focus(); };
      $$('.cq', card).forEach(b => b.onclick = async () => {
        try {
          await setDoc(doc(db, 'titulares', id), { claves: arrayRemove(b.dataset.k) }, { merge: true });
          if ((S.casas[id]?.claves || []).includes(b.dataset.k)) await updateDoc(doc(db, 'casas', id), { claves: arrayRemove(b.dataset.k) });
          toast('Olvidado');
        } catch (e) { toast('Error: ' + e.message, 5000); }
      });
      card.querySelector('.cg').onclick = async () => {
        const personas = $$('.prow', card).map(r => ({ nombre: r.querySelector('.pn').value.trim().replace(/\s+/g, ' ').slice(0, 80), ci: r.querySelector('.pc').value.trim().toUpperCase().replace(/\s+/g, '').slice(0, 20) })).filter(p => p.nombre || p.ci);
        const malCI = personas.find(p => p.ci && !soloCI(p.ci));
        if (malCI) return toast('CI inválido: ' + malCI.ci);
        try {
          const viejas = S.casas[id]?.claves || [];
          // CI y nombres van a 'titulares' (no los ven los copropietarios); se mudan ahí las claves aprendidas que estaban en la casa
          await setDoc(doc(db, 'titulares', id), { personas, ...(viejas.length ? { claves: arrayUnion(...viejas) } : {}) }, { merge: true });
          await updateDoc(doc(db, 'casas', id), { titular: card.querySelector('.ct').value.trim(), deudaInicial: r2(card.querySelector('.cd').value), ...(viejas.length ? { claves: deleteField() } : {}) });
          toast(id + ' guardada');
        } catch (e) { toast('Error: ' + e.message + (e.code === 'permission-denied' ? ' (¿publicaste las reglas nuevas?)' : ''), 6000); }
      };
      card.querySelector('.cr').onclick = async () => {
        if (!confirm(`¿Generar un PIN nuevo para ${id}? El anterior deja de funcionar y se cierra su sesión.`)) return;
        try { const r = await api('resetPin', { casaId: id }); mostrarPins([r], 'PIN nuevo'); }
        catch (e) { toast('Error: ' + e.message, 5000); }
      };
    });
  };
  S.onData = lista; suscribirTitulares(lista); lista();
}

// ---------- usuarios operadores (solo el administrador) ----------
function vOperadores() {
  view().innerHTML = `
    <h2>Usuarios operadores</h2>
    <div class="card">
      <p class="mut" style="margin-top:0">Un operador entra con su usuario y contraseña y puede: <b>registrar gastos</b>, <b>crear categorías de gasto</b>, <b>registrar pagos manuales</b> y <b>enviar avisos</b>. No puede aprobar comprobantes, conciliar con el banco, tocar casas/PINs ni la configuración.</p>
      <div class="grid2"><label>Usuario<input id="on" placeholder="tesorero" autocapitalize="none"></label>
      <label>Contraseña (vacío = aleatoria)<input id="op" autocomplete="new-password" placeholder="mín. 6 caracteres"></label></div>
      <label>Nombre (opcional)<input id="onom" placeholder="Ej.: Juan Pérez"></label>
      <button id="ocrear" class="btn primary block">${I('mas1')} Crear operador</button>
    </div>
    <div id="ores"></div>
    <div id="olista"><div class="card mut">Cargando…</div></div>`;
  const mostrar = (usuario, clave, titulo) => {
    $('#ores').innerHTML = `<div class="card"><h3>${titulo}</h3>
      <pre class="mono" style="white-space:pre-wrap;margin:0">Usuario: ${esc(usuario)}\nContraseña: ${esc(clave)}</pre>
      <p class="mut">Anotala ahora: no se vuelve a mostrar.</p><button class="btn block" id="ocopy">Copiar</button></div>`;
    $('#ocopy').onclick = () => navigator.clipboard.writeText(`Usuario: ${usuario}\nContraseña: ${clave}`).then(() => toast('Copiado'));
    window.scrollTo(0, 0);
  };
  const cargar = async () => {
    const el = $('#olista'); if (!el) return;
    try {
      const s = await getDocs(query(collection(db, 'usuarios'), where('rol', '==', 'operador')));
      const us = s.docs.map(d => ({ uid: d.id, ...d.data() })).sort((a, b) => (a.usuario || '').localeCompare(b.usuario || ''));
      if (!$('#olista')) return;
      el.innerHTML = us.length ? `<div class="card list">${us.map(u => `<div class="it" data-u="${esc(u.uid)}">
          <span class="li">${T('operador')}<span><b>${esc(u.usuario || '—')}</b>${u.nombre ? `<br><span class="mut">${esc(u.nombre)}</span>` : ''}</span></span>
          <span style="display:flex;gap:6px"><button class="btn oclave" title="Contraseña nueva">${I('llave')}</button><button class="btn obor" title="Eliminar" style="color:var(--bad)">${I('borrar')}</button></span></div>`).join('')}</div>`
        : '<div class="card mut">Todavía no hay operadores.</div>';
      $$('[data-u]', el).forEach(row => {
        const u = us.find(x => x.uid === row.dataset.u);
        row.querySelector('.oclave').onclick = async () => {
          const clave = prompt(`Contraseña nueva para ${u.usuario} (vacío = aleatoria, mín. 6 caracteres):`);
          if (clave === null) return;
          try { const r = await api('claveOperador', { uid: u.uid, clave: clave.trim() }); mostrar(r.usuario, r.clave, 'Contraseña nueva'); }
          catch (e) { toast('Error: ' + e.message, 5000); }
        };
        row.querySelector('.obor').onclick = async () => {
          if (!confirm(`¿Eliminar al operador ${u.usuario}? Ya no va a poder entrar. Lo que cargó queda registrado.`)) return;
          try { await api('borrarOperador', { uid: u.uid }); toast('Operador eliminado'); cargar(); }
          catch (e) { toast('Error: ' + e.message, 5000); }
        };
      });
    } catch (e) { el.innerHTML = `<div class="aviso bad">No se pudo leer la lista: ${esc(e.message)}</div>`; }
  };
  $('#ocrear').onclick = async () => {
    const usuario = $('#on').value.trim().toLowerCase(), clave = $('#op').value.trim(), nombre = $('#onom').value.trim();
    if (!/^[a-z][a-z0-9._-]{2,29}$/.test(usuario)) return toast('Usuario: 3 a 30 letras/números, empezando con letra', 4000);
    if (clave && clave.length < 6) return toast('La contraseña debe tener al menos 6 caracteres');
    const b = $('#ocrear'); b.disabled = true;
    try {
      const r = await api('crearOperador', { usuario, clave, nombre });
      mostrar(r.usuario, r.clave, 'Operador creado');
      $('#on').value = ''; $('#op').value = ''; $('#onom').value = '';
      cargar();
    } catch (e) { toast('Error: ' + e.message, 5000); }
    b.disabled = false;
  };
  cargar();
}

function prepararInicioReal() {
  const boton = $('#revisarInicio'), panel = $('#inicioPanel');
  boton.onclick = async () => {
    boton.disabled = true;
    panel.textContent = 'Contando los registros de prueba…';
    try {
      const previa = await api('previsualizarInicio');
      if (!panel.isConnected) return;
      const nombres = { comprobantes: 'Pagos y comprobantes', egresos: 'Gastos', imagenes: 'Imágenes',
        banco: 'Movimientos bancarios', avisos: 'Avisos e informes', cierres: 'Cierres', historial: 'Historial' };
      panel.innerHTML = `<h3>Revisá antes de continuar</h3>
        <p>Se conservan las <b>${previa.casas} casas y los ${previa.accesos} accesos</b>, titulares, PINs, contraseñas, nombre del condominio y categorías guardadas.</p>
        <p>Se eliminarán estos registros de prueba</p>
        <table>${Object.entries(nombres).map(([k, nombre]) => `<tr><td>${nombre}</td><td class="n">${previa.cantidades[k]}</td></tr>`).join('')}</table>
        <p>Se borrarán las asociaciones aprendidas del banco, las cuotas extraordinarias y el historial de expensas. Las deudas y los saldos a favor iniciales de cada casa volverán a cero.</p>
        <p>Los recordatorios quedarán apagados. Cargá las deudas reales en Casas antes de reactivarlos. El historial nuevo comenzará con este inicio.</p>
        <button type="button" class="btn block" id="inicioBackup">Descargar respaldo de pruebas</button>
        <form id="inicioForm" autocomplete="off">
          <label>Primer mes de administración<input required type="month" name="mes" min="2000-01" max="2099-12"></label>
          <label>Saldo bancario antes de comenzar ese mes (Bs)<input required name="saldo" type="number" step="0.01" inputmode="decimal"></label>
          <label>Expensa mensual por casa (Bs)<input required name="expensa" type="number" min="0.01" step="0.01" inputmode="decimal"></label>
          <div class="aviso bad">Esta acción es irreversible y solo se puede realizar una vez. Hacela cuando nadie esté registrando movimientos.</div>
          <label>Escribí <b>INICIAR 19 CASAS</b><input required name="confirmacion" pattern="INICIAR 19 CASAS" autocomplete="off"></label>
          <label>Contraseña del administrador<input required name="clave" type="password" autocomplete="current-password"></label>
          <button class="btn danger block" type="submit">Eliminar pruebas e iniciar administración real</button>
          <button type="button" id="inicioCancelar" class="btn block">Cancelar sin cambios</button>
        </form>`;
      $('#inicioBackup').onclick = e => descargarRespaldo(e.currentTarget);
      $('#inicioCancelar').onclick = () => { panel.replaceChildren(); boton.disabled = false; };
      const form = $('#inicioForm'), campos = form.elements;
      form.onsubmit = async e => {
        e.preventDefault();
        const datos = { revision: previa.revision, mes: campos.mes.value, saldo: campos.saldo.valueAsNumber,
          expensa: campos.expensa.valueAsNumber, confirmacion: campos.confirmacion.value };
        if (!confirm(`¿Eliminar definitivamente los datos de prueba e iniciar en ${mesNom(datos.mes)} con ${fmt(datos.saldo)} Bs de saldo y ${fmt(datos.expensa)} Bs de expensa por casa? Se conservan las 19 casas y los accesos.`)) {
          campos.clave.value = ''; return;
        }
        const usuario = S.user;
        const credencial = EmailAuthProvider.credential(usuario.email, campos.clave.value);
        campos.clave.value = '';
        for (const campo of campos) campo.disabled = true;
        try {
          await reauthenticateWithCredential(usuario, credencial);
          await usuario.getIdToken(true);
          if (!form.isConnected || S.user !== usuario) return;
          const resultado = await api('iniciarAdministracion', datos);
          if (!resultado.iniciado) throw new Error('Revisá el historial para confirmar el resultado.');
          S.imgs = {}; S.banco = []; S.titulares = {};
          alert('Administración real iniciada. Ya podés cargar las deudas iniciales por casa.');
          location.reload();
        } catch (err) {
          panel.textContent = err.code?.startsWith('auth/') ? 'No se pudo confirmar la contraseña.' :
            'No se pudo confirmar el inicio. Revisá el historial antes de reintentar. ' + err.message;
          boton.disabled = false;
        }
      };
    } catch (err) {
      panel.textContent = err.message;
      boton.disabled = false;
    }
  };
}

function vConfig() {
  const c = cfg();
  const filaExp = (e = {}) => `<tr><td><input type="month" class="xd" value="${esc(e.desde || '')}"></td><td><input type="number" step="0.01" class="xm" value="${e.monto ?? ''}" style="width:100px"></td><td><button class="btn xq">✕</button></td></tr>`;
  const filaExt = (e = {}, existe = false) => `<div class="xt" data-xid="${existe ? esc(claveExtra(e)) : ''}">
      <label>Detalle<input class="yt" value="${esc(e.detalle || '')}" placeholder="Ej.: Abogado"></label>
      <div class="grid2"><label>Se cobra en<input type="month" class="yd" value="${esc(e.mes || '')}"></label>
      <label>Bs por casa<input type="number" inputmode="decimal" step="0.01" class="ym" value="${e.monto ?? ''}"></label></div>
      <div class="grid2"><button class="btn primary yok">✓ Guardar</button><button class="btn yq">Eliminar</button></div>
      <div class="xest mut" style="margin-top:6px">${existe ? '✓ Guardada' : '⚠ Sin guardar'}</div></div>`;
  view().innerHTML = `
    <h2>Configuración</h2>
    <div class="card">
      <label>Nombre del condominio<input id="gn" value="${esc(c.nombre)}"></label>
      <div class="grid2"><label>Mes de inicio (corte)<input id="gi" type="month" value="${esc(c.inicioMes)}"></label>
      <label>Saldo inicial en banco (Bs)<input id="gs" type="number" step="0.01" value="${c.saldoInicial}"></label></div>
      <p class="mut">Desde el mes de inicio el sistema cobra la expensa a cada casa automáticamente. La deuda anterior se carga en Casas → deuda inicial.</p>
    </div>
    <div class="card"><h3>Valor de la expensa</h3>
      <table id="gexp"><tr><th>Vigente desde</th><th>Monto Bs</th><th></th></tr>${c.expensas.map(filaExp).join('')}</table>
      <button class="btn" id="gexpa" style="margin-top:8px">+ Cambio de valor</button>
    </div>
    <div class="card"><h3>Cuotas extraordinarias</h3>
      <div class="mut">Se cobran a todas las casas desde el mes indicado. Cada una se guarda con su botón ✓.</div>
      <div id="gext">${c.extras.map(x => filaExt(x, true)).join('')}</div>
      <button class="btn" id="gexta" style="margin-top:8px">+ Cuota extraordinaria</button>
    </div>
    <div class="card"><h3>Recordatorio automático de pago</h3>
      <label class="chk"><input type="checkbox" id="grec" ${c.recordatorio ? 'checked' : ''}> Enviar el día 1 y el día 15 de cada mes (9:00) a las casas con deuda</label>
      <div class="mut">Llega como notificación y queda en Avisos con el saldo de cada casa. Las casas al día o con saldo a favor no lo reciben.${c.ultimoRecordatorio ? ' Último envío: ' + fFecha(c.ultimoRecordatorio) + '.' : ''}</div>
    </div>
    <div class="card"><h3>Categorías de gasto</h3>
      <textarea id="gcat" style="width:100%" rows="7">${esc(c.categorias.join('\n'))}</textarea>
      <div class="mut">Una por línea.</div>
    </div>
    <button id="gg" class="btn primary block lg sticky-save">${I('guardar')} Guardar configuración</button>
    ${c.inicioReal ? '<div class="aviso ok">Administración real iniciada. La limpieza de pruebas quedó desactivada.</div>' : `
    <div class="card" style="margin-top:24px">
      <h3>Pasar de pruebas a datos reales</h3>
      <p class="mut">Primero vas a ver qué se conserva y qué se elimina. Abrir la revisión no cambia los datos.</p>
      <button type="button" class="btn block" id="revisarInicio">Finalizar pruebas e iniciar administración real</button>
      <div id="inicioPanel" aria-live="polite"></div>
    </div>
    <details class="card"><summary>Solo borrar movimientos de prueba</summary>
      <p class="mut">Borra <b>todos</b> los pagos, gastos, comprobantes y lo importado del banco. Quedan las casas, los PINs, los operadores y esta configuración. No se puede deshacer.</p>
      <button id="greset" class="btn danger block">Borrar todos los movimientos</button></details>`}`;
  // lee las cuotas de pantalla; el id se conserva para que los pagos dirigidos sigan apuntando a su cuota
  const leerExtras = () => $$('#gext .xt').map(el => {
    if (!el.dataset.xid) el.dataset.xid = 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    return { id: el.dataset.xid, mes: el.querySelector('.yd').value, monto: r2(el.querySelector('.ym').value), detalle: el.querySelector('.yt').value.trim() || 'Cuota extraordinaria' };
  });
  const guardarExtras = async () => {
    const ex = leerExtras();
    const mal = ex.find(e => !e.mes || !(e.monto > 0));
    if (mal) { toast('Completá el mes y el monto de cada cuota'); return false; }
    try {
      await setDoc(doc(db, 'config', 'general'), { extras: ex }, { merge: true });
      const fut = ex.find(e => e.mes > mesActual());
      toast(fut ? `Guardado. "${fut.detalle}" se empieza a cobrar en ${mesNom(fut.mes)}` : 'Cuotas guardadas ✓', 4000);
      $$('#gext .xt').forEach(el => { const d = el.querySelector('.yt'); if (!d.value.trim()) d.value = 'Cuota extraordinaria'; el.querySelector('.xest').textContent = '✓ Guardada'; el.querySelector('.xest').style.color = ''; });
      return true;
    } catch (e) { toast('Error: ' + e.message, 5000); return false; }
  };
  const enlazar = () => {
    $$('.xq').forEach(b => b.onclick = () => b.closest('tr').remove());
    $$('#gext .xt').forEach(el => {
      el.querySelector('.yok').onclick = () => guardarExtras();
      el.querySelectorAll('input').forEach(i => i.oninput = () => { const e = el.querySelector('.xest'); e.textContent = '⚠ Sin guardar'; e.style.color = 'var(--warn)'; });
      el.querySelector('.yq').onclick = async () => {
        const guardada = S.cfg.extras.some(x => claveExtra(x) === el.dataset.xid);
        if (guardada && !confirm(`¿Eliminar la cuota "${el.querySelector('.yt').value}"? Se quita el cargo de todas las casas y lo que ya pagaron pasa a cubrir expensas.`)) return;
        el.remove();
        if (guardada) guardarExtras();
      };
    });
  };
  $('#gexpa').onclick = () => { $('#gexp tbody').insertAdjacentHTML('beforeend', filaExp({ desde: mesActual() })); enlazar(); };
  $('#gexta').onclick = () => { $('#gext').insertAdjacentHTML('beforeend', filaExt({ mes: mesActual() })); enlazar(); $('#gext .xt:last-child .yt').focus(); };
  enlazar();
  $('#gg').onclick = async () => {
    const expensas = $$('#gexp tr').filter(tr => tr.querySelector('.xd')).map(tr => ({ desde: tr.querySelector('.xd').value, monto: r2(tr.querySelector('.xm').value) })).filter(e => e.desde && e.monto > 0);
    const extras = leerExtras().filter(e => e.mes && e.monto > 0);
    const categorias = $('#gcat').value.split('\n').map(s => s.trim()).filter(Boolean);
    const inicioMes = $('#gi').value;
    if (!inicioMes) return toast('Poné el mes de inicio');
    if (!expensas.length) return toast('Cargá al menos un valor de expensa');
    try {
      await setDoc(doc(db, 'config', 'general'), { nombre: $('#gn').value.trim() || NOMBRE, inicioMes, saldoInicial: r2($('#gs').value), expensas, extras, categorias: categorias.length ? categorias : CATS, recordatorio: $('#grec').checked }, { merge: true });
      toast('Configuración guardada');
      $$('#gext .xest').forEach(e => { e.textContent = '✓ Guardada'; e.style.color = ''; });
    } catch (e) { toast('Error: ' + e.message, 5000); }
  };
  if (c.inicioReal) return;
  // Si otra pestaña completó el inicio, retirar ambos controles de limpieza.
  S.onData = () => { if (cfg().inicioReal) route(false); };
  prepararInicioReal();
  $('#greset').onclick = async () => {
    const ok = prompt('Esto borra TODOS los pagos, gastos y comprobantes.\nPara confirmar escribí BORRAR');
    if (ok !== 'BORRAR') { if (ok !== null) toast('No se borró nada'); return; }
    const b = $('#greset'); b.disabled = true; b.textContent = 'Borrando…';
    try {
      let n = 0;
      for (const col of ['comprobantes', 'egresos', 'imagenes', 'banco']) n += await borrarColeccion(col);
      await updateDoc(doc(db, 'config', 'general'), { banco: deleteField(), cortes: deleteField() });
      S.imgs = {};
      toast(`Listo: ${n} registros borrados`, 4000);
    } catch (e) { toast('Error: ' + e.message, 5000); }
    b.disabled = false; b.textContent = 'Borrar todos los movimientos';
  };
}
async function borrarColeccion(nombre) {
  const s = await getDocsFromServer(collection(db, nombre));
  let b = writeBatch(db), n = 0;
  for (const d of s.docs) { b.delete(d.ref); if (++n % 400 === 0) { await b.commit(); b = writeBatch(db); } }
  await b.commit();
  return s.docs.length;
}

// ---------- conciliación bancaria ----------
const SHEETJS = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs';
const normTxt = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const docIdSeguro = s => String(s).replace(/[\/.#\[\]\s]+/g, '_').slice(0, 120);
const diasEntre = (a, b) => (a && b) ? Math.abs((new Date(a) - new Date(b)) / 864e5) : 999;
const igual = (a, b) => Math.abs((+a || 0) - (+b || 0)) < 0.005;

async function desvincularBanco(bancoId, ref, cambios) {
  const b = writeBatch(db);
  b.update(ref, cambios);
  if (bancoId) b.update(doc(db, 'banco', bancoId), { estado: 'pendiente', tipoVinc: '', vincId: '', casaId: '' });
  await b.commit();
}
// --- identificar la casa de un depósito ---
// CI: solo los dígitos, sin ceros adelante ni la extensión (3864088SC → 3864088, 03897702 → 3897702)
const soloCI = s => { const d = String(s ?? '').replace(/\D/g, '').replace(/^0+/, ''); return d.length >= 5 ? d : ''; };
const NO_NOMBRE = new Set(['DE', 'DEL', 'LA', 'LAS', 'LOS', 'Y', 'VDA', 'VIUDA', 'SRL', 'SA']);
const tokensNombre = s => normTxt(s).split(' ').filter(t => t && !/\d/.test(t) && !NO_NOMBRE.has(t));
function casiIgual(a, b) {  // distancia de edición ≤ 1 (p. ej. PENALOZA / PEALOZA cuando el banco pierde la Ñ)
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, dif = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++dif > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return dif + (a.length - i) + (b.length - j) <= 1;
}
const tokenParecido = (t, b) => t === b
  || (b.length >= 3 && t.startsWith(b)) || (t.length >= 3 && b.startsWith(t))   // nombres cortados por el banco
  || (b.length === 1 && t.startsWith(b))                                           // inicial (QUIROZ C ALBERTO)
  || (t.length >= 5 && b.length >= 5 && casiIgual(t, b));
// cuántas palabras del nombre registrado aparecen en el nombre del banco (en cualquier orden); 0 si no alcanza
function puntajeNombre(registrado, banco) {
  const rt = tokensNombre(registrado).filter(t => t.length >= 2), bt = tokensNombre(banco);
  if (rt.length < 2 || !bt.length) return 0;
  const usados = new Set(); let n = 0;
  for (const t of rt) { const k = bt.findIndex((b, i) => !usados.has(i) && tokenParecido(t, b)); if (k >= 0) { usados.add(k); n++; } }
  return n >= 2 && n >= Math.ceil(rt.length * 0.6) ? n : 0;
}
const personasDe = id => S.titulares?.[id]?.personas || [];
const clavesDe = id => [...new Set([...(S.titulares?.[id]?.claves || []), ...(S.casas[id]?.claves || [])])];
function clavesMov(m) {
  const k = [], ci = soloCI(m.doc);
  if (ci) k.push('CI:' + ci);
  if (m.nombre) k.push('N:' + normTxt(m.nombre));
  return k;
}
// Orden: 1) número de casa en la glosa/descripción  2) CI registrado  3) nombre registrado  4) lo aprendido de conciliaciones anteriores
function sugerencia(m) {
  const casas = casasOrden();
  const texto = normTxt((m.glosa || '') + ' ' + (m.desc || ''));
  const r = texto.match(/\bCASA ?(?:N |NRO |NO )?(\d{1,3})\b/);
  if (r && S.casas['CASA' + (+r[1])]) return { id: 'CASA' + (+r[1]), por: 'glosa "' + r[0] + '"' };
  const ci = soloCI(m.doc);
  if (ci) {
    const c = casas.filter(k => personasDe(k.id).some(p => soloCI(p.ci) === ci));
    if (c.length === 1) return { id: c[0].id, por: 'CI ' + m.doc };
  }
  if (m.nombre) {
    const pts = casas.map(k => ({ id: k.id, n: Math.max(0, ...personasDe(k.id).map(p => puntajeNombre(p.nombre, m.nombre)), puntajeNombre(k.titular, m.nombre)) })).filter(x => x.n).sort((a, b) => b.n - a.n);
    if (pts.length && (pts.length === 1 || pts[0].n > pts[1].n)) return { id: pts[0].id, por: 'nombre' };
  }
  const ks = clavesMov(m);
  const ap = casas.filter(k => clavesDe(k.id).some(x => ks.includes(x) || (x.startsWith('CI:') && ci && soloCI(x.slice(3)) === ci)));
  if (ap.length === 1) return { id: ap[0].id, por: 'conciliaciones anteriores' };
  return { id: '', por: '' };
}
const casaSugerida = m => {
  const s = sugerencia(m);
  if (!/^(glosa|CI )/.test(s.por)) return '';
  const ci = soloCI(m.doc);
  const titulares = ci ? casasOrden().filter(k => personasDe(k.id).some(p => soloCI(p.ci) === ci)) : [];
  if (titulares.some(k => k.id !== s.id)) return '';
  const texto = normTxt([m.glosa, m.desc].join(' '));
  const ids = [...texto.matchAll(/\bCASA ?(?:N |NRO |NO )?(\d+)\b/g)].map(x => 'CASA' + Number(x[1]));
  return ids.every(id => id === s.id) ? s.id : '';
};
const benefKey = m => (m.doc && m.doc !== '0') ? 'CI:' + normTxt(m.doc) : 'N:' + normTxt(m.nombre || '');
const catSugerida = m => (S.titulares?.beneficiarios?.lista || cfg().benef || []).find(b => b.k === benefKey(m))?.cat || '';

function pagosLibres(casaId) {
  return S.comps.filter(c => enPeriodo(cfg(), c.fecha) && c.estado === 'aprobado' && !c.bancoId && (!casaId || c.casaId === casaId));
}
const gastosLibres = () => vigentes(S.egresos).filter(e => enPeriodo(cfg(), e.fecha) && e.estado !== 'conciliado' && !e.bancoId);
const ordenarPor = m => (a, b) => (igual(a.monto, m.credito || m.debito) ? 0 : 1) - (igual(b.monto, m.credito || m.debito) ? 0 : 1) || diasEntre(a.fecha, m.fecha) - diasEntre(b.fecha, m.fecha);

// Empareja solo coincidencias seguras: misma casa (si es ingreso) + mismo monto + fecha cercana
async function emparejarAuto(nuevos, previos) {
  const ops = [];
  const pares = coincidencias([...previos, ...nuevos], pagosLibres(), gastosLibres(), casaSugerida);
  for (const [m, x] of pares) {
    if (!nuevos.includes(m)) continue;
    const ingreso = m.credito > 0;
    ops.push([doc(db, 'banco', m.id), { estado: 'conciliado', tipoVinc: ingreso ? 'comp' : 'egreso',
      vincId: x.id, casaId: x.casaId || '' }],
      [doc(db, ingreso ? 'comprobantes' : 'egresos', x.id), { estado: 'conciliado', bancoId: m.id }]);
  }
  for (let i = 0; i < ops.length; i += 400) {
    const b = writeBatch(db); ops.slice(i, i + 400).forEach(([r, d]) => b.update(r, d)); await b.commit();
  }
  return ops.length / 2;
}

async function importarExtracto(file) {
  const XLSX = await import(SHEETJS);
  const wb = XLSX.read(new Uint8Array(await file.arrayBuffer()), { type: 'array' });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: '' });
  const nh = v => normTxt(v).toLowerCase();
  const hi = rows.findIndex(r => r.some(c => nh(c) === 'fecha') && r.some(c => nh(c).startsWith('credito')));
  if (hi < 0) throw new Error('No encontré la fila de títulos (Fecha / Débito / Crédito).');
  const H = rows[hi].map(nh);
  const col = (...ns) => { for (const n of ns) { const i = H.findIndex(h => h === n || h.startsWith(n)); if (i >= 0) return i; } return -1; };
  const I = { f: col('fecha'), h: col('hora'), cod: col('cod bca'), doc: col('doc depositante'), nom: col('nombre denominacion', 'nombre'), desc: col('descripcion'),
    dest: col('nom destinatario'), glosa: col('glosa'), deb: col('debito'), cred: col('credito'), sal: col('saldo') };
  const v = (r, i) => i >= 0 ? r[i] : '';
  const num = x => {
    if (typeof x === 'number') return x;
    let s = String(x || '').replace(/\s/g, ''); if (!s) return 0;
    s = /,\d{1,2}$/.test(s) ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
    return parseFloat(s) || 0;
  };
  const p2 = n => String(n).padStart(2, '0');
  const fecha = x => {
    if (typeof x === 'number' && x > 20000) { const d = XLSX.SSF.parse_date_code(x); return `${d.y}-${p2(d.m)}-${p2(d.d)}`; }
    if (x instanceof Date) return `${x.getFullYear()}-${p2(x.getMonth() + 1)}-${p2(x.getDate())}`;
    const s = String(x || '').trim(); let m;
    if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/))) return `${m[3]}-${p2(m[2])}-${p2(m[1])}`;
    if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})/))) return `${m[1]}-${m[2]}-${m[3]}`;
    return '';
  };
  const hora = x => typeof x === 'number' && x < 1 ? `${p2(Math.floor(x * 24))}:${p2(Math.round(x * 1440) % 60)}` : String(x || '').slice(0, 5);
  let saldoActual = null;
  rows.slice(0, hi).forEach(r => { const k = r.findIndex(c => nh(c).startsWith('saldo actual')); if (k >= 0) { const n = r.slice(k + 1).find(c => typeof c === 'number'); if (n != null) saldoActual = n; } });
  const ts = Date.now(), movs = [];
  rows.slice(hi + 1).forEach((r, j) => {
    const cred = r2(num(v(r, I.cred))), deb = r2(num(v(r, I.deb)));
    const f = fecha(v(r, I.f));
    if (!cred && !deb) return;
    if (!f || cred < 0 || deb < 0 || (cred && deb)) throw new Error('Revisá la fecha y el importe de la fila ' + (hi + j + 2));
    let nombre = String(v(r, I.nom) || '').trim(), docu = String(v(r, I.doc) || '').trim();
    const dest = String(v(r, I.dest) || '').trim();
    if (!nombre && dest) { const mm = dest.match(/^([\w]+)-(.+)$/); if (mm) { docu = docu || mm[1]; nombre = mm[2].trim(); } else nombre = dest; }
    const cod = String(v(r, I.cod) || '').trim();
    if (I.sal >= 0 && String(v(r, I.sal)).trim() === '') throw new Error('Falta el saldo en la fila ' + (hi + j + 2));
    const sal = r2(num(v(r, I.sal)));
    movs.push({ id: docIdSeguro(cod || `F${f}_${deb}_${cred}_${sal}`), cod, fecha: f, hora: hora(v(r, I.h)), doc: docu, nombre,
      desc: String(v(r, I.desc) || '').trim().slice(0, 300), glosa: String(v(r, I.glosa) || '').trim().slice(0, 150),
      credito: cred, debito: deb, saldo: sal, archivo: file.name, orden: ts + j, estado: 'pendiente', tipoVinc: '', vincId: '', casaId: '' });
  });
  if (!movs.length) throw new Error('El archivo no tiene movimientos.');
  const previos = (await getDocsFromServer(collection(db, 'banco'))).docs.map(d => ({ ...d.data(), id: d.id }));
  const existentes = new Map(previos.map(d => [d.id, d]));
  for (const m of movs) {
    const anterior = existentes.get(m.id);
    if (anterior && (anterior.fecha !== m.fecha || anterior.debito !== m.debito || anterior.credito !== m.credito))
      throw new Error('Código bancario repetido con datos diferentes. Revisá el extracto.');
  }
  if (new Set(movs.map(m => m.id)).size !== movs.length) throw new Error('Hay códigos repetidos en el extracto. Revisá el archivo.');
  if (movs.some(m => !enPeriodo(cfg(), m.fecha))) throw new Error('Usá un extracto desde el mes de inicio hasta hoy.');
  if (I.sal < 0 && saldoActual == null) throw new Error('No se encontró un saldo de cierre.');
  const nuevos = movs.filter(m => !existentes.has(m.id));
  for (let i = 0; i < nuevos.length; i += 400) {
    const b = writeBatch(db); nuevos.slice(i, i + 400).forEach(m => { const { id, ...d } = m; b.set(doc(db, 'banco', id), d); }); await b.commit();
  }
  const fMax = movs.reduce((a, m) => m.fecha > a ? m.fecha : a, '');
  const ordenDesc = movs[0].fecha > movs.at(-1).fecha ||
    (movs[0].fecha === movs.at(-1).fecha && movs[0].hora > movs.at(-1).hora);
  const ultimo = movs.filter(m => m.fecha === fMax).at(ordenDesc ? 0 : -1);
  const saldoFin = I.sal >= 0 ? ultimo.saldo : r2(saldoActual);
  const corte = { saldo: saldoFin, fecha: fMax };
  const mes = fMax.slice(0, 7);
  if (fMax >= (cfg().cortes[mes]?.fecha || '')) {
    await setDoc(doc(db, 'config', 'general'), { cortes: { [mes]: corte },
      ...(!cfg().banco || fMax >= cfg().banco.fecha ? { banco: corte } : {}) }, { merge: true });
  }
  const auto = await emparejarAuto(nuevos, previos);
  return { total: movs.length, nuevos: nuevos.length, auto };
}

// ---------- descartar una conciliación (p. ej. se importó un extracto que no corresponde) ----------
async function panelDescartar() {
  const box = $('#bdpanel'); if (!box) return;
  box.innerHTML = '<div class="card mut">Revisando…</div>';
  const movs = (await getDocs(collection(db, 'banco'))).docs.map(d => ({ id: d.id, ...d.data() }));
  // Nunca deducir el origen de un gasto solo por fecha, monto o ausencia de foto.
  const pagosCreados = S.comps.filter(c => c.origen === 'banco');
  const gastosCreados = S.egresos.filter(e => e.origen === 'banco');
  const vincP = S.comps.filter(c => c.bancoId && !pagosCreados.includes(c));
  const vincG = S.egresos.filter(e => e.bancoId && !gastosCreados.includes(e));
  const chk = (cls, id, txt) => `<label class="chk"><input type="checkbox" class="${cls}" value="${esc(id)}" checked> ${txt}</label>`;
  box.innerHTML = `<div class="card" style="border-color:var(--bad)">
    <h3 style="color:var(--bad)">Descartar la conciliación</h3>
    <p style="margin-top:0">Se borran los <b>${movs.length} movimientos importados</b> del banco y el saldo del extracto. ${vincP.length + vincG.length ? `Los ${vincP.length} pago(s) y ${vincG.length} gasto(s) que se habían cargado a mano y estaban conciliados <b>no se borran</b>: vuelven a "aprobado" / "registrado".` : ''}</p>
    ${pagosCreados.length ? `<p class="mut">Pagos que se crearon desde el extracto (marcados = se borran):</p>${pagosCreados.map(c => chk('dp', c.id, `${fFecha(c.fecha)} · ${esc(c.casaId)} · ${fmt(c.monto)} Bs`)).join('')}` : ''}
    ${gastosCreados.length ? `<p class="mut">Gastos que se crearon desde el extracto (marcados = se borran):</p>${gastosCreados.map(e => chk('dg', e.id, `${fFecha(e.fecha)} · ${esc(e.categoria)} · ${fmt(e.monto)} Bs`)).join('')}` : ''}
    <label class="chk" style="margin-top:10px"><input type="checkbox" id="dolv" checked> Olvidar lo aprendido del extracto (qué depositante es de qué casa y qué beneficiario va a qué categoría)</label>
    <div class="grid2" style="margin-top:12px"><button class="btn" id="dcanc">Cancelar</button><button class="btn danger" id="dok">${I('reiniciar')} Descartar</button></div>
  </div>`;
  box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  $('#dcanc').onclick = () => { box.innerHTML = ''; };
  $('#dok').onclick = async () => {
    const borrarP = new Set($$('.dp:checked', box).map(x => x.value)), borrarG = new Set($$('.dg:checked', box).map(x => x.value));
    if (!confirm(`¿Descartar la conciliación?\nSe borran ${movs.length} movimientos del banco, ${borrarP.size} pago(s) y ${borrarG.size} gasto(s) creados desde el extracto. No se puede deshacer.`)) return;
    const b = $('#dok'); b.disabled = true; b.textContent = 'Descartando…';
    try {
      const ops = [];
      movs.forEach(m => ops.push(['del', doc(db, 'banco', m.id)]));
      S.comps.forEach(c => {
        if (borrarP.has(c.id)) ops.push(['del', doc(db, 'comprobantes', c.id)]);
        else if (c.bancoId || c.estado === 'conciliado') ops.push(['upd', doc(db, 'comprobantes', c.id), { bancoId: '', ...(c.estado === 'conciliado' ? { estado: 'aprobado' } : {}) }]);
      });
      S.egresos.forEach(e => {
        if (borrarG.has(e.id)) ops.push(['del', doc(db, 'egresos', e.id)]);
        else if (e.bancoId || e.estado === 'conciliado') ops.push(['upd', doc(db, 'egresos', e.id), { bancoId: '', ...(e.estado === 'conciliado' ? { estado: 'registrado' } : {}) }]);
      });
      const olvidar = $('#dolv').checked;
      if (olvidar) {
        Object.values(S.casas).filter(k => k.claves?.length).forEach(k => ops.push(['upd', doc(db, 'casas', k.id), { claves: [] }]));
        Object.entries(S.titulares || {}).filter(([, t]) => t.claves?.length).forEach(([id]) => ops.push(['upd', doc(db, 'titulares', id), { claves: [] }]));
      }
      if (olvidar) ops.push(['del', doc(db, 'titulares', 'beneficiarios')]);
      ops.push(['upd', doc(db, 'config', 'general'), { banco: deleteField(), cortes: deleteField(), ...(olvidar ? { benef: [] } : {}) }]);
      for (let i = 0; i < ops.length; i += 400) {
        const wb = writeBatch(db);
        ops.slice(i, i + 400).forEach(([t, ref, d]) => t === 'del' ? wb.delete(ref) : wb.update(ref, d));
        await wb.commit();
      }
      box.innerHTML = '';
      toast('Conciliación descartada. Podés importar el extracto correcto.', 5000);
    } catch (e) { b.disabled = false; b.innerHTML = I('reiniciar') + ' Descartar'; toast('Error: ' + e.message, 6000); }
  };
}

function vBanco() {
  S.banco = S.banco || [];
  view().innerHTML = `
    <h2>Conciliar con el banco</h2>
    <div id="bcuadre"></div>
    <label class="drop" id="bzona"><input type="file" accept=".xls,.xlsx,.csv" hidden>
      <div class="drop-ic">${T('banco', 'xl')}</div><div class="drop-t">Subir extracto del banco</div><div class="drop-s">Archivo .xls tal cual lo bajás de la banca por internet</div></label>
    <div id="blista" style="margin-top:14px"></div>
    <div class="card" style="margin-top:18px"><h3>¿Importaste un extracto equivocado?</h3>
      <p class="mut" style="margin-top:0">Descartá la conciliación para empezar de nuevo: se borra lo importado del banco y lo que se creó desde ese extracto. Los pagos y gastos cargados a mano se conservan.</p>
      <button class="btn block" id="bdesc" style="color:var(--bad)">${I('reiniciar')} Descartar conciliación y empezar de nuevo</button></div>
    <div id="bdpanel"></div>`;
  $('#bdesc').onclick = () => panelDescartar().catch(e => toast('Error: ' + e.message, 5000));
  const z = $('#bzona');
  z.querySelector('input').onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    z.querySelector('.drop-t').textContent = 'Leyendo extracto…';
    try {
      const r = await importarExtracto(f);
      toast(`${r.total} movimientos · ${r.nuevos} nuevos · ${r.auto} conciliados automáticamente`, 6000);
    } catch (err) { toast('Error: ' + err.message, 6000); }
    z.querySelector('.drop-t').textContent = 'Subir extracto del banco';
  };
  S.unsubVista.push(onSnapshot(collection(db, 'banco'), s => { S.banco = s.docs.map(d => ({ id: d.id, ...d.data() })); pintarBanco(); }));
  suscribirTitulares(pintarBanco);
  S.onData = pintarBanco;
}

function pintarBanco() {
  const cont = $('#blista'), cq = $('#bcuadre'); if (!cont || !cq) return;
  const c = cfg(), cb = c.banco, desde = c.inicioMes + '-01';
  const movs = S.banco.filter(m => enPeriodo(c, m.fecha));
  // ----- cuadre -----
  if (!cb) cq.innerHTML = '<div class="aviso">Todavía no importaste ningún extracto.</div>';
  else {
    const resultado = cuadre(c, S.comps, S.egresos, movs);
    const fx = cb.fecha, dif = resultado?.diferencia ?? r2(cb.saldo - saldo(fx)), st = r2(cb.saldo - dif);
    const hasta = movs.filter(m => m.fecha <= fx);
    const pend = hasta.filter(m => m.estado === 'pendiente'), ign = hasta.filter(m => m.estado === 'ignorado');
    const pagosSin = S.comps.filter(x => x.estado === 'aprobado' && !x.bancoId && enPeriodo(c, x.fecha, fx));
    const gastosSin = gastosLibres().filter(e => enPeriodo(c, e.fecha, fx));
    const explicado = r2(suma(pend, 'credito') - suma(pend, 'debito') + suma(ign, 'credito') - suma(ign, 'debito') - suma(pagosSin) + suma(gastosSin));
    const resto = r2(dif - explicado);
    cq.innerHTML = `<div class="card">
      <div class="row"><span>Saldo en el banco al ${fFecha(fx)}</span><b>${fmt(cb.saldo)}</b></div>
      <div class="row"><span>Saldo teórico al ${fFecha(fx)}</span><b>${fmt(st)}</b></div>
      <div class="row" style="border-top:1px solid var(--bd);margin-top:6px;padding-top:6px"><span>Diferencia</span><b style="color:${Math.abs(dif) < 0.01 ? 'var(--ok)' : 'var(--bad)'}">${fmt(dif)}</b></div>
      ${resultado?.conciliado ? '<div class="aviso ok" style="margin:10px 0 0">✓ Cuadra con el banco</div>' : `<div class="mut" style="margin-top:8px">
        ${!dif ? 'Saldo coincidente con operaciones por revisar. ' : ''}Movimientos del banco sin resolver (${pend.length}): ${fmt(r2(suma(pend, 'credito') - suma(pend, 'debito')))} ·
        ignorados (${ign.length}): ${fmt(r2(suma(ign, 'credito') - suma(ign, 'debito')))} ·
        pagos aprobados que no están en el banco (${pagosSin.length}): −${fmt(suma(pagosSin))} ·
        gastos que no están en el banco (${gastosSin.length}): +${fmt(suma(gastosSin))}</div>
        ${Math.abs(resto) >= 0.01 ? `<div class="aviso bad" style="margin:10px 0 0">Sin explicar: ${fmt(resto)} Bs. Revisá que el saldo inicial (Configuración) sea el del banco al ${fFecha(desde)} y que estén importados todos los extractos desde ${mesNom(c.inicioMes)}.</div>` : ''}`}
      ${pagosSin.length || gastosSin.length ? `<details style="margin-top:8px"><summary style="color:var(--pri)">Ver lo que está en el sistema y no en el banco</summary><div class="list">
        ${pagosSin.map(x => `<a class="it" href="#/admin/pendiente/${x.id}"><span>${fFecha(x.fecha)} · Pago ${esc(x.casaId)}</span><b>${fmt(x.monto)}</b></a>`).join('')}
        ${gastosSin.map(e => `<a class="it" href="#/egreso/${e.id}"><span>${fFecha(e.fecha)} · ${esc(e.categoria)}</span><b>−${fmt(e.monto)}</b></a>`).join('')}</div></details>` : ''}
      <button class="btn block" id="bauto" style="margin-top:10px">${I('refrescar')} Emparejar automáticamente</button>
    </div>`;
    $('#bauto').onclick = async () => { const n = await emparejarAuto(S.banco); toast(n ? `${n} conciliados` : 'No hay coincidencias seguras nuevas'); };
  }
  // ----- pendientes -----
  const pend = movs.filter(m => m.estado === 'pendiente').sort((a, b) => a.fecha.localeCompare(b.fecha) || a.orden - b.orden);
  const hechos = movs.filter(m => m.estado !== 'pendiente').sort((a, b) => b.fecha.localeCompare(a.fecha) || b.orden - a.orden);
  const casasOpts = sel => `<option value="">— elegir casa —</option>` + casasOrden().map(k => `<option ${k.id === sel ? 'selected' : ''}>${esc(k.id)}</option>`).join('');
  const conceptoOpts = casaId => {
    const debe = casaId ? cuotasPendientes(casaId) : [];
    return `<option value="">Expensas</option>` + debe.map(x => `<option value="${esc(claveExtra(x))}">${esc(x.detalle || 'Cuota extraordinaria')} · ${fmt(x.monto)}</option>`).join('');
  };
  cont.innerHTML = `<h3 style="margin:4px 2px 10px">Por resolver (${pend.length})</h3>`
    + (pend.map(m => { const sg = m.credito > 0 ? sugerencia(m) : null; return m.credito > 0 ? `
      <div class="card" data-m="${esc(m.id)}">
        <div class="row"><b style="color:var(--ok);font-size:18px">+ ${fmt(m.credito)}</b><span class="mut">${fFecha(m.fecha)} ${esc(m.hora || '')}</span></div>
        <div><b>${esc(m.nombre || '')}</b></div><div class="mut">${esc(m.glosa || m.desc)}</div>
        <div class="grid2"><label>Casa<select class="bc">${casasOpts(sg.id)}</select></label>
        <label>Concepto (si es nuevo)<select class="bx">${conceptoOpts(sg.id)}</select></label></div>
        ${sg.id ? `<div class="mut" style="margin-top:-4px">Sugerida por ${esc(sg.por)}</div>` : `<div class="mut" style="margin-top:-4px">${m.doc && m.doc !== '0' ? 'CI ' + esc(m.doc) + ' · ' : ''}sin casa identificada: cargá el CI o el nombre en Casas para la próxima</div>`}
        <label>Pago<select class="bp"></select></label>
        <div class="grid2"><button class="btn primary bok">Conciliar</button><button class="btn bign">Ignorar</button></div>
      </div>` : `
      <div class="card" data-m="${esc(m.id)}">
        <div class="row"><b style="color:var(--bad);font-size:18px">− ${fmt(m.debito)}</b><span class="mut">${fFecha(m.fecha)} ${esc(m.hora || '')}</span></div>
        <div><b>${esc(m.nombre || '')}</b></div><div class="mut">${esc(m.desc)}</div>
        <label>Gasto<select class="bg">${gastosLibres().filter(x => igual(x.monto, m.debito)).sort(ordenarPor(m)).map(e => `<option value="${e.id}">${fFecha(e.fecha)} · ${esc(e.categoria)} · ${fmt(e.monto)}${igual(e.monto, m.debito) ? ' ✓' : ''}</option>`).join('')}<option value="nuevo" ${gastosLibres().some(e => igual(e.monto, m.debito)) ? '' : 'selected'}>➕ Registrar gasto nuevo</option></select></label>
        <div class="grid2"><label>Categoría<select class="bcat">${c.categorias.map(k => `<option ${k === catSugerida(m) ? 'selected' : ''}>${esc(k)}</option>`).join('')}</select></label>
        <label>Detalle<input class="bdet" value="${esc(m.nombre || '')}"></label></div>
        <div class="grid2"><button class="btn primary bok">Conciliar</button><button class="btn bign">Ignorar</button></div>
      </div>`; }).join('') || '<div class="card mut">Nada pendiente ✓</div>')
    + (hechos.length ? `<details class="card"><summary style="color:var(--pri)">Conciliados e ignorados (${hechos.length})</summary><div class="list">
      ${hechos.map(m => `<div class="it"><span>${fFecha(m.fecha)} · ${esc(m.nombre || (m.desc || '').slice(0, 40))}<br><span class="mut">${m.estado === 'ignorado' ? 'Ignorado' + (m.motivo ? ': ' + esc(m.motivo) : '') : (m.casaId ? esc(m.casaId) : m.tipoVinc === 'egreso' ? 'Gasto' : 'Conciliado')}</span></span>
        <span style="text-align:right"><b>${m.credito ? '+' + fmt(m.credito) : '−' + fmt(m.debito)}</b><br><button class="btn" data-des="${esc(m.id)}" style="padding:4px 8px;margin-top:4px">${I('deshacer')} Deshacer</button></span></div>`).join('')}</div></details>` : '');

  // ----- acciones -----
  $$('[data-m]', cont).forEach(card => {
    const m = S.banco.find(x => x.id === card.dataset.m); if (!m) return;
    if (m.credito > 0) {
      const llenar = () => {
        const casa = card.querySelector('.bc').value;
        const bx = card.querySelector('.bx'), antes = bx.value;
        bx.innerHTML = conceptoOpts(casa); if ([...bx.options].some(o => o.value === antes)) bx.value = antes;
        // sin casa elegida: solo se ofrecen pagos del mismo monto (de cualquier casa)
        const lib = pagosLibres(casa).filter(x => igual(x.monto, m.credito)).sort(ordenarPor(m));
        const hayIgual = !!casa && lib.some(x => igual(x.monto, m.credito));
        card.querySelector('.bp').innerHTML = lib.map(x => `<option value="${x.id}">${esc(x.casaId)} · ${fFecha(x.fecha)} · ${fmt(x.monto)}${igual(x.monto, m.credito) ? ' ✓' : ''}</option>`).join('')
          + `<option value="nuevo" ${hayIgual ? '' : 'selected'}>➕ Registrar pago nuevo de ${fmt(m.credito)}</option>`;
      };
      card.querySelector('.bc').onchange = llenar; llenar();
      card.querySelector('.bp').onchange = e => {
        const p = S.comps.find(x => x.id === e.target.value);
        if (p && card.querySelector('.bc').value !== p.casaId) { card.querySelector('.bc').value = p.casaId; llenar(); card.querySelector('.bp').value = p.id; }
      };
      card.querySelector('.bok').onclick = async ev => {
        const casa = card.querySelector('.bc').value, pid = card.querySelector('.bp').value;
        if (!casa) return toast('Elegí la casa');
        if (pid !== 'nuevo' && !pagosLibres(casa).some(x => x.id === pid && igual(x.monto, m.credito)))
          return toast('Elegí un pago de la misma casa e importe');
        ev.target.disabled = true;
        try {
          if (pid === 'nuevo') {
            const aplicaA = card.querySelector('.bx').value;
            const b = writeBatch(db), ref = doc(collection(db, 'comprobantes'));
            b.set(ref, { casaId: casa, uid: S.user.uid, imgId: '', hash: '', estado: 'conciliado', monto: m.credito,
              meses: aplicaA ? 0 : Math.max(1, Math.round(m.credito / (expensaHoy() || m.credito))), aplicaA, fecha: m.fecha, motivo: '', origen: 'banco', bancoId: m.id, creado: serverTimestamp(), resueltoEn: serverTimestamp() });
            b.update(doc(db, 'banco', m.id), { estado: 'conciliado', tipoVinc: 'comp', vincId: ref.id, casaId: casa });
            await b.commit();
            notificar('resolucion', ref.id);
          } else {
            const b = writeBatch(db);
            b.update(doc(db, 'banco', m.id), { estado: 'conciliado', tipoVinc: 'comp', vincId: pid, casaId: casa });
            b.update(doc(db, 'comprobantes', pid), { estado: 'conciliado', bancoId: m.id });
            await b.commit();
          }
          // aprende el CI / nombre del depositante para la próxima (se guarda en titulares, que solo ve el admin)
          const ks = clavesMov(m); if (ks.length) setDoc(doc(db, 'titulares', casa), { claves: arrayUnion(...ks) }, { merge: true }).catch(() => {});
          toast('Conciliado con ' + casa);
        } catch (e) { ev.target.disabled = false; toast('Error: ' + e.message, 5000); }
      };
    } else {
      card.querySelector('.bok').onclick = async ev => {
        const gid = card.querySelector('.bg').value, categoria = card.querySelector('.bcat').value;
        if (gid !== 'nuevo' && !gastosLibres().some(x => x.id === gid && igual(x.monto, m.debito)))
          return toast('Elegí un gasto del mismo importe');
        ev.target.disabled = true;
        try {
          if (gid === 'nuevo') {
            const saldoNuevo = r2(saldo() - m.debito);
            const b = writeBatch(db), ref = doc(collection(db, 'egresos'));
            b.set(ref, { fecha: m.fecha, categoria, monto: m.debito, detalle: card.querySelector('.bdet').value.trim(), imgId: '', estado: 'conciliado', bancoId: m.id, origen: 'banco', creado: serverTimestamp() });
            b.update(doc(db, 'banco', m.id), { estado: 'conciliado', tipoVinc: 'egreso', vincId: ref.id });
            await b.commit();
            notificar('gasto', ref.id, { saldo: saldoNuevo });
          } else {
            const b = writeBatch(db);
            b.update(doc(db, 'banco', m.id), { estado: 'conciliado', tipoVinc: 'egreso', vincId: gid });
            b.update(doc(db, 'egresos', gid), { estado: 'conciliado', bancoId: m.id });
            await b.commit();
          }
          const k = benefKey(m);
          if (k.length > 3) await setDoc(doc(db, 'titulares', 'beneficiarios'), { lista: [...(S.titulares?.beneficiarios?.lista || cfg().benef || []).filter(x => x.k !== k), { k, cat: categoria }] }, { merge: true });
          toast('Gasto conciliado');
        } catch (e) { ev.target.disabled = false; toast('Error: ' + e.message, 5000); }
      };
    }
    card.querySelector('.bign').onclick = async () => {
      const motivo = prompt('Ignorar este movimiento (no es del condominio o ya se compensa con otro).\nMotivo (opcional):');
      if (motivo === null) return;
      await updateDoc(doc(db, 'banco', m.id), { estado: 'ignorado', motivo: motivo.trim() });
    };
  });
  $$('[data-des]', cont).forEach(btn => btn.onclick = async () => {
    const m = S.banco.find(x => x.id === btn.dataset.des); if (!m) return;
    if (!confirm('¿Deshacer? El movimiento vuelve a "por resolver". El pago o gasto vinculado no se borra.')) return;
    const b = writeBatch(db);
    b.update(doc(db, 'banco', m.id), { estado: 'pendiente', tipoVinc: '', vincId: '', casaId: '', motivo: '' });
    if (m.tipoVinc === 'comp' && S.comps.some(x => x.id === m.vincId)) b.update(doc(db, 'comprobantes', m.vincId), { estado: 'aprobado', bancoId: '' });
    if (m.tipoVinc === 'egreso' && S.egresos.some(x => x.id === m.vincId)) b.update(doc(db, 'egresos', m.vincId), { estado: 'registrado', bancoId: '' });
    await b.commit();
  });
}

// ---------- avisos (mensajes de difusión) ----------
const avisoMs = a => a.creado?.toMillis ? a.creado.toMillis() : Date.now();
const misAvisos = () => S.avisos.filter(a => a.todas || (a.casas || []).includes(S.perfil?.casaId)).sort((a, b) => avisoMs(b) - avisoMs(a));
const avisosNoLeidos = () => isStaff() ? 0 : misAvisos().filter(a => avisoMs(a) > (+S.perfil.avisosVistos || 0)).length;
const destTxt = a => a.todas ? 'Todas las casas' : (a.casas || []).join(', ');

function vAvisos() {
  const lista = misAvisos(), visto = +S.perfil.avisosVistos || 0;
  view().innerHTML = `<h2>Avisos</h2>` + (lista.map(a => `
    <div class="card" ${avisoMs(a) > visto ? 'style="border-color:var(--pri2);border-width:2px"' : ''}>
      <div class="row"><h3 style="margin:0">${esc(a.titulo)}</h3>${avisoMs(a) > visto ? '<span class="chip ok">Nuevo</span>' : ''}</div>
      <div class="mut" style="margin:2px 0 8px">${fTs(a.creado)}${a.editado ? ' · editado' : ''}</div>
      <div style="white-space:pre-wrap">${esc(a.texto)}</div>
      ${a.detalle?.[S.perfil.casaId] ? `<div class="aviso bad" style="margin:10px 0 0">Saldo pendiente de ${esc(S.perfil.casaId)} al ${fTs(a.creado).split(' ')[0]}: <b>${fmt(a.detalle[S.perfil.casaId].deuda)} Bs</b>${a.detalle[S.perfil.casaId].meses > 1 ? ' (' + a.detalle[S.perfil.casaId].meses + ' meses)' : ''}</div>` : ''}
      ${a.informe ? botonesInforme(a.id) : ''}
    </div>`).join('') || '<div class="card mut">No hay avisos.</div>');
  enlazarInformes(view());
  // marcar como leídos (se sincroniza entre dispositivos)
  const ult = lista.length ? avisoMs(lista[0]) : 0;
  if (ult > visto) {
    S.perfil.avisosVistos = ult;
    updateDoc(doc(db, 'usuarios', S.user.uid), { avisosVistos: ult }).catch(() => {});
    setTimeout(pintarNav, 50);
  }
}

function vAvisosAdmin() {
  let editando = null;
  view().innerHTML = `
    <h2>Avisos a los copropietarios</h2>
    <div class="card" id="afrm">
      <h3 id="atit">Nuevo aviso</h3>
      <label>Título<input id="at" maxlength="80" placeholder="Ej.: Corte de agua el sábado"></label>
      <label>Mensaje<textarea id="ax" rows="5" style="width:100%" placeholder="Escribí el aviso…"></textarea></label>
      <div id="adestbox"><label>Para</label>
        <div class="mult" id="adest">
          <button type="button" data-d="todas" class="on">Todas</button><button type="button" data-d="deuda">Con deuda</button><button type="button" data-d="elegir">Elegir</button>
        </div>
        <div id="acasas" class="mult" hidden></div>
      </div>
      <button id="aenv" class="btn primary block lg" style="margin-top:8px">${I('megafono')} Enviar aviso</button>
      <button id="acanc" class="btn block" style="margin-top:8px" hidden>Cancelar edición</button>
    </div>
    <h3 style="margin:14px 2px 8px">Enviados</h3><div id="alista"></div>`;
  let modo = 'todas', elegidas = new Set();
  const conDeuda = () => casasOrden().filter(k => cuenta(cfg(), k, S.comps).deuda > 0.004).map(k => k.id);
  const pintarCasas = () => {
    const box = $('#acasas'), lista = modo === 'deuda' ? conDeuda() : casasOrden().map(k => k.id);
    box.hidden = modo === 'todas';
    if (modo === 'deuda') elegidas = new Set(lista);
    box.innerHTML = modo === 'todas' ? '' : casasOrden().map(k => `<button type="button" data-c="${esc(k.id)}" class="${elegidas.has(k.id) ? 'on' : ''}" style="flex:0 0 auto;padding:8px 10px">${esc(k.id.replace('CASA', 'C'))}</button>`).join('')
      + `<div class="mut" style="flex-basis:100%">${elegidas.size} casa(s) seleccionada(s) — tocá para agregar o quitar</div>`;
    $$('[data-c]', box).forEach(b => b.onclick = () => { elegidas.has(b.dataset.c) ? elegidas.delete(b.dataset.c) : elegidas.add(b.dataset.c); pintarCasas(); });
  };
  $$('#adest button').forEach(b => b.onclick = () => {
    modo = b.dataset.d; $$('#adest button').forEach(x => x.classList.toggle('on', x === b));
    if (modo === 'elegir') elegidas = new Set();
    pintarCasas();
  });
  const limpiar = () => {
    editando = null; $('#at').value = ''; $('#ax').value = ''; $('#atit').textContent = 'Nuevo aviso';
    $('#aenv').innerHTML = I('megafono') + ' Enviar aviso'; $('#acanc').hidden = true; $('#adestbox').hidden = false;
  };
  $('#acanc').onclick = limpiar;
  $('#aenv').onclick = async () => {
    const titulo = $('#at').value.trim(), texto = $('#ax').value.trim();
    if (!titulo || !texto) return toast('Completá título y mensaje');
    const b = $('#aenv'); b.disabled = true;
    try {
      if (editando) {
        await updateDoc(doc(db, 'avisos', editando), { titulo, texto, editado: serverTimestamp() });
        toast('Aviso editado (no se vuelve a notificar)'); limpiar();
      } else {
        const todas = modo === 'todas', casas = todas ? [] : [...elegidas];
        if (!todas && !casas.length) { b.disabled = false; return toast('Elegí al menos una casa'); }
        if (!confirm(`¿Enviar "${titulo}" a ${todas ? 'todas las casas' : casas.length + ' casa(s)'}?`)) { b.disabled = false; return; }
        const ref = await addDoc(collection(db, 'avisos'), { titulo, texto, todas, casas, creado: serverTimestamp() });
        notificar('aviso', ref.id);
        toast('Aviso enviado'); limpiar();
      }
    } catch (e) { toast('Error: ' + e.message, 5000); }
    b.disabled = false;
  };
  const lista = () => {
    const el = $('#alista'); if (!el) return;
    const items = [...S.avisos].sort((a, b) => avisoMs(b) - avisoMs(a));
    el.innerHTML = items.map(a => `<div class="card" data-a="${a.id}">
        <div class="row"><b>${esc(a.titulo)}</b><span class="mut">${fTs(a.creado)}</span></div>
        <div class="mut" style="margin:2px 0 6px">Para: ${esc(destTxt(a))}${a.automatico ? ' · automático' : ''}${a.editado ? ' · editado' : ''}</div>
        <div style="white-space:pre-wrap">${esc(a.texto)}</div>
        ${a.informe ? botonesInforme(a.id) : ''}${a.detalle ? `<div class="mut" style="margin-top:6px">${Object.entries(a.detalle).map(([k, v]) => esc(k) + ': ' + fmt(v.deuda)).join(' · ')}</div>` : ''}
        <div class="grid2" style="margin-top:10px"><button class="btn aed">Editar</button><button class="btn abo" style="color:var(--bad)">Borrar</button></div>
      </div>`).join('') || '<div class="card mut">Todavía no enviaste avisos.</div>';
    enlazarInformes(el);
    $$('[data-a]', el).forEach(card => {
      const a = S.avisos.find(x => x.id === card.dataset.a); if (!a) return;
      if (a.informe) { card.querySelector('.aed').parentElement.remove(); return; }
      card.querySelector('.aed').onclick = () => {
        editando = a.id; $('#at').value = a.titulo; $('#ax').value = a.texto;
        $('#atit').textContent = 'Editar aviso'; $('#aenv').textContent = 'Guardar cambios'; $('#acanc').hidden = false; $('#adestbox').hidden = true;
        window.scrollTo(0, 0);
      };
      card.querySelector('.abo').onclick = async () => {
        if (!confirm(`¿Borrar el aviso "${a.titulo}"? Desaparece de la app (la notificación ya enviada no se puede retirar).`)) return;
        await deleteDoc(doc(db, 'avisos', a.id)); toast('Aviso borrado');
      };
    });
  };
  S.onData = lista; lista(); pintarCasas();
}

// ---------- reportes ----------
const TIPOS_REP = [['categoria', 'Gastos por categoría'], ['movimientos', 'Movimientos (libro diario)'], ['mensual', 'Resumen mensual'], ['morosidad', 'Deuda por casa'], ['casa', 'Cuenta corriente de una casa']];
function vReportes() {
  const casas = casasOrden();
  const miCasa = !isStaff() ? S.perfil.casaId : '';
  view().innerHTML = `
    <h2 class="no-print">${isStaff() ? 'Reportes' : 'Movimientos e informes'}</h2>
    <div id="rinf" class="no-print"></div>
    <div class="card no-print">
      <label>Reporte<select id="rt">${TIPOS_REP.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label>
      <div class="grid2" id="rfechas"><label>Desde<input id="rd" type="date" value="${mesActual()}-01"></label><label>Hasta<input id="rh" type="date" value="${hoy()}"></label></div>
      <label id="rcasa" hidden>Casa<select id="rc">${casas.filter(k => !miCasa || k.id === miCasa).map(k => `<option ${k.id === miCasa ? 'selected' : ''}>${esc(k.id)}</option>`).join('')}</select></label>
      <button id="rg" class="btn primary block">${I('ojo')} Ver reporte</button>
      <div class="grid2" style="margin-top:10px"><button id="rx" class="btn" disabled>${I('bajar')} Excel</button><button id="rp" class="btn" disabled>${I('imprimir')} PDF / Imprimir</button></div>
    </div>
    <div class="card" id="rep"></div>`;
  const ajustar = () => { const t = $('#rt').value; $('#rcasa').hidden = t !== 'casa'; $('#rfechas').hidden = t === 'morosidad' || t === 'casa'; };
  $('#rt').value = 'movimientos';
  $('#rt').onchange = ajustar; ajustar();
  let R = null;
  $('#rg').onclick = () => {
    if (!$('#rfechas').hidden && $('#rd').value && $('#rh').value && $('#rd').value > $('#rh').value)
      return toast('Revisá el orden de las fechas');
    R = armarReporte($('#rt').value, $('#rd').value, $('#rh').value, $('#rc').value); pintarReporte(R); $('#rx').disabled = $('#rp').disabled = false; };
  $('#rx').onclick = () => R && exportarExcel(R);
  $('#rp').onclick = () => window.print();
  panelInformes();
  const actualizarInformes = S.onData;
  S.onData = () => { actualizarInformes(); $('#rg').click(); };
  $('#rg').click();
}

// ---------- informe mensual (PDF) ----------
const informesPublicados = () => S.avisos.filter(a => a.informe?.mes).sort((a, b) => b.informe.mes.localeCompare(a.informe.mes) || (b.version || 0) - (a.version || 0));
const puedeCompartirPdf = () => { try { return !!navigator.canShare?.({ files: [new File(['x'], 'x.pdf', { type: 'application/pdf' })] }); } catch (e) { return false; } };
const botonesInforme = avisoId => `<div class="grid2" style="margin-top:10px"><button class="btn primary" data-inf="${esc(avisoId)}">${I('bajar')} Descargar PDF</button>${puedeCompartirPdf() ? `<button class="btn" data-infc="${esc(avisoId)}">${I('enviar')} Compartir</button>` : ''}</div>`;
function enlazarInformes(raiz) {
  const de = id => S.avisos.find(a => a.id === id)?.informe;
  $$('[data-inf]', raiz).forEach(b => b.onclick = () => { const D = de(b.dataset.inf); if (D) bajarInforme(D, false, b); });
  $$('[data-infc]', raiz).forEach(b => b.onclick = () => { const D = de(b.dataset.infc); if (D) bajarInforme(D, true, b); });
}
async function bajarInforme(D, compartir, btn) {
  const txt = btn?.innerHTML; if (btn) { btn.disabled = true; btn.textContent = 'Generando…'; }
  try {
    const pdf = await pdfInforme(D), nombre = nombreArchivo(D);
    if (compartir) {
      const f = new File([pdf.output('blob')], nombre, { type: 'application/pdf' });
      await navigator.share({ files: [f], title: 'Informe de ' + mesLargo(D.mes) }).catch(e => { if (e.name !== 'AbortError') throw e; });
    } else pdf.save(nombre);
  } catch (e) { toast('No se pudo generar el PDF: ' + e.message, 5000); }
  if (btn) { btn.disabled = false; btn.innerHTML = txt; }
}

// Foto de los números del mes: es lo que se guarda al publicar y con lo que se arma el PDF
function armarInforme(mes) {
  const c = cfg(), ini = mes + '-01', fin = mes + '-31';
  const corte = hoy();
  const enMes = f => enPeriodo(c, f, corte) && f.startsWith(mes), antes = f => enPeriodo(c, f, corte) && f < ini;
  const saldoInicial = r2((+c.saldoInicial || 0) + suma(aprobados(S.comps).filter(x => antes(x.fecha))) - suma(vigentes(S.egresos).filter(x => antes(x.fecha))));
  const ingresos = ingresosMes(c, casasOrden(), S.comps, mes);
  const egr = vigentes(S.egresos).filter(x => enMes(x.fecha)).sort((a, b) => (a.fecha || '').localeCompare(b.fecha || '') || tsMs(a) - tsMs(b));
  const tg = suma(egr), map = Object.create(null);
  egr.forEach(e => { const k = e.categoria || 'Sin categoría'; map[k] = r2((map[k] || 0) + (+e.monto || 0)); });
  const gastos = {
    total: tg,
    cats: Object.entries(map).sort((a, b) => b[1] - a[1]).map(([cat, monto]) => ({ cat, monto, pct: tg ? r2(monto * 100 / tg) : 0 })),
    detalle: egr.map(e => ({ fecha: e.fecha, cat: e.categoria || '', detalle: [e.proveedor, e.detalle, !e.imgId && 'Sin respaldo'].filter(Boolean).join(' · ').slice(0, 100), monto: r2(e.monto) }))
  };
  // deuda de cada casa al cierre del mes: cargos hasta ese mes y pagos con fecha hasta fin de mes
  const compsHasta = S.comps.filter(x => (x.fecha || '') <= fin);
  const resto = (cu, extra) => r2(cu.impagos.filter(x => (x.tipo === 'extra') === extra).reduce((s, x) => s + x.monto - x.pagado, 0));
  const casas = casasOrden().map(k => { const cu = cuenta(c, k, compsHasta, mes); return { id: k.id, meses: cu.mesesAdeudados, deudaExp: resto(cu, false), deudaExtra: resto(cu, true), total: r2(cu.deuda) }; });
  const totCasas = { deudaExp: suma(casas, 'deudaExp'), deudaExtra: suma(casas, 'deudaExtra'), total: r2(casas.reduce((s, x) => s + Math.max(0, x.total), 0)) };
  const banco = cuadre({ ...c, banco: c.cortes[mes] || c.banco }, S.comps, S.egresos, S.banco, mes);
  const sinRespaldo = egr.filter(x => !x.imgId).length;
  return { v: 2, version: (informesPublicados().find(a => a.informe.mes === mes)?.version || 0) + 1, avance: mes === mesActual(), sinRespaldo, mes, nombre: c.nombre, emitido: hoy(), saldoInicial, ingresos, gastos, saldoFinal: r2(saldoInicial + ingresos.total - tg), casas, totCasas, banco };
}

async function verPaginasPdf(pdf, cont) {
  const lib = await cargarPdfJs();
  const doc = await lib.getDocument({ data: pdf.output('arraybuffer') }).promise;
  cont.innerHTML = '';
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: 2 });
    const cv = document.createElement('canvas'); cv.width = vp.width; cv.height = vp.height; cv.className = 'pagina-pdf';
    await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
    cv.title = 'Tocá para ampliar'; cv.onclick = () => verGrande(cv.toDataURL('image/jpeg', 0.92));
    cont.appendChild(cv);
  }
}

function panelInformes() {
  const box = $('#rinf'); if (!box) return;
  const mesAnt = addMes(mesActual(), -1);
  box.innerHTML = `<div class="card"><h3>Informes mensuales</h3>
      <details><summary>Ver informes y versiones</summary><div class="list" id="rinflista"></div></details>
      ${isAdmin() ? `<div style="border-top:1px solid var(--bd);margin-top:10px;padding-top:6px">
        <div class="grid2" style="align-items:end"><label>Mes del informe<input id="imes" type="month" value="${mesAnt}" max="${mesActual()}"></label>
        <button id="iprev" class="btn primary" style="margin:8px 0">${I('ojo')} Vista previa</button></div>
        <div id="iprevbox"></div></div>` : ''}
    </div>`;
  // la lista se actualiza sola cuando se publica un informe (sin tocar la vista previa)
  let firma = '';
  const lista = () => {
    const el = $('#rinflista'); if (!el) return;
    const pub = informesPublicados();
    const f = JSON.stringify(pub.map(a => [a.id, a.informe.mes, a.editado ? 1 : 0, a.creado ? 1 : 0])); if (f === firma) return; firma = f;
    el.innerHTML = pub.map(a => `<div class="it"><span>${I('documento', 'mut')} Informe de ${esc(mesLargo(a.informe.mes))}<br><span class="mut">${a.version ? 'Versión ' + a.version : 'Original'} · ${fTs(a.creado)}${a.motivo ? '<br>' + esc(a.motivo) : ''}${a.editado ? ' · actualizado' : ''}</span></span>
        <span style="display:flex;gap:6px"><button class="btn" data-inf="${esc(a.id)}" title="Descargar PDF">${I('bajar')}</button>${puedeCompartirPdf() ? `<button class="btn" data-infc="${esc(a.id)}" title="Compartir">${I('enviar')}</button>` : ''}</span></div>`).join('') || '<div class="mut">Todavía no se publicó ningún informe.</div>';
    enlazarInformes(el);
  };
  S.onData = () => { lista(); if (isAdmin() && $('#ipub') && !$('#ipub').disabled) $('#iprevbox').innerHTML = '<p>Datos actualizados. Generá otra vista previa.</p>'; }; lista();
  if (!isAdmin()) return;
  $('#imes').onchange = () => { $('#iprevbox').innerHTML = ''; };
  $('#iprev').onclick = async () => {
    const mes = $('#imes').value; if (!mes) return toast('Elegí el mes');
    if (mes > mesActual()) return toast('Ese mes todavía no empezó');
    if (mes < cfg().inicioMes) return toast('Mes anterior al inicio de la administración');
    const pb = $('#iprevbox');
    const cargarBanco = async () => {
      // Un registro del mes puede estar vinculado a un depósito del mes siguiente.
      const datos = await getDocsFromServer(query(collection(db, 'banco'), where('fecha', '>=', cfg().inicioMes + '-01')));
      S.banco = datos.docs.map(d => ({ ...d.data(), id: d.id }));
    };
    try { await cargarBanco(); } catch (e) { return toast('No se pudo verificar el banco. ' + e.message); }
    if (!pb.isConnected || $('#imes').value !== mes) return;
    const D = armarInforme(mes);
    const pend = S.comps.filter(x => x.estado === 'pendiente').length;
    const ya = informesPublicados().find(a => a.informe.mes === mes);
    pb.innerHTML = `${mes === mesActual() ? '<div class="aviso">El mes todavía no terminó: el informe va a quedar con los datos de hoy.</div>' : ''}
      ${pend ? `<div class="aviso">Hay ${pend} comprobante(s) sin aprobar: no entran en el informe hasta que los apruebes.</div>` : ''}
      <div class="aviso">
        ${esc(textoBanco(D.banco))}<br>
        ${D.banco ? `Diferencia de ${fmt(D.banco.diferencia)} Bs · ${D.banco.pendientes} movimientos y ${D.banco.sinVinculo} registros sin verificar<br>` : ''}
        ${D.sinRespaldo} gastos sin respaldo · Deuda al cierre de ${fmt(D.totCasas.total)} Bs
      </div>
      ${ya ? '<div class="aviso">Se conservará la versión anterior. Indicá el motivo de la corrección al publicar.</div>' : ''}
      <div id="ipags" class="paginas"><div class="mut">Generando vista previa…</div></div>
      <div class="grid2" style="margin-top:10px"><button id="ibaj" class="btn">${I('bajar')} Descargar</button><button id="ipub" class="btn primary">${ya ? 'Publicar corrección' : mes === mesActual() ? 'Publicar avance' : 'Cerrar mes'}</button></div>
      <p class="mut">Publicar guarda estos números, avisa a todas las casas con una notificación y deja el informe en Avisos con el botón "Descargar PDF".</p>`;
    const paginas = $('#ipags');
    try { await verPaginasPdf(await pdfInforme(D), paginas); }
    catch (e) { paginas.innerHTML = `<div class="aviso bad">No se pudo generar la vista previa: ${esc(e.message)}</div>`; }
    if (!paginas.isConnected) return;
    $('#ibaj').onclick = e => bajarInforme(D, false, e.currentTarget);
    $('#ipub').onclick = async e => {
      const b = e.currentTarget;
      const motivo = ya ? prompt('Motivo de la corrección (visible para las casas)')?.trim() : '';
      if (ya && !motivo) return toast('Hace falta indicar el motivo');
      if (!confirm(`¿Publicar el informe de ${mesLargo(mes)} y notificar a todas las casas?`)) return;
      b.disabled = true;
      try {
        await cargarBanco();
        if (JSON.stringify(D) !== JSON.stringify(armarInforme(mes)) || !b.isConnected)
          throw new Error('Los datos cambiaron. Volvé a generar la vista previa.');
        const ref = doc(collection(db, 'avisos')), id = ref.id;
        const indice = doc(db, 'cierres', mes);
        await runTransaction(db, async tx => {
          const anterior = (await tx.get(indice)).data();
          if ((anterior?.aviso || '') !== (ya?.version ? ya.id : ''))
            throw new Error('Ya se publicó otra versión. Revisá la vista previa.');
          const version = (anterior?.version || 0) + 1;
          const titulo = (mes === mesActual() ? 'Avance de ' : 'Cierre de ') + mesLargo(mes);
          const texto = 'Informe financiero · Versión ' + version + (motivo ? ' · ' + motivo : '');
          tx.set(ref, { titulo, texto, todas: true, casas: [], tipo: 'informe', informe: D,
            version, motivo, creado: serverTimestamp() });
          tx.set(indice, { aviso: id, version });
          tx.set(doc(collection(db, 'historial')), entradaHistorial([{ accion: titulo, ruta: ref.path, version, motivo }]));
        });
        notificar('aviso', id);
        toast('Informe publicado', 4000);
        $('#iprevbox').innerHTML = '';
      } catch (err) { b.disabled = false; toast('Error: ' + err.message, 5000); }
    };
  };
}

function armarReporte(tipo, d, h, casaId) {
  const c = cfg();
  d = d || c.inicioMes + '-01'; h = h || hoy();
  const enRango = f => enPeriodo(c, f) && (!d || f >= d) && (!h || f <= h);
  const rango = `${fFecha(d) || 'inicio'} al ${fFecha(h) || 'hoy'}`;
  const ing = aprobados(S.comps).filter(x => enRango(x.fecha));
  const egr = vigentes(S.egresos).filter(x => enRango(x.fecha));
  const nomExtra = k => (c.extras || []).find(x => claveExtra(x) === k)?.detalle || 'Cuota extraordinaria';
  const conceptoIng = x => x.aplicaA ? `${nomExtra(x.aplicaA)} ${x.casaId}` : `Pago ${x.casaId}`;
  if (tipo === 'categoria') {
    const tot = suma(egr), map = Object.create(null);
    egr.forEach(e => { const k = e.categoria || 'Sin categoría'; map[k] = map[k] || { n: 0, m: 0 }; map[k].n++; map[k].m = r2(map[k].m + (+e.monto || 0)); });
    const ti = suma(ing);
    return { titulo: 'Gastos por categoría', sub: rango, cols: ['Categoría', 'Cantidad', 'Monto Bs', '%'], tip: ['t', 'i', 'm', 'p'],
      filas: Object.entries(map).sort((a, b) => b[1].m - a[1].m).map(([k, v]) => [k, v.n, v.m, tot ? r2(v.m * 100 / tot) : 0]),
      pie: [['Total gastos', '', tot, ''], ['Total ingresos', '', ti, ''], ['Resultado del período', '', r2(ti - tot), '']] };
  }
  if (tipo === 'movimientos') {
    let s = r2((+c.saldoInicial || 0) + suma(aprobados(S.comps).filter(x => enPeriodo(c, x.fecha) && d && x.fecha < d)) - suma(vigentes(S.egresos).filter(x => enPeriodo(c, x.fecha) && d && x.fecha < d)));
    const saldoIni = s;
    const movs = [...ing.map(x => ({ f: x.fecha, t: 'Ingreso', c: conceptoIng(x), i: +x.monto, e: 0, o: tsMs(x) })),
      ...egr.map(x => ({ f: x.fecha, t: 'Gasto', id: x.id, c: [x.categoria, x.proveedor, x.detalle, !x.imgId && 'Sin respaldo'].filter(Boolean).join(' · '), i: 0, e: +x.monto, o: tsMs(x) }))]
      .sort((a, b) => a.f.localeCompare(b.f) || a.o - b.o);
    const filas = movs.map(m => { s = r2(s + m.i - m.e); return [m.f, m.t, m.c, m.i || '', m.e || '', s]; });
    return { titulo: 'Movimientos', sub: rango, cols: ['Fecha', 'Tipo', 'Concepto', 'Ingreso', 'Gasto', 'Saldo'], tip: ['d', 't', 't', 'm', 'm', 'm'],
      egresos: [null, ...movs.map(x => x.id)], filas: [['', '', 'Saldo anterior', '', '', saldoIni], ...filas], pie: [['', '', 'Totales', suma(ing), suma(egr), s]] };
  }
  if (tipo === 'mensual') {
    const m1 = (d || c.inicioMes + '-01').slice(0, 7), m2 = (h || hoy()).slice(0, 7);
    const filas = [];
    for (let m = m1; m <= m2 && filas.length < 240; m = addMes(m, 1)) {
      const i = suma(ing.filter(x => x.fecha.startsWith(m))), e = suma(egr.filter(x => x.fecha.startsWith(m)));
      filas.push([mesNom(m), i, e, r2(i - e)]);
    }
    return { titulo: 'Resumen mensual', sub: rango, cols: ['Mes', 'Ingresos', 'Gastos', 'Resultado'], tip: ['t', 'm', 'm', 'm'], filas,
      pie: [['Total', suma(ing), suma(egr), r2(suma(ing) - suma(egr))]] };
  }
  if (tipo === 'morosidad') {
    const fs = casasOrden().map(k => { const cu = cuenta(c, k, S.comps); return [k.id, k.titular || '', cu.mesesAdeudados, Math.max(0, cu.deuda), cu.pagadoHasta ? mesNom(cu.pagadoHasta) : '—']; })
      .sort((a, b) => b[3] - a[3]);
    return { titulo: 'Deuda por casa', sub: 'Al ' + fFecha(hoy()), cols: ['Casa', 'Titular', 'Meses adeudados', 'Deuda Bs', 'Pagado hasta'], tip: ['t', 't', 'i', 'm', 't'],
      filas: fs, pie: [['Total', '', '', r2(fs.reduce((s, f) => s + f[3], 0)), '']] };
  }
  // cuenta corriente de una casa
  const casa = S.casas[isStaff() ? casaId : S.perfil.casaId];
  if (!casa) return { titulo: 'Cuenta corriente', sub: '', cols: [], tip: [], filas: [], pie: [] };
  const cu = cuenta(c, casa, S.comps);
  const movs = [...cu.cargos.map(x => ({ f: x.tipo === 'inicial' ? c.inicioMes + '-01' : x.mes + '-01', c: x.concepto, d: x.monto, h: 0, o: x.tipo === 'inicial' ? 0 : 1 })),
    ...cu.pagos.map(p => ({ f: p.fecha, c: 'Pago' + (p.aplicaA ? ' ' + ((c.extras || []).find(x => claveExtra(x) === p.aplicaA)?.detalle || 'cuota extra') : p.meses > 1 ? ' (×' + p.meses + ')' : ''), d: 0, h: +p.monto, o: 2 }))]
    .sort((a, b) => (a.f || '').localeCompare(b.f || '') || a.o - b.o);
  let s = (+casa.deudaInicial < 0) ? r2(+casa.deudaInicial) : 0;
  const filas = movs.map(m => { s = r2(s + m.d - m.h); return [m.f, m.c, m.d || '', m.h || '', s]; });
  if (+casa.deudaInicial < 0) filas.unshift([c.inicioMes + '-01', 'Saldo a favor inicial', '', -casa.deudaInicial, r2(+casa.deudaInicial)]);
  return { titulo: `Cuenta corriente ${casa.id}${casa.titular ? ' – ' + casa.titular : ''}`, sub: 'Al ' + fFecha(hoy()) + ' (saldo positivo = deuda)',
    cols: ['Fecha', 'Concepto', 'Cargo', 'Pago', 'Saldo'], tip: ['d', 't', 'm', 'm', 'm'], filas, pie: [['', 'Saldo actual', cu.total, cu.pagado, cu.deuda]] };
}
const celda = (v, t) => v === '' || v == null ? '' : t === 'm' ? fmt(v) : t === 'p' ? fmt(v) + '%' : t === 'd' ? fFecha(v) : esc(v);
function pintarReporte(R) {
  const num = t => t === 'm' || t === 'p' || t === 'i';
  const contenido = (v, i, fila) => {
    const texto = celda(v, R.tip[i]);
    const id = R.egresos?.[fila];
    return id && i === 2 ? `<a href="#/egreso/${esc(id)}">${texto}</a>` : texto;
  };
  $('#rep').innerHTML = `<div class="print-head"><b>${esc(cfg().nombre)}</b></div>
    <h3>${esc(R.titulo)}</h3><div class="mut" style="margin-bottom:8px">${esc(R.sub)}</div>
    <div class="tbl-scroll"><table>
      <tr>${R.cols.map((c, i) => `<th class="${num(R.tip[i]) ? 'n' : ''}">${esc(c)}</th>`).join('')}</tr>
      ${R.filas.map((f, fila) => `<tr>${f.map((v, i) => `<td class="${num(R.tip[i]) ? 'n' : ''}">${contenido(v, i, fila)}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${R.cols.length}" class="mut">Sin datos</td></tr>`}
      ${(R.pie || []).map(f => `<tr class="tot">${f.map((v, i) => `<td class="${num(R.tip[i]) ? 'n' : ''}">${celda(v, R.tip[i])}</td>`).join('')}</tr>`).join('')}
    </table></div>`;
}
async function exportarExcel(R) {
  try {
    const XLSX = await import('https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs');
    const fx = (v, t) => t === 'd' && v ? fFecha(v) : v;
    const aoa = [[cfg().nombre], [R.titulo], [R.sub], [], R.cols, ...R.filas.map(f => f.map((v, i) => fx(v, R.tip[i]))), ...(R.pie || [])];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = R.cols.map((c, i) => ({ wch: R.tip[i] === 't' ? 32 : 14 }));
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Reporte');
    XLSX.writeFile(wb, R.titulo.replace(/[^\wáéíóúñÁÉÍÓÚÑ ]+/g, '').trim().replace(/\s+/g, '_') + '.xlsx');
  } catch (e) { toast('No se pudo generar el Excel: ' + e.message, 5000); }
}
