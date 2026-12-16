import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  getFirestore, collection, doc, getDoc, getDocs, addDoc, setDoc, updateDoc, deleteDoc,
  onSnapshot, query, where, limit, serverTimestamp, arrayUnion
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { getMessaging, getToken, isSupported } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging.js';
import { firebaseConfig, VAPID_KEY, NOMBRE, DOMINIO, SUFIJO_PIN } from './config.js';
import { hoy, mesActual, addMes, mesNom, fmt, fFecha, r2, expensaDe, aprobados, suma, cuenta, saldoTeorico } from './calc.js';

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const CATS = ['Seguridad', 'Jardinero', 'Piscinero', 'Luz', 'Agua', 'Mantenimiento', 'Otros'];
const S = { user: null, perfil: null, cfg: null, cfgExiste: false, casas: {}, comps: [], egresos: [], unsub: [], ready: false, live: false, onData: null, shared: null, imgs: {} };

// ---------- utilidades ----------
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isAdmin = () => S.perfil?.rol === 'admin';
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
const ESTADOS = { pendiente: ['warn', 'Pendiente'], aprobado: ['ok', 'Aprobado'], rechazado: ['bad', 'Rechazado'], conciliado: ['ok', 'Conciliado'] };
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
    inicioMes: d.inicioMes || mesActual(),
    saldoInicial: +d.saldoInicial || 0,
    expensas: d.expensas?.length ? d.expensas : [{ desde: d.inicioMes || mesActual(), monto: 550 }],
    extras: d.extras || [],
    categorias: d.categorias?.length ? d.categorias : CATS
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
async function pdfACanvas(buf) {
  if (!window.pdfjsLib) {
    await cargarScript('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js');
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  }
  const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;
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
  const s = await getDocs(query(collection(db, 'comprobantes'), where('hash', '==', hash), limit(10)));
  return s.docs.some(d => d.data().estado !== 'rechazado');
}
async function mostrarImagen(imgId, sel) {
  const box = $(sel); if (!box) return;
  if (!imgId) { box.textContent = 'Sin imagen adjunta'; return; }
  try {
    let data = S.imgs[imgId];
    if (!data) { const s = await getDoc(doc(db, 'imagenes', imgId)); data = s.exists() ? s.data().data : ''; if (data) S.imgs[imgId] = data; }
    const b = $(sel); if (!b) return;
    if (!data) { b.textContent = 'Imagen no disponible'; return; }
    b.innerHTML = `<img src="${data}" alt="comprobante">`;
    b.querySelector('img').onclick = () => verGrande(data);
  } catch (e) { const b = $(sel); if (b) b.textContent = 'No se pudo cargar la imagen'; }
}
function verGrande(data) {
  const ov = $('#ov');
  ov.innerHTML = `<button class="cerrar">✕ Cerrar</button><img src="${data}">`;
  ov.hidden = false; ov.classList.remove('zoom');
  ov.querySelector('.cerrar').onclick = () => { ov.hidden = true; ov.innerHTML = ''; };
  ov.querySelector('img').onclick = () => ov.classList.toggle('zoom');
}
async function verImagenId(imgId) {
  if (!imgId) return toast('Sin imagen');
  let data = S.imgs[imgId];
  if (!data) { const s = await getDoc(doc(db, 'imagenes', imgId)); data = s.exists() ? s.data().data : ''; if (data) S.imgs[imgId] = data; }
  data ? verGrande(data) : toast('Imagen no disponible');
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

const esIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
const instalada = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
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
    if (!llegados.has(k)) { llegados.add(k); if (llegados.size === 4) arranque(); }
    else datosCambiaron();
  };
  const err = e => { console.error(e); toast('Error de datos: ' + (e.code || e.message), 5000); };
  S.unsub.push(onSnapshot(doc(db, 'config', 'general'), s => { S.cfgExiste = s.exists(); S.cfg = normCfg(s.data()); llego('cfg'); }, err));
  S.unsub.push(onSnapshot(collection(db, 'casas'), s => { const m = {}; s.forEach(d => m[d.id] = { id: d.id, ...d.data() }); S.casas = m; llego('casas'); }, err));
  S.unsub.push(onSnapshot(collection(db, 'comprobantes'), s => { S.comps = s.docs.map(d => ({ id: d.id, ...d.data() })); llego('comps'); }, err));
  S.unsub.push(onSnapshot(collection(db, 'egresos'), s => { S.egresos = s.docs.map(d => ({ id: d.id, ...d.data() })); llego('egr'); }, err));
}

async function arranque() {
  await tomandoCompartido;
  S.ready = true;
  pintarShell();
  registrarToken(false);
  if (S.shared) { location.hash = isAdmin() ? '#/admin/pago' : '#/subir'; }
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
    <h1>🏡 ${esc(NOMBRE)}</h1>
    <div class="card">
      ${msg ? `<div class="aviso bad">${esc(msg)}</div>` : ''}
      <label>Usuario<input id="lu" autocomplete="username" placeholder="CASA1" autocapitalize="characters"></label>
      <label>PIN<input id="lp" type="password" inputmode="numeric" autocomplete="current-password" placeholder="••••"></label>
      <button id="lb" class="btn primary block lg">Entrar</button>
    </div>
    ${esIOS && !instalada ? '<p class="mut">En iPhone: tocá Compartir → "Agregar a inicio" para usarla como app y recibir avisos.</p>' : ''}
  </div>`;
  const lu = $('#lu'), lp = $('#lp');
  lu.oninput = () => { lp.inputMode = lu.value.trim().toLowerCase() === 'admin' ? 'text' : 'numeric'; };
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
function pintarHeader() {
  const h = $('#hdr'); if (!h) return;
  const faltanAvisos = avisosPosibles() && Notification.permission === 'default';
  h.innerHTML = `<div><b>${esc(cfg().nombre)}</b><small>${isAdmin() ? 'Administrador' : esc(S.perfil.casaId)}</small></div>
    <div class="acc">${faltanAvisos ? '<button id="hav">🔔 Avisos</button>' : ''}<button id="hsal" title="Salir">Salir</button></div>`;
  if ($('#hav')) $('#hav').onclick = () => registrarToken(true);
  $('#hsal').onclick = () => { if (confirm('¿Cerrar sesión?')) signOut(auth); };
}
const NAV_CASA = [['#/mi-casa', '🏠', 'Mi casa'], ['#/subir', '📤', 'Subir'], ['#/estado', '📊', 'Estado'], ['#/reportes', '📄', 'Reportes']];
const NAV_ADMIN = [['#/admin/pendientes', '📥', 'Pendientes'], ['#/admin/egresos', '💸', 'Gastos'], ['#/estado', '📊', 'Estado'], ['#/reportes', '📄', 'Reportes'], ['#/admin/mas', '⚙️', 'Más']];
function pintarNav() {
  const n = $('#nav'); if (!n) return;
  const pend = S.comps.filter(c => c.estado === 'pendiente').length;
  const h = location.hash;
  n.innerHTML = (isAdmin() ? NAV_ADMIN : NAV_CASA).map(([href, ic, t]) => {
    const on = h.startsWith(href) || (href === '#/admin/pendientes' && h.startsWith('#/admin/pendiente/')) || (href === '#/admin/mas' && /#\/admin\/(casas|pago|config)/.test(h));
    const badge = href === '#/admin/pendientes' && pend ? `<i>${pend}</i>` : '';
    return `<a href="${href}" class="${on ? 'on' : ''}"><span>${ic}</span>${t}${badge}</a>`;
  }).join('');
}

// ---------- rutas ----------
const RUTAS = [
  [/^#\/estado$/, vEstado, true],
  [/^#\/egreso\/(.+)$/, vEgreso, true],
  [/^#\/reportes$/, vReportes, false],
  [/^#\/mi-casa$/, vMiCasa, true, 'casa'],
  [/^#\/subir(?:\/rechazo\/(.+))?$/, vSubir, false, 'casa'],
  [/^#\/admin\/pendientes$/, vPendientes, true, 'admin'],
  [/^#\/admin\/pendiente\/(.+)$/, vPendiente, false, 'admin'],
  [/^#\/admin\/egresos$/, vEgresos, false, 'admin'],
  [/^#\/admin\/mas$/, vMas, false, 'admin'],
  [/^#\/admin\/casas$/, vCasas, false, 'admin'],
  [/^#\/admin\/pago$/, vPagoManual, false, 'admin'],
  [/^#\/admin\/config$/, vConfig, false, 'admin'],
];
const inicio = () => isAdmin() ? '#/admin/pendientes' : '#/mi-casa';
function route(nuevo) {
  if (!S.ready || !view()) return;
  const h = location.hash;
  for (const [re, fn, live, rol] of RUTAS) {
    const m = h.match(re);
    if (!m) continue;
    if ((rol === 'admin' && !isAdmin()) || (rol === 'casa' && isAdmin())) break;
    S.live = live; S.onData = null;
    pintarNav();
    fn(...m.slice(1));
    if (nuevo) window.scrollTo(0, 0);
    return;
  }
  location.replace(inicio());
}
window.addEventListener('hashchange', () => route(true));

// ---------- vistas: todos ----------
function vEstado() {
  const c = cfg(), mes = mesActual();
  const ingMes = suma(aprobados(S.comps).filter(x => (x.fecha || '').startsWith(mes)));
  const egrMes = suma(S.egresos.filter(x => (x.fecha || '').startsWith(mes)));
  const pend = S.comps.filter(x => x.estado === 'pendiente').length;
  const filas = casasOrden().map(k => ({ k, cu: cuenta(c, k, S.comps) }));
  const deudaTotal = r2(filas.reduce((s, f) => s + Math.max(0, f.cu.deuda), 0));
  const ult = [...S.egresos].sort((a, b) => (b.fecha || '').localeCompare(a.fecha || '') || tsMs(b) - tsMs(a)).slice(0, 8);
  view().innerHTML = `
    ${isAdmin() && !S.cfgExiste ? '<div class="aviso">Falta la configuración inicial: <a href="#/admin/config">Más → Configuración</a>.</div>' : ''}
    <div class="card"><div class="mut">Saldo teórico</div><div class="big">${fmt(saldo())} Bs</div>
      <div class="mut">Se cuadra con el extracto del banco.${pend ? ` · ${pend} comprobante(s) por aprobar` : ''}</div></div>
    <div class="grid2">
      <div class="card"><div class="mut">Ingresos ${mesNom(mes)}</div><b>${fmt(ingMes)} Bs</b></div>
      <div class="card"><div class="mut">Gastos ${mesNom(mes)}</div><b>${fmt(egrMes)} Bs</b></div>
    </div>
    <div class="card" style="margin-top:12px"><h3>Deuda por casa</h3>
      <table><tr><th>Casa</th><th>Estado</th><th class="n">Deuda Bs</th></tr>
      ${filas.map(f => `<tr><td>${esc(f.k.id)}</td><td>${chipDeuda(f.cu)}</td><td class="n">${fmt(Math.max(0, f.cu.deuda))}</td></tr>`).join('') || '<tr><td colspan="3" class="mut">Sin casas cargadas</td></tr>'}
      <tr class="tot"><td colspan="2">Total adeudado</td><td class="n">${fmt(deudaTotal)}</td></tr></table>
    </div>
    <div class="card"><h3>Últimos gastos</h3><div class="list">
      ${ult.map(e => `<a class="it" href="#/egreso/${e.id}"><span>${fFecha(e.fecha)} · ${esc(e.categoria)}<br><span class="mut">${esc(e.detalle || '')}</span></span><b>${fmt(e.monto)}</b></a>`).join('') || '<div class="mut">Sin gastos registrados</div>'}
    </div></div>`;
}

function vEgreso(id) {
  const e = S.egresos.find(x => x.id === id);
  if (!e) { view().innerHTML = '<div class="card">Gasto no encontrado (puede haber sido eliminado).</div><a class="btn block" href="#/estado">Estado general</a>'; return; }
  view().innerHTML = `
    <h2>${esc(e.categoria)}</h2>
    <div class="card">
      <div class="big">${fmt(e.monto)} Bs</div>
      <div class="mut">${fFecha(e.fecha)}</div>
      ${e.detalle ? `<p>${esc(e.detalle)}</p>` : ''}
      <div class="row" style="margin-top:8px"><span class="mut">Saldo teórico al ${fFecha(e.fecha)}</span><b>${fmt(saldo(e.fecha))} Bs</b></div>
      <div class="row"><span class="mut">Saldo teórico hoy</span><b>${fmt(saldo())} Bs</b></div>
    </div>
    <div class="imgbox" id="eimg">Cargando…</div>
    <a class="btn block" href="#/estado">Ver estado general</a>`;
  mostrarImagen(e.imgId, '#eimg');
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
    <a class="btn primary block lg" href="#/subir">📤 Subir comprobante</a>
    ${cu.impagos.length ? `<div class="card" style="margin-top:12px"><h3>Pendiente de pago</h3><table>
      ${cu.impagos.map(c => `<tr><td>${esc(c.concepto)}</td><td class="n">${fmt(c.monto - c.pagado)}</td></tr>`).join('')}
      <tr class="tot"><td>Total</td><td class="n">${fmt(cu.deuda)}</td></tr></table></div>` : ''}
    <div class="card" style="margin-top:12px"><h3>Mis comprobantes</h3><div class="list">
      ${mis.map(c => `<div class="it" data-img="${esc(c.imgId || '')}">
        <span>${fTs(c.creado)}${c.estado !== 'pendiente' && c.monto ? ' · ' + fmt(c.monto) + ' Bs' : ''}
        ${c.estado === 'rechazado' ? `<br><span class="mut">Motivo: ${esc(c.motivo || '—')}</span> <a href="#/subir/rechazo/${c.id}">Subir otro</a>` : ''}</span>
        ${chipEstado(c.estado)}</div>`).join('') || '<div class="mut">Todavía no enviaste comprobantes.</div>'}
    </div></div>`;
  $$('.it[data-img]').forEach(el => el.onclick = ev => { if (ev.target.tagName !== 'A' && el.dataset.img) verImagenId(el.dataset.img); });
}

function vSubir(rechazoId) {
  const r = rechazoId ? S.comps.find(x => x.id === rechazoId) : null;
  let P = null;
  view().innerHTML = `
    <h2>Subir comprobante</h2>
    ${r && r.estado === 'rechazado' ? `<div class="aviso bad">Tu comprobante del ${fTs(r.creado)} fue rechazado.<br><b>Motivo:</b> ${esc(r.motivo || '—')}</div>` : ''}
    <div class="card" id="sbox">
      <p class="mut" style="margin-top:0">Adjuntá la captura o el PDF de la transferencia. El administrador lo revisa y lo aprueba.</p>
      <label class="btn block">📎 Elegir comprobante<input type="file" id="sf" accept="image/*,application/pdf" hidden></label>
      <div class="prev" id="sprev"></div>
      <button id="senv" class="btn primary block lg" style="margin-top:12px" disabled>Enviar</button>
    </div>`;
  const cargar = async file => {
    $('#sprev').innerHTML = '<p class="mut">Procesando…</p>'; $('#senv').disabled = true;
    try { P = await procesarArchivo(file); $('#sprev').innerHTML = `<img src="${P.dataUrl}">`; $('#senv').disabled = false; }
    catch (e) { P = null; $('#sprev').innerHTML = `<div class="aviso bad">${esc(e.message)}</div>`; }
  };
  $('#sf').onchange = e => { const f = e.target.files[0]; if (f) cargar(f); };
  if (S.shared) { const f = S.shared; S.shared = null; cargar(f); }
  $('#senv').onclick = async () => {
    if (!P) return;
    const b = $('#senv'); b.disabled = true; b.textContent = 'Enviando…';
    try {
      if (await existeDuplicado(P.hash)) { toast('Este comprobante ya fue enviado.', 4000); b.textContent = 'Enviar'; return; }
      const casaId = S.perfil.casaId;
      const img = await addDoc(collection(db, 'imagenes'), { data: P.dataUrl, casaId, publica: false, creado: serverTimestamp() });
      const ref = await addDoc(collection(db, 'comprobantes'), { casaId, uid: S.user.uid, imgId: img.id, hash: P.hash, estado: 'pendiente', monto: 0, origen: 'app', creado: serverTimestamp() });
      notificar('comprobante', ref.id);
      $('#sbox').innerHTML = `<div class="aviso ok">✅ Comprobante enviado. Te avisamos cuando se apruebe.</div>
        <a class="btn block" href="#/mi-casa">Ver mi casa</a>`;
    } catch (e) { toast('No se pudo enviar: ' + e.message, 5000); b.disabled = false; b.textContent = 'Enviar'; }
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

function selectorMeses(cont, inputMonto, inicial = 1) {
  let n = inicial;
  const pintar = () => {
    cont.innerHTML = [1, 2, 3, 4, 5, 6].map(i => `<button type="button" data-n="${i}" class="${i === n ? 'on' : ''}">×${i}</button>`).join('');
    $$('button', cont).forEach(b => b.onclick = () => { n = +b.dataset.n; inputMonto.value = r2(expensaHoy() * n); pintar(); });
  };
  inputMonto.value = r2(expensaHoy() * n); pintar();
  return () => n;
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
      ${c.estado !== 'rechazado' ? `<div class="row"><span>Monto</span><b>${fmt(c.monto)} Bs${c.meses > 1 ? ' (×' + c.meses + ')' : ''}</b></div><div class="row"><span>Fecha</span><span>${fFecha(c.fecha)}</span></div>` : `<div>Motivo: ${esc(c.motivo || '—')}</div>`}
      <button id="pvolver" class="btn block" style="margin-top:12px">↩ Volver a pendiente</button>
    </div>`}
    <a class="btn block" href="#/admin/pendientes">Ver todos los pendientes</a>`;
  mostrarImagen(c.imgId, '#pimg');
  const siguiente = () => {
    const sig = S.comps.filter(x => x.estado === 'pendiente' && x.id !== id).sort((a, b) => tsMs(a) - tsMs(b))[0];
    location.hash = sig ? '#/admin/pendiente/' + sig.id : '#/admin/pendientes';
  };
  if (pend) {
    const getN = selectorMeses($('#pmult'), $('#pmonto'));
    $('#papr').onclick = async () => {
      const monto = r2($('#pmonto').value);
      if (!(monto > 0)) return toast('Monto inválido');
      $('#papr').disabled = true;
      try {
        await updateDoc(doc(db, 'comprobantes', id), { estado: 'aprobado', monto, meses: getN(), fecha: $('#pfecha').value || hoy(), motivo: '', resueltoEn: serverTimestamp() });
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
      await updateDoc(doc(db, 'comprobantes', id), { estado: 'pendiente', monto: 0, meses: 0, motivo: '', fecha: '' });
    };
  }
  // Solo se redibuja si cambia el estado de este comprobante (no pisa lo que se está escribiendo)
  S.onData = () => { const c2 = S.comps.find(x => x.id === id); if (!c2 || c2.estado !== c.estado) route(false); };
}

function vEgresos() {
  let P = null;
  view().innerHTML = `
    <h2>Gastos</h2>
    <div class="card"><h3>Registrar gasto</h3>
      <div class="grid2"><label>Fecha<input id="ef" type="date" value="${hoy()}"></label>
      <label>Monto (Bs)<input id="em" type="number" inputmode="decimal" step="0.01"></label></div>
      <label>Categoría<select id="ec">${cfg().categorias.map(c => `<option>${esc(c)}</option>`).join('')}</select></label>
      <label>Detalle<input id="ed" placeholder="Ej.: factura CRE noviembre"></label>
      <label class="btn block">📷 Foto de factura/recibo (opcional)<input type="file" id="efile" accept="image/*,application/pdf" hidden></label>
      <div class="prev" id="eprev"></div>
      <button id="eg" class="btn primary block lg" style="margin-top:10px">Guardar y notificar</button>
    </div>
    <div class="card"><div class="row"><h3 style="margin:0">Registrados</h3><input id="emes" type="month" value="${mesActual()}"></div><div id="elista" class="list" style="margin-top:8px"></div></div>`;
  $('#efile').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    $('#eprev').innerHTML = '<p class="mut">Procesando…</p>';
    try { P = await procesarArchivo(f); $('#eprev').innerHTML = `<img src="${P.dataUrl}">`; }
    catch (err) { P = null; $('#eprev').innerHTML = `<div class="aviso bad">${esc(err.message)}</div>`; }
  };
  $('#eg').onclick = async () => {
    const monto = r2($('#em').value), fecha = $('#ef').value || hoy(), categoria = $('#ec').value, detalle = $('#ed').value.trim();
    if (!(monto > 0)) return toast('Monto inválido');
    const b = $('#eg'); b.disabled = true; b.textContent = 'Guardando…';
    try {
      let imgId = '';
      if (P) imgId = (await addDoc(collection(db, 'imagenes'), { data: P.dataUrl, casaId: '', publica: true, creado: serverTimestamp() })).id;
      const saldoNuevo = r2(saldo() - monto);
      const ref = await addDoc(collection(db, 'egresos'), { fecha, categoria, monto, detalle, imgId, estado: 'registrado', creado: serverTimestamp() });
      notificar('gasto', ref.id, { saldo: saldoNuevo });
      toast('Gasto registrado y notificado');
      $('#em').value = ''; $('#ed').value = ''; $('#efile').value = ''; $('#eprev').innerHTML = ''; P = null;
    } catch (e) { toast('Error: ' + e.message, 5000); }
    b.disabled = false; b.textContent = 'Guardar y notificar';
  };
  const lista = () => {
    const m = $('#emes')?.value || mesActual(); const el = $('#elista'); if (!el) return;
    const items = S.egresos.filter(e => (e.fecha || '').startsWith(m)).sort((a, b) => (b.fecha || '').localeCompare(a.fecha || '') || tsMs(b) - tsMs(a));
    el.innerHTML = items.map(e => `<div class="it"><a href="#/egreso/${e.id}" style="flex:1;text-decoration:none;color:inherit">${fFecha(e.fecha)} · ${esc(e.categoria)}<br><span class="mut">${esc(e.detalle || '')}</span></a>
      <b>${fmt(e.monto)}</b><button class="btn" data-del="${e.id}" title="Eliminar">🗑</button></div>`).join('')
      + (items.length ? `<div class="it"><b>Total</b><b>${fmt(suma(items))} Bs</b></div>` : '<div class="mut">Sin gastos en este mes</div>');
    $$('[data-del]', el).forEach(btn => btn.onclick = async () => {
      const e = S.egresos.find(x => x.id === btn.dataset.del); if (!e) return;
      if (!confirm(`¿Eliminar gasto de ${fmt(e.monto)} Bs (${e.categoria})?`)) return;
      await deleteDoc(doc(db, 'egresos', e.id));
      if (e.imgId) deleteDoc(doc(db, 'imagenes', e.imgId)).catch(() => {});
      toast('Gasto eliminado');
    });
  };
  $('#emes').onchange = lista;
  S.onData = lista; lista();
}

function vMas() {
  view().innerHTML = `
    <h2>Más</h2>
    <div class="card list">
      <a class="it" href="#/admin/casas"><span>🏘️ Casas y PINs</span><span>›</span></a>
      <a class="it" href="#/admin/pago"><span>🧾 Registrar pago manual</span><span>›</span></a>
      <a class="it" href="#/admin/config"><span>⚙️ Configuración</span><span>›</span></a>
    </div>
    <button class="btn block" id="mav">🔔 Activar avisos en este dispositivo</button>`;
  $('#mav').onclick = () => registrarToken(true);
}

function vPagoManual() {
  let P = null;
  const opts = casasOrden().map(k => `<option value="${esc(k.id)}">${esc(k.id)}${k.titular ? ' · ' + esc(k.titular) : ''}</option>`).join('');
  view().innerHTML = `
    <h2>Registrar pago manual</h2>
    <div class="card">
      <p class="mut" style="margin-top:0">Para comprobantes que te llegan por otro medio. Queda aprobado directamente.</p>
      <label>Casa<select id="mc">${opts}</select></label>
      <div class="mult" id="mmult"></div>
      <div class="grid2"><label>Monto (Bs)<input id="mm" type="number" inputmode="decimal" step="0.01"></label>
      <label>Fecha<input id="mf" type="date" value="${hoy()}"></label></div>
      <label class="btn block">📎 Comprobante (opcional)<input type="file" id="mfile" accept="image/*,application/pdf" hidden></label>
      <div class="prev" id="mprev"></div>
      <button id="mg" class="btn primary block lg" style="margin-top:10px">Registrar pago</button>
    </div>`;
  const getN = selectorMeses($('#mmult'), $('#mm'));
  const cargar = async f => {
    $('#mprev').innerHTML = '<p class="mut">Procesando…</p>';
    try { P = await procesarArchivo(f); $('#mprev').innerHTML = `<img src="${P.dataUrl}">`; }
    catch (err) { P = null; $('#mprev').innerHTML = `<div class="aviso bad">${esc(err.message)}</div>`; }
  };
  $('#mfile').onchange = e => { const f = e.target.files[0]; if (f) cargar(f); };
  if (S.shared) { const f = S.shared; S.shared = null; cargar(f); }
  $('#mg').onclick = async () => {
    const casaId = $('#mc').value, monto = r2($('#mm').value), fecha = $('#mf').value || hoy();
    if (!casaId) return toast('Elegí la casa');
    if (!(monto > 0)) return toast('Monto inválido');
    const b = $('#mg'); b.disabled = true;
    try {
      if (P && await existeDuplicado(P.hash)) { toast('Ese comprobante ya está registrado.', 4000); b.disabled = false; return; }
      let imgId = '';
      if (P) imgId = (await addDoc(collection(db, 'imagenes'), { data: P.dataUrl, casaId, publica: false, creado: serverTimestamp() })).id;
      const ref = await addDoc(collection(db, 'comprobantes'), { casaId, uid: S.user.uid, imgId, hash: P?.hash || '', estado: 'aprobado', monto, meses: getN(), fecha, motivo: '', origen: 'admin', creado: serverTimestamp(), resueltoEn: serverTimestamp() });
      notificar('resolucion', ref.id);
      toast(`Pago de ${casaId} registrado`);
      location.hash = '#/admin/pendientes';
    } catch (e) { toast('Error: ' + e.message, 5000); b.disabled = false; }
  };
}

function vCasas() {
  view().innerHTML = `
    <h2>Casas y PINs</h2>
    <div id="cres"></div>
    <div class="card"><h3>Crear casas en lote</h3>
      <div class="grid2"><label>Desde<input id="cl1" type="number" value="1" min="1"></label><label>Hasta<input id="cl2" type="number" value="19" min="1"></label></div>
      <div class="mut">Se crean CASA1, CASA2… con PIN aleatorio de 4 dígitos. Las que ya existen se saltan.</div>
      <button id="clb" class="btn primary block" style="margin-top:8px">Crear casas</button>
    </div>
    <div class="card"><h3>Casas</h3><div class="tbl-scroll" id="clista"></div></div>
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
    const f = JSON.stringify(cs); if (f === firma) return; firma = f;
    el.innerHTML = cs.length ? `<table><tr><th>Casa</th><th>Titular</th><th class="n">Deuda inicial</th><th></th></tr>
      ${cs.map(k => `<tr data-id="${esc(k.id)}"><td><b>${esc(k.id)}</b></td>
        <td><input class="ct" value="${esc(k.titular || '')}" style="width:100%;min-width:110px"></td>
        <td><input class="cd" type="number" step="0.01" value="${+k.deudaInicial || 0}" style="width:95px;text-align:right"></td>
        <td style="white-space:nowrap"><button class="btn cg" title="Guardar">💾</button> <button class="btn cr" title="Nuevo PIN">🔑</button></td></tr>`).join('')}</table>
      <p class="mut">Deuda inicial = lo que debía cada casa al momento del corte (negativo si tenía saldo a favor). 🔑 genera un PIN nuevo y cierra la sesión anterior de esa casa.</p>`
      : '<div class="mut">Todavía no hay casas.</div>';
    $$('tr[data-id]', el).forEach(tr => {
      const id = tr.dataset.id;
      tr.querySelector('.cg').onclick = async () => {
        try { await updateDoc(doc(db, 'casas', id), { titular: tr.querySelector('.ct').value.trim(), deudaInicial: r2(tr.querySelector('.cd').value) }); toast(id + ' guardada'); }
        catch (e) { toast('Error: ' + e.message, 5000); }
      };
      tr.querySelector('.cr').onclick = async () => {
        if (!confirm(`¿Generar un PIN nuevo para ${id}? El anterior deja de funcionar.`)) return;
        try { const r = await api('resetPin', { casaId: id }); mostrarPins([r], 'PIN nuevo'); }
        catch (e) { toast('Error: ' + e.message, 5000); }
      };
    });
  };
  S.onData = lista; lista();
}

function vConfig() {
  const c = cfg();
  const filaExp = (e = {}) => `<tr><td><input type="month" class="xd" value="${esc(e.desde || '')}"></td><td><input type="number" step="0.01" class="xm" value="${e.monto ?? ''}" style="width:100px"></td><td><button class="btn xq">✕</button></td></tr>`;
  const filaExt = (e = {}) => `<tr><td><input type="month" class="yd" value="${esc(e.mes || '')}"></td><td><input type="number" step="0.01" class="ym" value="${e.monto ?? ''}" style="width:90px"></td><td><input class="yt" value="${esc(e.detalle || '')}" placeholder="Detalle"></td><td><button class="btn yq">✕</button></td></tr>`;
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
      <table id="gext"><tr><th>Mes</th><th>Bs por casa</th><th>Detalle</th><th></th></tr>${c.extras.map(filaExt).join('')}</table>
      <button class="btn" id="gexta" style="margin-top:8px">+ Cuota extraordinaria</button>
    </div>
    <div class="card"><h3>Categorías de gasto</h3>
      <textarea id="gcat" style="width:100%" rows="7">${esc(c.categorias.join('\n'))}</textarea>
      <div class="mut">Una por línea.</div>
    </div>
    <button id="gg" class="btn primary block lg">Guardar configuración</button>`;
  const enlazar = () => { $$('.xq').forEach(b => b.onclick = () => b.closest('tr').remove()); $$('.yq').forEach(b => b.onclick = () => b.closest('tr').remove()); };
  $('#gexpa').onclick = () => { $('#gexp tbody').insertAdjacentHTML('beforeend', filaExp({ desde: mesActual() })); enlazar(); };
  $('#gexta').onclick = () => { $('#gext tbody').insertAdjacentHTML('beforeend', filaExt({ mes: mesActual() })); enlazar(); };
  enlazar();
  $('#gg').onclick = async () => {
    const expensas = $$('#gexp tr').filter(tr => tr.querySelector('.xd')).map(tr => ({ desde: tr.querySelector('.xd').value, monto: r2(tr.querySelector('.xm').value) })).filter(e => e.desde && e.monto > 0);
    const extras = $$('#gext tr').filter(tr => tr.querySelector('.yd')).map(tr => ({ mes: tr.querySelector('.yd').value, monto: r2(tr.querySelector('.ym').value), detalle: tr.querySelector('.yt').value.trim() })).filter(e => e.mes && e.monto > 0);
    const categorias = $('#gcat').value.split('\n').map(s => s.trim()).filter(Boolean);
    const inicioMes = $('#gi').value;
    if (!inicioMes) return toast('Poné el mes de inicio');
    if (!expensas.length) return toast('Cargá al menos un valor de expensa');
    try {
      await setDoc(doc(db, 'config', 'general'), { nombre: $('#gn').value.trim() || NOMBRE, inicioMes, saldoInicial: r2($('#gs').value), expensas, extras, categorias: categorias.length ? categorias : CATS });
      toast('Configuración guardada');
    } catch (e) { toast('Error: ' + e.message, 5000); }
  };
}

// ---------- reportes ----------
const TIPOS_REP = [['categoria', 'Gastos por categoría'], ['movimientos', 'Movimientos (libro diario)'], ['mensual', 'Resumen mensual'], ['morosidad', 'Deuda por casa'], ['casa', 'Cuenta corriente de una casa']];
function vReportes() {
  const casas = casasOrden();
  const miCasa = !isAdmin() ? S.perfil.casaId : '';
  view().innerHTML = `
    <h2 class="no-print">Reportes</h2>
    <div class="card no-print">
      <label>Reporte<select id="rt">${TIPOS_REP.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label>
      <div class="grid2" id="rfechas"><label>Desde<input id="rd" type="date" value="${mesActual()}-01"></label><label>Hasta<input id="rh" type="date" value="${hoy()}"></label></div>
      <label id="rcasa" hidden>Casa<select id="rc">${casas.map(k => `<option ${k.id === miCasa ? 'selected' : ''}>${esc(k.id)}</option>`).join('')}</select></label>
      <button id="rg" class="btn primary block">Ver reporte</button>
      <div class="grid2" style="margin-top:10px"><button id="rx" class="btn" disabled>⬇ Excel</button><button id="rp" class="btn" disabled>🖨 PDF / Imprimir</button></div>
    </div>
    <div class="card" id="rep"></div>`;
  const ajustar = () => { const t = $('#rt').value; $('#rcasa').hidden = t !== 'casa'; $('#rfechas').hidden = t === 'morosidad' || t === 'casa'; };
  $('#rt').onchange = ajustar; ajustar();
  let R = null;
  $('#rg').onclick = () => { R = armarReporte($('#rt').value, $('#rd').value, $('#rh').value, $('#rc').value); pintarReporte(R); $('#rx').disabled = $('#rp').disabled = false; };
  $('#rx').onclick = () => R && exportarExcel(R);
  $('#rp').onclick = () => window.print();
}

function armarReporte(tipo, d, h, casaId) {
  const c = cfg();
  const enRango = f => !!f && (!d || f >= d) && (!h || f <= h);
  const rango = `${fFecha(d) || 'inicio'} al ${fFecha(h) || 'hoy'}`;
  const ing = aprobados(S.comps).filter(x => enRango(x.fecha));
  const egr = S.egresos.filter(x => enRango(x.fecha));
  const conceptoIng = x => `Expensa ${x.casaId}${x.meses > 1 ? ' (×' + x.meses + ')' : ''}`;
  if (tipo === 'categoria') {
    const tot = suma(egr), map = {};
    egr.forEach(e => { const k = e.categoria || 'Sin categoría'; map[k] = map[k] || { n: 0, m: 0 }; map[k].n++; map[k].m = r2(map[k].m + (+e.monto || 0)); });
    const ti = suma(ing);
    return { titulo: 'Gastos por categoría', sub: rango, cols: ['Categoría', 'Cantidad', 'Monto Bs', '%'], tip: ['t', 'i', 'm', 'p'],
      filas: Object.entries(map).sort((a, b) => b[1].m - a[1].m).map(([k, v]) => [k, v.n, v.m, tot ? r2(v.m * 100 / tot) : 0]),
      pie: [['Total gastos', '', tot, ''], ['Total ingresos', '', ti, ''], ['Resultado del período', '', r2(ti - tot), '']] };
  }
  if (tipo === 'movimientos') {
    let s = r2((+c.saldoInicial || 0) + suma(aprobados(S.comps).filter(x => x.fecha && d && x.fecha < d)) - suma(S.egresos.filter(x => x.fecha && d && x.fecha < d)));
    const saldoIni = s;
    const movs = [...ing.map(x => ({ f: x.fecha, t: 'Ingreso', c: conceptoIng(x), i: +x.monto, e: 0, o: tsMs(x) })),
      ...egr.map(x => ({ f: x.fecha, t: 'Gasto', c: x.categoria + (x.detalle ? ' – ' + x.detalle : ''), i: 0, e: +x.monto, o: tsMs(x) }))]
      .sort((a, b) => a.f.localeCompare(b.f) || a.o - b.o);
    const filas = movs.map(m => { s = r2(s + m.i - m.e); return [m.f, m.t, m.c, m.i || '', m.e || '', s]; });
    return { titulo: 'Movimientos', sub: rango, cols: ['Fecha', 'Tipo', 'Concepto', 'Ingreso', 'Gasto', 'Saldo'], tip: ['d', 't', 't', 'm', 'm', 'm'],
      filas: [['', '', 'Saldo anterior', '', '', saldoIni], ...filas], pie: [['', '', 'Totales', suma(ing), suma(egr), s]] };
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
  const casa = S.casas[casaId];
  if (!casa) return { titulo: 'Cuenta corriente', sub: '', cols: [], tip: [], filas: [], pie: [] };
  const cu = cuenta(c, casa, S.comps);
  const movs = [...cu.cargos.map(x => ({ f: x.tipo === 'inicial' ? c.inicioMes + '-01' : x.mes + '-01', c: x.concepto, d: x.monto, h: 0, o: x.tipo === 'inicial' ? 0 : 1 })),
    ...cu.pagos.map(p => ({ f: p.fecha, c: 'Pago' + (p.meses > 1 ? ' (×' + p.meses + ')' : ''), d: 0, h: +p.monto, o: 2 }))]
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
  $('#rep').innerHTML = `<div class="print-head"><b>${esc(cfg().nombre)}</b></div>
    <h3>${esc(R.titulo)}</h3><div class="mut" style="margin-bottom:8px">${esc(R.sub)}</div>
    <div class="tbl-scroll"><table>
      <tr>${R.cols.map((c, i) => `<th class="${num(R.tip[i]) ? 'n' : ''}">${esc(c)}</th>`).join('')}</tr>
      ${R.filas.map(f => `<tr>${f.map((v, i) => `<td class="${num(R.tip[i]) ? 'n' : ''}">${celda(v, R.tip[i])}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${R.cols.length}" class="mut">Sin datos</td></tr>`}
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
